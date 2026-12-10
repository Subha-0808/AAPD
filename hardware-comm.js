/* ==========================================================================
   AAPD Hardware Communication Module (ESP32 HTTP Polling / WebSocket)
   ==========================================================================
   Strictly separated from Simulation Mode and UI rendering.
   No hardcoded ESP32 IP addresses; endpoint must be provided by the user
   or loaded via AAPDMockTelemetry for frontend testing.

   Expected ESP32 JSON Telemetry Schema (v1.0):
   {
     "deviceId": "AAPD-ESP32-01",
     "timestamp": "2026-12-05T09:30:00Z",      // ISO-8601 string or epoch ms
     "systemArmed": true,                       // boolean (RFID / button arm state)
     "sensors": {
       "mpu6050": {
         "status": "active",                    // "active" | "error"
         "ax": 0.12, "ay": -0.05, "az": 9.78,   // m/s^2
         "gx": 0.4,  "gy": -0.2,  "gz": 0.1     // deg/s
       },
       "gps": {
         "status": "fix",                       // "fix" | "searching" | "unavailable"
         "fix": true,
         "lat": 11.016800,
         "lng": 76.955800,
         "accuracyMeters": 4.5,                 // optional horizontal accuracy
         "satellites": 8
       },
       "rfid": {
         "status": "ready",                     // "ready" | "error"
         "lastTagId": "TAG-RFID-01",            // nullable
         "authorized": true,                    // boolean | null
         "event": "none"                        // "none" | "authorized_tap" | "unauthorized_tap"
       },
       "reedSwitch": {
         "state": "closed"                      // "closed" | "open"
       },
       "ble": {
         "ownerProximity": "nearby",            // "nearby" | "far" | "not_detected"
         "rssi": -58                            // optional dBm
       },
       "buzzer": {
         "active": false
       },
       "rgbLed": {
         "state": "green"                       // "green" | "amber" | "red" | "blue" | "off"
       }
     },
     "ml": {
       "modelStatus": "active",                 // "active" | "not_connected" | "error"
       "activity": "Stationary",                // Stationary | Lifting | Walking | Vehicle Movement | Bag Fall | Physical Impact | Object Impact | Suspicious Movement | Unknown
       "confidence": 0.94,                      // 0..1 or 0..100
       "timestamp": "2026-12-05T09:30:00Z"
     },
     "events": {
       "tamperDetected": false
     }
   }
   ========================================================================== */

(function (global) {
  'use strict';

  const VALID_ACTIVITIES = new Set([
    'Stationary',
    'Lifting',
    'Walking',
    'Vehicle Movement',
    'Bag Fall',
    'Physical Impact',
    'Object Impact',
    'Suspicious Movement',
    'Unknown'
  ]);

  function toFiniteNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeConfidence(rawConf) {
    const n = toFiniteNumber(rawConf);
    if (n === null) return null;
    const pct = n <= 1 ? n * 100 : n;
    return Math.min(100, Math.max(0, Number(pct.toFixed(1))));
  }

  function normalizeActivityLabel(label) {
    if (typeof label !== 'string') return 'Unknown';
    const trimmed = label.trim();
    if (VALID_ACTIVITIES.has(trimmed)) return trimmed;
    const lower = trimmed.toLowerCase();
    for (const valid of VALID_ACTIVITIES) {
      if (valid.toLowerCase() === lower) return valid;
    }
    return 'Unknown';
  }

  /**
   * Validates and normalizes incoming ESP32 JSON without fabricating values.
   * Missing fields remain null / unavailable.
   */
  function validateAndNormalizePayload(raw, sourceLabel = 'LIVE_ESP32') {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Payload must be a valid JSON object.');
    }

    const sensors = raw.sensors && typeof raw.sensors === 'object' ? raw.sensors : {};
    const mpu = sensors.mpu6050 && typeof sensors.mpu6050 === 'object' ? sensors.mpu6050 : {};
    const gps = sensors.gps && typeof sensors.gps === 'object' ? sensors.gps : {};
    const rfid = sensors.rfid && typeof sensors.rfid === 'object' ? sensors.rfid : {};
    const reed = sensors.reedSwitch && typeof sensors.reedSwitch === 'object' ? sensors.reedSwitch : {};
    const ble = sensors.ble && typeof sensors.ble === 'object' ? sensors.ble : {};
    const buzzer = sensors.buzzer && typeof sensors.buzzer === 'object' ? sensors.buzzer : {};
    const rgbLed = sensors.rgbLed && typeof sensors.rgbLed === 'object' ? sensors.rgbLed : {};
    const ml = raw.ml && typeof raw.ml === 'object' ? raw.ml : {};
    const events = raw.events && typeof raw.events === 'object' ? raw.events : {};

    const ax = toFiniteNumber(mpu.ax);
    const ay = toFiniteNumber(mpu.ay);
    const az = toFiniteNumber(mpu.az);
    const gx = toFiniteNumber(mpu.gx);
    const gy = toFiniteNumber(mpu.gy);
    const gz = toFiniteNumber(mpu.gz);

    const hasAccel = ax !== null && ay !== null && az !== null;
    const magnitude = hasAccel ? Number(Math.sqrt(ax * ax + ay * ay + az * az).toFixed(3)) : null;

    const rawMpuStatus = typeof mpu.status === 'string' ? mpu.status.toLowerCase() : null;
    const mpuStatus = rawMpuStatus === 'error'
      ? 'error'
      : (rawMpuStatus === 'active' || hasAccel ? 'active' : 'unavailable');

    const latProvided = gps.lat !== undefined && gps.lat !== null && gps.lat !== '';
    const lngProvided = gps.lng !== undefined && gps.lng !== null && gps.lng !== '';
    const lat = toFiniteNumber(gps.lat);
    const lng = toFiniteNumber(gps.lng);
    const accuracyMeters = toFiniteNumber(gps.accuracyMeters);
    const satellites = toFiniteNumber(gps.satellites);
    const rawGpsStatus = typeof gps.status === 'string' ? gps.status.toLowerCase() : null;

    const coordsInRange = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    const isNullIsland = lat === 0 && lng === 0;
    const accuracyInvalid = accuracyMeters !== null && accuracyMeters < 0;
    const gpsMalformed =
      rawGpsStatus === 'error' ||
      ((latProvided || lngProvided) && !coordsInRange) ||
      (Boolean(gps.fix) && (!coordsInRange || isNullIsland)) ||
      accuracyInvalid;

    const hasCoords = coordsInRange && !isNullIsland && !gpsMalformed;
    const gpsFix = Boolean(gps.fix) && hasCoords && rawGpsStatus !== 'searching' && rawGpsStatus !== 'unavailable';
    const gpsStatus = gpsMalformed
      ? 'error'
      : (gpsFix ? 'fix' : (rawGpsStatus === 'searching' ? 'searching' : 'unavailable'));

    const rfidRawStatus = typeof rfid.status === 'string' ? rfid.status.toLowerCase() : null;
    const rfidStatus = rfidRawStatus === 'error' ? 'error' : (rfidRawStatus === 'ready' ? 'ready' : 'unavailable');

    const reedRaw = typeof reed.state === 'string' ? reed.state.toLowerCase() : null;
    const reedState = reedRaw === 'open' || reedRaw === 'closed' ? reedRaw : 'unknown';

    const bleRaw = typeof ble.ownerProximity === 'string' ? ble.ownerProximity.toLowerCase() : null;
    const bleProximity = (bleRaw === 'nearby' || bleRaw === 'far' || bleRaw === 'not_detected')
      ? bleRaw
      : 'unavailable';

    const modelRaw = typeof ml.modelStatus === 'string' ? ml.modelStatus.toLowerCase() : 'not_connected';
    const modelStatus = (modelRaw === 'active' || modelRaw === 'error') ? modelRaw : 'not_connected';
    const activity = modelStatus === 'active' && ml.activity ? normalizeActivityLabel(ml.activity) : null;
    const confidence = modelStatus === 'active' ? normalizeConfidence(ml.confidence) : null;

    const packetTime = raw.timestamp ? new Date(raw.timestamp) : new Date();
    const validTimestamp = Number.isNaN(packetTime.getTime()) ? new Date().toISOString() : packetTime.toISOString();

    return {
      source: sourceLabel,
      deviceId: typeof raw.deviceId === 'string' && raw.deviceId.trim() ? raw.deviceId.trim() : 'ESP32-UNKNOWN',
      timestamp: validTimestamp,
      systemArmed: typeof raw.systemArmed === 'boolean' ? raw.systemArmed : true,
      mpu6050: {
        status: mpuStatus,
        ax, ay, az,
        gx, gy, gz,
        magnitude
      },
      gps: {
        status: gpsStatus,
        fix: gpsFix,
        malformed: gpsMalformed,
        lat: hasCoords ? lat : null,
        lng: hasCoords ? lng : null,
        accuracyMeters: accuracyInvalid ? null : accuracyMeters,
        satellites
      },
      rfid: {
        status: rfidStatus,
        lastTagId: typeof rfid.lastTagId === 'string' ? rfid.lastTagId : null,
        authorized: typeof rfid.authorized === 'boolean' ? rfid.authorized : null,
        event: typeof rfid.event === 'string' ? rfid.event : 'none'
      },
      reedSwitch: {
        state: reedState
      },
      ble: {
        ownerProximity: bleProximity,
        rssi: toFiniteNumber(ble.rssi)
      },
      buzzer: {
        active: typeof buzzer.active === 'boolean' ? buzzer.active : null
      },
      rgbLed: {
        state: typeof rgbLed.state === 'string' ? rgbLed.state.toLowerCase() : 'off'
      },
      ml: {
        modelStatus,
        activity,
        confidence,
        timestamp: ml.timestamp || validTimestamp
      },
      events: {
        tamperDetected: Boolean(events.tamperDetected)
      }
    };
  }

  class AAPDHardwareClient {
    constructor(options = {}) {
      this.transport = options.transport || 'http'; // 'http' | 'websocket'
      this.endpoint = options.endpoint || '';
      this.pollIntervalMs = options.pollIntervalMs || 1500;
      this.timeoutMs = options.timeoutMs || 3000;
      this.staleAfterMs = options.staleAfterMs || 6500;

      this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error' | 'timeout'
      this.lastError = null;
      this.lastPacketAt = null;

      this._pollTimer = null;
      this._watchdogTimer = null;
      this._ws = null;
      this._abortController = null;

      this.onTelemetry = typeof options.onTelemetry === 'function' ? options.onTelemetry : () => {};
      this.onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : () => {};
    }

    setConfig({ transport, endpoint, pollIntervalMs }) {
      if (transport) this.transport = transport;
      if (typeof endpoint === 'string') this.endpoint = endpoint.trim();
      if (pollIntervalMs && Number.isFinite(Number(pollIntervalMs))) {
        this.pollIntervalMs = Math.max(500, Number(pollIntervalMs));
      }
    }

    _emitStatus(status, detail = null) {
      this.status = status;
      this.lastError = detail;
      this.onStatusChange({
        status,
        detail,
        transport: this.transport,
        endpoint: this.endpoint,
        lastPacketAt: this.lastPacketAt
      });
    }

    connect() {
      this.disconnect(true);

      if (!this.endpoint) {
        this._emitStatus('error', 'No ESP32 endpoint URL configured. Enter an HTTP or WebSocket URL.');
        return false;
      }

      if (this.transport === 'websocket') {
        if (!/^wss?:\/\//i.test(this.endpoint)) {
          this._emitStatus('error', 'WebSocket endpoint must start with ws:// or wss://');
          return false;
        }
        this._connectWebSocket();
      } else {
        if (!/^https?:\/\//i.test(this.endpoint)) {
          this._emitStatus('error', 'HTTP endpoint must start with http:// or https://');
          return false;
        }
        this._connectHttpPolling();
      }
      return true;
    }

    disconnect(silent = false) {
      if (this._pollTimer) {
        clearInterval(this._pollTimer);
        this._pollTimer = null;
      }
      if (this._watchdogTimer) {
        clearInterval(this._watchdogTimer);
        this._watchdogTimer = null;
      }
      if (this._abortController) {
        this._abortController.abort();
        this._abortController = null;
      }
      if (this._ws) {
        try {
          this._ws.onclose = null;
          this._ws.onerror = null;
          this._ws.onmessage = null;
          this._ws.close();
        } catch (_) {}
        this._ws = null;
      }
      if (!silent) {
        this._emitStatus('disconnected', 'Disconnected by operator');
      }
    }

    retryPollNow() {
      if (!this.endpoint) return false;
      if (this.transport === 'http') {
        this._fetchHttpOnce();
        return true;
      }
      if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
        return this.connect();
      }
      try {
        this._ws.send(JSON.stringify({ command: 'retry_gps' }));
      } catch (_) {}
      return true;
    }

    _startWatchdog() {
      if (this._watchdogTimer) clearInterval(this._watchdogTimer);
      this._watchdogTimer = setInterval(() => {
        if (this.status === 'connected' && this.lastPacketAt) {
          if (Date.now() - this.lastPacketAt > this.staleAfterMs) {
            this._emitStatus('timeout', 'ESP32 telemetry stream timed out (no packets received).');
          }
        }
      }, 2000);
    }

    _connectHttpPolling() {
      this._emitStatus('connecting', `Polling ${this.endpoint}...`);
      this._fetchHttpOnce();
      this._pollTimer = setInterval(() => this._fetchHttpOnce(), this.pollIntervalMs);
      this._startWatchdog();
    }

    async _fetchHttpOnce() {
      if (this._abortController) this._abortController.abort();
      this._abortController = new AbortController();
      const timeoutHandle = setTimeout(() => {
        if (this._abortController) this._abortController.abort();
      }, this.timeoutMs);

      try {
        const res = await fetch(this.endpoint, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: this._abortController.signal,
          cache: 'no-store'
        });
        clearTimeout(timeoutHandle);

        if (!res.ok) {
          throw new Error(`HTTP ${res.status} ${res.statusText}`);
        }
        const raw = await res.json();
        const normalized = validateAndNormalizePayload(raw, 'LIVE_ESP32');
        this.lastPacketAt = Date.now();
        if (this.status !== 'connected') {
          this._emitStatus('connected', `Connected via HTTP (${normalized.deviceId})`);
        }
        this.onTelemetry(normalized);
      } catch (err) {
        clearTimeout(timeoutHandle);
        if (err.name === 'AbortError') {
          this._emitStatus('timeout', `Connection timed out after ${this.timeoutMs}ms (${this.endpoint})`);
        } else {
          this._emitStatus('error', `ESP32 unreachable: ${err.message}`);
        }
      }
    }

    _connectWebSocket() {
      this._emitStatus('connecting', `Opening WebSocket to ${this.endpoint}...`);
      let connectTimeout = null;

      try {
        this._ws = new WebSocket(this.endpoint);
      } catch (err) {
        this._emitStatus('error', `WebSocket failed: ${err.message}`);
        return;
      }

      connectTimeout = setTimeout(() => {
        if (this._ws && this._ws.readyState === WebSocket.CONNECTING) {
          try { this._ws.close(); } catch (_) {}
          this._emitStatus('timeout', 'WebSocket handshake timed out.');
        }
      }, this.timeoutMs);

      this._ws.onopen = () => {
        clearTimeout(connectTimeout);
        this.lastPacketAt = Date.now();
        this._emitStatus('connected', `WebSocket connected to ${this.endpoint}`);
        this._startWatchdog();
      };

      this._ws.onmessage = (evt) => {
        try {
          const raw = JSON.parse(evt.data);
          const normalized = validateAndNormalizePayload(raw, 'LIVE_ESP32');
          this.lastPacketAt = Date.now();
          if (this.status !== 'connected') {
            this._emitStatus('connected', `Connected via WebSocket (${normalized.deviceId})`);
          }
          this.onTelemetry(normalized);
        } catch (err) {
          this._emitStatus('error', `Malformed ESP32 JSON packet: ${err.message}`);
        }
      };

      this._ws.onerror = () => {
        clearTimeout(connectTimeout);
        this._emitStatus('error', 'WebSocket connection error (ESP32 offline or unreachable).');
      };

      this._ws.onclose = () => {
        clearTimeout(connectTimeout);
        if (this.status !== 'disconnected') {
          this._emitStatus('disconnected', 'WebSocket closed by ESP32.');
        }
      };
    }

    /**
     * Allows manual injection of a raw JSON packet (e.g. from sample/test tools)
     * through the exact same validation & normalization pipeline.
     */
    ingestManualPayload(rawJson, sourceLabel = 'MOCK_TEST') {
      const normalized = validateAndNormalizePayload(rawJson, sourceLabel);
      this.lastPacketAt = Date.now();
      this.onTelemetry(normalized);
      return normalized;
    }
  }

  global.AAPDHardware = {
    AAPDHardwareClient,
    validateAndNormalizePayload,
    VALID_ACTIVITIES: Array.from(VALID_ACTIVITIES)
  };
})(window);

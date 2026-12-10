/* ==========================================================================
   AAPD Mock Telemetry & Sample JSON Provider (Frontend Testing Only)
   ==========================================================================
   Clearly separated from live ESP32 communication and risk calculation.
   Provides deterministic sample payloads matching the ESP32 JSON schema so
   the Live Hardware pipeline can be tested without physical ESP32 hardware.
   ========================================================================== */

(function (global) {
  'use strict';

  function buildScenarioPayload(scenarioKey, safeOrigin = { lat: 11.0168, lng: 76.9558 }) {
    const now = new Date().toISOString();
    const base = {
      deviceId: 'AAPD-ESP32-TEST',
      timestamp: now,
      systemArmed: true,
      sensors: {
        mpu6050: { status: 'active', ax: 0.08, ay: -0.04, az: 9.81, gx: 0.1, gy: -0.1, gz: 0.0 },
        gps: {
          status: 'fix',
          fix: true,
          lat: safeOrigin.lat,
          lng: safeOrigin.lng,
          accuracyMeters: 4.2,
          satellites: 9
        },
        rfid: { status: 'ready', lastTagId: 'TAG-RFID-01', authorized: true, event: 'none' },
        reedSwitch: { state: 'closed' },
        ble: { ownerProximity: 'nearby', rssi: -54 },
        buzzer: { active: false },
        rgbLed: { state: 'green' }
      },
      ml: {
        modelStatus: 'active',
        activity: 'Stationary',
        confidence: 0.96,
        timestamp: now
      },
      events: {
        tamperDetected: false
      }
    };

    switch (scenarioKey) {
      case 'lifting_owner':
        base.sensors.mpu6050 = { status: 'active', ax: 1.45, ay: 0.92, az: 11.24, gx: 14.2, gy: -8.6, gz: 4.1 };
        base.ml = { modelStatus: 'active', activity: 'Lifting', confidence: 0.89, timestamp: now };
        break;

      case 'walking_owner':
        base.sensors.mpu6050 = { status: 'active', ax: 2.35, ay: -1.62, az: 10.65, gx: 22.8, gy: 18.4, gz: -11.3 };
        base.sensors.gps.lat = safeOrigin.lat + 0.00018;
        base.sensors.gps.lng = safeOrigin.lng + 0.00012;
        base.ml = { modelStatus: 'active', activity: 'Walking', confidence: 0.92, timestamp: now };
        break;

      case 'vehicle_owner':
        base.sensors.mpu6050 = { status: 'active', ax: 0.94, ay: 0.41, az: 9.95, gx: 3.1, gy: -2.4, gz: 5.5 };
        base.sensors.gps.lat = safeOrigin.lat + 0.00045;
        base.sensors.gps.lng = safeOrigin.lng + 0.00025;
        base.ml = { modelStatus: 'active', activity: 'Vehicle Movement', confidence: 0.91, timestamp: now };
        break;

      case 'reed_open_unauth':
        base.sensors.mpu6050 = { status: 'active', ax: 1.92, ay: 1.24, az: 10.42, gx: 19.5, gy: 12.1, gz: -6.4 };
        base.sensors.reedSwitch = { state: 'open' };
        base.sensors.ble = { ownerProximity: 'not_detected', rssi: null };
        base.sensors.buzzer = { active: true };
        base.sensors.rgbLed = { state: 'amber' };
        base.ml = { modelStatus: 'active', activity: 'Suspicious Movement', confidence: 0.88, timestamp: now };
        break;

      case 'bag_fall':
        base.sensors.mpu6050 = { status: 'active', ax: 6.85, ay: -5.42, az: 16.9, gx: 112.4, gy: -84.2, gz: 47.0 };
        base.sensors.rgbLed = { state: 'amber' };
        base.ml = { modelStatus: 'active', activity: 'Bag Fall', confidence: 0.93, timestamp: now };
        break;

      case 'physical_impact':
        base.sensors.mpu6050 = { status: 'active', ax: -9.4, ay: 7.15, az: 14.8, gx: 64.0, gy: 51.2, gz: -33.5 };
        base.sensors.rgbLed = { state: 'amber' };
        base.ml = { modelStatus: 'active', activity: 'Physical Impact', confidence: 0.90, timestamp: now };
        break;

      case 'object_impact':
        base.sensors.mpu6050 = { status: 'active', ax: -1.1, ay: 0.8, az: 18.2, gx: 9.5, gy: -7.1, gz: 2.3 };
        base.ml = { modelStatus: 'active', activity: 'Object Impact', confidence: 0.86, timestamp: now };
        break;

      case 'gps_breach_theft':
        base.sensors.mpu6050 = { status: 'active', ax: 3.15, ay: -2.4, az: 11.4, gx: 31.0, gy: 24.5, gz: -16.2 };
        base.sensors.gps = {
          status: 'fix',
          fix: true,
          lat: safeOrigin.lat + 0.00195, // ~217m north of safe origin
          lng: safeOrigin.lng + 0.00055,
          accuracyMeters: 5.1,
          satellites: 8
        };
        base.sensors.reedSwitch = { state: 'open' };
        base.sensors.ble = { ownerProximity: 'not_detected', rssi: null };
        base.sensors.rfid = { status: 'ready', lastTagId: 'UNKNOWN-TAG-99', authorized: false, event: 'unauthorized_tap' };
        base.sensors.buzzer = { active: true };
        base.sensors.rgbLed = { state: 'red' };
        base.ml = { modelStatus: 'active', activity: 'Suspicious Movement', confidence: 0.94, timestamp: now };
        base.events.tamperDetected = true;
        break;

      case 'gps_no_fix':
        base.sensors.gps = {
          status: 'searching',
          fix: false,
          lat: null,
          lng: null,
          accuracyMeters: null,
          satellites: 2
        };
        base.ml = { modelStatus: 'not_connected', activity: null, confidence: null, timestamp: null };
        break;

      case 'gps_signal_lost':
        base.sensors.gps = {
          status: 'unavailable',
          fix: false,
          lat: null,
          lng: null,
          accuracyMeters: null,
          satellites: 0
        };
        break;

      case 'gps_poor_accuracy':
        base.sensors.gps = {
          status: 'fix',
          fix: true,
          lat: safeOrigin.lat + 0.0018,
          lng: safeOrigin.lng + 0.0005,
          accuracyMeters: 62.5,
          satellites: 4
        };
        break;

      case 'gps_invalid_coords':
        base.sensors.gps = {
          status: 'fix',
          fix: true,
          lat: 999.123,
          lng: 'invalid_lng',
          accuracyMeters: -4,
          satellites: 0
        };
        break;

      case 'gps_approaching':
        base.sensors.gps = {
          status: 'fix',
          fix: true,
          lat: safeOrigin.lat + 0.00108, // ~120m north (approaching 145m)
          lng: safeOrigin.lng,
          accuracyMeters: 4.0,
          satellites: 9
        };
        base.ml = { modelStatus: 'active', activity: 'Walking', confidence: 0.90, timestamp: now };
        break;

      case 'stationary_safe':
      default:
        break;
    }

    return base;
  }

  global.AAPDMockTelemetry = {
    buildScenarioPayload,
    SCENARIOS: [
      { id: 'stationary_safe', label: 'Stationary (Safe Base)' },
      { id: 'lifting_owner', label: 'Normal Lifting (Owner Nearby)' },
      { id: 'walking_owner', label: 'Walking (Owner Nearby)' },
      { id: 'vehicle_owner', label: 'Vehicle Movement (Owner Nearby)' },
      { id: 'bag_fall', label: 'Bag Fall Impact' },
      { id: 'physical_impact', label: 'Physical Impact' },
      { id: 'object_impact', label: 'Object Falling On Bag' },
      { id: 'reed_open_unauth', label: 'Reed Switch Open + Owner Absent' },
      { id: 'gps_approaching', label: 'GPS Fix — Approaching Boundary (~120m)' },
      { id: 'gps_breach_theft', label: 'Outside Geofence + Tamper + Unauth RFID' },
      { id: 'gps_no_fix', label: 'GPS Searching + ML Model Disconnected' },
      { id: 'gps_signal_lost', label: 'GPS Signal Lost (No Fix)' },
      { id: 'gps_poor_accuracy', label: 'GPS Poor Accuracy (±62.5m Rejected)' },
      { id: 'gps_invalid_coords', label: 'GPS Error (Malformed Coordinates)' }
    ]
  };
})(window);

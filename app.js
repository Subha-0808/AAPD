/* ==========================================================================
   AAPD Security Console — Core Application Logic (Hardware-Ready Upgrade)
   ========================================================================== */

const STORAGE_KEYS = {
  USERS: 'aapd_users_v3',
  TAGS: 'aapd_rfid_tags_v3',
  SESSION: 'aapd_active_session_v3',
  THEME: 'aapd_theme_v3',
  LANG: 'aapd_lang_v3',
  SAFE_ORIGIN: 'aapd_safe_origin_v1',
  ESP_CONFIG: 'aapd_esp_config_v1'
};

const DB_NAME = 'AAPD_Security_Database_v2';
const STORE_LOGS = 'security_logs';

// Configurable Risk Engine & Geofence Constants
const RISK_CONFIG = {
  geofenceHysteresisM: 8.0,
  breachConfirmRequired: 3,
  maxAcceptableGpsAccuracyM: 35.0,
  gpsStaleAfterMs: 15000,
  eventCooldownMs: 15000,
  weights: {
    armedBaseline: 5,
    activity: {
      Stationary: 0,
      Lifting: 10,
      Walking: 6,
      'Vehicle Movement': 10,
      'Bag Fall': 20,
      'Physical Impact': 22,
      'Object Impact': 18,
      'Suspicious Movement': 26,
      Unknown: 8
    },
    walkingOwnerAbsentBonus: 20,
    vehicleOwnerAbsentBonus: 22,
    reedOpenOwnerNear: 12,
    reedOpenOwnerAbsent: 30,
    bleFar: 10,
    bleNotDetected: 20,
    gpsSuspect: 16,
    gpsBreachConfirmed: 36,
    tamperDetected: 32,
    unauthorizedRfid: 38,
    highImpactAccelBonus: 10
  }
};

let dbInstance = null;
let currentUser = null;
let pendingFriendOTP = null;

// Operating Mode: 'simulation' | 'live'
let operatingMode = 'simulation';

// Independent Coordinate Objects (Never overwrite safeOrigin with live GPS!)
const safeOrigin = {
  latitude: null,
  longitude: null,
  registered: false,
  method: null,
  updatedAt: null
};

const assetLocation = {
  latitude: null,
  longitude: null,
  accuracy: null,
  satellites: null,
  timestamp: null,
  timestampMs: null,
  fixStatus: 'LOCATION UNAVAILABLE'
};

const lastKnownLocation = {
  latitude: null,
  longitude: null,
  accuracy: null,
  timestamp: null,
  timestampMs: null
};

// Strictly separated Simulation coordinates (never mixed with live GPS)
const simLocation = {
  latitude: null,
  longitude: null
};

let geofenceRadius = 145.0;

// Leaflet Map Objects
let map = null;
let homeCircle = null;
let originMarker = null;
let assetMarker = null;
let lastKnownMarker = null;
let stagedOriginMarker = null;
let routePolyline = null;
let tileLayerRef = null;
let fallbackTilesActive = false;

// Safe Origin Staging & Map Pick State
let stagedSafeOrigin = null;
let isPickingSafeOnMap = false;

// Simulation State
let isSimulatingTheft = false;
let simInterval = null;
let escapeAngle = Math.random() * 2 * Math.PI;
let isSidebarHidden = false;

const triggers = {
  motion: false,
  zipper: false, // Maps to Reed Switch Open in Simulation Mode
  fall: false,
  tamper: false,
  vehicle: false,
  phone: false,
  key: false
};

// Geofence & GPS Validation State
const gpsState = {
  fix: false,
  status: 'LOCATION UNAVAILABLE', // 'GPS SEARCHING' | 'GPS FIX ACQUIRED' | 'GPS SIGNAL LOST' | 'LOCATION UNAVAILABLE' | 'GPS DATA STALE' | 'GPS ERROR'
  accuracyMeters: null,
  satellites: null,
  lastUpdateTime: null,
  consecutiveOutside: 0,
  positionState: 'LOCATION UNKNOWN' // 'SAFE' | 'APPROACHING BOUNDARY' | 'SUSPECT' | 'BREACH' | 'LOCATION UNKNOWN'
};

let gpsTickerTimer = null;

// Live Hardware & ML State
let hwClient = null;
let latestLivePacket = null;
const accelHistory = []; // Rolling buffer of { mag, ax, ay, az }
const MAX_ACCEL_SAMPLES = 40;

const mlHistoryState = {
  modelStatus: 'Model Not Connected',
  currentActivity: 'Waiting for Prediction',
  confidence: null,
  lastActivity: '—',
  previousActivity: '—',
  lastTimestamp: '—'
};

// Event Deduplication / Cooldown Cache
const lastEventLoggedAt = new Map();
let breachModalShownForEpisode = false;

// Transit Mandatory Step State
const transitState = {
  step1Done: false,
  step2Done: false,
  selectedCorridor: 'Route A: Express Highway',
  selectedCorridorDist: '5.2 km',
  corridorKey: 'corridorA',
  deviated: false
};

// Multilingual UI Dictionary
const I18N = {
  en: {
    nav_dashboard: 'Main Dashboard',
    nav_transit: 'Transit & Route Guard',
    nav_pairing: 'Asset Pairing',
    nav_alerts: 'Security Alerts DB',
    nav_settings: 'System Settings',
    kpi_risk: 'Risk Score (0–100)',
    kpi_dist: 'Displacement',
    kpi_radius: 'Geofence Radius',
    kpi_triggers: 'System / Sensors',
    panel_geofence: 'Live Geofence Canvas',
    panel_telemetry: 'GPS & Geofencing Telemetry',
    panel_risk: 'Context-Aware Risk Engine',
    panel_triggers: 'Simulation Triggers',
    transit_title: 'Asset Transit & Route Corridor Guard',
    pairing_title: 'Asset & Hardware RFID Pairing',
    alerts_title: 'Security Event Database',
    settings_title: 'System Settings'
  },
  ta: {
    nav_dashboard: 'முதன்மை முகப்பு',
    nav_transit: 'பயண வழி பாதுகாப்பு',
    nav_pairing: 'RFID இணைப்பு',
    nav_alerts: 'பாதுகாப்பு எச்சரிக்கைகள்',
    nav_settings: 'அமைப்புகள்',
    kpi_risk: 'அபாய மதிப்பீடு',
    kpi_dist: 'நகர்வு தூரம்',
    kpi_radius: 'எல்லை ஆரம்',
    kpi_triggers: 'உணரிகள்',
    panel_geofence: 'நேரடி எல்லை வரைபடம்',
    panel_telemetry: 'GPS தொலைஅளவீடு',
    panel_risk: 'அபாய மதிப்பீட்டு இயந்திரம்',
    panel_triggers: 'சோதனை தூண்டிகள்',
    transit_title: 'சொத்து பயணம் & வழித்தட பாதுகாப்பு',
    pairing_title: 'RFID வன்பொருள் இணைப்பு',
    alerts_title: 'பாதுகாப்பு நிகழ்வு தரவுத்தளம்',
    settings_title: 'கணினி அமைப்புகள்'
  },
  hi: {
    nav_dashboard: 'मुख्य डैशबोर्ड',
    nav_transit: 'ट्रांज़िट और रूट गार्ड',
    nav_pairing: 'एसेट पेयरिंग',
    nav_alerts: 'सुरक्षा अलर्ट डेटाबेस',
    nav_settings: 'सिस्टम सेटिंग्स',
    kpi_risk: 'जोखिम स्कोर',
    kpi_dist: 'विस्थापन दूरी',
    kpi_radius: 'जियोफेंस त्रिज्या',
    kpi_triggers: 'सक्रिय सेंसर',
    panel_geofence: 'लाइव जियोफेंस कैनवास',
    panel_telemetry: 'GPS और जियोफेंस टेलीमेट्री',
    panel_risk: 'संदर्भ-आधारित रिस्क इंजन',
    panel_triggers: 'सिमुलेशन ट्रिगर',
    transit_title: 'एसेट ट्रांज़िट और रूट कॉरिडोर गार्ड',
    pairing_title: 'एसेट और RFID पेयरिंग',
    alerts_title: 'सुरक्षा घटना डेटाबेस',
    settings_title: 'सिस्टम सेटिंग्स'
  },
  te: {
    nav_dashboard: 'ప్రధాన డాష్‌బోర్డ్',
    nav_transit: 'ట్రాన్సిట్ & రూట్ గార్డ్',
    nav_pairing: 'RFID పెయిరింగ్',
    nav_alerts: 'భద్రతా హెచ్చరికలు',
    nav_settings: 'సిస్టమ్ సెట్టింగ్‌లు',
    kpi_risk: 'రిస్క్ స్కోర్',
    kpi_dist: 'దూరం',
    kpi_radius: 'జియోఫెన్స్ వ్యాసార్థం',
    kpi_triggers: 'సెన్సార్లు',
    panel_geofence: 'లైవ్ జియోఫెన్స్ మ్యాప్',
    panel_telemetry: 'GPS టెలిమెట్రీ',
    panel_risk: 'రిస్క్ ఇంజిన్',
    panel_triggers: 'సిమ్యులేషన్ ట్రిగ్గర్లు',
    transit_title: 'ఆస్తి రవాణా & రూట్ గార్డ్',
    pairing_title: 'RFID హార్డ్‌వేర్ పెయిరింగ్',
    alerts_title: 'భద్రతా లాగ్ డేటాబేస్',
    settings_title: 'సిస్టమ్ సెట్టింగ్‌లు'
  },
  kn: {
    nav_dashboard: 'ಮುಖ್ಯ ಡ್ಯಾಶ್‌ಬೋರ್ಡ್',
    nav_transit: 'ಸಾಗಣೆ ಮತ್ತು ಮಾರ್ಗ ರಕ್ಷಣೆ',
    nav_pairing: 'RFID ಜೋಡಣೆ',
    nav_alerts: 'ಭದ್ರತಾ ಎಚ್ಚರಿಕೆಗಳು',
    nav_settings: 'ಸಿಸ್ಟಮ್ ಸೆಟ್ಟಿಂಗ್‌ಗಳು',
    kpi_risk: 'ಅಪಾಯದ ಸ್ಕೋರ್',
    kpi_dist: 'ದೂರ',
    kpi_radius: 'ಜಿಯೋಫೆನ್ಸ್ ತ್ರಿಜ್ಯ',
    kpi_triggers: 'ಸೆನ್ಸರ್‌ಗಳು',
    panel_geofence: 'ಲೈವ್ ಜಿಯೋಫೆನ್ಸ್ ನಕ್ಷೆ',
    panel_telemetry: 'GPS ಟೆಲಿಮೆಟ್ರಿ',
    panel_risk: 'ರಿಸ್ಕ್ ಎಂಜಿನ್',
    panel_triggers: 'ಸಿಮ್ಯುಲೇಶನ್ ಟ್ರಿಗ್ಗರ್‌ಗಳು',
    transit_title: 'ಸಾಗಣೆ ಮತ್ತು ಮಾರ್ಗ ರಕ್ಷಣೆ',
    pairing_title: 'RFID ಹಾರ್ಡ್‌ವೇರ್ ಜೋಡಣೆ',
    alerts_title: 'ಭದ್ರತಾ ಲಾಗ್ ಡೇಟಾಬేಸ್',
    settings_title: 'ಸಿಸ್ಟಮ್ ಸೆಟ್ಟಿಂಗ್‌ಗಳು'
  },
  ml: {
    nav_dashboard: 'പ്രധാന ഡാഷ്‌ബോർഡ്',
    nav_transit: 'ട്രാൻസിറ്റ് & റൂട്ട് ഗാർഡ്',
    nav_pairing: 'RFID പെയറിംഗ്',
    nav_alerts: 'സുരക്ഷാ അലേർട്ടുകൾ',
    nav_settings: 'സിസ്റ്റം ക്രമീകരണങ്ങൾ',
    kpi_risk: 'റിസ്ക് സ്കോർ',
    kpi_dist: 'ദൂരം',
    kpi_radius: 'ജിയോഫെൻസ് പരിധി',
    kpi_triggers: 'സെൻസറുകൾ',
    panel_geofence: 'ലൈവ് ജിയോഫെൻസ് മാപ്പ്',
    panel_telemetry: 'GPS ടെലിമെട്രി',
    panel_risk: 'റിസ്ക് എഞ്ചിൻ',
    panel_triggers: 'സിമുലേഷൻ ട്രിഗറുകൾ',
    transit_title: 'അസറ്റ് ട്രാൻസിറ്റ് & റൂട്ട് ഗാർഡ്',
    pairing_title: 'RFID ഹാർഡ്‌വെയർ പെയറിംഗ്',
    alerts_title: 'സുരക്ഷാ ഡാറ്റാബേസ്',
    settings_title: 'സിസ്റ്റം ക്രമീകരണങ്ങൾ'
  },
  de: {
    nav_dashboard: 'Haupt-Dashboard',
    nav_transit: 'Transit- & Routenschutz',
    nav_pairing: 'Asset-Kopplung',
    nav_alerts: 'Sicherheitsprotokoll',
    nav_settings: 'Systemeinstellungen',
    kpi_risk: 'Risiko-Score',
    kpi_dist: 'Entfernung',
    kpi_radius: 'Geofence-Radius',
    kpi_triggers: 'Sensoren',
    panel_geofence: 'Live-Geofence-Karte',
    panel_telemetry: 'GPS- & Geofence-Telemetrie',
    panel_risk: 'Risiko-Engine',
    panel_triggers: 'Simulations-Trigger',
    transit_title: 'Asset-Transit & Korridorschutz',
    pairing_title: 'Asset- & RFID-Kopplung',
    alerts_title: 'Sicherheitsdatenbank',
    settings_title: 'Systemeinstellungen'
  },
  fr: {
    nav_dashboard: 'Tableau de bord',
    nav_transit: 'Garde de Transit & Route',
    nav_pairing: 'Appairage RFID',
    nav_alerts: 'Journal de Sécurité',
    nav_settings: 'Paramètres Système',
    kpi_risk: 'Score de Risque',
    kpi_dist: 'Déplacement',
    kpi_radius: 'Rayon Geofence',
    kpi_triggers: 'Capteurs',
    panel_geofence: 'Carte Geofence en Direct',
    panel_telemetry: 'Télémétrie GPS & Geofence',
    panel_risk: 'Moteur de Risque',
    panel_triggers: 'Déclencheurs de Simulation',
    transit_title: 'Contrôle de Transit & Corridor',
    pairing_title: 'Appairage Matériel RFID',
    alerts_title: 'Base de Données Sécurité',
    settings_title: 'Paramètres Système'
  },
  es: {
    nav_dashboard: 'Panel Principal',
    nav_transit: 'Guardia de Ruta y Tránsito',
    nav_pairing: 'Emparejamiento RFID',
    nav_alerts: 'Base de Alertas',
    nav_settings: 'Configuración',
    kpi_risk: 'Nivel de Riesgo',
    kpi_dist: 'Desplazamiento',
    kpi_radius: 'Radio Geofence',
    kpi_triggers: 'Sensores',
    panel_geofence: 'Mapa Geofence en Vivo',
    panel_telemetry: 'Telemetría GPS y Geofence',
    panel_risk: 'Motor de Riesgo',
    panel_triggers: 'Disparadores de Simulación',
    transit_title: 'Guardia de Tránsito y Corredor',
    pairing_title: 'Emparejamiento RFID',
    alerts_title: 'Base de Datos de Seguridad',
    settings_title: 'Configuración del Sistema'
  },
  ja: {
    nav_dashboard: 'メインダッシュボード',
    nav_transit: '輸送・ルート監視',
    nav_pairing: 'RFIDペアリング',
    nav_alerts: 'セキュリティ履歴',
    nav_settings: 'システム設定',
    kpi_risk: 'リスクスコア',
    kpi_dist: '移動距離',
    kpi_radius: 'ジオフェンス半径',
    kpi_triggers: 'センサー状態',
    panel_geofence: 'ライブ・ジオフェンスマップ',
    panel_telemetry: 'GPS・ジオフェンステレメトリ',
    panel_risk: 'コンテキストリスクエンジン',
    panel_triggers: 'シミュレーション操作',
    transit_title: '資産輸送・ルート監視ガード',
    pairing_title: 'RFIDハードウェア登録',
    alerts_title: 'セキュリティイベントDB',
    settings_title: 'システム設定'
  }
};

/* ==========================================================================
   Deterministic Passcode Hash (Demo Frontend Auth Only)
   ========================================================================== */
function hashSecret(input) {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/* ==========================================================================
   User & RFID Storage Seeders
   ========================================================================== */
function getStoredUsers() {
  let users = [];
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.USERS);
    if (raw) users = JSON.parse(raw);
  } catch (_) {}

  let changed = false;
  if (!users.some((u) => u.username.toLowerCase() === 'avant')) {
    users.unshift({
      username: 'avant',
      fullName: 'Avant Owner',
      phone: '+91 98765 43210',
      passcodeHash: hashSecret('avant'),
      role: 'owner',
      createdAt: new Date().toISOString()
    });
    changed = true;
  }
  if (!users.some((u) => u.username.toLowerCase() === 'admin')) {
    users.push({
      username: 'admin',
      fullName: 'Master Asset Owner',
      phone: '+91 98765 00001',
      passcodeHash: hashSecret('aapd2026'),
      role: 'owner',
      createdAt: new Date().toISOString()
    });
    changed = true;
  }

  if (changed) saveStoredUsers(users);
  return users;
}

function saveStoredUsers(users) {
  localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(users));
}

function getStoredTags() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.TAGS);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  const seed = [
    {
      tagId: 'TAG-RFID-01',
      ownerName: 'Master Owner Keychain',
      role: 'Owner Master Key',
      asset: 'Smart Vault Backpack #1',
      active: true
    },
    {
      tagId: 'TAG-RFID-02',
      ownerName: 'Rohan Verma (Friend)',
      role: 'Friend Access',
      asset: 'Smart Vault Backpack #1',
      active: true
    }
  ];
  localStorage.setItem(STORAGE_KEYS.TAGS, JSON.stringify(seed));
  return seed;
}

function saveStoredTags(tags) {
  localStorage.setItem(STORAGE_KEYS.TAGS, JSON.stringify(tags));
}

/* ==========================================================================
   IndexedDB Security Log Engine (With Cooldown / Deduplication)
   ========================================================================== */
function initLocalIndexedDB() {
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = (e) => {
    const db = e.target.result;
    if (!db.objectStoreNames.contains(STORE_LOGS)) {
      const store = db.createObjectStore(STORE_LOGS, { keyPath: 'id', autoIncrement: true });
      store.createIndex('timestamp', 'timestamp', { unique: false });
    }
  };
  request.onsuccess = (e) => {
    dbInstance = e.target.result;
    loadDBLogsUI();
  };
}

function saveLogToDB(type, message, extraData = {}) {
  const now = new Date();
  const formattedTimestamp =
    now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) +
    ', ' +
    now.toLocaleTimeString();

  const activeCoords = operatingMode === 'live' ? assetLocation : simLocation;
  const fallbackLat = activeCoords.latitude;
  const fallbackLng = activeCoords.longitude;

  const hasExtraCoords = typeof extraData.lat === 'number' && typeof extraData.lng === 'number';
  const resolvedLat = hasExtraCoords ? extraData.lat : (extraData.lat === null ? null : fallbackLat);
  const resolvedLng = hasExtraCoords ? extraData.lng : (extraData.lng === null ? null : fallbackLng);

  const simDist = (operatingMode === 'simulation' && safeOrigin.registered && typeof simLocation.latitude === 'number')
    ? `${calculateDistanceMeters(safeOrigin.latitude, safeOrigin.longitude, simLocation.latitude, simLocation.longitude).toFixed(1)} m`
    : 'Unavailable';

  const entry = {
    type, // 'breach' | 'warning' | 'hardware' | 'info'
    eventCode: extraData.eventCode || type.toUpperCase(),
    message,
    actor: currentUser ? currentUser.username : 'system',
    timestamp: formattedTimestamp,
    riskScore: extraData.riskScore ?? (document.getElementById('riskScore')?.innerText || '—'),
    lat: typeof resolvedLat === 'number' ? resolvedLat.toFixed(6) : 'Unavailable',
    lng: typeof resolvedLng === 'number' ? resolvedLng.toFixed(6) : 'Unavailable',
    distance: extraData.distance ?? simDist,
    activity: extraData.activity || mlHistoryState.currentActivity || '—',
    source: extraData.source || (operatingMode === 'live' ? 'LIVE_ESP32' : 'SIMULATION'),
    locationName: extraData.locationName || '—'
  };

  if (dbInstance) {
    const tx = dbInstance.transaction(STORE_LOGS, 'readwrite');
    tx.objectStore(STORE_LOGS).add(entry);
    tx.oncomplete = () => loadDBLogsUI();
  }
}

/**
 * Deduplicated security event logger with configurable per-event-code cooldown.
 */
function logSecurityEvent(eventCode, type, message, extraData = {}, cooldownMs = RISK_CONFIG.eventCooldownMs) {
  const nowMs = Date.now();
  const prevMs = lastEventLoggedAt.get(eventCode) || 0;
  if (nowMs - prevMs < cooldownMs) return false;
  lastEventLoggedAt.set(eventCode, nowMs);
  saveLogToDB(type, message, { ...extraData, eventCode });
  return true;
}

function loadDBLogsUI() {
  const container = document.getElementById('dbLogContainer');
  if (!container || !dbInstance) return;

  const filter = document.getElementById('logFilterSelect')?.value || 'all';
  const tx = dbInstance.transaction(STORE_LOGS, 'readonly');
  const request = tx.objectStore(STORE_LOGS).getAll();

  request.onsuccess = () => {
    let logs = request.result || [];
    if (filter !== 'all') {
      logs = logs.filter((item) => item.type === filter);
    }

    container.innerHTML = '';
    if (logs.length === 0) {
      container.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:24px; color:var(--text-secondary);">No matching security events recorded.</td></tr>`;
      return;
    }

    logs.reverse().forEach((item) => {
      const badgeClass = ['breach', 'warning', 'hardware', 'info'].includes(item.type) ? item.type : 'info';
      const coordsDisplay = item.lat === 'Unavailable' || item.lng === 'Unavailable'
        ? 'Unavailable'
        : `${escapeHtml(item.lat)}, ${escapeHtml(item.lng)}`;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><span class="tbl-badge ${badgeClass}">${escapeHtml(item.type)}</span></td>
        <td>
          <strong>${escapeHtml(item.message)}</strong>
          <div style="font-size:11px; color:var(--text-muted);">${escapeHtml(item.eventCode || '')}${item.locationName && item.locationName !== '—' ? ' • ' + escapeHtml(item.locationName) : ''}</div>
        </td>
        <td>${escapeHtml(item.activity || '—')}</td>
        <td class="mono">${escapeHtml(item.source || 'SYSTEM')}</td>
        <td class="mono">${escapeHtml(item.riskScore)}</td>
        <td class="mono">${escapeHtml(item.distance)}</td>
        <td class="mono">${coordsDisplay}</td>
        <td class="mono" style="color:var(--text-secondary);">${escapeHtml(item.timestamp)}</td>
      `;
      container.appendChild(tr);
    });
  };
}

function clearDBLogs() {
  if (!confirm('Clear all security alert logs from local IndexedDB?')) return;
  if (dbInstance) {
    const tx = dbInstance.transaction(STORE_LOGS, 'readwrite');
    tx.objectStore(STORE_LOGS).clear();
    tx.oncomplete = () => {
      lastEventLoggedAt.clear();
      loadDBLogsUI();
      showToast('Security log database cleared');
    };
  }
}

function exportDBLogsJSON() {
  if (!dbInstance) return;
  const tx = dbInstance.transaction(STORE_LOGS, 'readonly');
  tx.objectStore(STORE_LOGS).getAll().onsuccess = (e) => {
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(e.target.result, null, 2));
    const anchor = document.createElement('a');
    anchor.setAttribute('href', dataStr);
    anchor.setAttribute('download', `AAPD_Security_Logs_${Date.now()}.json`);
    anchor.click();
    showToast('Security logs exported as JSON');
  };
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

/* ==========================================================================
   Authentication & Demo Verification Flows
   ========================================================================== */
function clearAuthAlerts() {
  const err = document.getElementById('authError');
  const info = document.getElementById('authInfoBox');
  err.style.display = 'none';
  err.innerText = '';
  info.style.display = 'none';
  info.innerText = '';
}

function showAuthError(msg) {
  const err = document.getElementById('authError');
  err.innerText = msg;
  err.style.display = 'block';
}

function switchAuthMode(mode) {
  clearAuthAlerts();
  document.getElementById('btnTabPasscode').classList.toggle('active', mode === 'passcode');
  document.getElementById('btnTabRegister').classList.toggle('active', mode === 'register');
  document.getElementById('btnTabOTP').classList.toggle('active', mode === 'otp');

  document.getElementById('loginFormPasscode').style.display = mode === 'passcode' ? 'block' : 'none';
  document.getElementById('registerFormOwner').style.display = mode === 'register' ? 'block' : 'none';
  document.getElementById('loginFormOTP').style.display = mode === 'otp' ? 'block' : 'none';
}

function populateFriendRfidOptions() {
  const select = document.getElementById('friendRfidSelect');
  if (!select) return;
  const tags = getStoredTags().filter((t) => t.active);
  select.innerHTML = '';
  if (tags.length === 0) {
    const opt = document.createElement('option');
    opt.value = 'TAG-RFID-02';
    opt.textContent = 'TAG-RFID-02 (Default)';
    select.appendChild(opt);
    return;
  }
  tags.forEach((t) => {
    const opt = document.createElement('option');
    opt.value = t.tagId;
    opt.textContent = `${t.tagId} (${t.ownerName})`;
    select.appendChild(opt);
  });
}

function requestFriendOTP() {
  clearAuthAlerts();
  const name = document.getElementById('friendNameInput').value.trim();
  const phone = document.getElementById('friendPhoneInput').value.trim();

  if (name.length < 2) {
    return showAuthError('Enter the courier full name (minimum 2 characters).');
  }
  if (phone.replace(/\D/g, '').length < 10) {
    return showAuthError('Enter a valid 10-digit mobile phone number.');
  }

  pendingFriendOTP = String(Math.floor(1000 + Math.random() * 9000));

  document.getElementById('friendNameInput').readOnly = true;
  document.getElementById('friendPhoneInput').readOnly = true;
  document.getElementById('otpStepPill1').classList.remove('active');
  document.getElementById('otpStepPill2').classList.add('active');
  document.getElementById('generatedOtpPreview').innerText = pendingFriendOTP;
  document.getElementById('otpDispatchNotice').style.display = 'flex';
  document.getElementById('otpCodeGroup').style.display = 'block';
  document.getElementById('btnSendOTPRequest').style.display = 'none';
  document.getElementById('otpSubmitGroup').style.display = 'flex';
  document.getElementById('otpCodeInput').value = '';
  document.getElementById('otpCodeInput').focus();

  showToast(`Simulated OTP (${pendingFriendOTP}) generated for ${name}`);
}

function resetOTPFlow() {
  pendingFriendOTP = null;
  document.getElementById('friendNameInput').readOnly = false;
  document.getElementById('friendPhoneInput').readOnly = false;
  document.getElementById('otpStepPill1').classList.add('active');
  document.getElementById('otpStepPill2').classList.remove('active');
  document.getElementById('otpDispatchNotice').style.display = 'none';
  document.getElementById('otpCodeGroup').style.display = 'none';
  document.getElementById('btnSendOTPRequest').style.display = 'block';
  document.getElementById('otpSubmitGroup').style.display = 'none';
  clearAuthAlerts();
}

function bindAuthForms() {
  document.getElementById('loginFormPasscode').addEventListener('submit', (e) => {
    e.preventDefault();
    clearAuthAlerts();
    const userId = document.getElementById('usernameInput').value.trim();
    const pass = document.getElementById('passwordInput').value;

    if (!userId || !pass) {
      return showAuthError('Username and passcode are required.');
    }

    const users = getStoredUsers();
    const found = users.find((u) => u.username.toLowerCase() === userId.toLowerCase());
    if (!found || found.passcodeHash !== hashSecret(pass)) {
      return showAuthError('Invalid username or passcode.');
    }

    startAuthenticatedSession({
      username: found.username,
      displayName: found.fullName,
      roleLabel: 'Master Asset Owner (Demo)',
      isOwner: true,
      phone: found.phone
    });
    saveLogToDB('info', `Owner signed in: '${found.username}'`, { eventCode: 'AUTH_LOGIN', source: 'SYSTEM' });
  });

  document.getElementById('registerFormOwner').addEventListener('submit', (e) => {
    e.preventDefault();
    clearAuthAlerts();
    const fullName = document.getElementById('regFullName').value.trim();
    const username = document.getElementById('regUsername').value.trim();
    const phone = document.getElementById('regPhone').value.trim();
    const pass = document.getElementById('regPasscode').value;
    const confirm = document.getElementById('regPasscodeConfirm').value;

    if (fullName.length < 2) return showAuthError('Full name is required.');
    if (username.length < 3 || /\s/.test(username)) return showAuthError('Username must be at least 3 characters with no spaces.');
    if (phone.replace(/\D/g, '').length < 10) return showAuthError('Enter a valid 10-digit mobile number.');
    if (pass.length < 4) return showAuthError('Passcode must be at least 4 characters.');
    if (pass !== confirm) return showAuthError('Passcodes do not match.');

    const users = getStoredUsers();
    if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      return showAuthError(`Username '${username}' is already registered.`);
    }

    const newUser = {
      username,
      fullName,
      phone,
      passcodeHash: hashSecret(pass),
      role: 'owner',
      createdAt: new Date().toISOString()
    };
    users.push(newUser);
    saveStoredUsers(users);

    startAuthenticatedSession({
      username: newUser.username,
      displayName: newUser.fullName,
      roleLabel: 'Master Asset Owner (Demo)',
      isOwner: true,
      phone: newUser.phone
    });
    saveLogToDB('info', `New owner account registered: '${newUser.username}'`, { eventCode: 'AUTH_REGISTER', source: 'SYSTEM' });
    showToast(`Account created for ${fullName}`);
  });

  document.getElementById('loginFormOTP').addEventListener('submit', (e) => {
    e.preventDefault();
    clearAuthAlerts();
    const name = document.getElementById('friendNameInput').value.trim();
    const phone = document.getElementById('friendPhoneInput').value.trim();
    const rfid = document.getElementById('friendRfidSelect').value;
    const enteredOtp = document.getElementById('otpCodeInput').value.trim();

    if (!pendingFriendOTP) {
      return showAuthError('Request a simulated Owner OTP before verifying.');
    }
    if (enteredOtp !== pendingFriendOTP) {
      return showAuthError('Incorrect OTP. Enter the 4-digit authorization code.');
    }

    document.getElementById('courierNameVal').innerText = `${name} (Friend Courier)`;
    document.getElementById('courierPhoneVal').innerText = phone;
    document.getElementById('courierRfidVal').innerText = `${rfid} (OTP Cleared)`;
    document.getElementById('courierOtpStatus').innerText = 'Verified (Demo OTP)';
    document.getElementById('courierOtpStatus').className = 'status-safe';

    startAuthenticatedSession({
      username: name.toLowerCase().replace(/\s+/g, '_'),
      displayName: name,
      roleLabel: 'Friend / Guest Courier',
      isOwner: false,
      phone,
      rfidTag: rfid
    });
    saveLogToDB('info', `Courier authenticated via demo OTP: ${name} (${rfid})`, { eventCode: 'AUTH_OTP', source: 'SYSTEM' });
    resetOTPFlow();
  });
}

function startAuthenticatedSession(user) {
  currentUser = user;
  sessionStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(user));

  document.getElementById('userDisplayLabel').innerText = user.displayName;
  document.getElementById('activeRoleLabel').innerText = user.roleLabel;
  document.getElementById('sidebarUserIdMeta').innerText = `@${user.username}`;
  document.getElementById('userAvatarInitial').innerText = user.displayName.charAt(0).toUpperCase();
  document.getElementById('settingsUserSummary').innerText = `${user.displayName} (@${user.username})`;

  document.getElementById('pillPairing').style.display = user.isOwner ? 'flex' : 'none';
  document.getElementById('pillSettings').style.display = user.isOwner ? 'flex' : 'none';
  document.getElementById('authScreen').style.display = 'none';

  renderPairedTagsUI();
  showTab('dashboardTab', document.getElementById('pillDashboard'));
  initMap();
  startGpsElapsedTicker();
  setOperatingMode(operatingMode, true);
}

function logout() {
  if (isSimulatingTheft) toggleTheftSimulation();
  if (hwClient) hwClient.disconnect(true);
  if (gpsTickerTimer) {
    clearInterval(gpsTickerTimer);
    gpsTickerTimer = null;
  }
  currentUser = null;
  sessionStorage.removeItem(STORAGE_KEYS.SESSION);
  document.getElementById('passwordInput').value = '';
  clearAuthAlerts();
  document.getElementById('authScreen').style.display = 'flex';
  showToast('Signed out of console');
}

function updatePasscode(event) {
  event.preventDefault();
  if (!currentUser || !currentUser.isOwner) {
    return showToast('Only owner accounts can change passcodes.');
  }
  const currPass = document.getElementById('currPassInput').value;
  const newPass = document.getElementById('newPassInput').value;

  if (newPass.length < 4) {
    return showToast('New passcode must be at least 4 characters.');
  }

  const users = getStoredUsers();
  const idx = users.findIndex((u) => u.username === currentUser.username);
  if (idx === -1 || users[idx].passcodeHash !== hashSecret(currPass)) {
    return showToast('Current passcode does not match.');
  }

  users[idx].passcodeHash = hashSecret(newPass);
  saveStoredUsers(users);
  document.getElementById('currPassInput').value = '';
  document.getElementById('newPassInput').value = '';
  saveLogToDB('info', `Demo owner passcode updated for '${currentUser.username}'`, { eventCode: 'PASSCODE_UPDATE', source: 'SYSTEM' });
  showToast('Passcode updated successfully');
}

function updateUsername(event) {
  event.preventDefault();

  if (!currentUser || !currentUser.isOwner) {
    return showToast('Only owner accounts can change usernames.');
  }

  const currPass = document.getElementById('currUsernamePassInput').value;
  const newUsername = document.getElementById('newUsernameInput').value.trim();

  if (newUsername.length < 3 || /\s/.test(newUsername)) {
    return showToast('Username must be at least 3 characters with no spaces.');
  }

  const users = getStoredUsers();
  const idx = users.findIndex((u) => u.username === currentUser.username);

  if (idx === -1 || users[idx].passcodeHash !== hashSecret(currPass)) {
    return showToast('Current passcode does not match.');
  }

  if (users.some((u, i) => i !== idx && u.username.toLowerCase() === newUsername.toLowerCase())) {
    return showToast('That username is already in use. Choose another one.');
  }

  const oldUsername = users[idx].username;
  users[idx].username = newUsername;
  saveStoredUsers(users);

  currentUser.username = newUsername;
  sessionStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(currentUser));

  document.getElementById('currUsernamePassInput').value = '';
  document.getElementById('newUsernameInput').value = '';

  document.getElementById('sidebarUserIdMeta').innerText = `@${newUsername}`;
  document.getElementById('settingsUserSummary').innerText = `${currentUser.displayName} (@${newUsername})`;

  saveLogToDB('info', `Owner username changed from '${oldUsername}' to '${newUsername}'`, {
    eventCode: 'USERNAME_UPDATE',
    source: 'SYSTEM'
  });

  showToast('Username updated successfully. Use the new username next time you log in.');
}

/* ==========================================================================
   Browser Network vs ESP32 Link Indicators
   ========================================================================== */
function updateBrowserNetworkStatus() {
  const online = navigator.onLine;
  const dot = document.getElementById('browserNetDot');
  const lbl = document.getElementById('browserNetLabel');
  if (!dot || !lbl) return;
  dot.className = online ? 'live-dot' : 'live-dot error';
  lbl.textContent = online ? 'Browser: Online' : 'Browser: Offline';
}

/* ==========================================================================
   Operating Mode Management (Strict Separation: Simulation vs Live Hardware)
   ========================================================================== */
function setOperatingMode(mode, silent = false) {
  operatingMode = mode === 'live' ? 'live' : 'simulation';
  const isLive = operatingMode === 'live';

  if (isSimulatingTheft) toggleTheftSimulation();

  Object.keys(triggers).forEach((k) => { triggers[k] = false; });
  document.querySelectorAll('.trigger-btn').forEach((c) => c.classList.remove('active'));
  gpsState.consecutiveOutside = 0;
  breachModalShownForEpisode = false;
  dismissAlertModal();

  document.getElementById('btnModeSim').classList.toggle('active', !isLive);
  document.getElementById('btnModeLive').classList.toggle('active', isLive);

  const banner = document.getElementById('operatingModeBanner');
  banner.className = `mode-banner ${isLive ? 'live' : 'sim'}`;
  document.getElementById('operatingModeBadge').textContent = isLive ? 'LIVE HARDWARE' : 'SIMULATION';
  document.getElementById('operatingModeDesc').textContent = isLive
    ? 'Live Hardware Mode active — waiting for ESP32 telemetry. Simulation triggers and manual movement are locked.'
    : 'Synthetic demo mode active — sensor triggers, displacement slider, and theft escape are simulated locally.';
  document.getElementById('btnSwitchModeQuick').textContent = isLive ? 'Switch to Simulation' : 'Switch to Live Hardware';

  document.getElementById('simDisplacementWrap').classList.toggle('sim-locked', isLive);
  document.getElementById('simStepperWrap').classList.toggle('sim-locked', isLive);
  document.getElementById('simTriggerGrid').classList.toggle('sim-locked', isLive);
  document.getElementById('resetSimBtn').disabled = isLive;
  document.getElementById('autoMoveBtn').disabled = isLive;
  document.getElementById('simLockedNotice').style.display = isLive ? 'block' : 'none';

  if (assetMarker && assetMarker.dragging) {
    if (isLive) assetMarker.dragging.disable();
    else assetMarker.dragging.enable();
  }

  if (isLive) {
    latestLivePacket = null;
    clearLiveAssetLocation();
    accelHistory.length = 0;
    renderAccelChart();
    resetHardwarePanelsToWaiting();
    resetMLPanelToDisconnected();
    applyGpsFailureState('LOCATION UNAVAILABLE', 'Disconnected', 'Waiting for NEO-6M GPS fix from ESP32.');
    evaluateLiveContextRisk();
    if (!silent) showToast('Switched to Live Hardware Mode');
  } else {
    if (hwClient && hwClient.status !== 'disconnected') {
      hwClient.disconnect(true);
    }
    updateEsp32ConnectionUI({ status: 'disconnected', detail: 'Simulation Mode active (ESP32 idle)' });
    clearLiveAssetLocation();
    hideLastKnownMarker();
    hideMapUnavailableOverlay();

    if (safeOrigin.registered) {
      simLocation.latitude = safeOrigin.latitude;
      simLocation.longitude = safeOrigin.longitude;
      showLiveAssetMarker(simLocation.latitude, simLocation.longitude, 'Tracked Asset (Simulated)');
      if (map) map.setView([safeOrigin.latitude, safeOrigin.longitude], 16);
    } else {
      simLocation.latitude = null;
      simLocation.longitude = null;
      hideLiveAssetMarker();
    }

    resetHardwarePanelsForSimulation();
    resetMLPanelToDisconnected();
    accelHistory.length = 0;
    pushAccelSample(0.05, -0.02, 9.81, 0.0, 0.0, 0.0, new Date().toLocaleTimeString());
    evaluateSimulationState();
    if (!silent) showToast('Switched to Simulation Mode');
  }
}

function toggleOperatingMode() {
  setOperatingMode(operatingMode === 'simulation' ? 'live' : 'simulation');
}

/* ==========================================================================
   ESP32 Hardware Client Wiring & Component Status Panel
   ========================================================================== */
function setTileStatus(dotId, stateId, metaId, dotClass, stateText, metaText) {
  const dot = document.getElementById(dotId);
  const st = document.getElementById(stateId);
  const meta = document.getElementById(metaId);
  if (dot) dot.className = `hw-dot ${dotClass}`;
  if (st) st.textContent = stateText;
  if (meta) meta.textContent = metaText;
}

function resetHardwarePanelsToWaiting() {
  setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'muted', 'Disconnected', 'Awaiting endpoint');
  setTileStatus('dotMpu', 'hwStatusMpu', 'hwMetaMpu', 'muted', 'Unavailable', 'No IMU stream');
  setTileStatus('dotGps', 'hwStatusGps', 'hwMetaGps', 'muted', 'Unavailable', 'No NEO-6M data');
  setTileStatus('dotRfid', 'hwStatusRfid', 'hwMetaRfid', 'muted', 'Unavailable', 'No reader data');
  setTileStatus('dotReed', 'hwStatusReed', 'hwMetaReed', 'muted', 'Unavailable', 'No switch data');
  setTileStatus('dotBle', 'hwStatusBle', 'hwMetaBle', 'muted', 'Not Detected', 'RSSI: —');
  setTileStatus('dotBuzzer', 'hwStatusBuzzer', 'hwMetaBuzzer', 'muted', 'Inactive', 'LED: off');

  document.getElementById('mpuAxVal').textContent = '—';
  document.getElementById('mpuAyVal').textContent = '—';
  document.getElementById('mpuAzVal').textContent = '—';
  document.getElementById('mpuMagVal').textContent = '—';
  document.getElementById('mpuGxVal').textContent = '—';
  document.getElementById('mpuGyVal').textContent = '—';
  document.getElementById('mpuGzVal').textContent = '—';
  document.getElementById('mpuTimestampVal').textContent = 'Timestamp: —';
  document.getElementById('mpuSamplesCount').textContent = '0 pts';

  const badge = document.getElementById('hwOverallBadge');
  badge.textContent = 'Live Mode — Disconnected';
  badge.className = 'badge-pill pending';
}

function resetHardwarePanelsForSimulation() {
  setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'muted', 'Disconnected', 'Simulation active');
  setTileStatus('dotMpu', 'hwStatusMpu', 'hwMetaMpu', 'warn', 'Simulated', 'Trigger driven');
  setTileStatus('dotGps', 'hwStatusGps', 'hwMetaGps', 'warn', 'Simulated', 'Manual coords');
  setTileStatus('dotRfid', 'hwStatusRfid', 'hwMetaRfid', 'warn', 'Simulated', 'Key trigger');
  setTileStatus('dotReed', 'hwStatusReed', 'hwMetaReed', 'ok', triggers.zipper ? 'Open (Sim)' : 'Closed (Sim)', 'Simulated switch');
  setTileStatus('dotBle', 'hwStatusBle', 'hwMetaBle', triggers.phone ? 'warn' : 'ok', triggers.phone ? 'Far (Sim)' : 'Nearby (Sim)', 'Simulated BLE');
  setTileStatus('dotBuzzer', 'hwStatusBuzzer', 'hwMetaBuzzer', 'muted', 'Inactive', 'Simulation only');

  const badge = document.getElementById('hwOverallBadge');
  badge.textContent = 'Simulation Mode (Hardware Idle)';
  badge.className = 'badge-pill pending';
}

function resetMLPanelToDisconnected() {
  mlHistoryState.modelStatus = 'Model Not Connected';
  mlHistoryState.currentActivity = 'Waiting for Prediction';
  mlHistoryState.confidence = null;
  mlHistoryState.lastTimestamp = '—';

  document.getElementById('mlModelBadge').textContent = 'Model Not Connected';
  document.getElementById('mlModelBadge').className = 'badge-pill pending mono';
  document.getElementById('mlModelStatus').textContent = 'Model Not Connected';
  document.getElementById('mlCurrentActivity').textContent = 'Waiting for Prediction';
  document.getElementById('mlConfidence').textContent = '—';
  document.getElementById('mlLastActivity').textContent = mlHistoryState.lastActivity;
  document.getElementById('mlPrevActivity').textContent = mlHistoryState.previousActivity;
  document.getElementById('mlTimestamp').textContent = '—';
}

function onTransportSelectChange() {
  const transport = document.getElementById('espTransportSelect').value;
  const endpointInput = document.getElementById('espEndpointInput');
  const endpointLabel = document.getElementById('espEndpointLabel');
  const pollLabel = document.getElementById('espPollLabel');
  const pollInput = document.getElementById('espPollIntervalInput');

  if (transport === 'serial') {
    endpointInput.disabled = true;
    endpointLabel.textContent = 'USB Serial Port (Selected via Browser Prompt)';
    endpointInput.placeholder = 'Click "Connect ESP32" to pick COM3 / USB Serial port';
    pollLabel.textContent = 'Baud Rate';
    if (Number(pollInput.value) < 9600) pollInput.value = 115200;
  } else {
    endpointInput.disabled = false;
    endpointLabel.textContent = 'ESP32 Telemetry Endpoint (no hardcoded IP)';
    endpointInput.placeholder = 'e.g. http://<esp32-ip>/api/telemetry or ws://<esp32-ip>/ws';
    pollLabel.textContent = 'Poll (ms)';
    if (Number(pollInput.value) > 10000) pollInput.value = 1500;
  }
}

function initHardwareClient() {
  if (!window.AAPDHardware) return;

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.ESP_CONFIG) || '{}');
    if (saved.transport) document.getElementById('espTransportSelect').value = saved.transport;
    if (saved.endpoint) document.getElementById('espEndpointInput').value = saved.endpoint;
    if (saved.baudRate && saved.transport === 'serial') {
      document.getElementById('espPollIntervalInput').value = saved.baudRate;
    } else if (saved.pollIntervalMs) {
      document.getElementById('espPollIntervalInput').value = saved.pollIntervalMs;
    }
  } catch (_) {}

  onTransportSelectChange();

  hwClient = new window.AAPDHardware.AAPDHardwareClient({
    onStatusChange: (statusInfo) => {
      updateEsp32ConnectionUI(statusInfo);
    },
    onTelemetry: (packet) => {
      if (operatingMode !== 'live') return;
      handleIncomingHardwarePacket(packet);
    }
  });
}

function updateEsp32ConnectionUI(info) {
  const dot = document.getElementById('esp32LinkDot');
  const label = document.getElementById('esp32LinkLabel');
  const msg = document.getElementById('hwConnectionMessage');
  const overall = document.getElementById('hwOverallBadge');
  const btnConn = document.getElementById('btnConnectEsp');
  const btnDisc = document.getElementById('btnDisconnectEsp');

  const isLive = operatingMode === 'live';

  if (info.status === 'connected') {
    dot.className = 'live-dot';
    label.textContent = 'ESP32: Connected';
    msg.textContent = `Status: ${info.detail}`;
    btnConn.disabled = true;
    btnDisc.disabled = false;
    if (isLive) {
      overall.textContent = 'ESP32 Online';
      overall.className = 'badge-pill verified';
      setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'ok', 'Connected', info.transport.toUpperCase());
    }
  } else if (info.status === 'connecting') {
    dot.className = 'live-dot connecting';
    label.textContent = 'ESP32: Connecting...';
    msg.textContent = `Status: ${info.detail}`;
    btnConn.disabled = true;
    btnDisc.disabled = false;
    if (isLive) {
      overall.textContent = 'Connecting to ESP32...';
      overall.className = 'badge-pill pending';
      setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'warn', 'Connecting', 'Handshake');
    }
  } else if (info.status === 'error' || info.status === 'timeout') {
    dot.className = 'live-dot error';
    label.textContent = info.status === 'timeout' ? 'ESP32: Timeout' : 'ESP32: Unreachable';
    msg.textContent = `Status: ${info.detail}`;
    btnConn.disabled = false;
    btnDisc.disabled = info.status === 'error' && !hwClient?._pollTimer && !hwClient?._serialActive;
    if (isLive) {
      overall.textContent = info.status === 'timeout' ? 'ESP32 Timed Out' : 'ESP32 Disconnected';
      overall.className = 'badge-pill pending';
      setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'danger', 'Disconnected', info.status === 'timeout' ? 'Packet timeout' : 'Link error');
      logSecurityEvent(
        'HARDWARE_DISCONNECTED',
        'hardware',
        `ESP32 connection lost or unreachable (${info.detail})`,
        { lat: null, lng: null, distance: 'Unavailable', source: 'LIVE_ESP32' }
      );
    }
  } else {
    dot.className = 'live-dot disconnected';
    label.textContent = 'ESP32: Disconnected';
    msg.textContent = `Status: ${info.detail || 'Disconnected'}`;
    btnConn.disabled = false;
    btnDisc.disabled = true;
    if (isLive) {
      overall.textContent = 'Live Mode — Disconnected';
      overall.className = 'badge-pill pending';
      resetHardwarePanelsToWaiting();
    }
  }
}

function connectEsp32Hardware() {
  if (!hwClient) return;
  const transport = document.getElementById('espTransportSelect').value;
  const endpoint = document.getElementById('espEndpointInput').value.trim();
  const numVal = Number(document.getElementById('espPollIntervalInput').value);

  if (transport === 'serial') {
    const baudRate = numVal >= 9600 ? numVal : 115200;
    localStorage.setItem(STORAGE_KEYS.ESP_CONFIG, JSON.stringify({ transport, endpoint, baudRate }));
    if (operatingMode !== 'live') setOperatingMode('live', true);
    hwClient.setConfig({ transport, baudRate });
    hwClient.connect();
    return;
  }

  const pollIntervalMs = numVal || 1500;
  if (!endpoint) {
    showToast('Enter an ESP32 HTTP or WebSocket URL first.');
    document.getElementById('espEndpointInput').focus();
    return;
  }

  localStorage.setItem(STORAGE_KEYS.ESP_CONFIG, JSON.stringify({ transport, endpoint, pollIntervalMs }));
  if (operatingMode !== 'live') setOperatingMode('live', true);
  hwClient.setConfig({ transport, endpoint, pollIntervalMs });
  hwClient.connect();
}

function disconnectEsp32Hardware() {
  if (hwClient) hwClient.disconnect(false);
}

/* ==========================================================================
   Mock / Sample JSON Payload Testing Tools (Frontend Testing Only)
   ========================================================================== */
function populateMockScenarioDropdown() {
  const select = document.getElementById('mockScenarioSelect');
  if (!select || !window.AAPDMockTelemetry) return;
  select.innerHTML = '';
  window.AAPDMockTelemetry.SCENARIOS.forEach((sc) => {
    const opt = document.createElement('option');
    opt.value = sc.id;
    opt.textContent = sc.label;
    select.appendChild(opt);
  });
}

function toggleMockTesterDrawer() {
  const drawer = document.getElementById('mockTesterDrawer');
  const open = drawer.style.display === 'none';
  drawer.style.display = open ? 'block' : 'none';
}

function getMockScenarioCenter() {
  return safeOrigin.registered
    ? { lat: safeOrigin.latitude, lng: safeOrigin.longitude }
    : { lat: 11.0168, lng: 76.9558 };
}

function loadScenarioIntoTextarea() {
  if (!window.AAPDMockTelemetry) return;
  const id = document.getElementById('mockScenarioSelect').value;
  const payload = window.AAPDMockTelemetry.buildScenarioPayload(id, getMockScenarioCenter());
  document.getElementById('customJsonInput').value = JSON.stringify(payload, null, 2);
}

function injectSelectedMockScenario() {
  if (!window.AAPDMockTelemetry || !hwClient) return;
  const id = document.getElementById('mockScenarioSelect').value;
  const payload = window.AAPDMockTelemetry.buildScenarioPayload(id, getMockScenarioCenter());
  document.getElementById('customJsonInput').value = JSON.stringify(payload, null, 2);

  if (operatingMode !== 'live') setOperatingMode('live', true);
  const normalized = hwClient.ingestManualPayload(payload, 'MOCK_TEST');
  setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'warn', 'Test Packet', normalized.deviceId);
  document.getElementById('hwOverallBadge').textContent = 'Live Pipeline (Mock Test Packet)';
  document.getElementById('hwOverallBadge').className = 'badge-pill pending';
  document.getElementById('hwConnectionMessage').textContent = `Status: Processed sample JSON scenario "${id}" through live hardware pipeline.`;
  showToast(`Injected test payload: ${id}`);
}

function injectCustomJsonPayload() {
  if (!hwClient) return;
  const rawText = document.getElementById('customJsonInput').value.trim();
  if (!rawText) return showToast('Paste a JSON payload first.');

  try {
    const parsed = JSON.parse(rawText);
    if (operatingMode !== 'live') setOperatingMode('live', true);
    const normalized = hwClient.ingestManualPayload(parsed, 'MOCK_TEST');
    setTileStatus('dotEsp32', 'hwStatusEsp32', 'hwMetaEsp32', 'warn', 'Test Packet', normalized.deviceId);
    document.getElementById('hwOverallBadge').textContent = 'Live Pipeline (Custom JSON)';
    document.getElementById('hwConnectionMessage').textContent = `Status: Processed custom JSON packet (${normalized.deviceId}).`;
    showToast('Custom JSON payload processed');
  } catch (err) {
    showToast(`Invalid JSON: ${err.message}`);
  }
}

/* ==========================================================================
   Incoming Hardware Telemetry Processor
   ========================================================================== */
function handleIncomingHardwarePacket(packet) {
  latestLivePacket = packet;
  const tsDisplay = new Date(packet.timestamp).toLocaleTimeString();

  // 1. Update Hardware Component Status Tiles
  if (packet.mpu6050.status === 'active') {
    setTileStatus('dotMpu', 'hwStatusMpu', 'hwMetaMpu', 'ok', 'Active', `|a|=${packet.mpu6050.magnitude ?? '—'} m/s²`);
  } else if (packet.mpu6050.status === 'error') {
    setTileStatus('dotMpu', 'hwStatusMpu', 'hwMetaMpu', 'danger', 'Error', 'IMU read fault');
  } else {
    setTileStatus('dotMpu', 'hwStatusMpu', 'hwMetaMpu', 'muted', 'Unavailable', 'No IMU reading');
  }

  if (packet.gps.status === 'error' || packet.gps.malformed) {
    setTileStatus('dotGps', 'hwStatusGps', 'hwMetaGps', 'danger', 'GPS Error', 'Malformed data');
  } else if (packet.gps.fix) {
    setTileStatus('dotGps', 'hwStatusGps', 'hwMetaGps', 'ok', 'GPS Fix', `${packet.gps.satellites ?? '?'} sats • ±${packet.gps.accuracyMeters ?? '?'}m`);
  } else if (packet.gps.status === 'searching') {
    setTileStatus('dotGps', 'hwStatusGps', 'hwMetaGps', 'warn', 'Searching', `${packet.gps.satellites ?? 0} sats`);
  } else {
    setTileStatus('dotGps', 'hwStatusGps', 'hwMetaGps', 'danger', 'Unavailable', 'No GPS fix');
  }

  // Cross-check RFID UID against local registered tags if ESP32 didn't specify authorized boolean
  const registeredTags = getStoredTags();
  let rfidAuthorized = packet.rfid.authorized;
  if (packet.rfid.lastTagId && rfidAuthorized === null) {
    const match = registeredTags.find((t) => t.tagId.toUpperCase() === packet.rfid.lastTagId.toUpperCase());
    rfidAuthorized = match ? match.active : false;
  }
  packet.rfid.computedAuthorized = rfidAuthorized;

  if (packet.rfid.status === 'ready') {
    const authLabel = packet.rfid.lastTagId
      ? `${packet.rfid.lastTagId} (${rfidAuthorized === false ? 'Unauth' : 'Auth'})`
      : 'Reader idle';
    setTileStatus('dotRfid', 'hwStatusRfid', 'hwMetaRfid', rfidAuthorized === false ? 'danger' : 'ok', 'Ready', authLabel);
  } else if (packet.rfid.status === 'error') {
    setTileStatus('dotRfid', 'hwStatusRfid', 'hwMetaRfid', 'danger', 'Error', 'MFRC522 fault');
  } else {
    setTileStatus('dotRfid', 'hwStatusRfid', 'hwMetaRfid', 'muted', 'Unavailable', 'Offline');
  }

  if (packet.reedSwitch.state === 'open') {
    setTileStatus('dotReed', 'hwStatusReed', 'hwMetaReed', 'warn', 'Open', 'Compartment open');
  } else if (packet.reedSwitch.state === 'closed') {
    setTileStatus('dotReed', 'hwStatusReed', 'hwMetaReed', 'ok', 'Closed', 'Compartment sealed');
  } else {
    setTileStatus('dotReed', 'hwStatusReed', 'hwMetaReed', 'muted', 'Unknown', 'No reed reading');
  }

  if (packet.ble.ownerProximity === 'nearby') {
    setTileStatus('dotBle', 'hwStatusBle', 'hwMetaBle', 'ok', 'Nearby', `RSSI: ${packet.ble.rssi ?? '—'} dBm`);
  } else if (packet.ble.ownerProximity === 'far') {
    setTileStatus('dotBle', 'hwStatusBle', 'hwMetaBle', 'warn', 'Far', `RSSI: ${packet.ble.rssi ?? '—'} dBm`);
  } else {
    setTileStatus('dotBle', 'hwStatusBle', 'hwMetaBle', 'danger', 'Not Detected', 'Owner phone absent');
  }

  if (packet.buzzer.active === true) {
    setTileStatus('dotBuzzer', 'hwStatusBuzzer', 'hwMetaBuzzer', 'danger', 'Active', `LED: ${packet.rgbLed.state}`);
  } else if (packet.buzzer.active === false) {
    setTileStatus('dotBuzzer', 'hwStatusBuzzer', 'hwMetaBuzzer', 'ok', 'Inactive', `LED: ${packet.rgbLed.state}`);
  } else {
    setTileStatus('dotBuzzer', 'hwStatusBuzzer', 'hwMetaBuzzer', 'muted', 'Unknown', `LED: ${packet.rgbLed.state}`);
  }

  // 2. Update MPU6050 Telemetry & Acceleration Chart
  const m = packet.mpu6050;
  document.getElementById('mpuAxVal').textContent = m.ax !== null ? `${m.ax.toFixed(2)} m/s²` : '—';
  document.getElementById('mpuAyVal').textContent = m.ay !== null ? `${m.ay.toFixed(2)} m/s²` : '—';
  document.getElementById('mpuAzVal').textContent = m.az !== null ? `${m.az.toFixed(2)} m/s²` : '—';
  document.getElementById('mpuMagVal').textContent = m.magnitude !== null ? `${m.magnitude.toFixed(2)} m/s²` : '—';
  document.getElementById('mpuGxVal').textContent = m.gx !== null ? `${m.gx.toFixed(1)} °/s` : '—';
  document.getElementById('mpuGyVal').textContent = m.gy !== null ? `${m.gy.toFixed(1)} °/s` : '—';
  document.getElementById('mpuGzVal').textContent = m.gz !== null ? `${m.gz.toFixed(1)} °/s` : '—';
  document.getElementById('mpuTimestampVal').textContent = `Timestamp: ${tsDisplay}`;

  if (m.magnitude !== null) {
    pushAccelSample(m.ax, m.ay, m.az, m.gx, m.gy, m.gz, tsDisplay, m.magnitude);
  }

  // 3. Update AI-Based Activity Recognition Panel (NO fake confidence values!)
  updateMLActivityPanel(packet.ml);

  // 4. Validate GPS & Update Geofence with Hysteresis + Consecutive Confirmation
  const gpsResult = evaluateLiveGpsAndGeofence(packet.gps, tsDisplay);

  // 5. Evaluate Context-Aware Risk Engine
  const riskResult = evaluateLiveContextRisk(packet, gpsResult);

  // 6. Log Deduplicated Hardware & Security Alerts
  processLiveHardwareAlerts(packet, gpsResult, riskResult);
}

function updateMLActivityPanel(ml) {
  const badge = document.getElementById('mlModelBadge');
  const statusEl = document.getElementById('mlModelStatus');
  const currEl = document.getElementById('mlCurrentActivity');
  const confEl = document.getElementById('mlConfidence');
  const lastEl = document.getElementById('mlLastActivity');
  const prevEl = document.getElementById('mlPrevActivity');
  const tsEl = document.getElementById('mlTimestamp');

  if (!ml || ml.modelStatus !== 'active' || !ml.activity) {
    const statusText = ml && ml.modelStatus === 'error' ? 'Model Error' : 'Model Not Connected';
    badge.textContent = statusText;
    badge.className = 'badge-pill pending mono';
    statusEl.textContent = statusText;
    currEl.textContent = 'Waiting for Prediction';
    confEl.textContent = '—';
    tsEl.textContent = '—';
    return;
  }

  if (ml.activity !== mlHistoryState.currentActivity && mlHistoryState.currentActivity !== 'Waiting for Prediction') {
    mlHistoryState.previousActivity = mlHistoryState.lastActivity;
    mlHistoryState.lastActivity = mlHistoryState.currentActivity;
  } else if (mlHistoryState.lastActivity === '—') {
    mlHistoryState.lastActivity = ml.activity;
  }

  mlHistoryState.modelStatus = 'Model Active';
  mlHistoryState.currentActivity = ml.activity;
  mlHistoryState.confidence = ml.confidence;
  mlHistoryState.lastTimestamp = new Date(ml.timestamp).toLocaleTimeString();

  badge.textContent = 'Model Active';
  badge.className = 'badge-pill verified mono';
  statusEl.textContent = 'Model Active (ESP32 / Edge)';
  currEl.textContent = mlHistoryState.currentActivity;
  confEl.textContent = mlHistoryState.confidence !== null ? `${mlHistoryState.confidence.toFixed(1)}%` : '—';
  lastEl.textContent = mlHistoryState.lastActivity;
  prevEl.textContent = mlHistoryState.previousActivity;
  tsEl.textContent = mlHistoryState.lastTimestamp;
}

/* ==========================================================================
   Live MPU6050 Rolling Acceleration Chart (Lightweight HTML5 Canvas)
   ========================================================================== */
function pushAccelSample(ax, ay, az, gx, gy, gz, ts, explicitMag = null) {
  const mag = explicitMag !== null ? explicitMag : Number(Math.sqrt(ax * ax + ay * ay + az * az).toFixed(3));
  accelHistory.push({ mag, ax, ay, az, ts });
  if (accelHistory.length > MAX_ACCEL_SAMPLES) {
    accelHistory.shift();
  }
  document.getElementById('mpuSamplesCount').textContent = `${accelHistory.length} pts`;
  renderAccelChart();
}

function renderAccelChart() {
  const canvas = document.getElementById('accelChart');
  if (!canvas) return;

  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || 500;
  const cssHeight = 155;
  canvas.width = Math.floor(cssWidth * dpr);
  canvas.height = Math.floor(cssHeight * dpr);

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const gridColor = isDark ? 'rgba(250, 247, 246, 0.08)' : 'rgba(26, 17, 19, 0.08)';
  const labelColor = isDark ? '#B9A7AC' : '#635156';
  const magColor = isDark ? '#FB7185' : '#5C0B1E';
  const axColor = '#D97706';
  const ayColor = '#0F766E';
  const azColor = '#6366F1';

  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 20;
  const plotW = cssWidth - padL - padR;
  const plotH = cssHeight - padT - padB;

  const minY = -12;
  const maxY = 24;
  const mapY = (v) => {
    const clamped = Math.max(minY, Math.min(maxY, v));
    return padT + ((maxY - clamped) / (maxY - minY)) * plotH;
  };

  // Horizontal gridlines
  ctx.strokeStyle = gridColor;
  ctx.fillStyle = labelColor;
  ctx.font = '10px "IBM Plex Mono", monospace';
  ctx.lineWidth = 1;
  [-10, 0, 10, 20].forEach((tick) => {
    const y = mapY(tick);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(cssWidth - padR, y);
    ctx.stroke();
    ctx.fillText(String(tick), 4, y + 3);
  });

  if (accelHistory.length === 0) {
    ctx.fillStyle = labelColor;
    ctx.font = '12px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for MPU6050 acceleration stream...', cssWidth / 2, cssHeight / 2);
    ctx.textAlign = 'left';
    return;
  }

  const drawSeries = (key, color, width) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    accelHistory.forEach((pt, idx) => {
      const x = padL + (accelHistory.length === 1 ? plotW / 2 : (idx / (MAX_ACCEL_SAMPLES - 1)) * plotW);
      const y = mapY(pt[key]);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  drawSeries('ax', axColor, 1.3);
  drawSeries('ay', ayColor, 1.3);
  drawSeries('az', azColor, 1.3);
  drawSeries('mag', magColor, 2.2);

  // Latest timestamp label
  const last = accelHistory[accelHistory.length - 1];
  ctx.fillStyle = labelColor;
  ctx.font = '10px "IBM Plex Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`Latest: ${last.ts}`, cssWidth - padR, cssHeight - 4);
  ctx.textAlign = 'left';
}

/* ==========================================================================
   Geolocation, Leaflet Map & Strict Live GPS / Hysteresis Validation
   ========================================================================== */
function calculateDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getVicinityName(dist) {
  if (dist < 30) return 'Near Safe Origin Station';
  if (dist < 100) return 'Inner Campus Perimeter';
  if (dist < geofenceRadius) return 'Near Geofence Boundary';
  if (dist < 250) return 'Outer Campus Corridor';
  return 'Highway Transit Sector (Off-Site)';
}

function applyMapTileLayer() {
  if (!map) return;
  if (tileLayerRef) {
    map.removeLayer(tileLayerRef);
    tileLayerRef = null;
  }

  tileLayerRef = L.tileLayer('https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap France'
  });

  tileLayerRef.on('tileerror', () => {
    if (fallbackTilesActive || !map) return;
    fallbackTilesActive = true;
    map.removeLayer(tileLayerRef);
    tileLayerRef = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: 'Tiles &copy; Esri' }
    ).addTo(map);
  });

  tileLayerRef.addTo(map);
}

function showSafeOriginOnMap() {
  if (!map || !safeOrigin.registered) return;
  const latlng = [safeOrigin.latitude, safeOrigin.longitude];
  if (homeCircle) {
    homeCircle.setLatLng(latlng);
    if (!map.hasLayer(homeCircle)) homeCircle.addTo(map);
  }
  if (originMarker) {
    originMarker.setLatLng(latlng);
    if (!map.hasLayer(originMarker)) originMarker.addTo(map);
  }
  drawCorridorPolyline(transitState.corridorKey);
}

function showLiveAssetMarker(lat, lng, popupText = 'Tracked Asset') {
  if (!map) return;
  if (!assetMarker) {
    assetMarker = L.marker([lat, lng], { draggable: operatingMode === 'simulation' });
    assetMarker.on('drag', (e) => {
      if (operatingMode !== 'simulation') return;
      const pos = e.target.getLatLng();
      simLocation.latitude = pos.lat;
      simLocation.longitude = pos.lng;
      evaluateSimulationState();
    });
  } else {
    assetMarker.setLatLng([lat, lng]);
  }
  assetMarker.bindPopup(popupText);
  if (!map.hasLayer(assetMarker)) assetMarker.addTo(map);
  if (assetMarker.dragging) {
    if (operatingMode === 'simulation') assetMarker.dragging.enable();
    else assetMarker.dragging.disable();
  }
}

function hideLiveAssetMarker() {
  if (map && assetMarker && map.hasLayer(assetMarker)) {
    map.removeLayer(assetMarker);
  }
}

function showLastKnownMarker() {
  if (!map || lastKnownLocation.latitude === null || lastKnownLocation.longitude === null) return;
  const latlng = [lastKnownLocation.latitude, lastKnownLocation.longitude];
  const label = `LAST KNOWN LOCATION (${lastKnownLocation.timestamp || '—'})`;
  if (!lastKnownMarker) {
    lastKnownMarker = L.circleMarker(latlng, {
      radius: 8,
      color: '#D97706',
      fillColor: '#F59E0B',
      fillOpacity: 0.45,
      weight: 2,
      dashArray: '4, 3'
    });
  } else {
    lastKnownMarker.setLatLng(latlng);
  }
  lastKnownMarker.unbindTooltip();
  lastKnownMarker.bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -8] });
  if (!map.hasLayer(lastKnownMarker)) lastKnownMarker.addTo(map);
}

function hideLastKnownMarker() {
  if (map && lastKnownMarker && map.hasLayer(lastKnownMarker)) {
    map.removeLayer(lastKnownMarker);
  }
}

function showMapUnavailableOverlay(pillText, titleText, descText) {
  const overlay = document.getElementById('mapUnavailableOverlay');
  if (!overlay) return;
  document.getElementById('overlayGpsStatePill').textContent = pillText;
  document.getElementById('overlayTitle').textContent = titleText;
  document.getElementById('overlayDesc').textContent = descText;
  overlay.style.display = 'block';
}

function hideMapUnavailableOverlay() {
  const overlay = document.getElementById('mapUnavailableOverlay');
  if (overlay) overlay.style.display = 'none';
}

function initMap() {
  const hasOrigin = safeOrigin.registered;
  const initCenter = hasOrigin ? [safeOrigin.latitude, safeOrigin.longitude] : [20.5937, 78.9629];
  const initZoom = hasOrigin ? 16 : 4;

  if (map) {
    map.setView(initCenter, initZoom);
    if (hasOrigin) showSafeOriginOnMap();
    return;
  }

  map = L.map('map').setView(initCenter, initZoom);
  applyMapTileLayer();

  homeCircle = L.circle(initCenter, {
    radius: geofenceRadius,
    color: '#0F766E',
    fillColor: '#0F766E',
    fillOpacity: 0.12,
    weight: 2
  });

  originMarker = L.circleMarker(initCenter, {
    radius: 6,
    color: '#F59E0B',
    fillColor: '#5C0B1E',
    fillOpacity: 1,
    weight: 2
  }).bindPopup('Registered Safe Origin');

  if (hasOrigin) {
    showSafeOriginOnMap();
  }

  map.on('click', (e) => {
    if (!isPickingSafeOnMap) return;
    cancelMapPickSafeOrigin();
    stageSafeOrigin(e.latlng.lat, e.latlng.lng, 'Map Selection');
  });
}

function drawCorridorPolyline(corridorKey) {
  if (!map) return;
  if (routePolyline) {
    map.removeLayer(routePolyline);
    routePolyline = null;
  }
  if (!safeOrigin.registered) return;

  const offsets = {
    corridorA: [[0, 0], [0.0008, 0.0007], [0.0018, 0.0016], [0.0031, 0.0029]],
    corridorB: [[0, 0], [-0.0005, 0.0011], [0.0004, 0.0024], [0.0022, 0.0032]],
    corridorC: [[0, 0], [0.0011, -0.0004], [0.0022, 0.0006], [0.0029, 0.0018]]
  };

  const pts = (offsets[corridorKey] || offsets.corridorA).map(([dLat, dLng]) => [
    safeOrigin.latitude + dLat,
    safeOrigin.longitude + dLng
  ]);
  routePolyline = L.polyline(pts, {
    color: '#D97706',
    weight: 3,
    dashArray: '6, 6',
    opacity: 0.9
  }).addTo(map);
}

/* ==========================================================================
   Initial Safe Location Setup (3 Options + Confirmation, No Hardcoded Default)
   ========================================================================== */
function updateSafeOriginStatusUI() {
  const pill = document.getElementById('safeOriginStatusPill');
  const summary = document.getElementById('safeOriginSummaryText');
  const latInput = document.getElementById('safeOriginLatInput');
  const lngInput = document.getElementById('safeOriginLngInput');

  if (safeOrigin.registered) {
    pill.textContent = 'Registered';
    pill.className = 'badge-pill verified mono';
    summary.textContent = `${safeOrigin.latitude.toFixed(6)}, ${safeOrigin.longitude.toFixed(6)} (${safeOrigin.method || 'Saved'})`;
    latInput.value = safeOrigin.latitude.toFixed(6);
    lngInput.value = safeOrigin.longitude.toFixed(6);
  } else {
    pill.textContent = 'Not Registered';
    pill.className = 'badge-pill pending mono';
    summary.textContent = 'Action required: register safe location above';
    latInput.value = '';
    lngInput.value = '';
  }
}

function showSafeSetupMsg(msg, isError = false) {
  const el = document.getElementById('safeSetupStatusMsg');
  if (!el) return;
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
  el.style.color = isError ? 'var(--danger)' : 'var(--text-secondary)';
}

function loadSavedSafeOrigin() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SAFE_ORIGIN);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.registered && Number.isFinite(parsed.latitude) && Number.isFinite(parsed.longitude)) {
        safeOrigin.latitude = parsed.latitude;
        safeOrigin.longitude = parsed.longitude;
        safeOrigin.registered = true;
        safeOrigin.method = parsed.method || 'Saved';
        safeOrigin.updatedAt = parsed.updatedAt || null;
      }
    }
  } catch (_) {}
  updateSafeOriginStatusUI();
}

function requestBrowserLocationForSafeOrigin() {
  if (!navigator.geolocation) {
    return showSafeSetupMsg('Browser geolocation is not supported. Please select on the map or enter coordinates manually.', true);
  }
  showSafeSetupMsg('Requesting browser location permission...');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      showSafeSetupMsg('');
      stageSafeOrigin(pos.coords.latitude, pos.coords.longitude, 'Browser Current Location');
    },
    (err) => {
      if (err.code === 1) {
        showSafeSetupMsg('Location permission denied by user. Choose "Select Location on Map" or "Enter Coordinates Manually".', true);
      } else if (err.code === 3) {
        showSafeSetupMsg('Browser geolocation request timed out. Please select on the map or enter coordinates manually.', true);
      } else {
        showSafeSetupMsg('Unable to obtain current browser location. Please select on the map or enter coordinates manually.', true);
      }
    },
    { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
  );
}

function enableMapPickSafeOrigin() {
  if (!map) return;
  isPickingSafeOnMap = true;
  document.getElementById('mapPickBanner').style.display = 'flex';
  document.getElementById('map').style.cursor = 'crosshair';
  showSafeSetupMsg('Click anywhere on the map to select the Safe Origin.');
}

function cancelMapPickSafeOrigin() {
  isPickingSafeOnMap = false;
  document.getElementById('mapPickBanner').style.display = 'none';
  document.getElementById('map').style.cursor = '';
}

function focusManualSafeInputs() {
  showSafeSetupMsg('Enter latitude (-90 to 90) and longitude (-180 to 180), then click "Stage Coordinates".');
  document.getElementById('safeOriginLatInput').focus();
}

function useLiveGpsForSafeOrigin() {
  if (operatingMode !== 'live' || !gpsState.fix || assetLocation.latitude === null || assetLocation.longitude === null) {
    return showSafeSetupMsg('No valid live NEO-6M GPS fix yet. Connect ESP32 / USB Serial in Live Hardware Mode first.', true);
  }
  stageSafeOrigin(assetLocation.latitude, assetLocation.longitude, 'Live NEO-6M GPS Fix');
}

function stageManualSafeOrigin() {
  const rawLat = document.getElementById('safeOriginLatInput').value.trim();
  const rawLng = document.getElementById('safeOriginLngInput').value.trim();
  if (!rawLat || !rawLng) {
    return showSafeSetupMsg('Enter both latitude and longitude before staging.', true);
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  stageSafeOrigin(lat, lng, 'Manual Entry');
}

function stageSafeOrigin(lat, lng, methodLabel) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    return showSafeSetupMsg('Invalid coordinates. Latitude must be [-90, 90] and Longitude [-180, 180] (non-zero).', true);
  }
  stagedSafeOrigin = { latitude: lat, longitude: lng, method: methodLabel };
  document.getElementById('safeOriginLatInput').value = lat.toFixed(6);
  document.getElementById('safeOriginLngInput').value = lng.toFixed(6);
  document.getElementById('stagedSafeCoordsText').textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)} (${methodLabel})`;
  document.getElementById('safeOriginConfirmBox').style.display = 'flex';
  showSafeSetupMsg('');

  if (map) {
    if (!stagedOriginMarker) {
      stagedOriginMarker = L.circleMarker([lat, lng], {
        radius: 8,
        color: '#F59E0B',
        fillColor: '#FBBF24',
        fillOpacity: 0.6,
        weight: 2,
        dashArray: '4, 3'
      }).addTo(map);
    } else {
      stagedOriginMarker.setLatLng([lat, lng]);
      if (!map.hasLayer(stagedOriginMarker)) stagedOriginMarker.addTo(map);
    }
    map.setView([lat, lng], Math.max(map.getZoom(), 15));
  }
}

function clearStagedMarker() {
  if (map && stagedOriginMarker && map.hasLayer(stagedOriginMarker)) {
    map.removeLayer(stagedOriginMarker);
  }
}

function cancelStagedSafeOrigin() {
  stagedSafeOrigin = null;
  document.getElementById('safeOriginConfirmBox').style.display = 'none';
  clearStagedMarker();
  updateSafeOriginStatusUI();
}

function confirmSaveSafeOrigin() {
  if (!stagedSafeOrigin) return;
  safeOrigin.latitude = stagedSafeOrigin.latitude;
  safeOrigin.longitude = stagedSafeOrigin.longitude;
  safeOrigin.registered = true;
  safeOrigin.method = stagedSafeOrigin.method;
  safeOrigin.updatedAt = new Date().toISOString();

  localStorage.setItem(STORAGE_KEYS.SAFE_ORIGIN, JSON.stringify(safeOrigin));
  stagedSafeOrigin = null;
  document.getElementById('safeOriginConfirmBox').style.display = 'none';
  clearStagedMarker();
  updateSafeOriginStatusUI();
  showSafeOriginOnMap();

  if (map) map.setView([safeOrigin.latitude, safeOrigin.longitude], 16);

  if (operatingMode === 'simulation') {
    simLocation.latitude = safeOrigin.latitude;
    simLocation.longitude = safeOrigin.longitude;
    showLiveAssetMarker(simLocation.latitude, simLocation.longitude, 'Tracked Asset (Simulated)');
    evaluateSimulationState();
  } else if (latestLivePacket) {
    handleIncomingHardwarePacket(latestLivePacket);
  }

  saveLogToDB('info', `Safe origin registered (${safeOrigin.method}): ${safeOrigin.latitude.toFixed(6)}, ${safeOrigin.longitude.toFixed(6)}`, {
    eventCode: 'SAFE_ORIGIN_REGISTERED',
    lat: safeOrigin.latitude,
    lng: safeOrigin.longitude,
    source: 'SYSTEM'
  });
  showToast('Safe origin confirmed and saved');
}

function centerMapOnSafeOrigin() {
  if (!safeOrigin.registered) {
    return showToast('No Safe Origin registered yet. Register one using the 3 options below the map.');
  }
  if (map) map.setView([safeOrigin.latitude, safeOrigin.longitude], 16);
}

function retryGpsAcquisition() {
  if (operatingMode !== 'live') {
    return showToast('Switch to Live Hardware Mode to retry NEO-6M GPS acquisition.');
  }
  if (hwClient && hwClient.retryPollNow()) {
    applyGpsFailureState('GPS SEARCHING', 'Retrying GPS...', 'Retrying NEO-6M GPS acquisition from ESP32...');
    showToast('Requested fresh GPS reading from ESP32');
  } else {
    showToast('Connect an ESP32 endpoint (or inject a sample GPS packet) first.');
  }
}

function updateMaxGpsAccuracy(val) {
  RISK_CONFIG.maxAcceptableGpsAccuracyM = Number(val);
  document.getElementById('maxGpsAccValText').textContent = `${RISK_CONFIG.maxAcceptableGpsAccuracyM} m`;
  if (operatingMode === 'live' && latestLivePacket) {
    handleIncomingHardwarePacket(latestLivePacket);
  }
}

/* ==========================================================================
   6 Explicit GPS States, Stale Data Detection & Map Failure Handling
   ========================================================================== */
function clearLiveAssetLocation() {
  assetLocation.latitude = null;
  assetLocation.longitude = null;
  assetLocation.accuracy = null;
  assetLocation.satellites = null;
  assetLocation.timestamp = null;
  assetLocation.timestampMs = null;
  assetLocation.fixStatus = 'LOCATION UNAVAILABLE';
}

function formatElapsedMs(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s ago`;
}

function updateLastKnownDisplay() {
  const el = document.getElementById('lastKnownLocVal');
  if (!el) return;
  if (lastKnownLocation.latitude !== null && lastKnownLocation.longitude !== null) {
    el.textContent = `${lastKnownLocation.latitude.toFixed(6)} N, ${lastKnownLocation.longitude.toFixed(6)} E (${lastKnownLocation.timestamp || '—'})`;
  } else {
    el.textContent = 'None recorded';
  }
}

function applyGpsFailureState(fixStatus, connStatusText, reasonText, extra = {}) {
  // Never show old coordinates as live and never declare SAFE when GPS fails
  assetLocation.latitude = null;
  assetLocation.longitude = null;
  assetLocation.fixStatus = fixStatus;

  gpsState.fix = false;
  gpsState.status = fixStatus;
  gpsState.positionState = 'LOCATION UNKNOWN';
  gpsState.consecutiveOutside = 0;

  hideLiveAssetMarker();
  if (lastKnownLocation.latitude !== null) {
    showLastKnownMarker();
  }

  showMapUnavailableOverlay(fixStatus, 'CURRENT LOCATION UNAVAILABLE', reasonText);

  document.getElementById('gpsConnStatusVal').textContent = connStatusText;
  document.getElementById('gpsFixStatusVal').textContent = fixStatus;
  document.getElementById('gpsFixStatusVal').style.color = fixStatus === 'GPS ERROR' ? 'var(--danger)' : 'var(--amber)';
  document.getElementById('telemetryCoordsText').textContent = 'CURRENT LOCATION UNAVAILABLE';
  document.getElementById('coordsText').textContent = fixStatus;
  document.getElementById('distVal').textContent = 'Unavailable (No Live GPS)';
  document.getElementById('kpiDistVal').textContent = '—';
  document.getElementById('telemetryLocName').textContent = reasonText;
  document.getElementById('geofenceStatusText').textContent = 'LOCATION UNKNOWN';
  document.getElementById('geofenceStatusText').style.color = 'var(--danger)';

  if (extra.accuracyText !== undefined) {
    document.getElementById('gpsAccuracyVal').textContent = extra.accuracyText;
  } else {
    document.getElementById('gpsAccuracyVal').textContent = 'Unavailable';
  }

  document.getElementById('telemetryTimeText').textContent = lastKnownLocation.timestamp || '—';
  updateLastKnownDisplay();

  const gpsBadge = document.getElementById('gpsPosStateBadge');
  gpsBadge.textContent = 'LOCATION UNKNOWN';
  gpsBadge.className = 'badge-pill pending mono';
}

function startGpsElapsedTicker() {
  if (gpsTickerTimer) clearInterval(gpsTickerTimer);
  gpsTickerTimer = setInterval(() => {
    if (operatingMode !== 'live') return;
    const elapsedEl = document.getElementById('gpsElapsedVal');
    if (!elapsedEl) return;

    if (lastKnownLocation.timestampMs === null) {
      elapsedEl.textContent = '—';
      return;
    }

    const elapsedMs = Date.now() - lastKnownLocation.timestampMs;
    const isStale = elapsedMs > RISK_CONFIG.gpsStaleAfterMs;
    elapsedEl.textContent = isStale
      ? `${formatElapsedMs(elapsedMs)} (STALE)`
      : formatElapsedMs(elapsedMs);

    if (isStale && gpsState.status === 'GPS FIX ACQUIRED') {
      applyGpsFailureState(
        'GPS DATA STALE',
        hwClient && hwClient.status === 'connected' ? 'Connected (Stale GPS)' : 'Disconnected',
        `No valid GPS reading for ${Math.floor(elapsedMs / 1000)}s — location marked stale.`
      );
      evaluateLiveContextRisk();
      logSecurityEvent('GPS_DATA_STALE', 'hardware', 'GPS data became stale (exceeded freshness timeout)', {
        lat: null,
        lng: null,
        distance: 'Unavailable',
        source: 'LIVE_ESP32'
      });
    }
  }, 1000);
}

function evaluateLiveGpsAndGeofence(gps, tsDisplay) {
  const connText = hwClient && hwClient.status === 'connected' ? 'ESP32 Connected' : 'Test / Stream Input';
  const nowMs = Date.now();

  // 1. Check GPS ERROR (invalid / malformed data)
  if (gps.status === 'error' || gps.malformed) {
    applyGpsFailureState(
      'GPS ERROR',
      connText,
      'Invalid or malformed GPS coordinates received from ESP32.',
      { accuracyText: 'Invalid / Error' }
    );
    return { valid: false, distance: null, positionState: 'LOCATION UNKNOWN', fixStatus: 'GPS ERROR' };
  }

  // 2. Check missing fix (GPS SEARCHING vs GPS SIGNAL LOST vs LOCATION UNAVAILABLE)
  if (!gps.fix || gps.lat === null || gps.lng === null) {
    let fixStatus = 'LOCATION UNAVAILABLE';
    let reason = 'No valid NEO-6M GPS coordinates available.';
    if (gps.status === 'searching') {
      fixStatus = 'GPS SEARCHING';
      reason = `NEO-6M searching for satellites (${gps.satellites ?? 0} visible).`;
    } else if (lastKnownLocation.latitude !== null) {
      fixStatus = 'GPS SIGNAL LOST';
      reason = 'Previously acquired NEO-6M GPS signal was lost.';
    }

    applyGpsFailureState(fixStatus, connText, reason, {
      accuracyText: gps.satellites !== null ? `No Fix (${gps.satellites} sats)` : 'Unavailable'
    });
    return { valid: false, distance: null, positionState: 'LOCATION UNKNOWN', fixStatus };
  }

  // 3. Check GPS accuracy limit
  const accuracyOk = gps.accuracyMeters === null || gps.accuracyMeters <= RISK_CONFIG.maxAcceptableGpsAccuracyM;
  if (!accuracyOk) {
    applyGpsFailureState(
      'LOCATION UNAVAILABLE',
      connText,
      `GPS accuracy too poor (±${gps.accuracyMeters.toFixed(1)}m > ${RISK_CONFIG.maxAcceptableGpsAccuracyM}m limit).`,
      { accuracyText: `±${gps.accuracyMeters.toFixed(1)} m (Rejected • ${gps.satellites ?? '?'} sats)` }
    );
    return { valid: false, distance: null, positionState: 'LOCATION UNKNOWN', fixStatus: 'LOCATION UNAVAILABLE' };
  }

  // 4. Valid GPS FIX ACQUIRED -> update assetLocation and lastKnownLocation (never overwrite safeOrigin!)
  assetLocation.latitude = gps.lat;
  assetLocation.longitude = gps.lng;
  assetLocation.accuracy = gps.accuracyMeters;
  assetLocation.satellites = gps.satellites;
  assetLocation.timestamp = tsDisplay;
  assetLocation.timestampMs = nowMs;
  assetLocation.fixStatus = 'GPS FIX ACQUIRED';

  lastKnownLocation.latitude = gps.lat;
  lastKnownLocation.longitude = gps.lng;
  lastKnownLocation.accuracy = gps.accuracyMeters;
  lastKnownLocation.timestamp = tsDisplay;
  lastKnownLocation.timestampMs = nowMs;

  gpsState.fix = true;
  gpsState.status = 'GPS FIX ACQUIRED';
  gpsState.accuracyMeters = gps.accuracyMeters;
  gpsState.satellites = gps.satellites;
  gpsState.lastUpdateTime = tsDisplay;

  hideLastKnownMarker();
  hideMapUnavailableOverlay();
  showLiveAssetMarker(assetLocation.latitude, assetLocation.longitude, 'Tracked Asset (Live NEO-6M)');
  if (map) map.panTo([assetLocation.latitude, assetLocation.longitude]);

  document.getElementById('gpsConnStatusVal').textContent = connText;
  document.getElementById('gpsFixStatusVal').textContent = 'GPS FIX ACQUIRED';
  document.getElementById('gpsFixStatusVal').style.color = 'var(--safe)';
  document.getElementById('gpsAccuracyVal').textContent = gps.accuracyMeters !== null
    ? `±${gps.accuracyMeters.toFixed(1)} m (${gps.satellites ?? '?'} sats)`
    : `${gps.satellites ?? '?'} sats`;
  document.getElementById('telemetryCoordsText').textContent = `${assetLocation.latitude.toFixed(6)} N, ${assetLocation.longitude.toFixed(6)} E`;
  document.getElementById('coordsText').textContent = `${assetLocation.latitude.toFixed(6)}, ${assetLocation.longitude.toFixed(6)}`;
  document.getElementById('liveLatVal').textContent = `${assetLocation.latitude.toFixed(6)} N`;
  document.getElementById('liveLngVal').textContent = `${assetLocation.longitude.toFixed(6)} E`;
  document.getElementById('telemetryTimeText').textContent = tsDisplay;
  document.getElementById('gpsElapsedVal').textContent = '0s ago';
  updateLastKnownDisplay();

  // If safeOrigin is not registered yet, geofence position remains LOCATION UNKNOWN
  if (!safeOrigin.registered) {
    gpsState.positionState = 'LOCATION UNKNOWN';
    gpsState.consecutiveOutside = 0;
    document.getElementById('distVal').textContent = 'Safe Origin Not Registered';
    document.getElementById('kpiDistVal').textContent = '—';
    document.getElementById('telemetryLocName').textContent = 'Register Safe Origin to evaluate geofence';
    document.getElementById('geofenceStatusText').textContent = 'LOCATION UNKNOWN (NO SAFE ORIGIN)';
    document.getElementById('geofenceStatusText').style.color = 'var(--amber)';
    const gpsBadge = document.getElementById('gpsPosStateBadge');
    gpsBadge.textContent = 'LOCATION UNKNOWN';
    gpsBadge.className = 'badge-pill pending mono';
    return { valid: true, distance: null, positionState: 'LOCATION UNKNOWN', fixStatus: 'GPS FIX ACQUIRED' };
  }

  // 5. Compute distance & evaluate 5-state geofence with hysteresis + 3 consecutive readings
  const dist = calculateDistanceMeters(safeOrigin.latitude, safeOrigin.longitude, assetLocation.latitude, assetLocation.longitude);
  const approachingBoundary = geofenceRadius * 0.75;
  const clearBoundary = Math.max(0, geofenceRadius - RISK_CONFIG.geofenceHysteresisM);

  if (dist > geofenceRadius) {
    gpsState.consecutiveOutside += 1;
    gpsState.positionState = gpsState.consecutiveOutside >= RISK_CONFIG.breachConfirmRequired ? 'BREACH' : 'SUSPECT';
  } else if (gpsState.positionState === 'BREACH' && dist > clearBoundary) {
    gpsState.consecutiveOutside = Math.max(0, gpsState.consecutiveOutside - 1);
    gpsState.positionState = 'SUSPECT';
  } else if (dist >= approachingBoundary) {
    gpsState.consecutiveOutside = 0;
    gpsState.positionState = 'APPROACHING BOUNDARY';
  } else {
    gpsState.consecutiveOutside = 0;
    gpsState.positionState = 'SAFE';
  }

  document.getElementById('distVal').textContent = `${dist.toFixed(1)} meters`;
  document.getElementById('kpiDistVal').textContent = `${dist.toFixed(1)} m`;
  document.getElementById('telemetryLocName').textContent =
    `${getVicinityName(dist)} (${gpsState.consecutiveOutside}/${RISK_CONFIG.breachConfirmRequired} breach checks)`;

  const geoStatusEl = document.getElementById('geofenceStatusText');
  const gpsBadge = document.getElementById('gpsPosStateBadge');
  geoStatusEl.textContent = gpsState.positionState;

  if (gpsState.positionState === 'BREACH') {
    geoStatusEl.style.color = 'var(--danger)';
    gpsBadge.textContent = 'BREACH';
    gpsBadge.className = 'badge-pill pending mono';
    if (homeCircle) homeCircle.setStyle({ color: '#B91C1C', fillColor: '#B91C1C', fillOpacity: 0.20 });
  } else if (gpsState.positionState === 'SUSPECT') {
    geoStatusEl.textContent = `SUSPECT (${gpsState.consecutiveOutside}/${RISK_CONFIG.breachConfirmRequired} outside)`;
    geoStatusEl.style.color = 'var(--amber)';
    gpsBadge.textContent = 'SUSPECT';
    gpsBadge.className = 'badge-pill pending mono';
    if (homeCircle) homeCircle.setStyle({ color: '#D97706', fillColor: '#F59E0B', fillOpacity: 0.16 });
  } else if (gpsState.positionState === 'APPROACHING BOUNDARY') {
    geoStatusEl.style.color = 'var(--amber)';
    gpsBadge.textContent = 'APPROACHING BOUNDARY';
    gpsBadge.className = 'badge-pill pending mono';
    if (homeCircle) homeCircle.setStyle({ color: '#D97706', fillColor: '#F59E0B', fillOpacity: 0.14 });
  } else {
    geoStatusEl.style.color = 'var(--safe)';
    gpsBadge.textContent = 'SAFE';
    gpsBadge.className = 'badge-pill verified mono';
    if (homeCircle) homeCircle.setStyle({ color: '#0F766E', fillColor: '#0F766E', fillOpacity: 0.12 });
  }

  return { valid: true, distance: dist, positionState: gpsState.positionState, fixStatus: 'GPS FIX ACQUIRED' };
}

/* ==========================================================================
   Context-Aware Risk Assessment Engine (Shared Core for Live & Simulation)
   ========================================================================== */
function computeRiskScore({
  armed,
  activity,
  bleProximity,
  reedState,
  gpsPosState,
  tamperDetected,
  unauthorizedRfid,
  accelMagnitude
}) {
  if (!armed) {
    return {
      score: 0,
      state: 'DISARMED',
      summary: 'DISARMED — Authorized Owner Key',
      factors: [{ label: 'Authorized Owner RFID / Key active', pts: 0 }]
    };
  }

  const w = RISK_CONFIG.weights;
  let score = w.armedBaseline;
  const factors = [{ label: 'System armed baseline', pts: w.armedBaseline }];

  const ownerAbsent = bleProximity === 'not_detected' || bleProximity === 'far';

  if (activity && w.activity[activity] !== undefined && w.activity[activity] > 0) {
    const actPts = w.activity[activity];
    factors.push({ label: `Activity: ${activity}`, pts: actPts });
    score += actPts;

    if (activity === 'Walking' && ownerAbsent) {
      score += w.walkingOwnerAbsentBonus;
      factors.push({ label: 'Walking without owner BLE proximity', pts: w.walkingOwnerAbsentBonus });
    }
    if (activity === 'Vehicle Movement' && ownerAbsent) {
      score += w.vehicleOwnerAbsentBonus;
      factors.push({ label: 'Vehicle movement while owner absent', pts: w.vehicleOwnerAbsentBonus });
    }
  }

  if (reedState === 'open') {
    const pts = ownerAbsent ? w.reedOpenOwnerAbsent : w.reedOpenOwnerNear;
    score += pts;
    factors.push({
      label: ownerAbsent ? 'Reed switch open (owner absent)' : 'Reed switch open (owner nearby)',
      pts
    });
  }

  if (bleProximity === 'not_detected') {
    score += w.bleNotDetected;
    factors.push({ label: 'BLE owner phone not detected', pts: w.bleNotDetected });
  } else if (bleProximity === 'far') {
    score += w.bleFar;
    factors.push({ label: 'BLE owner phone signal far', pts: w.bleFar });
  }

  if (gpsPosState === 'BREACH') {
    score += w.gpsBreachConfirmed;
    factors.push({ label: 'Confirmed GPS geofence breach', pts: w.gpsBreachConfirmed });
  } else if (gpsPosState === 'SUSPECT') {
    score += w.gpsSuspect;
    factors.push({ label: 'GPS suspect perimeter reading', pts: w.gpsSuspect });
  } else if (gpsPosState === 'APPROACHING BOUNDARY') {
    score += 8;
    factors.push({ label: 'Approaching geofence boundary', pts: 8 });
  } else if (gpsPosState === 'LOCATION UNKNOWN') {
    score += 10;
    factors.push({ label: 'Location unknown (GPS unverified)', pts: 10 });
  }

  if (tamperDetected) {
    score += w.tamperDetected;
    factors.push({ label: 'Physical device tampering detected', pts: w.tamperDetected });
  }

  if (unauthorizedRfid) {
    score += w.unauthorizedRfid;
    factors.push({ label: 'Unauthorized RFID tag attempt', pts: w.unauthorizedRfid });
  }

  if (accelMagnitude !== null && accelMagnitude > 15.0 && ownerAbsent) {
    score += w.highImpactAccelBonus;
    factors.push({ label: `High IMU spike (${accelMagnitude.toFixed(1)} m/s²)`, pts: w.highImpactAccelBonus });
  }

  score = Math.min(100, Math.max(0, Math.round(score)));

  let state = 'SAFE';
  let summary = 'SAFE — Normal Operation';
  if (score >= 65 || (gpsPosState === 'BREACH' && (ownerAbsent || tamperDetected || reedState === 'open'))) {
    state = 'BREACH';
    summary = 'BREACH — High-Confidence Security Alert';
  } else if (score >= 30 || gpsPosState === 'SUSPECT' || reedState === 'open' || tamperDetected) {
    state = 'SUSPECT';
    summary = 'SUSPECT — Elevated Anomaly Watch';
  } else if (gpsPosState === 'LOCATION UNKNOWN') {
    state = 'LOCATION UNKNOWN';
    summary = 'ARMED — Location Unknown (GPS Unverified)';
  } else if (gpsPosState === 'APPROACHING BOUNDARY') {
    state = 'APPROACHING BOUNDARY';
    summary = 'APPROACHING BOUNDARY — Caution';
  }

  return { score, state, summary, factors };
}

function renderRiskEngineUI(result, metaSubText) {
  const formattedScore = String(result.score).padStart(2, '0');
  const scoreEl = document.getElementById('riskScore');
  const levelEl = document.getElementById('riskLevel');
  const ringEl = document.getElementById('riskRingProgress');
  const kpiRiskEl = document.getElementById('kpiRiskVal');
  const kpiRiskState = document.getElementById('kpiRiskState');
  const armBadge = document.getElementById('engineArmStateBadge');
  const topbarChip = document.getElementById('topbarPerimeterChip');

  scoreEl.textContent = formattedScore;
  kpiRiskEl.textContent = `${formattedScore}%`;
  kpiRiskState.textContent = result.summary;
  document.getElementById('kpiKeyState').textContent = metaSubText;

  const circumference = 364.42;
  ringEl.style.strokeDashoffset = circumference - (result.score / 100) * circumference;

  document.getElementById('badgeDisarmed').className = 'state-pill';
  document.getElementById('badgeSafe').className = 'state-pill';
  document.getElementById('badgeApproaching').className = 'state-pill';
  document.getElementById('badgeWarn').className = 'state-pill';
  document.getElementById('badgeBreach').className = 'state-pill';
  document.getElementById('badgeLocUnknown').className = 'state-pill';

  let color = 'var(--safe)';
  if (result.state === 'DISARMED') {
    color = 'var(--text-secondary)';
    document.getElementById('badgeDisarmed').classList.add('active-disarmed');
    armBadge.textContent = 'DISARMED';
    armBadge.className = 'badge-pill pending mono';
  } else if (result.state === 'BREACH') {
    color = 'var(--danger)';
    document.getElementById('badgeBreach').classList.add('active-breach');
    armBadge.textContent = 'ARMED • BREACH';
    armBadge.className = 'badge-pill pending mono';
  } else if (result.state === 'SUSPECT') {
    color = 'var(--amber)';
    document.getElementById('badgeWarn').classList.add('active-warn');
    armBadge.textContent = 'ARMED • SUSPECT';
    armBadge.className = 'badge-pill pending mono';
  } else if (result.state === 'APPROACHING BOUNDARY') {
    color = 'var(--amber)';
    document.getElementById('badgeApproaching').classList.add('active-approaching');
    armBadge.textContent = 'ARMED • APPROACHING';
    armBadge.className = 'badge-pill pending mono';
  } else if (result.state === 'LOCATION UNKNOWN') {
    color = 'var(--amber)';
    document.getElementById('badgeLocUnknown').classList.add('active-unknown');
    armBadge.textContent = 'ARMED • LOC UNKNOWN';
    armBadge.className = 'badge-pill pending mono';
  } else {
    document.getElementById('badgeSafe').classList.add('active-safe');
    armBadge.textContent = 'ARMED • SAFE';
    armBadge.className = 'badge-pill verified mono';
  }

  scoreEl.style.color = color;
  levelEl.style.color = color;
  ringEl.style.stroke = color;
  kpiRiskEl.style.color = color;
  levelEl.textContent = result.summary;
  topbarChip.textContent = result.state;
  topbarChip.style.color = color;

  const listEl = document.getElementById('riskFactorsList');
  listEl.innerHTML = '';
  result.factors.forEach((f) => {
    const li = document.createElement('li');
    if (f.pts === 0) li.className = 'factor-muted';
    li.innerHTML = `<span>${escapeHtml(f.label)}</span><strong class="mono">${f.pts > 0 ? '+' + f.pts : '0'}</strong>`;
    listEl.appendChild(li);
  });
}

function evaluateLiveContextRisk() {
  if (!latestLivePacket) {
    const idleResult = {
      score: 15,
      state: 'LOCATION UNKNOWN',
      summary: 'ARMED — Location Unknown (Waiting for ESP32)',
      factors: [
        { label: 'System armed baseline', pts: 5 },
        { label: 'Location unknown (no ESP32 GPS fix)', pts: 10 }
      ]
    };
    renderRiskEngineUI(idleResult, 'Live Mode • Waiting');
    document.getElementById('kpiTriggerCount').textContent = 'LIVE';
    return idleResult;
  }

  const p = latestLivePacket;
  const activeCount = [
    p.mpu6050.status === 'active',
    p.gps.fix,
    p.rfid.status === 'ready',
    p.reedSwitch.state === 'open',
    p.ble.ownerProximity !== 'nearby',
    p.events.tamperDetected,
    !p.systemArmed
  ].filter(Boolean).length;
  document.getElementById('kpiTriggerCount').textContent = `${activeCount} / 7`;

  const result = computeRiskScore({
    armed: p.systemArmed,
    activity: p.ml.modelStatus === 'active' ? p.ml.activity : null,
    bleProximity: p.ble.ownerProximity,
    reedState: p.reedSwitch.state,
    gpsPosState: gpsState.positionState,
    tamperDetected: p.events.tamperDetected,
    unauthorizedRfid: p.rfid.event === 'unauthorized_tap' || p.rfid.computedAuthorized === false,
    accelMagnitude: p.mpu6050.magnitude
  });

  renderRiskEngineUI(result, `${p.systemArmed ? 'Armed' : 'Disarmed'} • ${p.source}`);
  return result;
}

function processLiveHardwareAlerts(packet, gpsResult, riskResult) {
  const baseExtra = {
    riskScore: `${String(riskResult.score).padStart(2, '0')}%`,
    lat: gpsResult.valid ? assetLocation.latitude : null,
    lng: gpsResult.valid ? assetLocation.longitude : null,
    distance: gpsResult.valid && gpsResult.distance !== null ? `${gpsResult.distance.toFixed(1)} m` : 'Unavailable',
    activity: packet.ml.activity || 'Unknown',
    source: packet.source
  };

  if (gpsResult.fixStatus === 'GPS ERROR') {
    logSecurityEvent('GPS_ERROR', 'hardware', 'Invalid or malformed NEO-6M GPS data received', baseExtra);
  } else if (gpsResult.fixStatus === 'GPS SIGNAL LOST') {
    logSecurityEvent('GPS_SIGNAL_LOST', 'hardware', 'NEO-6M GPS signal lost after previous fix', baseExtra);
  } else if (!gpsResult.valid) {
    logSecurityEvent('GPS_UNAVAILABLE', 'hardware', `NEO-6M GPS unavailable (${gpsResult.fixStatus})`, baseExtra);
  }

  if (packet.reedSwitch.state === 'open' && (packet.ble.ownerProximity !== 'nearby' || !packet.rfid.computedAuthorized)) {
    logSecurityEvent('UNAUTHORIZED_REED_OPEN', 'breach', 'Unauthorized bag compartment opening (Reed Switch Open)', baseExtra);
  }
  if (packet.rfid.event === 'unauthorized_tap' || packet.rfid.computedAuthorized === false) {
    logSecurityEvent('UNAUTHORIZED_RFID', 'breach', `Unauthorized RFID tag scanned (${packet.rfid.lastTagId || 'Unknown'})`, baseExtra);
  }
  if (packet.events.tamperDetected) {
    logSecurityEvent('DEVICE_TAMPERING', 'breach', 'Physical device tampering detected by hardware', baseExtra);
  }
  if (packet.ble.ownerProximity === 'not_detected') {
    logSecurityEvent('OWNER_PHONE_ABSENT', 'warning', 'Owner BLE phone signal not detected', baseExtra);
  }

  const act = packet.ml.activity;
  if (act === 'Suspicious Movement') {
    logSecurityEvent('SUSPICIOUS_MOVEMENT', 'warning', 'ML detected suspicious lifting or displacement', baseExtra);
  } else if (act === 'Bag Fall') {
    logSecurityEvent('BAG_FALL', 'warning', 'ML detected bag fall event', baseExtra);
  } else if (act === 'Physical Impact' || act === 'Object Impact') {
    logSecurityEvent('PHYSICAL_IMPACT', 'warning', `ML detected ${act.toLowerCase()}`, baseExtra);
  } else if (act === 'Vehicle Movement' && packet.ble.ownerProximity !== 'nearby') {
    logSecurityEvent('VEHICLE_MOVEMENT', 'warning', 'Vehicle movement detected while owner absent', baseExtra);
  }

  if (gpsResult.positionState === 'SUSPECT' || gpsResult.positionState === 'APPROACHING BOUNDARY') {
    logSecurityEvent('GEOFENCE_WARNING', 'warning', `Asset ${gpsResult.positionState.toLowerCase()}`, baseExtra);
  } else if (gpsResult.positionState === 'BREACH') {
    const logged = logSecurityEvent('GEOFENCE_BREACH', 'breach', 'Confirmed GPS geofence breach (3 consecutive readings)', baseExtra);
    if (logged && !breachModalShownForEpisode) {
      breachModalShownForEpisode = true;
      showAlertModal('Confirmed Geofence Breach', `Asset confirmed ${gpsResult.distance.toFixed(1)}m outside ${geofenceRadius.toFixed(0)}m safe boundary.`);
    }
  } else if (gpsResult.positionState === 'SAFE') {
    breachModalShownForEpisode = false;
  }
}

/* ==========================================================================
   Simulation Mode Evaluator (Strictly Simulation Only)
   ========================================================================== */
function evaluateSimulationState() {
  if (operatingMode !== 'simulation') return;

  const timeStr = new Date().toLocaleTimeString();
  document.getElementById('gpsConnStatusVal').textContent = 'Simulated';
  document.getElementById('gpsFixStatusVal').textContent = 'Simulated Coordinates';
  document.getElementById('gpsAccuracyVal').textContent = 'Simulated (—)';
  document.getElementById('gpsElapsedVal').textContent = 'Simulated';
  document.getElementById('telemetryTimeText').textContent = `${timeStr} (Sim)`;

  if (!safeOrigin.registered || simLocation.latitude === null || simLocation.longitude === null) {
    gpsState.positionState = 'LOCATION UNKNOWN';
    gpsState.consecutiveOutside = 0;
    document.getElementById('distVal').textContent = 'Register Safe Origin First';
    document.getElementById('kpiDistVal').textContent = '—';
    document.getElementById('telemetryCoordsText').textContent = 'SIMULATED — NO SAFE ORIGIN';
    document.getElementById('coordsText').textContent = 'SAFE ORIGIN UNREGISTERED';
    document.getElementById('telemetryLocName').textContent = 'Use Safe Location Registration below map';
    document.getElementById('geofenceStatusText').textContent = 'LOCATION UNKNOWN';
    document.getElementById('geofenceStatusText').style.color = 'var(--amber)';
    const gpsBadge = document.getElementById('gpsPosStateBadge');
    gpsBadge.textContent = 'LOCATION UNKNOWN';
    gpsBadge.className = 'badge-pill pending mono';

    const r = computeRiskScore({
      armed: !triggers.key,
      activity: 'Stationary',
      bleProximity: triggers.phone ? 'not_detected' : 'nearby',
      reedState: triggers.zipper ? 'open' : 'closed',
      gpsPosState: 'LOCATION UNKNOWN',
      tamperDetected: triggers.tamper,
      unauthorizedRfid: false,
      accelMagnitude: 9.81
    });
    renderRiskEngineUI(r, 'Simulation • Origin Unregistered');
    resetHardwarePanelsForSimulation();
    return;
  }

  const dist = calculateDistanceMeters(safeOrigin.latitude, safeOrigin.longitude, simLocation.latitude, simLocation.longitude);
  document.getElementById('distVal').textContent = `${dist.toFixed(1)} meters (Simulated)`;
  document.getElementById('kpiDistVal').textContent = `${dist.toFixed(1)} m`;
  document.getElementById('telemetryCoordsText').textContent = `${simLocation.latitude.toFixed(6)} N, ${simLocation.longitude.toFixed(6)} E (SIM)`;
  document.getElementById('coordsText').textContent = `${simLocation.latitude.toFixed(6)}, ${simLocation.longitude.toFixed(6)} (SIM)`;
  document.getElementById('liveLatVal').textContent = `${simLocation.latitude.toFixed(6)} N`;
  document.getElementById('liveLngVal').textContent = `${simLocation.longitude.toFixed(6)} E`;
  document.getElementById('displacementSlider').value = Math.min(400, Math.round(dist));
  document.getElementById('displacementValText').textContent = `${dist.toFixed(1)} m`;

  const approachingBoundary = geofenceRadius * 0.75;
  const clearBoundary = Math.max(0, geofenceRadius - RISK_CONFIG.geofenceHysteresisM);
  if (dist > geofenceRadius) {
    gpsState.consecutiveOutside = Math.min(RISK_CONFIG.breachConfirmRequired, gpsState.consecutiveOutside + 1);
    gpsState.positionState = gpsState.consecutiveOutside >= RISK_CONFIG.breachConfirmRequired ? 'BREACH' : 'SUSPECT';
  } else if (gpsState.positionState === 'BREACH' && dist > clearBoundary) {
    gpsState.consecutiveOutside = 0;
    gpsState.positionState = 'SUSPECT';
  } else if (dist >= approachingBoundary) {
    gpsState.consecutiveOutside = 0;
    gpsState.positionState = 'APPROACHING BOUNDARY';
  } else {
    gpsState.consecutiveOutside = 0;
    gpsState.positionState = 'SAFE';
  }

  document.getElementById('telemetryLocName').textContent =
    `${getVicinityName(dist)} (${gpsState.consecutiveOutside}/${RISK_CONFIG.breachConfirmRequired} breach checks)`;

  const geoStatusEl = document.getElementById('geofenceStatusText');
  const gpsBadge = document.getElementById('gpsPosStateBadge');

  if (gpsState.positionState === 'BREACH') {
    geoStatusEl.textContent = 'BREACH — OUTSIDE GEOFENCE (SIM)';
    geoStatusEl.style.color = 'var(--danger)';
    gpsBadge.textContent = 'BREACH';
    gpsBadge.className = 'badge-pill pending mono';
    if (homeCircle) homeCircle.setStyle({ color: '#B91C1C', fillColor: '#B91C1C', fillOpacity: 0.20 });
  } else if (gpsState.positionState === 'SUSPECT') {
    geoStatusEl.textContent = 'SUSPECT — BUFFER ZONE (SIM)';
    geoStatusEl.style.color = 'var(--amber)';
    gpsBadge.textContent = 'SUSPECT';
    gpsBadge.className = 'badge-pill pending mono';
    if (homeCircle) homeCircle.setStyle({ color: '#D97706', fillColor: '#F59E0B', fillOpacity: 0.16 });
  } else if (gpsState.positionState === 'APPROACHING BOUNDARY') {
    geoStatusEl.textContent = 'APPROACHING BOUNDARY (SIM)';
    geoStatusEl.style.color = 'var(--amber)';
    gpsBadge.textContent = 'APPROACHING BOUNDARY';
    gpsBadge.className = 'badge-pill pending mono';
    if (homeCircle) homeCircle.setStyle({ color: '#D97706', fillColor: '#F59E0B', fillOpacity: 0.14 });
  } else {
    geoStatusEl.textContent = 'SAFE — INSIDE BOUNDARY (SIM)';
    geoStatusEl.style.color = 'var(--safe)';
    gpsBadge.textContent = 'SAFE';
    gpsBadge.className = 'badge-pill verified mono';
    if (homeCircle) homeCircle.setStyle({ color: '#0F766E', fillColor: '#0F766E', fillOpacity: 0.12 });
  }

  const activeCount = Object.values(triggers).filter(Boolean).length;
  document.getElementById('kpiTriggerCount').textContent = `${activeCount} / 7`;

  let simActivity = 'Stationary';
  if (triggers.fall) simActivity = 'Bag Fall';
  else if (triggers.vehicle) simActivity = 'Vehicle Movement';
  else if (triggers.motion && triggers.phone) simActivity = 'Suspicious Movement';
  else if (triggers.motion) simActivity = 'Lifting';

  const result = computeRiskScore({
    armed: !triggers.key,
    activity: simActivity,
    bleProximity: triggers.phone ? 'not_detected' : 'nearby',
    reedState: triggers.zipper ? 'open' : 'closed',
    gpsPosState: gpsState.positionState,
    tamperDetected: triggers.tamper,
    unauthorizedRfid: false,
    accelMagnitude: triggers.fall ? 17.5 : (triggers.motion ? 11.4 : 9.81)
  });

  renderRiskEngineUI(result, `${triggers.key ? 'Disarmed' : 'Armed'} • Simulation`);
  resetHardwarePanelsForSimulation();

  if (result.state === 'BREACH' && !triggers.key) {
    if (!breachModalShownForEpisode && gpsState.positionState === 'BREACH') {
      breachModalShownForEpisode = true;
      showAlertModal('Simulated Geofence Breach', `Simulated asset moved ${dist.toFixed(1)}m outside the ${geofenceRadius.toFixed(0)}m perimeter.`);
    }
    logSecurityEvent('SIM_BREACH', 'breach', 'Simulated critical risk / geofence breach', {
      riskScore: `${result.score}%`,
      lat: simLocation.latitude,
      lng: simLocation.longitude,
      distance: `${dist.toFixed(1)} m`,
      activity: simActivity,
      source: 'SIMULATION'
    });
  } else if (result.state === 'SAFE') {
    breachModalShownForEpisode = false;
  }
}

/* ==========================================================================
   Simulation Mode Controls
   ========================================================================== */
function ensureSimReady() {
  if (operatingMode !== 'simulation') {
    showToast('Simulation controls are locked in Live Hardware Mode.');
    return false;
  }
  if (!safeOrigin.registered || simLocation.latitude === null) {
    showToast('Register a Safe Origin first (Use Current Location, Select on Map, or Enter Manually).');
    return false;
  }
  return true;
}

function toggleTrigger(type) {
  if (operatingMode !== 'simulation') {
    return showToast('Simulation triggers are locked in Live Hardware Mode.');
  }
  triggers[type] = !triggers[type];
  const cardMap = {
    motion: 'trigMotion',
    zipper: 'trigZipper',
    fall: 'trigFall',
    tamper: 'trigTamper',
    vehicle: 'trigVehicle',
    phone: 'trigPhone',
    key: 'trigKey'
  };
  document.getElementById(cardMap[type]).classList.toggle('active', triggers[type]);

  const ax = triggers.fall ? 6.5 : (triggers.motion ? 1.8 : 0.08);
  const ay = triggers.tamper ? -4.2 : 0.04;
  const az = triggers.fall ? 16.2 : 9.81;
  pushAccelSample(ax, ay, az, 0, 0, 0, new Date().toLocaleTimeString());

  evaluateSimulationState();
}

function updateDisplacementSlider(val) {
  if (!ensureSimReady()) return;
  const meters = parseFloat(val);
  simLocation.latitude = safeOrigin.latitude + meters / 111111;
  simLocation.longitude = safeOrigin.longitude;
  gpsState.consecutiveOutside = meters > geofenceRadius ? RISK_CONFIG.breachConfirmRequired : 0;
  showLiveAssetMarker(simLocation.latitude, simLocation.longitude, 'Tracked Asset (Simulated)');
  if (map) map.panTo([simLocation.latitude, simLocation.longitude]);
  evaluateSimulationState();
}

function updateDynamicRadius(val) {
  const parsed = parseFloat(val);
  if (!Number.isFinite(parsed)) return;
  geofenceRadius = Math.min(5000, Math.max(5, parsed));

  const sliderEl = document.getElementById('geofenceSlider');
  const numEl = document.getElementById('geofenceRadiusInput');
  if (sliderEl) sliderEl.value = Math.min(1000, Math.max(10, geofenceRadius));
  if (numEl) numEl.value = geofenceRadius;

  document.getElementById('radiusDisplayVal').textContent = `${geofenceRadius.toFixed(1)} m`;
  document.getElementById('kpiRadiusVal').textContent = `${geofenceRadius.toFixed(1)} m`;
  document.getElementById('telemetryRadiusText').textContent = `${geofenceRadius.toFixed(1)} m (Hysteresis: ${RISK_CONFIG.geofenceHysteresisM}m)`;
  if (homeCircle) homeCircle.setRadius(geofenceRadius);
  if (operatingMode === 'simulation') evaluateSimulationState();
  else if (latestLivePacket) handleIncomingHardwarePacket(latestLivePacket);
}

function stepMoveAsset(dLat, dLng) {
  if (!ensureSimReady()) return;
  simLocation.latitude += dLat;
  simLocation.longitude += dLng;
  showLiveAssetMarker(simLocation.latitude, simLocation.longitude, 'Tracked Asset (Simulated)');
  if (map) map.panTo([simLocation.latitude, simLocation.longitude]);
  evaluateSimulationState();
}

function toggleTheftSimulation() {
  if (!ensureSimReady()) return;
  const btn = document.getElementById('autoMoveBtn');
  if (!isSimulatingTheft) {
    isSimulatingTheft = true;
    escapeAngle = Math.random() * 2 * Math.PI;
    btn.textContent = 'Pause Theft Escape';
    showToast('Linear theft escape simulation started');

    simInterval = setInterval(() => {
      const stepDistMeters = 16.0;
      const dLat = (stepDistMeters * Math.cos(escapeAngle)) / 111111;
      const dLng = (stepDistMeters * Math.sin(escapeAngle)) / (111111 * Math.cos((simLocation.latitude * Math.PI) / 180));
      simLocation.latitude += dLat;
      simLocation.longitude += dLng;
      showLiveAssetMarker(simLocation.latitude, simLocation.longitude, 'Tracked Asset (Simulated)');
      if (map) map.panTo([simLocation.latitude, simLocation.longitude]);
      pushAccelSample(2.6, -1.9, 11.2, 0, 0, 0, new Date().toLocaleTimeString());
      evaluateSimulationState();
    }, 1000);
  } else {
    isSimulatingTheft = false;
    clearInterval(simInterval);
    btn.textContent = 'Start Auto Theft Escape';
    showToast('Theft escape simulation paused');
  }
}

function resetSimulation() {
  if (operatingMode !== 'simulation') return;
  if (isSimulatingTheft) toggleTheftSimulation();
  gpsState.consecutiveOutside = 0;
  breachModalShownForEpisode = false;
  Object.keys(triggers).forEach((k) => { triggers[k] = false; });
  document.querySelectorAll('.trigger-btn').forEach((c) => c.classList.remove('active'));
  if (safeOrigin.registered) {
    simLocation.latitude = safeOrigin.latitude;
    simLocation.longitude = safeOrigin.longitude;
    showLiveAssetMarker(simLocation.latitude, simLocation.longitude, 'Tracked Asset (Simulated)');
    if (map) map.setView([safeOrigin.latitude, safeOrigin.longitude], 16);
  }
  dismissAlertModal();
  evaluateSimulationState();
  showToast('Reset simulation to safe origin');
}

/* ==========================================================================
   Asset Transit & Corridor Guard (Mandatory 3-Step Pipeline)
   ========================================================================== */
function updateTransitProgressUI() {
  const pill = document.getElementById('transitProgressPill');
  const check1 = document.getElementById('stepCheck1');
  const check2 = document.getElementById('stepCheck2');
  const check3 = document.getElementById('stepCheck3');

  document.getElementById('stepBtn1').classList.toggle('completed', transitState.step1Done);
  document.getElementById('stepBtn2').classList.toggle('completed', transitState.step2Done);
  document.getElementById('stepBtn3').classList.toggle('completed', transitState.step1Done && transitState.step2Done);

  check1.innerText = transitState.step1Done ? 'OK' : '1';
  check2.innerText = transitState.step2Done ? 'OK' : '2';
  check3.innerText = transitState.step1Done && transitState.step2Done ? 'OK' : '3';

  if (transitState.step1Done && transitState.step2Done) {
    pill.innerText = 'All Mandatory Steps Verified';
  } else if (transitState.step1Done) {
    pill.innerText = 'Step 2 of 3 Mandatory';
  } else {
    pill.innerText = 'Step 1 of 3 Mandatory';
  }
}

function showCarrierStep(step) {
  if (step === 2 && !transitState.step1Done) {
    showToast('Complete Step 1 (Confirm Courier & RFID Tap) first.');
    step = 1;
  } else if (step === 3 && (!transitState.step1Done || !transitState.step2Done)) {
    showToast('Complete Steps 1 and 2 before activating Live Deviation Guard.');
    step = transitState.step1Done ? 2 : 1;
  }

  document.getElementById('carrierStep1').style.display = step === 1 ? 'block' : 'none';
  document.getElementById('carrierStep2').style.display = step === 2 ? 'block' : 'none';
  document.getElementById('carrierStep3').style.display = step === 3 ? 'block' : 'none';

  document.querySelectorAll('.stepper-tab').forEach((b, idx) => {
    b.classList.toggle('active', idx + 1 === step);
  });
}

function completeTransitStep1() {
  transitState.step1Done = true;
  document.getElementById('courierAuthTime').innerText = `${new Date().toLocaleTimeString()} Today`;
  document.getElementById('courierOtpStatus').innerText = 'Verified & Locked';
  document.getElementById('courierOtpStatus').className = 'status-safe';
  document.getElementById('step1StatusBadge').innerText = 'Verified';
  document.getElementById('step1StatusBadge').className = 'badge-pill verified';

  updateTransitProgressUI();
  saveLogToDB('info', 'Transit Step 1 confirmed: Courier & RFID Tag verified', { eventCode: 'TRANSIT_STEP_1', source: 'SYSTEM' });
  showCarrierStep(2);
  showToast('Step 1 verified — select transit corridor');
}

function selectRouteCorridor(name, dist, time, buffer, cardId) {
  transitState.selectedCorridor = name;
  transitState.selectedCorridorDist = dist;
  transitState.corridorKey = cardId;

  document.getElementById('selectedCorridorVal').innerText = `${name} (${dist}, Buffer ${buffer})`;
  document.getElementById('topbarCorridorChip').innerText = name.split(':')[0];
  document.querySelectorAll('#carrierStep2 .corridor-card').forEach((c) => c.classList.remove('active'));
  document.getElementById(cardId).classList.add('active');

  drawCorridorPolyline(cardId);
  showToast(`Selected ${name}`);
}

function completeTransitStep2() {
  transitState.step2Done = true;
  document.getElementById('step2StatusBadge').innerText = 'Locked';
  document.getElementById('step2StatusBadge').className = 'badge-pill verified';
  updateTransitProgressUI();
  saveLogToDB('info', `Transit Step 2 locked: ${transitState.selectedCorridor} (${transitState.selectedCorridorDist})`, { eventCode: 'TRANSIT_STEP_2', source: 'SYSTEM' });
  showCarrierStep(3);
  showToast('Corridor locked — live guard active');
}

function simulateRouteDeviation() {
  transitState.deviated = true;
  document.getElementById('routeDiversionVal').innerText = '420 meters (OFF ROUTE BREACH)';
  document.getElementById('routeDiversionVal').className = 'mono status-danger';
  document.getElementById('transitStatusText').innerText = 'DEVIATED FROM AUTHORIZED CORRIDOR';
  document.getElementById('transitStatusText').className = 'status-danger';
  document.getElementById('cheatAlertStatus').innerText = 'DIVERSION VIOLATION DETECTED';
  document.getElementById('cheatAlertStatus').className = 'status-danger';

  showAlertModal(
    'Courier Route Diversion Detected',
    `Courier deviated 420m off assigned ${transitState.selectedCorridor}.`
  );

  saveLogToDB('breach', `Courier deviated 420m off assigned ${transitState.selectedCorridor}`, {
    eventCode: 'ROUTE_DEVIATION',
    riskScore: '85%',
    distance: '420 m off route',
    source: 'SIMULATION'
  });
}

function resetRouteDeviation() {
  transitState.deviated = false;
  document.getElementById('routeDiversionVal').innerText = '0.0 meters (On Route)';
  document.getElementById('routeDiversionVal').className = 'mono status-safe';
  document.getElementById('transitStatusText').innerText = 'ON DESIGNATED PATHWAY';
  document.getElementById('transitStatusText').className = 'status-safe';
  document.getElementById('cheatAlertStatus').innerText = 'NONE (SECURE)';
  document.getElementById('cheatAlertStatus').className = 'status-safe';
  dismissAlertModal();
  showToast('Route status restored to On-Corridor');
}

/* ==========================================================================
   Asset & Hardware RFID Pairing (Demo Storage + Ready for MFRC522 Events)
   ========================================================================== */
function renderPairedTagsUI() {
  const container = document.getElementById('pairedTagsContainer');
  const countBadge = document.getElementById('pairedCountBadge');
  const topbarCount = document.getElementById('topbarTagCount');
  if (!container) return;

  const tags = getStoredTags();
  const activeCount = tags.filter((t) => t.active).length;
  if (countBadge) countBadge.innerText = `${activeCount} Active`;
  if (topbarCount) topbarCount.innerText = String(activeCount);

  populateFriendRfidOptions();

  container.innerHTML = '';
  tags.forEach((tag, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="mono"><strong>${escapeHtml(tag.tagId)}</strong></td>
      <td>
        <div>${escapeHtml(tag.ownerName)}</div>
        <div style="font-size:11px; color:var(--text-muted);">${escapeHtml(tag.role)} • ${escapeHtml(tag.asset)}</div>
      </td>
      <td><span class="tbl-badge ${tag.active ? 'active' : 'revoked'}">${tag.active ? 'Active' : 'Revoked'}</span></td>
      <td>
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn-table" onclick="toggleTagActive(${idx})">${tag.active ? 'Revoke' : 'Enable'}</button>
          <button type="button" class="btn-table danger" onclick="removePairedTag(${idx})">Remove</button>
        </div>
      </td>
    `;
    container.appendChild(tr);
  });
}

function pairNewRfidTag(event) {
  event.preventDefault();
  const tagId = document.getElementById('rfidTagIdInput').value.trim().toUpperCase();
  const ownerName = document.getElementById('rfidOwnerNameInput').value.trim();
  const role = document.getElementById('rfidRoleSelect').value;
  const asset = document.getElementById('rfidAssetInput').value.trim();

  if (!tagId || !ownerName) return showToast('Tag ID and Holder Name are required.');

  const tags = getStoredTags();
  if (tags.some((t) => t.tagId === tagId)) {
    return showToast(`Tag '${tagId}' is already paired.`);
  }

  tags.push({ tagId, ownerName, role, asset, active: true });
  saveStoredTags(tags);
  renderPairedTagsUI();

  document.getElementById('rfidTagIdInput').value = '';
  document.getElementById('rfidOwnerNameInput').value = '';
  saveLogToDB('info', `Paired RFID tag ${tagId} (${ownerName})`, { eventCode: 'RFID_PAIRED', source: 'SYSTEM' });
  showToast(`RFID Tag ${tagId} paired`);
}

function toggleTagActive(index) {
  const tags = getStoredTags();
  if (!tags[index]) return;
  tags[index].active = !tags[index].active;
  saveStoredTags(tags);
  renderPairedTagsUI();
  saveLogToDB('info', `RFID tag ${tags[index].tagId} ${tags[index].active ? 'enabled' : 'revoked'}`, { eventCode: 'RFID_STATUS', source: 'SYSTEM' });
}

function removePairedTag(index) {
  const tags = getStoredTags();
  if (!tags[index]) return;
  const removed = tags.splice(index, 1)[0];
  saveStoredTags(tags);
  renderPairedTagsUI();
  saveLogToDB('info', `Removed RFID tag ${removed.tagId}`, { eventCode: 'RFID_REMOVED', source: 'SYSTEM' });
  showToast(`Removed ${removed.tagId}`);
}

/* ==========================================================================
   Navigation, Theme, Language & Modals
   ========================================================================== */
function showTab(tabId, element) {
  document.querySelectorAll('.view-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-list .nav-item').forEach((p) => p.classList.remove('active'));
  document.getElementById(tabId).classList.add('active');
  if (element) element.classList.add('active');
  if (tabId === 'dashboardTab') {
    if (map) setTimeout(() => map.invalidateSize(), 200);
    setTimeout(() => renderAccelChart(), 220);
  }
}

function toggleSidebar() {
  const sidebar = document.getElementById('appSidebar');
  isSidebarHidden = !isSidebarHidden;
  sidebar.classList.toggle('hidden', isSidebarHidden);
  document.getElementById('sidebarToggleLabel').innerText = isSidebarHidden ? 'Show Menu' : 'Hide Menu';
  if (map) setTimeout(() => map.invalidateSize(), 280);
  setTimeout(() => renderAccelChart(), 300);
}

function setSystemTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(STORAGE_KEYS.THEME, theme);
  renderAccelChart();
  showToast(`Theme set to ${theme === 'dark' ? 'Midnight Cherry Dark' : 'Powder White Light'}`);
}

function toggleQuickTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  setSystemTheme(current === 'dark' ? 'light' : 'dark');
}

function changeLanguage(langCode) {
  const dict = I18N[langCode] || I18N.en;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  });
  localStorage.setItem(STORAGE_KEYS.LANG, langCode);
  showToast(`Language set to ${langCode.toUpperCase()}`);
}

function showAlertModal(title, desc) {
  document.getElementById('alertModalTitle').innerText = title;
  document.getElementById('alertModalDesc').innerText = desc;
  document.getElementById('alertModal').style.display = 'flex';
}

function dismissAlertModal() {
  document.getElementById('alertModal').style.display = 'none';
}

let toastTimer = null;
function showToast(msg) {
  const t = document.getElementById('toast');
  t.innerText = msg;
  t.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.style.display = 'none';
  }, 3000);
}

/* ==========================================================================
   Keyboard Shortcuts for Simulation Triggers (Simulation Mode Only)
   ========================================================================== */
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (document.getElementById('authScreen').style.display !== 'none') return;
  if (operatingMode !== 'simulation') return;

  const keyMap = {
    t: 'motion',
    j: 'zipper',
    f: 'fall',
    k: 'tamper',
    v: 'vehicle',
    p: 'phone',
    a: 'key'
  };
  const trigger = keyMap[e.key.toLowerCase()];
  if (trigger) toggleTrigger(trigger);
});

window.addEventListener('resize', () => {
  renderAccelChart();
});

window.addEventListener('online', updateBrowserNetworkStatus);
window.addEventListener('offline', updateBrowserNetworkStatus);

/* ==========================================================================
   Bootstrap on DOMContentLoaded
   ========================================================================== */
window.addEventListener('DOMContentLoaded', () => {
  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);

  const savedLang = localStorage.getItem(STORAGE_KEYS.LANG) || 'en';
  const langSelect = document.getElementById('languageSelect');
  if (langSelect) langSelect.value = savedLang;
  if (savedLang !== 'en') changeLanguage(savedLang);

  loadSavedSafeOrigin();

  getStoredUsers();
  getStoredTags();
  populateFriendRfidOptions();
  populateMockScenarioDropdown();
  initLocalIndexedDB();
  initHardwareClient();
  bindAuthForms();
  updateTransitProgressUI();
  updateBrowserNetworkStatus();

  try {
    const rawSession = sessionStorage.getItem(STORAGE_KEYS.SESSION);
    if (rawSession) {
      startAuthenticatedSession(JSON.parse(rawSession));
    }
  } catch (_) {}
});

#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <SPI.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <MFRC522.h>
#include <math.h>

// ==================================================
// WIFI
// ==================================================

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

WebServer server(80);

const char* deviceId = "AAPD-ESP32-01";

// ==================================================
// MPU6500
// ==================================================

#define MPU_ADDR 0x68
#define SDA_PIN 21
#define SCL_PIN 22

bool mpuConnected = false;

float ax = 0, ay = 0, az = 0;
float gx = 0, gy = 0, gz = 0;

unsigned long lastMPURead = 0;

// Movement detection
const float MOVEMENT_THRESHOLD = 3.0;

unsigned long movementStart = 0;

bool movementWarning = false;
bool movementEventRecorded = false;

// ==================================================
// GPS
// ==================================================

HardwareSerial GPS(2);
TinyGPSPlus gps;

#define GPS_RX 16
#define GPS_TX 17

bool gpsConnected = false;
bool gpsFix = false;

double latitude = 0;
double longitude = 0;

float hdop = 99.99;
int satellites = 0;

unsigned long lastGPSData = 0;

// ==================================================
// RFID
// ==================================================

#define RFID_SS 5
#define RFID_RST 27

MFRC522 rfid(RFID_SS, RFID_RST);

bool rfidConnected = false;

String lastTagId = "";
String rfidEvent = "none";

bool rfidAuthorized = false;

// REGISTER YOUR AUTHORIZED CARD UID HERE

const char* authorizedUIDs[] = {

  "10 65 C8 56",
  "37 4A B3 E3"

  // Add more cards below:
  // "AA BB CC DD",
  // "11 22 33 44"

};

const int authorizedCount =
  sizeof(authorizedUIDs) / sizeof(authorizedUIDs[0]);

// RFID cooldown

unsigned long lastRFIDScan = 0;

const unsigned long RFID_COOLDOWN = 3000;

// ==================================================
// REED SWITCH
// ==================================================

#define REED_PIN 32

// Reed-switch debounce: the input must remain stable for this duration.
const unsigned long REED_DEBOUNCE_MS = 50;

bool reedClosed = false;              // Debounced/stable state
bool reedCandidateClosed = false;     // Latest raw candidate state
unsigned long reedCandidateSince = 0;

// ==================================================
// SECURITY SYSTEM
// ==================================================

// Start DISARMED for safe initial testing.
// Scan an authorized card to arm the device.

bool systemArmed = false;

bool tamperAlert = false;
bool unauthorizedAlert = false;

String securityStatus = "DISARMED";

String lastSecurityEvent = "System initialized";

// ==================================================
// EVENT HISTORY
// ==================================================

const int MAX_EVENTS = 10;

String eventHistory[MAX_EVENTS];

int eventCount = 0;

void recordEvent(String event) {

  String entry =
    String(millis()) + " ms: " + event;

  for (int i = MAX_EVENTS - 1; i > 0; i--) {

    eventHistory[i] = eventHistory[i - 1];

  }

  eventHistory[0] = entry;

  if (eventCount < MAX_EVENTS) {
    eventCount++;
  }

  lastSecurityEvent = event;

  Serial.println("\n[SECURITY EVENT]");
  Serial.println(event);
}

// ==================================================
// MPU REGISTER FUNCTIONS
// ==================================================

void writeMPU(byte reg, byte data) {

  Wire.beginTransmission(MPU_ADDR);

  Wire.write(reg);
  Wire.write(data);

  Wire.endTransmission();
}

byte readMPU(byte reg) {

  Wire.beginTransmission(MPU_ADDR);

  Wire.write(reg);

  Wire.endTransmission(false);

  Wire.requestFrom(MPU_ADDR, 1);

  if (Wire.available()) {
    return Wire.read();
  }

  return 0;
}

int16_t read16() {

  int16_t value = Wire.read() << 8;

  value |= Wire.read();

  return value;
}

// ==================================================
// MPU INITIALIZATION
// ==================================================

void initializeMPU() {

  Serial.println("\nMPU6500 INITIALIZATION");

  byte whoAmI = readMPU(0x75);

  Serial.print("WHO_AM_I: 0x");
  Serial.println(whoAmI, HEX);

  if (whoAmI == 0x70 || whoAmI == 0x71) {

    writeMPU(0x6B, 0x01);

    delay(100);

    writeMPU(0x19, 9);
    writeMPU(0x1A, 0x03);
    writeMPU(0x1B, 0x08);
    writeMPU(0x1C, 0x10);

    mpuConnected = true;

    Serial.println("MPU6500 ACTIVE");

  } else {

    mpuConnected = false;

    Serial.println("MPU6500 NOT DETECTED");

  }
}

// ==================================================
// MPU DATA
// ==================================================

void readMPUData() {

  if (!mpuConnected) return;

  Wire.beginTransmission(MPU_ADDR);

  Wire.write(0x3B);

  Wire.endTransmission(false);

  Wire.requestFrom(MPU_ADDR, 14);

  if (Wire.available() < 14) return;

  int16_t rawAX = read16();
  int16_t rawAY = read16();
  int16_t rawAZ = read16();

  read16();

  int16_t rawGX = read16();
  int16_t rawGY = read16();
  int16_t rawGZ = read16();

  ax = rawAX / 4096.0 * 9.80665;
  ay = rawAY / 4096.0 * 9.80665;
  az = rawAZ / 4096.0 * 9.80665;

  gx = rawGX / 65.5 * PI / 180.0;
  gy = rawGY / 65.5 * PI / 180.0;
  gz = rawGZ / 65.5 * PI / 180.0;

}

// ==================================================
// MOVEMENT DETECTION
// ==================================================

void detectMovement() {

  if (!systemArmed || !mpuConnected) {

    movementStart = 0;
    movementEventRecorded = false;

    return;
  }

  float magnitude = sqrt(
    ax * ax +
    ay * ay +
    az * az
  );

  float deviation = fabs(magnitude - 9.80665);

  if (deviation > MOVEMENT_THRESHOLD) {

    if (movementStart == 0) {
      movementStart = millis();
    }

    if (millis() - movementStart >= 300 &&
        !movementEventRecorded) {

      movementWarning = true;

      movementEventRecorded = true;

      recordEvent("Suspicious movement detected");

    }

  } else {

    movementStart = 0;

    movementEventRecorded = false;

  }

}

// ==================================================
// GPS
// ==================================================

void initializeGPS() {

  Serial.println("\nGPS INITIALIZATION");

  GPS.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX);

}

void readGPSData() {

  while (GPS.available()) {

    char c = GPS.read();

    gps.encode(c);

    lastGPSData = millis();

  }

  gpsConnected = (millis() - lastGPSData < 3000);

  gpsFix =
    gps.location.isValid() &&
    gps.location.age() < 5000;

  if (gpsFix) {

    latitude = gps.location.lat();

    longitude = gps.location.lng();

  }

  if (gps.hdop.isValid()) {
    hdop = gps.hdop.hdop();
  }

  if (gps.satellites.isValid()) {
    satellites = gps.satellites.value();
  }

}

// ==================================================
// RFID AUTHORIZATION
// ==================================================

bool checkAuthorized(String uid) {

  for (int i = 0; i < authorizedCount; i++) {

    if (uid.equalsIgnoreCase(authorizedUIDs[i])) {

      return true;

    }

  }

  return false;

}

// ==================================================
// RFID INITIALIZATION
// ==================================================

void initializeRFID() {

  Serial.println("\nRFID INITIALIZATION");

  SPI.begin(18, 19, 23, RFID_SS);

  rfid.PCD_Init();

  delay(100);

  byte version =
    rfid.PCD_ReadRegister(MFRC522::VersionReg);

  Serial.print("RC522 VERSION: 0x");

  Serial.println(version, HEX);

  rfidConnected =
    (version != 0x00 && version != 0xFF);

  Serial.println(
    rfidConnected ?
    "RFID READY" :
    "RFID NOT DETECTED"
  );

}

// ==================================================
// SECURITY STATE UPDATE
// ==================================================

void updateSecurityStatus() {

  if (tamperAlert) {

    securityStatus = "TAMPER_ALERT";

  }

  else if (unauthorizedAlert || movementWarning) {

    securityStatus = "WARNING";

  }

  else if (!systemArmed) {

    securityStatus = "DISARMED";

  }

  else {

    securityStatus = "SAFE";

  }

}

// ==================================================
// RFID CARD HANDLING
// ==================================================

void readRFID() {

  if (!rfidConnected) return;

  if (millis() - lastRFIDScan < RFID_COOLDOWN) {
    return;
  }

  if (!rfid.PICC_IsNewCardPresent()) return;

  if (!rfid.PICC_ReadCardSerial()) return;

  String uid = "";

  for (byte i = 0; i < rfid.uid.size; i++) {

    if (rfid.uid.uidByte[i] < 0x10) {
      uid += "0";
    }

    uid += String(rfid.uid.uidByte[i], HEX);

    if (i < rfid.uid.size - 1) {
      uid += " ";
    }

  }

  uid.toUpperCase();

  lastRFIDScan = millis();

  lastTagId = uid;

  rfidAuthorized = checkAuthorized(uid);

  Serial.println("\n========== RFID SCAN ==========");

  Serial.print("UID: ");
  Serial.println(uid);

  // --------------------------------
  // UNAUTHORIZED CARD
  // --------------------------------

  if (!rfidAuthorized) {

    rfidEvent = "unauthorized";

    unauthorizedAlert = true;

    recordEvent("Unauthorized RFID card detected: " + uid);

    Serial.println("ACCESS DENIED");

  }

  // --------------------------------
  // AUTHORIZED CARD
  // --------------------------------

  else {

    rfidEvent = "authorized";

    Serial.println("CARD AUTHORIZED");

    // ARMED -> DISARM

    if (systemArmed) {

      systemArmed = false;

      tamperAlert = false;
      unauthorizedAlert = false;
      movementWarning = false;

      recordEvent("Owner authorized access - System disarmed");

      Serial.println("SYSTEM DISARMED");

    }

    // DISARMED -> ARM

    else {

      if (reedClosed) {

        systemArmed = true;

        tamperAlert = false;
        unauthorizedAlert = false;
        movementWarning = false;

        movementStart = 0;
        movementEventRecorded = false;

        recordEvent("Owner authorized - System armed");

        Serial.println("SYSTEM ARMED");

      }

      else {

        recordEvent(
          "Arming rejected - Reed switch is OPEN"
        );

        Serial.println("CANNOT ARM: CLOSE THE ASSET FIRST");

      }

    }

  }

  updateSecurityStatus();

  Serial.println("SECURITY STATUS: " + securityStatus);

  Serial.println("===============================");

  rfid.PICC_HaltA();

  rfid.PCD_StopCrypto1();

}

// ==================================================
// REED SWITCH
// ==================================================

void readReedSwitch() {

  // NC reed switch with INPUT_PULLUP:
  // LOW = magnet near / CLOSED
  // HIGH = magnet away / OPEN
  bool rawReedClosed = (digitalRead(REED_PIN) == LOW);

  // Start or restart the debounce timer whenever the raw input changes.
  if (rawReedClosed != reedCandidateClosed) {
    reedCandidateClosed = rawReedClosed;
    reedCandidateSince = millis();
  }

  // Accept the new state only after it remains stable for the debounce time.
  if (reedCandidateClosed != reedClosed &&
      millis() - reedCandidateSince >= REED_DEBOUNCE_MS) {

    bool oldReedClosed = reedClosed;
    reedClosed = reedCandidateClosed;

    // Record only a confirmed CLOSED -> OPEN transition.
    if (oldReedClosed && !reedClosed) {

      if (systemArmed) {
        tamperAlert = true;
        recordEvent("TAMPER ALERT - Asset opened while armed");
        Serial.println("SECURITY STATUS: TAMPER ALERT");
      }
      else {
        recordEvent("Asset opened while system disarmed");
      }
    }

    if (!oldReedClosed && reedClosed) {
      Serial.println("REED SWITCH: CLOSED");
    }
    else if (oldReedClosed && !reedClosed) {
      Serial.println("REED SWITCH: OPEN");
    }
  }

  updateSecurityStatus();

}

// ==================================================
// TELEMETRY JSON
// ==================================================

String generateJSON() {

  String json = "{";

  json += "\"deviceId\":\"" + String(deviceId) + "\",";

  json += "\"timestamp\":" + String(millis()) + ",";

  json += "\"systemArmed\":";
  json += systemArmed ? "true," : "false,";

  json += "\"sensors\":{";

  // MPU

  json += "\"mpu6050\":{";

  json += "\"status\":\"";
  json += mpuConnected ? "active" : "unavailable";
  json += "\",";

  json += "\"ax\":" + String(ax, 4) + ",";
  json += "\"ay\":" + String(ay, 4) + ",";
  json += "\"az\":" + String(az, 4) + ",";

  json += "\"gx\":" + String(gx, 4) + ",";
  json += "\"gy\":" + String(gy, 4) + ",";
  json += "\"gz\":" + String(gz, 4);

  json += "},";

  // GPS

  json += "\"gps\":{";

  String gpsStatus = gpsFix ? "fix" :
                     gpsConnected ? "active" :
                     "unavailable";

  json += "\"status\":\"" + gpsStatus + "\",";

  json += "\"fix\":";
  json += gpsFix ? "true," : "false,";

  json += "\"lat\":";
  json += gpsFix ? String(latitude, 6) : "null";
  json += ",";

  json += "\"lng\":";
  json += gpsFix ? String(longitude, 6) : "null";
  json += ",";

  json += "\"hdop\":" + String(hdop, 2) + ",";

  json += "\"satellites\":" + String(satellites);

  json += "},";

  // RFID

  json += "\"rfid\":{";

  json += "\"status\":\"";
  json += rfidConnected ? "ready" : "unavailable";
  json += "\",";

  json += "\"lastTagId\":\"" + lastTagId + "\",";

  json += "\"authorized\":";
  json += rfidAuthorized ? "true," : "false,";

  json += "\"event\":\"" + rfidEvent + "\"";

  json += "},";

  // REED

  json += "\"reedSwitch\":{";

  json += "\"status\":\"active\",";

  json += "\"state\":\"";
  json += reedClosed ? "closed" : "open";
  json += "\"";

  json += "}";

  json += "},";

  // SECURITY

  json += "\"security\":{";

  json += "\"status\":\"" + securityStatus + "\",";

  json += "\"lastEvent\":\"" + lastSecurityEvent + "\",";

  json += "\"unauthorizedAccess\":";
  json += unauthorizedAlert ? "true," : "false,";

  json += "\"movementWarning\":";
  json += movementWarning ? "true," : "false";

  json += "},";

  // ML PLACEHOLDER

  json += "\"ml\":{";

  json += "\"modelStatus\":\"not_connected\",";
  json += "\"activity\":null,";
  json += "\"confidence\":null";

  json += "},";

  // EVENTS

  json += "\"events\":{";

  json += "\"tamperDetected\":";
  // A comma is required after BOTH true and false because history follows.
  json += tamperAlert ? "true," : "false,";

  json += "\"history\":[";

  for (int i = 0; i < eventCount; i++) {

    json += "\"" + eventHistory[i] + "\"";

    if (i < eventCount - 1) {
      json += ",";
    }

  }

  json += "]";

  json += "}";

  json += "}";

  return json;

}

// ==================================================
// HTTP
// ==================================================

void handleTelemetry() {

  server.sendHeader(
    "Access-Control-Allow-Origin",
    "*"
  );

  server.send(
    200,
    "application/json",
    generateJSON()
  );

}

void handleOptions() {

  server.sendHeader(
    "Access-Control-Allow-Origin",
    "*"
  );

  server.sendHeader(
    "Access-Control-Allow-Methods",
    "GET, OPTIONS"
  );

  server.sendHeader(
    "Access-Control-Allow-Headers",
    "Content-Type"
  );

  server.send(204);

}

// ==================================================
// WIFI
// ==================================================

void initializeWiFi() {

  Serial.println("\nWIFI CONNECTION");

  WiFi.begin(ssid, password);

  unsigned long startTime = millis();

  while (WiFi.status() != WL_CONNECTED &&
         millis() - startTime < 20000) {

    delay(500);

    Serial.print(".");

  }

  if (WiFi.status() == WL_CONNECTED) {

    Serial.println("\nWIFI CONNECTED");

    Serial.print("ESP32 IP: ");

    Serial.println(WiFi.localIP());

    server.on(
      "/api/telemetry",
      HTTP_GET,
      handleTelemetry
    );

    server.on(
      "/api/telemetry",
      HTTP_OPTIONS,
      handleOptions
    );

    server.begin();

    Serial.println("HTTP SERVER STARTED");

  }

  else {

    Serial.println("\nWIFI CONNECTION FAILED");

  }

}

// ==================================================
// SETUP
// ==================================================

void setup() {

  Serial.begin(115200);

  delay(1000);

  Serial.println("\n=================================");
  Serial.println(" AAPD RFID SECURITY SYSTEM V2.1");
  Serial.println("=================================");

  Wire.begin(SDA_PIN, SCL_PIN);

  initializeMPU();

  initializeGPS();

  initializeRFID();

  pinMode(REED_PIN, INPUT_PULLUP);

  // Initialize both stable and candidate states from the actual pin level.
  reedClosed = (digitalRead(REED_PIN) == LOW);
  reedCandidateClosed = reedClosed;
  reedCandidateSince = millis();

  Serial.print("INITIAL REED STATE: ");

  Serial.println(reedClosed ? "CLOSED" : "OPEN");

  recordEvent("System initialized - DISARMED");

  initializeWiFi();

  updateSecurityStatus();

  Serial.println("\nSYSTEM READY");

  Serial.println("Scan authorized RFID card to ARM.");

}

// ==================================================
// LOOP
// ==================================================

void loop() {

  readGPSData();

  if (millis() - lastMPURead >= 100) {

    readMPUData();

    lastMPURead = millis();

    detectMovement();

  }

  readReedSwitch();

  readRFID();

  updateSecurityStatus();

  server.handleClient();

}
#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <SPI.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <MFRC522.h>
#include <math.h>

// ==================================================
// WIFI CONFIGURATION
// ==================================================

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

WebServer server(80);

// ==================================================
// DEVICE CONFIGURATION
// ==================================================

const char* deviceId = "AAPD-ESP32-01";

// ==================================================
// MPU6500 CONFIGURATION
// ==================================================

#define MPU_ADDR 0x68

#define SDA_PIN 21
#define SCL_PIN 22

bool mpuConnected = false;

float ax = 0, ay = 0, az = 0;
float gx = 0, gy = 0, gz = 0;

// ==================================================
// GPS CONFIGURATION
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
// RFID CONFIGURATION
// ==================================================

#define RFID_SS 5
#define RFID_RST 27

MFRC522 rfid(RFID_SS, RFID_RST);

bool rfidConnected = false;

String lastTagId = "";
String rfidEvent = "none";

bool rfidAuthorized = false;

// REPLACE THIS WITH YOUR ACTUAL CARD UID
const char* authorizedUIDs[] = {
  "10 65 C8 56"
};

const int authorizedCount =
  sizeof(authorizedUIDs) / sizeof(authorizedUIDs[0]);

// ==================================================
// REED SWITCH CONFIGURATION
// ==================================================

#define REED_PIN 32

bool reedClosed = false;

// ==================================================
// SYSTEM VARIABLES
// ==================================================

bool systemArmed = true;

unsigned long lastMPURead = 0;
unsigned long lastSerialPrint = 0;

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

// ==================================================
// MPU INITIALIZATION
// ==================================================

void initializeMPU() {

  Serial.println("\n========== MPU6500 TEST ==========");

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

    Serial.println("MPU6500: ACTIVE");

  } else {

    mpuConnected = false;

    Serial.println("MPU6500: NOT DETECTED");
  }
}

// ==================================================
// MPU DATA READING
// ==================================================

int16_t read16() {

  int16_t value = Wire.read() << 8;
  value |= Wire.read();

  return value;
}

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

  read16(); // Temperature

  int16_t rawGX = read16();
  int16_t rawGY = read16();
  int16_t rawGZ = read16();

  ax = (rawAX / 4096.0) * 9.80665;
  ay = (rawAY / 4096.0) * 9.80665;
  az = (rawAZ / 4096.0) * 9.80665;

  gx = (rawGX / 65.5) * PI / 180.0;
  gy = (rawGY / 65.5) * PI / 180.0;
  gz = (rawGZ / 65.5) * PI / 180.0;
}

// ==================================================
// GPS INITIALIZATION
// ==================================================

void initializeGPS() {

  Serial.println("\n========== GPS TEST ==========");

  GPS.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX);

  Serial.println("GPS SERIAL STARTED");
  Serial.println("Waiting for GPS data...");
}

// ==================================================
// GPS DATA READING
// ==================================================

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
// RFID AUTHORIZATION CHECK
// ==================================================

bool checkAuthorized(String uid) {

  for (int i = 0; i < authorizedCount; i++) {

    String allowedUID = authorizedUIDs[i];

    if (uid.equalsIgnoreCase(allowedUID)) {

      return true;
    }
  }

  return false;
}

// ==================================================
// RFID INITIALIZATION
// ==================================================

void initializeRFID() {

  Serial.println("\n========== RFID RC522 TEST ==========");

  SPI.begin(18, 19, 23, RFID_SS);

  rfid.PCD_Init();

  delay(100);

  byte version = rfid.PCD_ReadRegister(
    MFRC522::VersionReg
  );

  Serial.print("RC522 VERSION: 0x");
  Serial.println(version, HEX);

  if (version != 0x00 && version != 0xFF) {

    rfidConnected = true;

    Serial.println("RFID RC522: INITIALIZED");
    Serial.println("Waiting for RFID card...");

  } else {

    rfidConnected = false;

    Serial.println("RFID RC522: NOT DETECTED");
  }
}

// ==================================================
// RFID CARD READING
// ==================================================

void readRFID() {

  if (!rfidConnected) return;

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

  lastTagId = uid;

  rfidAuthorized = checkAuthorized(uid);

  if (rfidAuthorized) {

    rfidEvent = "authorized";

  } else {

    rfidEvent = "unauthorized";
  }

  Serial.println("\n========== RFID CARD DETECTED ==========");

  Serial.print("UID: ");
  Serial.println(uid);

  Serial.print("AUTHORIZATION: ");

  if (rfidAuthorized) {
    Serial.println("AUTHORIZED");
  } else {
    Serial.println("UNAUTHORIZED");
  }

  Serial.println("========================================");

  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();
}

// ==================================================
// REED SWITCH READING
// ==================================================

void readReedSwitch() {

  int state = digitalRead(REED_PIN);

  reedClosed = (state == LOW);
}

// ==================================================
// TELEMETRY JSON
// ==================================================

String generateJSON() {

  String json = "{";

  json += "\"deviceId\":\"";
  json += deviceId;
  json += "\",";

  json += "\"timestamp\":";
  json += millis();
  json += ",";

  json += "\"systemArmed\":";
  json += systemArmed ? "true" : "false";
  json += ",";

  // ---------------- MPU6500 ----------------

  json += "\"sensors\":{";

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

  // ---------------- GPS ----------------

  json += "\"gps\":{";

  String gpsStatus = gpsFix ? "fix" :
                     gpsConnected ? "active" :
                     "unavailable";

  json += "\"status\":\"" + gpsStatus + "\",";

  json += "\"fix\":";
  json += gpsFix ? "true" : "false";
  json += ",";

  json += "\"lat\":";
  json += gpsFix ? String(latitude, 6) : "null";
  json += ",";

  json += "\"lng\":";
  json += gpsFix ? String(longitude, 6) : "null";
  json += ",";

  json += "\"hdop\":" + String(hdop, 2) + ",";
  json += "\"satellites\":" + String(satellites);

  json += "},";

  // ---------------- RFID ----------------

  json += "\"rfid\":{";

  json += "\"status\":\"";
  json += rfidConnected ? "ready" : "unavailable";
  json += "\",";

  json += "\"lastTagId\":\"";
  json += lastTagId;
  json += "\",";

  json += "\"authorized\":";
  json += rfidAuthorized ? "true" : "false";
  json += ",";

  json += "\"event\":\"";
  json += rfidEvent;
  json += "\"";

  json += "},";

  // ---------------- REED SWITCH ----------------

  json += "\"reedSwitch\":{";

  json += "\"status\":\"active\",";

  json += "\"state\":\"";
  json += reedClosed ? "closed" : "open";
  json += "\"";

  json += "}";

  json += "},";

  // ---------------- ML ----------------

  json += "\"ml\":{";

  json += "\"modelStatus\":\"not_connected\",";
  json += "\"activity\":null,";
  json += "\"confidence\":null";

  json += "},";

  // ---------------- EVENTS ----------------

  bool tamperDetected =
    (systemArmed && !reedClosed) ||
    (rfidEvent == "unauthorized");

  json += "\"events\":{";

  json += "\"tamperDetected\":";
  json += tamperDetected ? "true" : "false";

  json += "}";

  json += "}";

  return json;
}

// ==================================================
// HTTP SERVER
// ==================================================

void handleTelemetry() {

  server.sendHeader("Access-Control-Allow-Origin", "*");

  server.send(
    200,
    "application/json",
    generateJSON()
  );
}

void handleOptions() {

  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");

  server.send(204);
}

// ==================================================
// WIFI INITIALIZATION
// ==================================================

void initializeWiFi() {

  Serial.println("\n========== WIFI CONNECTION ==========");

  WiFi.begin(ssid, password);

  Serial.print("Connecting");

  unsigned long startTime = millis();

  while (WiFi.status() != WL_CONNECTED &&
         millis() - startTime < 20000) {

    delay(500);

    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {

    Serial.println("\nWIFI CONNECTED");

    Serial.print("ESP32 IP ADDRESS: ");
    Serial.println(WiFi.localIP());

    server.on("/api/telemetry", HTTP_GET, handleTelemetry);
    server.on("/api/telemetry", HTTP_OPTIONS, handleOptions);

    server.begin();

    Serial.println("HTTP SERVER STARTED");
    Serial.println("Telemetry endpoint ready");

  } else {

    Serial.println("\nWIFI CONNECTION FAILED");
  }
}

// ==================================================
// SERIAL STATUS DISPLAY
// ==================================================

void printSensorStatus() {

  Serial.println("\n========== SENSOR STATUS ==========");

  Serial.print("MPU6500: ");
  Serial.println(mpuConnected ? "ACTIVE" : "NOT CONNECTED");

  Serial.print("GPS: ");

  if (gpsFix) {
    Serial.println("FIX ACQUIRED");
  } else if (gpsConnected) {
    Serial.println("ACTIVE - WAITING FOR FIX");
  } else {
    Serial.println("UNAVAILABLE");
  }

  Serial.print("GPS SATELLITES: ");
  Serial.println(satellites);

  Serial.print("GPS HDOP: ");
  Serial.println(hdop);

  Serial.print("RFID: ");
  Serial.println(rfidConnected ? "READY" : "NOT CONNECTED");

  Serial.print("LAST RFID UID: ");
  Serial.println(lastTagId);

  Serial.print("RFID EVENT: ");
  Serial.println(rfidEvent);

  Serial.print("REED SWITCH: ");
  Serial.println(reedClosed ? "CLOSED" : "OPEN");

  Serial.println("===================================");
}

// ==================================================
// SETUP
// ==================================================

void setup() {

  Serial.begin(115200);

  delay(1000);

  Serial.println("\n\n");
  Serial.println("==================================");
  Serial.println(" AAPD INTEGRATED SENSOR SYSTEM");
  Serial.println("==================================");

  // I2C
  Wire.begin(SDA_PIN, SCL_PIN);

  initializeMPU();

  // GPS
  initializeGPS();

  // RFID
  initializeRFID();

  // Reed switch
  pinMode(REED_PIN, INPUT_PULLUP);

  Serial.println("\nREED SWITCH INITIALIZED");

  // WiFi
  initializeWiFi();

  Serial.println("\nSYSTEM INITIALIZATION COMPLETE");
}

// ==================================================
// MAIN LOOP
// ==================================================

void loop() {

  // GPS
  readGPSData();

  // MPU
  if (millis() - lastMPURead >= 100) {

    readMPUData();

    lastMPURead = millis();
  }

  // RFID
  readRFID();

  // Reed switch
  readReedSwitch();

  // HTTP
  server.handleClient();

  // Serial status
  if (millis() - lastSerialPrint >= 2000) {

    printSensorStatus();

    lastSerialPrint = millis();
  }
}
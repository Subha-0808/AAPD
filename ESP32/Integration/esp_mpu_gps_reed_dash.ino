#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <math.h>

// ---------------- WIFI ----------------

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// ---------------- SERVER ----------------

WebServer server(80);

// ---------------- MPU6500 ----------------

#define MPU_ADDR 0x68

#define WHO_AM_I_REG 0x75
#define PWR_MGMT_1   0x6B
#define SMPLRT_DIV   0x19
#define CONFIG_REG   0x1A
#define GYRO_CONFIG  0x1B
#define ACCEL_CONFIG 0x1C
#define ACCEL_XOUT_H 0x3B

bool mpuConnected = false;

float ax, ay, az;
float gx, gy, gz;

// ---------------- GPS ----------------

HardwareSerial GPS(2);
TinyGPSPlus gps;

#define GPS_RX 16
#define GPS_TX 17

unsigned long lastGPSByteTime = 0;

float latitude = 0;
float longitude = 0;
float hdopValue = 99.99;

int satellites = 0;

bool gpsFix = false;
bool gpsConnected = false;

// ---------------- REED SWITCH ----------------

#define REED_PIN 25

bool reedOpen = false;

int reedRawState = HIGH;
int reedStableState = HIGH;

unsigned long reedLastChange = 0;

const unsigned long REED_DEBOUNCE = 50;

// ---------------- I2C FUNCTIONS ----------------

bool writeRegister(byte reg, byte value) {

  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(value);

  return Wire.endTransmission() == 0;
}

bool readRegisters(byte reg, byte* buffer, byte count) {

  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);

  if (Wire.endTransmission(false) != 0) {
    return false;
  }

  byte received = Wire.requestFrom(
    (uint8_t)MPU_ADDR,
    count
  );

  if (received != count) {
    return false;
  }

  for (byte i = 0; i < count; i++) {
    buffer[i] = Wire.read();
  }

  return true;
}

// ---------------- INITIALIZE MPU6500 ----------------

void initializeMPU() {

  Serial.println("\nInitializing MPU sensor...");

  byte identity = 0;

  if (!readRegisters(WHO_AM_I_REG, &identity, 1)) {
    Serial.println("Unable to read sensor identity!");
    return;
  }

  Serial.print("WHO_AM_I: 0x");
  Serial.println(identity, HEX);

  if (identity != 0x70) {
    Serial.println("Expected MPU6500 identity not found!");
    return;
  }

  Serial.println("MPU6500 identity confirmed!");

  writeRegister(PWR_MGMT_1, 0x01);
  delay(100);

  writeRegister(SMPLRT_DIV, 9);
  writeRegister(CONFIG_REG, 0x03);
  writeRegister(GYRO_CONFIG, 0x08);
  writeRegister(ACCEL_CONFIG, 0x10);

  delay(100);

  mpuConnected = true;

  Serial.println("MPU6500 initialized successfully!");
}

// ---------------- READ MPU DATA ----------------

bool readMPUData() {

  byte data[14];

  if (!readRegisters(ACCEL_XOUT_H, data, 14)) {
    return false;
  }

  int16_t rawAX = (int16_t)((data[0] << 8) | data[1]);
  int16_t rawAY = (int16_t)((data[2] << 8) | data[3]);
  int16_t rawAZ = (int16_t)((data[4] << 8) | data[5]);

  int16_t rawGX = (int16_t)((data[8] << 8) | data[9]);
  int16_t rawGY = (int16_t)((data[10] << 8) | data[11]);
  int16_t rawGZ = (int16_t)((data[12] << 8) | data[13]);

  ax = (rawAX / 4096.0) * 9.80665;
  ay = (rawAY / 4096.0) * 9.80665;
  az = (rawAZ / 4096.0) * 9.80665;

  gx = (rawGX / 65.5) * (PI / 180.0);
  gy = (rawGY / 65.5) * (PI / 180.0);
  gz = (rawGZ / 65.5) * (PI / 180.0);

  return true;
}

// ---------------- PROCESS GPS DATA ----------------

void processGPS() {

  while (GPS.available()) {

    char c = GPS.read();

    lastGPSByteTime = millis();

    gps.encode(c);
  }

  gpsConnected = (
    lastGPSByteTime != 0 &&
    millis() - lastGPSByteTime < 3000
  );

  gpsFix = (
    gps.location.isValid() &&
    gps.location.age() < 5000
  );

  if (gpsFix) {

    latitude = gps.location.lat();
    longitude = gps.location.lng();
  }

  if (gps.satellites.isValid()) {
    satellites = gps.satellites.value();
  } else {
    satellites = 0;
  }

  if (gps.hdop.isValid()) {
    hdopValue = gps.hdop.hdop();
  } else {
    hdopValue = 99.99;
  }

  static unsigned long lastPrint = 0;

  if (millis() - lastPrint >= 2000) {

    lastPrint = millis();

    Serial.println("\n--------- GPS DIAGNOSTICS ---------");

    Serial.print("Characters received: ");
    Serial.println(gps.charsProcessed());

    Serial.print("Sentences with checksum errors: ");
    Serial.println(gps.failedChecksum());

    Serial.print("Valid GPS sentences: ");
    Serial.println(gps.passedChecksum());

    Serial.print("GPS data parser status: ");

    if (gps.charsProcessed() == 0) {
      Serial.println("No data received");
    }
    else if (gps.passedChecksum() == 0) {
      Serial.println("No valid NMEA sentences yet");
    }
    else {
      Serial.println("Valid NMEA data received");
    }

    Serial.print("GPS Fix: ");
    Serial.println(gpsFix ? "YES" : "NO");

    Serial.print("Satellites: ");
    Serial.println(satellites);

    Serial.print("HDOP: ");
    Serial.println(hdopValue);

    if (gpsFix) {

      Serial.print("Latitude: ");
      Serial.println(latitude, 6);

      Serial.print("Longitude: ");
      Serial.println(longitude, 6);
    }

    Serial.println("-----------------------------------");
  }
}

// ---------------- PROCESS REED SWITCH ----------------

void processReedSwitch() {

  int currentState = digitalRead(REED_PIN);

  if (currentState != reedRawState) {

    reedRawState = currentState;

    reedLastChange = millis();
  }

  if (millis() - reedLastChange >= REED_DEBOUNCE) {

    reedStableState = reedRawState;
  }

  // NC switch:
  // LOW  = CLOSED = Magnet near
  // HIGH = OPEN = Magnet far

  reedOpen = (reedStableState == HIGH);
}

// ---------------- TELEMETRY API ----------------

void handleTelemetry() {

  processGPS();
  processReedSwitch();

  bool sensorOK = mpuConnected && readMPUData();

  String json = "{";

  json += "\"deviceId\":\"AAPD-ESP32-01\",";
  json += "\"timestamp\":\"" + String(millis()) + "\",";
  json += "\"systemArmed\":false,";

  json += "\"sensors\":{";

  // MPU6500

  json += "\"mpu6050\":{";

  if (sensorOK) {

    json += "\"status\":\"active\",";
    json += "\"ax\":" + String(ax, 4) + ",";
    json += "\"ay\":" + String(ay, 4) + ",";
    json += "\"az\":" + String(az, 4) + ",";
    json += "\"gx\":" + String(gx, 4) + ",";
    json += "\"gy\":" + String(gy, 4) + ",";
    json += "\"gz\":" + String(gz, 4);

  } else {

    json += "\"status\":\"unavailable\",";
    json += "\"ax\":null,";
    json += "\"ay\":null,";
    json += "\"az\":null,";
    json += "\"gx\":null,";
    json += "\"gy\":null,";
    json += "\"gz\":null";
  }

  json += "},";

  // GPS

  json += "\"gps\":{";

  json += "\"status\":\"";
  json += gpsConnected ? "active" : "unavailable";
  json += "\",";

  json += "\"fix\":";
  json += gpsFix ? "true" : "false";
  json += ",";

  json += "\"lat\":";

  if (gpsFix) {
    json += String(latitude, 6);
  } else {
    json += "null";
  }

  json += ",";

  json += "\"lng\":";

  if (gpsFix) {
    json += String(longitude, 6);
  } else {
    json += "null";
  }

  json += ",";

  json += "\"accuracyMeters\":null,";
  json += "\"satellites\":" + String(satellites) + ",";
  json += "\"hdop\":" + String(hdopValue, 2);

  json += "},";

  // RFID

  json += "\"rfid\":{\"status\":\"not_connected\"},";

  // REED SWITCH

  json += "\"reedSwitch\":{";

  json += "\"state\":\"";
  json += reedOpen ? "open" : "closed";
  json += "\"}";

  json += "},";

  // ML

  json += "\"ml\":{";

  json += "\"modelStatus\":\"not_connected\",";
  json += "\"activity\":null,";
  json += "\"confidence\":null";

  json += "},";

  // EVENTS

  json += "\"events\":{\"tamperDetected\":false}";

  json += "}";

  server.sendHeader("Access-Control-Allow-Origin", "*");

  server.send(200, "application/json", json);
}

// ---------------- SETUP ----------------

void setup() {

  Serial.begin(115200);

  // Initialize reed switch

  pinMode(REED_PIN, INPUT_PULLUP);

  reedRawState = digitalRead(REED_PIN);
  reedStableState = reedRawState;

  Serial.println("Reed switch initialized!");

  // Initialize I2C

  Wire.begin(21, 22);
  Wire.setClock(100000);

  // Initialize MPU6500

  initializeMPU();

  // Initialize GPS

  Serial.println("\nInitializing NEO-6M GPS...");

  GPS.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX);

  Serial.println("GPS UART initialized!");

  // Connect WiFi

  Serial.println("\nConnecting to hotspot...");

  WiFi.begin(ssid, password);

  while (WiFi.status() != WL_CONNECTED) {

    delay(500);
    Serial.print(".");
  }

  Serial.println("\nWiFi Connected!");

  Serial.print("ESP32 IP Address: ");
  Serial.println(WiFi.localIP());

  // Start HTTP server

  server.on("/api/telemetry", HTTP_GET, handleTelemetry);

  server.begin();

  Serial.println("HTTP Server Started!");
  Serial.println("Telemetry endpoint ready!");
}

// ---------------- LOOP ----------------

void loop() {

  processGPS();

  processReedSwitch();

  server.handleClient();
}
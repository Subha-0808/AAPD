#include <Wire.h>

// ==========================================
// AAPD MPU6500 DATA COLLECTION FIRMWARE
// ==========================================

#define MPU_ADDR 0x68

#define SDA_PIN 21
#define SCL_PIN 22

#define SAMPLE_INTERVAL_US 10000  // 100 Hz

#define ACCEL_SCALE 2048.0        // +/-16g
#define GYRO_SCALE 32.8            // +/-1000 degrees/sec

#define CALIBRATION_SAMPLES 2000

float gxOffset = 0;
float gyOffset = 0;
float gzOffset = 0;

bool mpuReady = false;
bool recording = false;

String currentLabel = "";

unsigned long lastSampleTime = 0;
unsigned long recordingStartTime = 0;

unsigned long sampleCount = 0;

// ==========================================
// REGISTER WRITE
// ==========================================

bool writeRegister(byte reg, byte value) {

  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(value);

  return Wire.endTransmission() == 0;
}

// ==========================================
// REGISTER READ
// ==========================================

bool readRegisters(byte reg, byte* buffer, byte length) {

  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);

  if (Wire.endTransmission(false) != 0) {
    return false;
  }

  byte received = Wire.requestFrom(MPU_ADDR, length, true);

  if (received != length) {
    return false;
  }

  for (byte i = 0; i < length; i++) {
    buffer[i] = Wire.read();
  }

  return true;
}

// ==========================================
// READ RAW GYROSCOPE
// ==========================================

bool readRawGyroscope(int16_t &gx, int16_t &gy, int16_t &gz) {

  byte data[6];

  if (!readRegisters(0x43, data, 6)) {
    return false;
  }

  gx = (int16_t)((data[0] << 8) | data[1]);
  gy = (int16_t)((data[2] << 8) | data[3]);
  gz = (int16_t)((data[4] << 8) | data[5]);

  return true;
}

// ==========================================
// GYROSCOPE CALIBRATION
// ==========================================

bool calibrateGyroscope() {

  long sumX = 0;
  long sumY = 0;
  long sumZ = 0;

  int validSamples = 0;

  Serial.println("Keep MPU6500 completely stationary...");
  delay(2000);

  for (int i = 0; i < CALIBRATION_SAMPLES; i++) {

    int16_t gx, gy, gz;

    if (readRawGyroscope(gx, gy, gz)) {

      sumX += gx;
      sumY += gy;
      sumZ += gz;

      validSamples++;
    }

    delay(3);
  }

  if (validSamples < CALIBRATION_SAMPLES * 0.95) {

    Serial.println("CALIBRATION_FAILED");
    return false;
  }

  gxOffset = (float)sumX / validSamples;
  gyOffset = (float)sumY / validSamples;
  gzOffset = (float)sumZ / validSamples;

  Serial.println("CALIBRATION_COMPLETE");

  Serial.print("GX Offset: ");
  Serial.println(gxOffset);

  Serial.print("GY Offset: ");
  Serial.println(gyOffset);

  Serial.print("GZ Offset: ");
  Serial.println(gzOffset);

  return true;
}

// ==========================================
// INITIALIZE MPU6500
// ==========================================

bool initializeMPU() {

  byte identity;

  if (!readRegisters(0x75, &identity, 1)) {
    return false;
  }

  Serial.print("WHO_AM_I: 0x");
  Serial.println(identity, HEX);

  if (identity != 0x70 && identity != 0x71 &&
      identity != 0x68) {
    return false;
  }

  // Wake sensor
  if (!writeRegister(0x6B, 0x01)) return false;

  delay(100);

  // Sample divider: 100 Hz with 1 kHz gyro output
  if (!writeRegister(0x19, 9)) return false;

  // DLPF configuration
  if (!writeRegister(0x1A, 0x03)) return false;

  // Gyroscope +/-1000 degrees/sec
  if (!writeRegister(0x1B, 0x10)) return false;

  // Accelerometer +/-16g
  if (!writeRegister(0x1C, 0x18)) return false;

  delay(100);

  return true;
}

// ==========================================
// READ SIX SENSOR AXES
// ==========================================

bool readMPU(float &ax, float &ay, float &az,
             float &gx, float &gy, float &gz) {

  byte data[14];

  if (!readRegisters(0x3B, data, 14)) {
    return false;
  }

  int16_t rawAX = (int16_t)((data[0] << 8) | data[1]);
  int16_t rawAY = (int16_t)((data[2] << 8) | data[3]);
  int16_t rawAZ = (int16_t)((data[4] << 8) | data[5]);

  int16_t rawGX = (int16_t)((data[8] << 8) | data[9]);
  int16_t rawGY = (int16_t)((data[10] << 8) | data[11]);
  int16_t rawGZ = (int16_t)((data[12] << 8) | data[13]);

  ax = (rawAX / ACCEL_SCALE) * 9.80665;
  ay = (rawAY / ACCEL_SCALE) * 9.80665;
  az = (rawAZ / ACCEL_SCALE) * 9.80665;

  gx = (rawGX - gxOffset) / GYRO_SCALE;
  gy = (rawGY - gyOffset) / GYRO_SCALE;
  gz = (rawGZ - gzOffset) / GYRO_SCALE;

  return true;
}

// ==========================================
// SERIAL COMMAND HANDLING
// ==========================================

void processCommand(String command) {

  command.trim();

  if (command == "PING") {

    Serial.println("ESP32_READY");
  }

  else if (command.startsWith("START,")) {

    if (!mpuReady) {
      Serial.println("MPU_NOT_READY");
      return;
    }

    if (recording) {
      Serial.println("ALREADY_RECORDING");
      return;
    }

    currentLabel = command.substring(6);
    currentLabel.trim();
    currentLabel.toUpperCase();

    if (currentLabel.length() == 0) {
      Serial.println("INVALID_LABEL");
      return;
    }

    sampleCount = 0;
    recordingStartTime = micros();
    lastSampleTime = recordingStartTime;

    recording = true;

    Serial.println("RECORDING_STARTED");
  }

  else if (command == "STOP") {

    recording = false;

    Serial.print("RECORDING_STOPPED,");
    Serial.println(sampleCount);
  }
}

// ==========================================
// SETUP
// ==========================================

void setup() {

  Serial.begin(115200);

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);

  delay(1000);

  Serial.println("AAPD_MPU_DATA_COLLECTION");

  mpuReady = initializeMPU();

  if (!mpuReady) {
    Serial.println("MPU6500_NOT_DETECTED");
    return;
  }

  if (!calibrateGyroscope()) {
    mpuReady = false;
    Serial.println("MPU6500_NOT_READY");
    return;
  }

  Serial.println("MPU6500_READY");

  Serial.println(
    "timestamp_us,label,ax,ay,az,gx,gy,gz"
  );
}

// ==========================================
// MAIN LOOP
// ==========================================

void loop() {

  if (Serial.available()) {

    String command = Serial.readStringUntil('\n');

    processCommand(command);
  }

  if (recording) {

    unsigned long now = micros();

    if ((unsigned long)(now - lastSampleTime) >=
        SAMPLE_INTERVAL_US) {

      lastSampleTime += SAMPLE_INTERVAL_US;

      float ax, ay, az;
      float gx, gy, gz;

      if (readMPU(ax, ay, az, gx, gy, gz)) {

        unsigned long timestamp = micros() -
                                  recordingStartTime;

        Serial.print(timestamp);
        Serial.print(",");
        Serial.print(currentLabel);
        Serial.print(",");

        Serial.print(ax, 4);
        Serial.print(",");
        Serial.print(ay, 4);
        Serial.print(",");
        Serial.print(az, 4);
        Serial.print(",");

        Serial.print(gx, 4);
        Serial.print(",");
        Serial.print(gy, 4);
        Serial.print(",");
        Serial.println(gz, 4);

        sampleCount++;
      }
    }
  }
}

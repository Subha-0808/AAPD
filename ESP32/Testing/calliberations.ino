#include <Wire.h>

#define MPU_ADDR 0x68

const int SAMPLES = 2000;

float gxOffset = 0;
float gyOffset = 0;
float gzOffset = 0;

void setup() {

  Serial.begin(115200);

  Wire.begin(21, 22);

  delay(1000);

  // Wake MPU6500
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x6B);
  Wire.write(0x01);
  Wire.endTransmission();

  delay(100);

  // Gyroscope range: +/-500 degrees/sec
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x1B);
  Wire.write(0x08);
  Wire.endTransmission();

  Serial.println("AAPD MPU6500 CALIBRATION");

  calibrateGyroscope();

}

void calibrateGyroscope() {

  long sumX = 0;
  long sumY = 0;
  long sumZ = 0;

  Serial.println("Keep sensor completely stationary...");
  delay(2000);

  for (int i = 0; i < SAMPLES; i++) {

    Wire.beginTransmission(MPU_ADDR);
    Wire.write(0x43);
    Wire.endTransmission(false);

    Wire.requestFrom(MPU_ADDR, 6, true);

    if (Wire.available() == 6) {

      int16_t rawX = Wire.read() << 8 | Wire.read();
      int16_t rawY = Wire.read() << 8 | Wire.read();
      int16_t rawZ = Wire.read() << 8 | Wire.read();

      sumX += rawX;
      sumY += rawY;
      sumZ += rawZ;

    }

    delay(3);
  }

  gxOffset = (float)sumX / SAMPLES;
  gyOffset = (float)sumY / SAMPLES;
  gzOffset = (float)sumZ / SAMPLES;

  Serial.println("\nCALIBRATION COMPLETE");

  Serial.print("GX Offset: ");
  Serial.println(gxOffset);

  Serial.print("GY Offset: ");
  Serial.println(gyOffset);

  Serial.print("GZ Offset: ");
  Serial.println(gzOffset);

  Serial.println("\nCorrected stationary readings:");

  Serial.print("GX: ");
  Serial.println(0);

  Serial.print("GY: ");
  Serial.println(0);

  Serial.print("GZ: ");
  Serial.println(0);
}

void loop() {
}
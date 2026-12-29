#define REED_PIN 25

void setup() {
  Serial.begin(115200);
  pinMode(REED_PIN, INPUT_PULLUP);

  Serial.println("Reed Switch Test Started");
}

void loop() {
  int state = digitalRead(REED_PIN);

  if (state == LOW) {
    Serial.println("REED SWITCH: CLOSED");
  } else {
    Serial.println("REED SWITCH: OPEN");
  }

  delay(500);
}
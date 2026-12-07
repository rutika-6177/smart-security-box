// ============================================================
// SMART SECURITY BOX - OUTER BOX ARDUINO UNO R3 SKETCH
// Purpose: Tamper switch & 74HC74 D Flip-Flop security monitor
// ============================================================
// Pin Assignments (DO NOT MODIFY):
//   Tamper / Limit Switch : D2 (INPUT_PULLUP)
//   74HC74 Q Output       : D4 (INPUT)
//   74HC74 Reset / Clear  : D8 (OUTPUT)
// ============================================================

const int switchPin = 2;
const int qPin = 4;
const int resetPin = 8;

void setup() {
  Serial.begin(9600);

  pinMode(switchPin, INPUT_PULLUP);
  pinMode(qPin, INPUT);
  pinMode(resetPin, OUTPUT);

  // Reset flip-flop
  digitalWrite(resetPin, LOW);
  delay(100);

  // Enable flip-flop
  digitalWrite(resetPin, HIGH);

  Serial.println("SMART SECURITY BOX STARTED");
}

void loop() {
  int switchState = digitalRead(switchPin);
  int qState = digitalRead(qPin);

  // Outer box status
  if (switchState == HIGH) {
    Serial.print("OUTER_BOX:OPEN");
  } else {
    Serial.print("OUTER_BOX:CLOSED");
  }

  // Security status
  if (qState == HIGH) {
    Serial.println(",SECURITY:DETECTED,Q:HIGH");
  } else {
    Serial.println(",SECURITY:NORMAL,Q:LOW");
  }

  delay(500);
}

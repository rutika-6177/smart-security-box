// ============================================================
// SMART SECURITY BOX - INNER BOX ARDUINO UNO R3 SKETCH
// Purpose: Password-based access control with 4x4 Keypad,
//          SG90 Servo gate, Buzzer feedback, and 1s Heartbeat.
// ============================================================
// Pin Assignments (DO NOT MODIFY):
//   Keypad Rows R1..R4 : D2, D3, D4, D5
//   Keypad Cols C1..C4 : D6, D7, D8, D9
//   SG90 Servo Signal  : D10
//   Buzzer             : D13
// ============================================================
// Required Arduino Libraries (install via Library Manager):
//   - Keypad (by Mark Stanley, Alexander Brevig)
//   - Servo (built into Arduino IDE)
// ============================================================
// Security Rule:
//   NEVER transmit entered keypad digits or passwords via Serial.
//   Only transmit clean machine-readable status & event lines.
// ============================================================

#include <Keypad.h>
#include <Servo.h>

const byte ROWS = 4;
const byte COLS = 4;

char keys[ROWS][COLS] = {
  {'1', '2', '3', 'A'},
  {'4', '5', '6', 'B'},
  {'7', '8', '9', 'C'},
  {'*', '0', '#', 'D'}
};

byte rowPins[ROWS] = {2, 3, 4, 5};
byte colPins[COLS] = {6, 7, 8, 9};

Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);
Servo gateServo;

const int servoPin = 10;
const int buzzerPin = 13;

const String correctPassword = "1234";
String enteredPassword = "";

const unsigned long GATE_OPEN_DURATION_MS = 5000;
const unsigned long HEARTBEAT_INTERVAL_MS = 1000;

bool gateIsOpen = false;
unsigned long gateOpenedAt = 0;
unsigned long lastHeartbeatAt = 0;

// Non-blocking millis() buzzer state machine so 1s heartbeat and
// 5s gate timer continue running during buzzer beeps.
bool buzzerActive = false;
bool buzzerPinOn = false;
int buzzerRemainingToggles = 0;
unsigned long buzzerOnMs = 0;
unsigned long buzzerOffMs = 0;
unsigned long buzzerLastToggleAt = 0;

void startBuzzerPattern(int beepCount, unsigned long onDurationMs, unsigned long offDurationMs) {
  if (beepCount <= 0) {
    return;
  }
  buzzerActive = true;
  buzzerPinOn = true;
  buzzerOnMs = onDurationMs;
  buzzerOffMs = offDurationMs;
  // Each beep has ON -> OFF; the last beep finishes when it turns OFF.
  buzzerRemainingToggles = (beepCount * 2) - 1;
  buzzerLastToggleAt = millis();
  digitalWrite(buzzerPin, HIGH);
}

void beepOnce() {
  startBuzzerPattern(1, 150, 0);
}

void beepThreeTimes() {
  startBuzzerPattern(3, 100, 100);
}

void updateBuzzer(unsigned long now) {
  if (!buzzerActive) {
    return;
  }

  unsigned long elapsed = now - buzzerLastToggleAt;
  unsigned long targetDuration = buzzerPinOn ? buzzerOnMs : buzzerOffMs;

  if (elapsed < targetDuration) {
    return;
  }

  buzzerLastToggleAt = now;
  if (buzzerPinOn) {
    digitalWrite(buzzerPin, LOW);
    buzzerPinOn = false;
    if (buzzerRemainingToggles <= 1) {
      buzzerActive = false;
      buzzerRemainingToggles = 0;
      return;
    }
    buzzerRemainingToggles--;
  } else {
    digitalWrite(buzzerPin, HIGH);
    buzzerPinOn = true;
    buzzerRemainingToggles--;
  }
}

void printHeartbeat() {
  if (gateIsOpen) {
    Serial.println("INNER_STATUS:READY,GATE:OPEN,SERVO:90");
  } else {
    Serial.println("INNER_STATUS:READY,GATE:CLOSED,SERVO:0");
  }
}

void openGate(unsigned long now) {
  gateServo.write(90);
  gateIsOpen = true;
  gateOpenedAt = now;
  Serial.println("INNER_EVENT:GATE_OPEN");
  printHeartbeat();
  lastHeartbeatAt = now;
}

void closeGate(unsigned long now) {
  gateServo.write(0);
  gateIsOpen = false;
  Serial.println("INNER_EVENT:GATE_CLOSED");
  printHeartbeat();
  lastHeartbeatAt = now;
}

void setup() {
  Serial.begin(9600);

  pinMode(buzzerPin, OUTPUT);
  digitalWrite(buzzerPin, LOW);

  gateServo.attach(servoPin);
  gateServo.write(0);
  gateIsOpen = false;

  // Short startup settle, then send initial heartbeat immediately
  delay(100);
  printHeartbeat();
  lastHeartbeatAt = millis();
}

void loop() {
  unsigned long now = millis();

  // 1. Update non-blocking buzzer pattern
  updateBuzzer(now);

  // 2. Automatically close gate 5 seconds after opening
  if (gateIsOpen && (now - gateOpenedAt >= GATE_OPEN_DURATION_MS)) {
    closeGate(now);
  }

  // 3. Send heartbeat every 1 second regardless of keypad activity
  if (now - lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) {
    printHeartbeat();
    lastHeartbeatAt = now;
  }

  // 4. Scan keypad without echoing digits or passwords over Serial
  char key = keypad.getKey();
  if (!key) {
    return;
  }

  if (key == '*') {
    enteredPassword = "";
    Serial.println("INNER_EVENT:PASSWORD_CLEARED");
    return;
  }

  if (key == '#') {
    if (enteredPassword == correctPassword) {
      enteredPassword = "";
      Serial.println("INNER_EVENT:ACCESS_GRANTED");
      beepOnce();
      openGate(now);
    } else {
      enteredPassword = "";
      Serial.println("INNER_EVENT:ACCESS_DENIED");
      beepThreeTimes();
    }
    return;
  }

  // Buffer keypad character in RAM only (limit length to avoid overflow)
  if (enteredPassword.length() < 12) {
    enteredPassword += key;
  }
}

/*
 * ============================================================================
 * CaseGuard – Smart Case Tamper Alert System (ESP32 Firmware)
 * ============================================================================
 * Hardware:
 *   - ESP32 DevKit
 *   - Red tamper switch wired between GPIO 27 and GND
 *
 * Libraries required (all included in the ESP32 Arduino Board Package):
 *   - WiFi.h
 *   - WiFiClientSecure.h
 *   - HTTPClient.h
 *   - time.h
 *
 * Instructions:
 *   1. Install the "esp32" board package by Espressif Systems in Arduino IDE.
 *   2. Update the USER CONFIGURATION section below with your Wi-Fi credentials,
 *      HTTPS backend URL, DEVICE_ID, DEVICE_SECRET, and NORMAL_PIN_STATE.
 *   3. Verify ROOT_CA_CERT matches the Root CA of your HTTPS server
 *      (ISRG Root X1 / Let's Encrypt is provided below as the default).
 *   4. Upload to ESP32 and open Serial Monitor at 115200 baud.
 * ============================================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>

// ============================================================================
// 1. USER CONFIGURATION – EDIT THESE VALUES BEFORE UPLOADING
// ============================================================================

// Your 2.4 GHz Wi-Fi network credentials (ESP32 does not support 5 GHz Wi-Fi)
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

// Your deployed HTTPS backend base URL (NO trailing slash!)
// Example: "https://caseguard-app.onrender.com"
const char* SERVER_URL    = "https://your-caseguard-server.example.com";

// Device credentials generated in the CaseGuard web dashboard
const char* DEVICE_ID     = "CASE001";
const char* DEVICE_SECRET = "PASTE_YOUR_48_CHAR_DEVICE_SECRET_HERE";

// GPIO pin connected to one terminal of the tamper switch (other terminal -> GND)
const int TAMPER_PIN = 27;

// Configurable normal switch state (with INPUT_PULLUP enabled):
//   - Set to LOW  if your switch connects GPIO 27 to GND while the case is CLOSED
//                 (typical for a Normally Open momentary switch held pressed by the lid,
//                  OR a Normally Closed switch wired so closed-lid holds circuit closed).
//   - Set to HIGH if GPIO 27 is disconnected (pulled HIGH) while the case is CLOSED,
//                 and opening the lid closes the switch to GND (reads LOW when opened).
// Always check Serial Monitor when testing the lid/switch to verify!
const int NORMAL_PIN_STATE = LOW;

// ============================================================================
// 2. HTTPS ROOT CA CERTIFICATE (ISRG Root X1 - Let's Encrypt)
// ============================================================================
// Production firmware validates TLS certificates using a trusted Root CA.
// Most free HTTPS hosts (Render, Cloudflare, Let's Encrypt, Caddy) chain to ISRG Root X1.
// If your server uses a different Root CA (e.g. Google Trust Services / DigiCert),
// replace this PEM block with your host's Root CA certificate.
const char* ROOT_CA_CERT = \
"-----BEGIN CERTIFICATE-----\n" \
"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\n" \
"jh5Xos1AnX5iItreGCc=\n" \
"-----END CERTIFICATE-----\n";

// ============================================================================
// 3. TIMING & RETRY CONSTANTS
// ============================================================================
const unsigned long DEBOUNCE_DELAY_MS       = 60;
const unsigned long WIFI_RECONNECT_MS       = 10000;
const unsigned long HEARTBEAT_INTERVAL_MS   = 45000;
const unsigned long INITIAL_RETRY_BACKOFF_MS = 2000;
const unsigned long MAX_RETRY_BACKOFF_MS    = 60000;

// ============================================================================
// 4. INTERNAL STATE VARIABLES
// ============================================================================
int lastRawReading = NORMAL_PIN_STATE;
int stablePinState = NORMAL_PIN_STATE;
unsigned long lastDebounceTime = 0;

bool initialSyncDone = false;
bool pendingEventSync = false;
unsigned long nextRetryAtMs = 0;
unsigned long currentBackoffMs = INITIAL_RETRY_BACKOFF_MS;

unsigned long lastWifiAttemptMs = 0;
unsigned long lastHeartbeatMs = 0;

// ============================================================================
// 5. HELPER FUNCTIONS
// ============================================================================

bool isCaseOpenFromPin(int pinState) {
  return pinState != NORMAL_PIN_STATE;
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  Serial.printf("[WiFi] Connecting to SSID: %s\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 15000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[WiFi] Connected! IP address: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("[WiFi] Connection timed out. Will retry in background.");
  }
}

void ensureTimeSynced() {
  time_t now = time(nullptr);
  if (now > 1700000000) {
    return; // Clock already synced
  }

  Serial.println("[NTP] Synchronizing UTC time for TLS verification...");
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");

  unsigned long start = millis();
  while (time(nullptr) < 1700000000 && millis() - start < 10000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  now = time(nullptr);
  if (now > 1700000000) {
    Serial.println("[NTP] Time synchronized.");
  } else {
    Serial.println("[NTP] Sync not ready yet; will retry automatically.");
  }
}

bool getIsoTimestamp(char* buffer, size_t len) {
  time_t now = time(nullptr);
  if (now < 1700000000) {
    return false;
  }
  struct tm timeinfo;
  gmtime_r(&now, &timeinfo);
  strftime(buffer, len, "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
  return true;
}

/**
 * Sends an authenticated HTTPS POST to either /api/device/events or /api/device/heartbeat.
 * Returns true if the server accepted the request (HTTP 2xx).
 */
bool postDevicePayload(const char* endpointPath, const char* eventType, const char* state) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[HTTPS] Skipped send: Wi-Fi disconnected.");
    return false;
  }

  ensureTimeSynced();
  if (time(nullptr) < 1700000000) {
    Serial.println("[HTTPS] Skipped send: valid UTC time required for TLS certificate check.");
    return false;
  }

  char timestamp[32];
  bool hasTime = getIsoTimestamp(timestamp, sizeof(timestamp));

  char payload[256];
  if (hasTime) {
    snprintf(
      payload,
      sizeof(payload),
      "{\"deviceId\":\"%s\",\"eventType\":\"%s\",\"state\":\"%s\",\"timestamp\":\"%s\"}",
      DEVICE_ID,
      eventType,
      state,
      timestamp
    );
  } else {
    snprintf(
      payload,
      sizeof(payload),
      "{\"deviceId\":\"%s\",\"eventType\":\"%s\",\"state\":\"%s\"}",
      DEVICE_ID,
      eventType,
      state
    );
  }

  String fullUrl = String(SERVER_URL) + String(endpointPath);

  WiFiClientSecure secureClient;
  secureClient.setCACert(ROOT_CA_CERT);
  secureClient.setTimeout(10000);

  HTTPClient http;
  if (!http.begin(secureClient, fullUrl)) {
    Serial.println("[HTTPS] http.begin() failed. Check SERVER_URL format.");
    return false;
  }

  http.setTimeout(10000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("X-Device-Secret", DEVICE_SECRET);

  Serial.printf("[HTTPS] POST %s -> %s\n", fullUrl.c_str(), payload);
  int httpCode = http.POST((uint8_t*)payload, strlen(payload));
  String responseBody = http.getString();
  http.end();

  if (httpCode >= 200 && httpCode < 300) {
    Serial.printf("[HTTPS] Success (HTTP %d): %s\n", httpCode, responseBody.c_str());
    return true;
  }

  Serial.printf("[HTTPS] Error (HTTP %d): %s\n", httpCode, responseBody.c_str());
  // Do not endlessly retry 401/400 config mistakes faster than backoff; backoff still applies
  return false;
}

void scheduleRetry() {
  pendingEventSync = true;
  nextRetryAtMs = millis() + currentBackoffMs;
  Serial.printf("[Retry] Will retry in %lu ms\n", currentBackoffMs);
  currentBackoffMs = min(currentBackoffMs * 2, MAX_RETRY_BACKOFF_MS);
}

void resetRetryBackoff() {
  pendingEventSync = false;
  currentBackoffMs = INITIAL_RETRY_BACKOFF_MS;
}

void sendCurrentStateEvent() {
  bool opened = isCaseOpenFromPin(stablePinState);
  const char* eventType = opened ? "TAMPER_OPEN" : "TAMPER_CLOSED";
  const char* stateStr  = opened ? "OPEN" : "SECURE";

  if (postDevicePayload("/api/device/events", eventType, stateStr)) {
    resetRetryBackoff();
    lastHeartbeatMs = millis();
  } else {
    scheduleRetry();
  }
}

// ============================================================================
// 6. ARDUINO SETUP & MAIN LOOP
// ============================================================================

void setup() {
  Serial.begin(115200);
  delay(400);
  Serial.println("\n==========================================");
  Serial.println(" CaseGuard ESP32 Tamper Monitor Starting");
  Serial.println("==========================================");

  pinMode(TAMPER_PIN, INPUT_PULLUP);
  stablePinState = digitalRead(TAMPER_PIN);
  lastRawReading = stablePinState;

  Serial.printf("[Switch] GPIO %d initial reading: %s -> Case is %s\n",
    TAMPER_PIN,
    stablePinState == LOW ? "LOW" : "HIGH",
    isCaseOpenFromPin(stablePinState) ? "OPEN" : "SECURE"
  );

  connectWiFi();
  if (WiFi.status() == WL_CONNECTED) {
    ensureTimeSynced();
    sendCurrentStateEvent();
    initialSyncDone = true;
  } else {
    pendingEventSync = true;
    nextRetryAtMs = millis() + INITIAL_RETRY_BACKOFF_MS;
  }
}

void loop() {
  unsigned long nowMs = millis();

  // 1. Maintain Wi-Fi connection without blocking switch monitoring
  if (WiFi.status() != WL_CONNECTED) {
    if (nowMs - lastWifiAttemptMs >= WIFI_RECONNECT_MS) {
      lastWifiAttemptMs = nowMs;
      connectWiFi();
    }
  }

  // 2. Read & debounce tamper switch on GPIO 27
  int reading = digitalRead(TAMPER_PIN);
  if (reading != lastRawReading) {
    lastDebounceTime = nowMs;
    lastRawReading = reading;
  }

  if ((nowMs - lastDebounceTime) >= DEBOUNCE_DELAY_MS && reading != stablePinState) {
    stablePinState = reading;
    bool opened = isCaseOpenFromPin(stablePinState);

    Serial.printf("[Switch] State changed! Pin=%s -> Case %s\n",
      stablePinState == LOW ? "LOW" : "HIGH",
      opened ? "OPENED / TAMPERED" : "CLOSED / SECURE"
    );

    sendCurrentStateEvent();
    initialSyncDone = true;
  }

  // 3. Retry failed event transmissions with exponential backoff
  if (pendingEventSync && (long)(nowMs - nextRetryAtMs) >= 0) {
    if (WiFi.status() == WL_CONNECTED) {
      Serial.println("[Retry] Attempting to sync latest state...");
      sendCurrentStateEvent();
      if (!pendingEventSync) {
        initialSyncDone = true;
      }
    } else {
      scheduleRetry();
    }
  }

  // 4. Periodic heartbeat so dashboard displays ESP32 Online status
  if (initialSyncDone && !pendingEventSync && (nowMs - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS)) {
    lastHeartbeatMs = nowMs;
    if (WiFi.status() == WL_CONNECTED) {
      bool opened = isCaseOpenFromPin(stablePinState);
      postDevicePayload("/api/device/heartbeat", "HEARTBEAT", opened ? "OPEN" : "SECURE");
    }
  }

  delay(10);
}

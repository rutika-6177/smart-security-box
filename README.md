# SMART SECURITY BOX – Intelligent Security Monitoring System

**SMART SECURITY BOX** is a full-stack IoT security monitoring web application and installable Progressive Web App (PWA) built for two independent **Arduino UNO R3** boards connected simultaneously to a **Windows 11** laptop over separate USB data cables.

---

## How the System Communicates (Architecture Overview)

```text
+-----------------------------------+       USB Cable #1 (e.g. COM5 @ 9600)
| Arduino UNO #1 — OUTER BOX        | ---------------------------------------+
| - Tamper Switch (Pin D2)          |   OUTER_BOX:OPEN,SECURITY:DETECTED,Q:HIGH|
| - 74HC74 Q Output (Pin D4)        |   OUTER_BOX:CLOSED,SECURITY:NORMAL,Q:LOW |
| - 74HC74 Reset/Clear (Pin D8)     |                                        v
+-----------------------------------+                     +-------------------------------------+
                                                          | Windows 11 Laptop (Node.js Gateway) |
+-----------------------------------+       USB Cable #2  | - SerialPort + ReadlineParser (x2)  |
| Arduino UNO #2 — INNER BOX        | ------------------> | - State Transition & Dedup Engine   |
| - 4x4 Keypad (Pins D2..D9)        |   (e.g. COM12)      | - SQLite (node:sqlite) Audit Logs   |
| - SG90 Servo (Pin D10)            |   INNER_EVENT:...   | - Express + Socket.IO Real-Time API |
| - Piezo Buzzer (Pin D13)          |   INNER_STATUS:...  | - Firebase Admin SDK (FCM Push)     |
+-----------------------------------+                     +---------+-----------------+---------+
                                                                    |                 |
                                                Socket.IO (Live UI) |                 | HTTPS (FCM)
                                                                    v                 v
                                                          +---------------+   +--------------------+
                                                          | Web Dashboard |   | Android Phone PWA  |
                                                          | (Warm Minimal)|   | (Push Alerts)      |
                                                          +---------------+   +--------------------+
```

1. **Two Independent USB Connections:** Neither Arduino connects physically to the other. The Node.js backend opens two non-blocking `SerialPort` instances simultaneously (`serialManager.js`), each piped into its own `@serialport/parser-readline`.
2. **State-Transition Detection (No 500 ms Spam):** The Outer Box sends status lines roughly every 500 ms. `stateManager.js` compares each incoming line against the previous state and writes to SQLite / triggers push alerts **only** when a real state change occurs.
3. **Read-Only Security Enforcement:** Passwords are checked locally on the Inner Box Arduino. Keypad digits are never sent over Serial, displayed on the website, or saved in logs. Remote unlock/reset buttons are intentionally excluded.
4. **Live Updates & Mobile Push:** Socket.IO pushes changes instantly to any open browser without refreshing, while Firebase Admin SDK delivers background Web Push notifications to your registered Android mobile phone.

---

## Exact Arduino Pin Assignments

### A. Outer Box – Security & Tamper Detection (`firmware/OuterBox_Arduino/OuterBox_Arduino.ino`)

| Component | Arduino UNO Pin | Mode |
|---|---|---|
| Tamper / Limit Switch | **D2** | `INPUT_PULLUP` |
| 74HC74 D Flip-Flop Q Output | **D4** | `INPUT` |
| 74HC74 Reset / Clear | **D8** | `OUTPUT` |

### B. Inner Box – Password-Based Access Control (`firmware/InnerBox_Arduino/InnerBox_Arduino.ino`)

| Component | Arduino UNO Pin | Notes |
|---|---|---|
| Keypad Row 1 (R1) | **D2** | Output/Scan |
| Keypad Row 2 (R2) | **D3** | Output/Scan |
| Keypad Row 3 (R3) | **D4** | Output/Scan |
| Keypad Row 4 (R4) | **D5** | Output/Scan |
| Keypad Col 1 (C1) | **D6** | Input Pullup |
| Keypad Col 2 (C2) | **D7** | Input Pullup |
| Keypad Col 3 (C3) | **D8** | Input Pullup |
| Keypad Col 4 (C4) | **D9** | Input Pullup |
| SG90 Servo Signal | **D10** | `0°` Closed / `90°` Open (5s) |
| Piezo Buzzer | **D13** | 1 beep granted / 3 beeps denied |

> **Required Arduino Libraries:** For the Inner Box sketch, install the **Keypad** library (by Mark Stanley, Alexander Brevig) via **Arduino IDE → Tools → Manage Libraries**. `Servo.h` is built into Arduino IDE. Default passcode is `1234` (`#` submits, `*` clears).

---

## Step-by-Step Setup on Windows 11 (Beginner Guide)

### Step 1: Install Node.js
1. Download **Node.js 22 LTS or newer** (tested on Node v24) from [https://nodejs.org/](https://nodejs.org/).
2. Run the installer with default settings.
3. Verify installation in the VS Code Terminal (`Ctrl + ~`):
   ```powershell
   node -v
   npm -v
   ```

### Step 2: Install Project Dependencies
Open the project folder in VS Code and run:
```powershell
npm install
```

### Step 3: Upload Both Arduino Sketches
1. Plug in **Arduino #1 (Outer Box)**, open `firmware/OuterBox_Arduino/OuterBox_Arduino.ino` in Arduino IDE, select **Board: Arduino Uno** and its COM port, and click **Upload**.
2. Plug in **Arduino #2 (Inner Box)**, open `firmware/InnerBox_Arduino/InnerBox_Arduino.ino`, install the `Keypad` library if needed, select its COM port, and click **Upload**.
3. **CRITICAL:** Close **Arduino IDE Serial Monitor** (or close Arduino IDE completely) before starting the Node.js backend. Windows only allows one program to open a COM port at a time.

### Step 4: Identify Both Windows COM Ports
1. Press `Win + X` and click **Device Manager**.
2. Expand **Ports (COM & LPT)**.
3. Note which COM number appears for each USB cable (e.g., `Arduino Uno (COM5)` and `USB-SERIAL CH340 (COM12)`).
   *Tip: Unplug one USB cable briefly to see which COM port disappears.*
4. You can also scan and assign them directly inside the web dashboard under **Settings → Rescan COM Ports**.

### Step 5: Configure Environment Variables (`.env`)
Copy `.env.example` to `.env`:
```powershell
Copy-Item .env.example .env
```
Optionally set your COM ports in `.env`, or configure them through the **Settings** page in the browser.

---

## Firebase Cloud Messaging (FCM) Setup for Android Push Notifications

1. Go to [Firebase Console](https://console.firebase.google.com/) and create a project (e.g., `smart-security-box`).
2. **Create a Web App** (`</>` icon in Project Overview) and copy its public config into `.env`:
   - `FIREBASE_WEB_API_KEY`
   - `FIREBASE_WEB_AUTH_DOMAIN`
   - `FIREBASE_WEB_PROJECT_ID`
   - `FIREBASE_WEB_STORAGE_BUCKET`
   - `FIREBASE_WEB_MESSAGING_SENDER_ID`
   - `FIREBASE_WEB_APP_ID`
3. **Generate Web Push Certificate (VAPID key):**
   - Go to **Project Settings → Cloud Messaging → Web configuration → Web Push certificates → Generate key pair**.
   - Paste the public key into `FIREBASE_WEB_VAPID_KEY` in `.env`.
4. **Download Backend Admin Credentials:**
   - Go to **Project Settings → Service accounts → Generate new private key**.
   - Save the JSON file inside the project root as `firebase-service-account.json` (already excluded by `.gitignore`).
   - Set `FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json` in `.env`.
   - **Never put this file inside `frontend/` or expose it to browsers.**

---

## Running & Testing the Application

### Automated Integration Tests
Run the dual-Arduino simulation & API test suite:
```powershell
npm test
```

### Start the Server
```powershell
npm start
```
Or during development with auto-reload:
```powershell
npm run dev
```
Open your browser to: **`http://localhost:3000`**

### Enabling Android Push Notifications & Installing PWA

Android Chrome requires a publicly accessible **HTTPS** URL for Service Workers and Firebase Web Push (not `localhost` on the phone). You can deploy using either method below:

#### Option A: Quick HTTPS Tunnel from Your Windows 11 Laptop
1. Start the server locally (`npm start`).
2. Expose port `3000` over HTTPS using **Cloudflare Tunnel** or **ngrok**:
   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```
   Copy the generated `https://....trycloudflare.com` URL.

#### Option B: Public Cloud HTTPS Backend + Local Windows Serial Gateway (Recommended for Persistent URL)
1. Deploy this repository to an HTTPS cloud host (e.g. **Render** or **Railway**) with `GATEWAY_SHARED_SECRET`, `FIREBASE_*` Admin credentials, and `FIREBASE_WEB_*` environment variables set on the cloud host.
2. On your **Windows 11 laptop** (with both Arduinos plugged in via USB), configure `.env`:
   ```env
   OUTER_COM_PORT=COM5
   INNER_COM_PORT=COM12
   REMOTE_BACKEND_URL=https://your-public-app.onrender.com
   GATEWAY_SHARED_SECRET=<same-secret-as-cloud-backend>
   ```
3. Run the local USB serial gateway on Windows 11:
   ```powershell
   npm run gateway
   ```
   The gateway securely forwards genuine Arduino state changes over HTTPS (`POST /api/gateway/ingest` with `X-Gateway-Secret`) to your cloud backend, which records SQLite logs and sends Firebase push alerts.

#### Registering Your Android Phone
1. Open the `https://` URL in **Chrome on your Android phone**.
2. Tap **⋮ → Install app** to install **SMART SECURITY BOX** on your Android home screen.
3. Go to the **Notifications** tab, tap **Enable Notifications**, and tap **Allow** on Chrome's permission prompt.
4. Tap **Test Notification** to verify push delivery on your phone.
5. Close and open the Outer Box (`CLOSED -> OPEN`) and confirm you receive exactly one `"SECURITY ALERT – Your outer security box has been opened."` notification.

> **Important Hardware Gateway Note:** Because both Arduino UNO boards communicate via USB serial cables connected to your Windows 11 laptop, your laptop must remain powered on with both USB cables connected and either `npm start` (Option A) or `npm run gateway` (Option B) running to forward live hardware events.

---

## Project Structure

```text
├── backend/
│   ├── app.js                          # Express app, Helmet CSP, vendor mounts, static PWA serving
│   ├── server.js                       # HTTP + Socket.IO + SerialManager + SQLite startup
│   ├── routes/
│   │   └── smartBox.js                 # Hardware state, logs, COM port config, FCM endpoints
│   ├── serial/
│   │   ├── serialManager.js            # Dual non-blocking SerialPort manager & auto-reconnect
│   │   ├── outerBoxParser.js           # Outer Box serial parser
│   │   └── innerBoxParser.js           # Inner Box serial parser (with password redaction)
│   └── services/
│       ├── stateManager.js             # State-transition detection, SQLite logging, Socket.IO emit
│       └── notificationService.js      # Firebase Admin SDK FCM delivery & preference filtering
├── config/
│   └── env.js                          # Environment configuration loader
├── database/
│   ├── db.js                           # SQLite WAL manager (node:sqlite)
│   └── schema.sql                      # Tables for serial_config, box_metrics, activity_logs, fcm_tokens
├── firmware/
│   ├── OuterBox_Arduino/
│   │   └── OuterBox_Arduino.ino        # Outer Box sketch (Pins D2, D4, D8)
│   └── InnerBox_Arduino/
│       └── InnerBox_Arduino.ino        # Inner Box sketch (Pins D2–D9, D10, D13)
├── frontend/
│   ├── index.html                      # Editorial & Agency (Warm Minimal) responsive UI
│   ├── css/styles.css                  # Warm Alabaster / Pure White / Burnt Terracotta theme
│   ├── js/                             # api.js, app.js, dashboard.js, outerBox.js, innerBox.js, logs.js, notifications.js, settings.js
│   ├── pwa/                            # manifest.json & icons
│   ├── service-worker.js               # PWA offline shell cache
│   └── firebase-messaging-sw.js        # Firebase background push worker
├── scripts/
│   └── test-smart-security-box.js      # Automated dual-Arduino & API integration tests
├── .env.example
├── .gitignore
└── package.json
```

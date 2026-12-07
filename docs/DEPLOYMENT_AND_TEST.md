# CaseGuard Installation, Testing & HTTPS Deployment Guide

## 1. Local Installation (Windows / macOS / Linux)

### Prerequisites
- **Node.js 22.5 or newer** (required for Node's built-in `node:sqlite` driver). Check with `node -v`.
- **Arduino IDE 2.x** with the **esp32** board package by Espressif Systems installed.

### Step-by-Step Setup

1. **Install npm dependencies:**
   ```bash
   npm install
   ```

2. **Generate VAPID keys for Web Push:**
   ```bash
   npm run generate-vapid
   ```
   Copy the printed `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.

3. **Create your `.env` file:**
   Copy `.env.example` to `.env` and fill in:
   - `JWT_SECRET`: generate a random hex string with:
     ```bash
     node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
     ```
   - `VAPID_SUBJECT`: `mailto:your-email@example.com`
   - `VAPID_PUBLIC_KEY`: from step 2
   - `VAPID_PRIVATE_KEY`: from step 2
   - `COOKIE_SECURE`: `false` for `http://localhost:3000`, `true` in production HTTPS

4. **Run automated backend integration tests:**
   ```bash
   npm test
   ```
   Confirm all 12 tests pass before proceeding.

5. **Start the server:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000` in Chrome or Edge.

---

## 2. Testing Browser Web Push Notifications Locally

Browsers allow Service Workers and Web Push on `http://localhost` (as a special secure-context exception for local development) and on any **HTTPS** domain.

1. Open `http://localhost:3000`.
2. Switch to **Create Owner Account** and register your name, email, password, and Device ID `CASE001`.
3. Immediately copy the `DEVICE_SECRET` shown in the yellow banner at the top of the dashboard.
4. Scroll to **D. Settings** and click **Enable Push Notifications**.
5. Click **Allow** when your browser asks for notification permission.
6. Click **Send Test Notification**. You should receive a native OS/browser notification immediately.
7. Try closing the tab (leaving the browser running in the background) and triggering a tamper event to verify background push delivery.

### Smartphone & OS Notes
- **Android (Chrome / Edge / Firefox):** Works over HTTPS. You can also tap **Install App** (or browser menu -> **Add to Home Screen / Install app**) to install CaseGuard as a standalone PWA.
- **iOS / iPadOS (16.4+):** Apple requires the web app to be **installed to the Home Screen first** (`Share -> Add to Home Screen`), and then opened from the Home Screen icon before `Enable Push Notifications` will appear and work.
- **Desktop:** Chrome, Edge, and Firefox support Web Push while the browser process is running (or background apps are enabled in OS settings).

---

## 3. Testing with Your Real ESP32 Over HTTPS

Because the production ESP32 firmware uses `WiFiClientSecure` with TLS certificate verification (`setCACert`), your ESP32 must connect to an **HTTPS** URL (`https://...`), not plain `http://localhost:3000` or a raw LAN IP.

You have two options:

### Option A: Quick Local HTTPS Tunnel (Great for Testing on Your Desk)
Use **Cloudflare Quick Tunnel** (`cloudflared`) or **ngrok** to expose `http://localhost:3000` over a real HTTPS URL:
```bash
cloudflared tunnel --url http://localhost:3000
```
It prints a temporary URL like `https://random-words.trycloudflare.com`.
- Open that `https://...` URL on your smartphone to sign in and enable push notifications!
- Put that exact URL in `SERVER_URL` in `CaseGuard_ESP32.ino` (without a trailing slash).
- Note: Cloudflare / Let's Encrypt certificates typically chain to **ISRG Root X1** or **Google Trust Services / DigiCert**. If `Serial Monitor` reports a TLS error (`-0x2700`), check which Root CA your tunnel URL uses (see Troubleshooting below).

### Option B: Deploy Backend to an HTTPS Cloud Host
Deploy this repository to a Node.js host that provides automatic HTTPS (such as Render, Railway, Fly.io, or a VPS with Caddy/Nginx).

#### Important Free-Tier Restrictions to Know
- **Sleep / Cold Starts (e.g., Render Free Web Services):** Free instances spin down after ~15 minutes with no HTTP traffic. When the ESP32 wakes it up or opens the case, the first HTTPS request can take **30–60 seconds** (or time out once and succeed on the firmware's automatic retry!).
- **Ephemeral Disks:** Many free PaaS tiers wipe local files (including `database/caseguard.db`) whenever the container restarts or redeploys. For persistent accounts and event history in production, attach a **persistent disk/volume** or use a small VPS.
- **Keepalive:** Because `CaseGuard_ESP32.ino` sends a heartbeat every 45 seconds, the server stays active while the ESP32 is powered on, though free monthly compute hours may still apply depending on the provider.

---

## 4. Flashing & Testing the ESP32 Hardware

1. Wire the red tamper switch to **GPIO 27** and **GND** (see `docs/HARDWARE_WIRING.md`).
2. Open `firmware/CaseGuard_ESP32/CaseGuard_ESP32.ino` in Arduino IDE.
3. Update:
   - `WIFI_SSID` and `WIFI_PASSWORD` (must be **2.4 GHz** Wi-Fi; ESP32 does not support 5 GHz).
   - `SERVER_URL` (e.g. `"https://your-app.onrender.com"` — no trailing slash).
   - `DEVICE_ID` (e.g. `"CASE001"`).
   - `DEVICE_SECRET` (paste the 48-character secret shown when you registered the device).
   - `NORMAL_PIN_STATE` (`LOW` or `HIGH` based on your switch).
4. Select your board (e.g., **ESP32 Dev Module**) and COM port, then click **Upload**.
5. Open **Serial Monitor** at **115200 baud**:
   - Confirm `[WiFi] Connected!`
   - Confirm `[NTP] Time synchronized.`
   - Confirm `[HTTPS] Success (HTTP 201)` or `(HTTP 200)`
6. Trigger the tamper switch (open the case / release the plunger):
   - Serial Monitor logs `[Switch] State changed! ... Case OPENED / TAMPERED`
   - Server responds `HTTP 201`
   - Your phone/browser displays **`CASE TAMPER ALERT`**
   - Dashboard updates to **`CASE OPENED`** and logs `TAMPER_OPEN`.
7. Close the case / press the switch back to normal:
   - Serial Monitor logs `Case CLOSED / SECURE`
   - Dashboard returns to **`CASE SECURE`** and logs `TAMPER_CLOSED`.

---

## 5. Troubleshooting

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **ESP32 `HTTP -1` or TLS verification failed** | Wrong `ROOT_CA_CERT`, wrong `SERVER_URL`, or NTP time failed | Ensure `SERVER_URL` starts with `https://` with no trailing slash. Confirm `pool.ntp.org` is reachable on your Wi-Fi. Check the Root CA of your HTTPS host in a browser certificate viewer (or `openssl s_client -showcerts -connect your-host:443`) and paste its Root CA PEM into `ROOT_CA_CERT`. |
| **ESP32 gets `HTTP 401 Invalid device credentials`** | `DEVICE_ID` or `DEVICE_SECRET` mismatch | Go to **Device Management -> Rotate Secret**, copy the new secret into `DEVICE_SECRET`, and re-upload. |
| **Case status is inverted (`OPEN` when closed)** | `NORMAL_PIN_STATE` does not match your NO/NC switch wiring | Swap `NORMAL_PIN_STATE` between `LOW` and `HIGH` in `CaseGuard_ESP32.ino` and re-upload. |
| **ESP32 will not connect to Wi-Fi** | 5 GHz SSID or wrong password | ESP32 only supports **2.4 GHz** Wi-Fi (802.11 b/g/n). Enable 2.4 GHz on your router or mobile hotspot. |
| **Notifications work in browser tab, not when closed** | Browser background restrictions or OS Do Not Disturb | Enable background app permissions for Chrome/Edge in Android/Windows/macOS settings and disable battery optimization for your browser. |
| **`Enable Push Notifications` is disabled or fails** | Missing VAPID keys, HTTP (non-localhost), or iOS Safari not installed | Run `npm run generate-vapid` and configure `.env`. Always access via `https://` (or `http://localhost`). On iOS, add to Home Screen first. |
| **Dashboard shows `Offline` even when ESP32 is powered** | Heartbeat failing or `DEVICE_ONLINE_TIMEOUT_SEC` too short | Open Serial Monitor and inspect `/api/device/heartbeat` HTTP status codes. |

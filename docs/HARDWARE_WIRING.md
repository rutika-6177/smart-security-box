# CaseGuard Hardware Wiring & Switch Configuration

## 1. Required Hardware

- **ESP32 DevKit** (30-pin or 38-pin DevKit V1 / WROOM-32)
- **Red Tamper Switch** (2-terminal momentary push/micro switch)
- **USB Cable** (Micro-USB or USB-C depending on your ESP32 board, **data-capable**, not charge-only)
- **2 Jumper Wires** (Female-to-Female or soldered leads)

No Arduino UNO, HC-05, GSM module, or external pull-up resistor is needed. The ESP32 uses its built-in internal pull-up resistor (`INPUT_PULLUP`).

---

## 2. Exact Connection Diagram

```text
  +-----------------------------------+
  |           ESP32 DevKit            |
  |                                   |
  |   [3V3]                   [GND] --+--------+
  |   [EN]                 [GPIO23]   |        |
  |   [VP]                 [GPIO22]   |        |
  |   [VN]                    [TX0]   |        |
  |   [GPIO34]                [RX0]   |        |
  |   [GPIO35]             [GPIO21]   |        |
  |   [GPIO32]             [GPIO19]   |        |
  |   [GPIO33]             [GPIO18]   |        |
  |   [GPIO25]              [GPIO5]   |        |
  |   [GPIO26]             [GPIO17]   |        |
  |   [GPIO27] ---+        [GPIO16]   |        |
  |   [GPIO14]    |         [GPIO4]   |        |
  |   [GPIO12]    |         [GPIO0]   |        |
  |               |                   |        |
  +---------------|-------------------+        |
                  |                            |
                  |      +--------------+      |
                  +----->|  Red Tamper  |<-----+
                         |    Switch    |
                         |  (2-pin NO/  |
                         |     NC)      |
                         +--------------+
```

### Pin-to-Pin Table

| Tamper Switch Wire | ESP32 Pin | Purpose |
| :--- | :--- | :--- |
| Terminal 1 | **GPIO 27** (`D27` / `27`) | Digital input configured with `INPUT_PULLUP` |
| Terminal 2 | **GND** | Ground reference |

*(If your tamper switch has 3 terminals — `COM`, `NO`, `NC` — connect `COM` to **GND** and either `NO` or `NC` to **GPIO 27**, then set `NORMAL_PIN_STATE` as explained below.)*

---

## 3. How `INPUT_PULLUP` Works & Setting `NORMAL_PIN_STATE`

With `pinMode(27, INPUT_PULLUP)`:
- When the switch circuit is **open** (disconnected), the ESP32 internal resistor pulls GPIO 27 to **3.3 V (`HIGH`)**.
- When the switch circuit is **closed** (connected to GND), GPIO 27 reads **0 V (`LOW`)**.

Because different red tamper switches behave differently depending on whether they are **Normally Open (NO)** or **Normally Closed (NC)** and how the case lid presses the plunger:

### Step 1: Check what your switch reads when the case is CLOSED
1. Upload `CaseGuard_ESP32.ino` and open Arduino IDE **Serial Monitor** at **115200 baud**.
2. Hold or mount the switch as it sits when the **case lid is CLOSED**.
3. Look at the Serial Monitor line:
   `[Switch] GPIO 27 initial reading: LOW` (or `HIGH`).

### Step 2: Set `NORMAL_PIN_STATE` in `CaseGuard_ESP32.ino`

| Switch Behavior When Case Lid is **CLOSED** | Reading When Case **OPENS** | Set `NORMAL_PIN_STATE` To |
| :--- | :--- | :--- |
| Circuit closed to GND -> reads **`LOW`** | Circuit opens -> reads **`HIGH`** | `LOW` |
| Circuit open -> reads **`HIGH`** | Circuit closes to GND -> reads **`LOW`** | `HIGH` |

Example: Most red momentary lid switches have a plunger pressed down when the lid is shut:
- If pressing the plunger **connects** the pins (NO momentary switch), GPIO 27 reads `LOW` while the case is shut -> set `NORMAL_PIN_STATE = LOW`.
- If pressing the plunger **breaks** the circuit (NC momentary switch), GPIO 27 reads `HIGH` while the case is shut -> set `NORMAL_PIN_STATE = HIGH`.

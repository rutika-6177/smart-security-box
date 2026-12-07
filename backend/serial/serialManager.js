const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const config = require('../../config/env');
const { getDb } = require('../../database/db');
const stateManager = require('../services/stateManager');
const { parseOuterBoxLine } = require('./outerBoxParser');
const { parseInnerBoxLine } = require('./innerBoxParser');
const gatewayRelay = require('./gatewayRelay');

const ALLOWED_BAUD_RATES = [9600, 19200, 38400, 57600, 115200];

class SerialManager {
  constructor() {
    this.SerialPortImpl = SerialPort;
    this.connections = {
      outer: {
        port: null,
        parser: null,
        config: { portPath: '', baudRate: 9600, enabled: true },
        isConnecting: false,
        manualDisconnect: false,
        lastDataMs: 0,
      },
      inner: {
        port: null,
        parser: null,
        config: { portPath: '', baudRate: 9600, enabled: true },
        isConnecting: false,
        manualDisconnect: false,
        lastDataMs: 0,
      },
    };
    this.reconnectTimer = null;
    this.staleTimer = null;
    this.started = false;
  }

  /**
   * Allows tests to inject a mock SerialPort class while keeping production defaults.
   */
  setSerialPortImplementation(impl) {
    this.SerialPortImpl = impl || SerialPort;
  }

  init() {
    if (this.started) return;
    this.loadConfigFromDb();
    this.started = true;

    // Open both configured ports independently
    this.connectBox('outer');
    this.connectBox('inner');

    this.reconnectTimer = setInterval(() => {
      this.attemptAutoReconnect('outer');
      this.attemptAutoReconnect('inner');
    }, config.serial.reconnectIntervalMs);

    this.staleTimer = setInterval(() => {
      this.checkStale('outer', config.serial.outerStaleMs);
      this.checkStale('inner', config.serial.innerStaleMs);
    }, 2000);
  }

  loadConfigFromDb() {
    const db = getDb();
    const rows = db.prepare('SELECT box_key, port_path, baud_rate, enabled FROM serial_config').all();
    const byKey = new Map(rows.map((r) => [r.box_key, r]));

    for (const boxKey of ['outer', 'inner']) {
      const existing = byKey.get(boxKey);
      if (existing) {
        this.connections[boxKey].config = {
          portPath: existing.port_path || '',
          baudRate: ALLOWED_BAUD_RATES.includes(existing.baud_rate) ? existing.baud_rate : 9600,
          enabled: Boolean(existing.enabled),
        };
      } else {
        const defaultPort = boxKey === 'outer' ? config.serial.outerPort : config.serial.innerPort;
        const defaultBaud = boxKey === 'outer' ? config.serial.outerBaud : config.serial.innerBaud;
        const baudRate = ALLOWED_BAUD_RATES.includes(defaultBaud) ? defaultBaud : 9600;

        this.connections[boxKey].config = {
          portPath: defaultPort,
          baudRate,
          enabled: true,
        };

        db.prepare(
          `INSERT INTO serial_config (box_key, port_path, baud_rate, enabled, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        ).run(boxKey, defaultPort, baudRate, 1, new Date().toISOString());
      }

      const cfg = this.connections[boxKey].config;
      stateManager.updateConnection(boxKey, {
        connectionStatus: cfg.portPath ? 'DISCONNECTED' : 'NOT_CONFIGURED',
        portPath: cfg.portPath,
        baudRate: cfg.baudRate,
        error: null,
      });
    }
  }

  getConfig() {
    return {
      outer: {
        ...this.connections.outer.config,
        connectionStatus: stateManager.getState().outer.connectionStatus,
      },
      inner: {
        ...this.connections.inner.config,
        connectionStatus: stateManager.getState().inner.connectionStatus,
      },
      allowedBaudRates: ALLOWED_BAUD_RATES,
    };
  }

  async scanPorts() {
    const ports = await this.SerialPortImpl.list();
    return ports.map((p) => {
      const friendly = p.friendlyName || p.manufacturer || p.path;
      const pnp = (p.pnpId || '').toUpperCase();
      const isBluetooth = pnp.includes('BTHENUM') || /bluetooth/i.test(friendly);
      const isLikelyArduino =
        !isBluetooth &&
        (/arduino|ch340|cp210|ftdi|usb serial|usb-serial|wch/i.test(friendly) || pnp.startsWith('USB\\'));

      return {
        path: p.path,
        friendlyName: friendly,
        manufacturer: p.manufacturer || 'Unknown',
        serialNumber: p.serialNumber || '',
        vendorId: p.vendorId || '',
        productId: p.productId || '',
        isBluetooth,
        isLikelyArduino,
      };
    });
  }

  async saveConfig({ outer, inner }) {
    const outerPort = typeof outer?.portPath === 'string' ? outer.portPath.trim() : this.connections.outer.config.portPath;
    const innerPort = typeof inner?.portPath === 'string' ? inner.portPath.trim() : this.connections.inner.config.portPath;

    if (outerPort && innerPort && outerPort.toUpperCase() === innerPort.toUpperCase()) {
      const err = new Error('Outer Box and Inner Box cannot be assigned to the same COM port.');
      err.statusCode = 400;
      throw err;
    }

    const outerBaud = Number.parseInt(outer?.baudRate ?? this.connections.outer.config.baudRate, 10);
    const innerBaud = Number.parseInt(inner?.baudRate ?? this.connections.inner.config.baudRate, 10);

    if (!ALLOWED_BAUD_RATES.includes(outerBaud) || !ALLOWED_BAUD_RATES.includes(innerBaud)) {
      const err = new Error(`Unsupported baud rate. Allowed values: ${ALLOWED_BAUD_RATES.join(', ')}`);
      err.statusCode = 400;
      throw err;
    }

    const outerEnabled = outer?.enabled !== undefined ? Boolean(outer.enabled) : this.connections.outer.config.enabled;
    const innerEnabled = inner?.enabled !== undefined ? Boolean(inner.enabled) : this.connections.inner.config.enabled;

    const prevOuter = { ...this.connections.outer.config };
    const prevInner = { ...this.connections.inner.config };

    const db = getDb();
    const now = new Date().toISOString();

    const stmt = db.prepare(
      `INSERT INTO serial_config (box_key, port_path, baud_rate, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(box_key) DO UPDATE SET
         port_path = excluded.port_path,
         baud_rate = excluded.baud_rate,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`
    );

    stmt.run('outer', outerPort, outerBaud, outerEnabled ? 1 : 0, now);
    stmt.run('inner', innerPort, innerBaud, innerEnabled ? 1 : 0, now);

    this.connections.outer.config = { portPath: outerPort, baudRate: outerBaud, enabled: outerEnabled };
    this.connections.inner.config = { portPath: innerPort, baudRate: innerBaud, enabled: innerEnabled };

    const outerChanged =
      prevOuter.portPath !== outerPort || prevOuter.baudRate !== outerBaud || prevOuter.enabled !== outerEnabled;
    const innerChanged =
      prevInner.portPath !== innerPort || prevInner.baudRate !== innerBaud || prevInner.enabled !== innerEnabled;

    if (outerChanged) {
      await this.closeBox('outer', true);
      if (outerPort && outerEnabled) {
        this.connections.outer.manualDisconnect = false;
        this.connectBox('outer');
      } else {
        stateManager.updateConnection('outer', {
          connectionStatus: outerPort ? 'DISCONNECTED' : 'NOT_CONFIGURED',
          portPath: outerPort,
          baudRate: outerBaud,
          error: null,
        });
      }
    }

    if (innerChanged) {
      await this.closeBox('inner', true);
      if (innerPort && innerEnabled) {
        this.connections.inner.manualDisconnect = false;
        this.connectBox('inner');
      } else {
        stateManager.updateConnection('inner', {
          connectionStatus: innerPort ? 'DISCONNECTED' : 'NOT_CONFIGURED',
          portPath: innerPort,
          baudRate: innerBaud,
          error: null,
        });
      }
    }

    return this.getConfig();
  }

  connectBox(boxKey) {
    const entry = this.connections[boxKey];
    if (!entry) return;

    const { portPath, baudRate, enabled } = entry.config;

    if (!portPath) {
      stateManager.updateConnection(boxKey, {
        connectionStatus: 'NOT_CONFIGURED',
        portPath: '',
        baudRate,
        error: null,
      });
      return;
    }

    if (!enabled || entry.manualDisconnect) {
      return;
    }

    // Prevent opening the same COM port if already active on the other box
    const otherKey = boxKey === 'outer' ? 'inner' : 'outer';
    const otherEntry = this.connections[otherKey];
    if (
      otherEntry.config.portPath &&
      otherEntry.config.portPath.toUpperCase() === portPath.toUpperCase() &&
      otherEntry.port &&
      otherEntry.port.isOpen
    ) {
      stateManager.updateConnection(boxKey, {
        connectionStatus: 'DISCONNECTED',
        portPath,
        baudRate,
        error: `COM port ${portPath} is already in use by ${otherKey.toUpperCase()} Box.`,
      });
      return;
    }

    if (entry.isConnecting || (entry.port && entry.port.isOpen)) {
      return;
    }

    entry.isConnecting = true;
    stateManager.updateConnection(boxKey, {
      connectionStatus: 'CONNECTING',
      portPath,
      baudRate,
      error: null,
    });

    try {
      const serialPort = new this.SerialPortImpl({
        path: portPath,
        baudRate,
        autoOpen: false,
      });

      const parser = serialPort.pipe(new ReadlineParser({ delimiter: '\n' }));

      entry.port = serialPort;
      entry.parser = parser;

      parser.on('data', (line) => {
        // Ignore stale events from a replaced port instance
        if (entry.port !== serialPort) return;
        entry.lastDataMs = Date.now();
        this.handleLine(boxKey, line);
      });

      serialPort.on('close', () => {
        if (entry.port !== serialPort) return;
        entry.isConnecting = false;
        entry.port = null;
        entry.parser = null;

        this.updateBoxConnection(boxKey, {
          connectionStatus: 'DISCONNECTED',
          usbConnected: false,
          portPath,
          baudRate,
          error: entry.manualDisconnect ? 'Disconnected by user.' : 'Serial port closed.',
        });
      });

      serialPort.on('error', (err) => {
        if (entry.port !== serialPort) return;
        entry.isConnecting = false;
        const message = err?.message || 'Serial communication error.';
        console.error(`[Serial:${boxKey.toUpperCase()}] Error on ${portPath}: ${message}`);
        const stillOpen = Boolean(serialPort.isOpen);
        if (stillOpen) {
          try {
            serialPort.close(() => {});
          } catch (_) {
            // ignore close error
          }
        }
        entry.port = null;
        entry.parser = null;
        this.updateBoxConnection(boxKey, {
          connectionStatus: 'DISCONNECTED',
          usbConnected: false,
          portPath,
          baudRate,
          error: message,
        });
      });

      serialPort.open((err) => {
        if (entry.port !== serialPort) return;
        entry.isConnecting = false;

        if (err) {
          const message = err.message || `Failed to open ${portPath}`;
          entry.port = null;
          entry.parser = null;
          this.updateBoxConnection(boxKey, {
            connectionStatus: 'DISCONNECTED',
            usbConnected: false,
            portPath,
            baudRate,
            error: message,
          });
          return;
        }

        entry.lastDataMs = Date.now();
        console.log(`[Serial:${boxKey.toUpperCase()}] Connected to ${portPath} @ ${baudRate} baud.`);
        this.updateBoxConnection(boxKey, {
          connectionStatus: 'CONNECTED',
          usbConnected: true,
          heartbeatStatus: 'WAITING',
          portPath,
          baudRate,
          error: null,
        });
      });
    } catch (err) {
      entry.isConnecting = false;
      entry.port = null;
      entry.parser = null;
      stateManager.updateConnection(boxKey, {
        connectionStatus: 'DISCONNECTED',
        portPath,
        baudRate,
        error: err?.message || 'Unexpected serial initialization error.',
      });
    }
  }

  updateBoxConnection(boxKey, payload) {
    stateManager.updateConnection(boxKey, payload);
    gatewayRelay.forwardConnection(boxKey, payload);
  }

  handleLine(boxKey, line) {
    if (boxKey === 'outer') {
      const parsed = parseOuterBoxLine(line);
      stateManager.handleOuterParsed(parsed);
      gatewayRelay.forwardOuter(parsed);
    } else if (boxKey === 'inner') {
      const parsed = parseInnerBoxLine(line);
      stateManager.handleInnerParsed(parsed);
      gatewayRelay.forwardInner(parsed);
    }
  }

  attemptAutoReconnect(boxKey) {
    const entry = this.connections[boxKey];
    if (!entry) return;
    if (!entry.config.portPath || !entry.config.enabled || entry.manualDisconnect) {
      return;
    }
    if (entry.isConnecting || (entry.port && entry.port.isOpen)) {
      return;
    }
    this.connectBox(boxKey);
  }

  checkStale(boxKey, thresholdMs) {
    const entry = this.connections[boxKey];
    // Only check heartbeat timeout while the physical COM port is still open.
    // Never mark an open COM port as DISCONNECTED just because a heartbeat was delayed.
    if (!entry || !entry.port || !entry.port.isOpen) return;

    const currentConn = stateManager.getState()[boxKey].connectionStatus;
    if (currentConn === 'CONNECTED' && entry.lastDataMs > 0) {
      const elapsed = Date.now() - entry.lastDataMs;
      if (elapsed > thresholdMs) {
        this.updateBoxConnection(boxKey, {
          connectionStatus: 'STALE',
          usbConnected: true,
          heartbeatStatus: 'STALE',
          portPath: entry.config.portPath,
          baudRate: entry.config.baudRate,
          error: `COM port open, no heartbeat received for ${Math.round(elapsed / 1000)}s.`,
        });
      }
    }
  }

  async reconnectBox(boxKey) {
    const entry = this.connections[boxKey];
    if (!entry) return;
    entry.manualDisconnect = false;
    await this.closeBox(boxKey, false);
    this.connectBox(boxKey);
  }

  async disconnectBox(boxKey) {
    const entry = this.connections[boxKey];
    if (!entry) return;
    entry.manualDisconnect = true;
    await this.closeBox(boxKey, true);
  }

  closeBox(boxKey, updateStateToDisconnected = true) {
    const entry = this.connections[boxKey];
    if (!entry) return Promise.resolve();

    const port = entry.port;
    entry.isConnecting = false;

    if (!port) {
      if (updateStateToDisconnected) {
        stateManager.updateConnection(boxKey, {
          connectionStatus: entry.config.portPath ? 'DISCONNECTED' : 'NOT_CONFIGURED',
          portPath: entry.config.portPath,
          baudRate: entry.config.baudRate,
          error: entry.manualDisconnect ? 'Disconnected by user.' : null,
        });
      }
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const finalize = () => {
        entry.port = null;
        entry.parser = null;
        if (updateStateToDisconnected) {
          stateManager.updateConnection(boxKey, {
            connectionStatus: entry.config.portPath ? 'DISCONNECTED' : 'NOT_CONFIGURED',
            portPath: entry.config.portPath,
            baudRate: entry.config.baudRate,
            error: entry.manualDisconnect ? 'Disconnected by user.' : null,
          });
        }
        resolve();
      };

      if (!port.isOpen) {
        finalize();
        return;
      }

      port.close(() => {
        finalize();
      });
    });
  }

  async shutdown() {
    if (this.reconnectTimer) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.staleTimer) {
      clearInterval(this.staleTimer);
      this.staleTimer = null;
    }
    this.started = false;
    await Promise.all([this.closeBox('outer', false), this.closeBox('inner', false)]);
  }
}

module.exports = new SerialManager();

const config = require('../../config/env');
const { getDb } = require('../../database/db');
const notificationService = require('./notificationService');
const securityEventService = require('./securityEventService');

class StateManager {
  constructor() {
    this.io = null;
    this.initialized = false;

    this.state = {
      systemStartedAt: new Date().toISOString(),
      lastHardwareCommunicationAt: null,
      lastSecurityAlertAt: null,
      gateway: {
        lastGatewayHeartbeatAt: null,
        gatewayOnline: false,
      },
      outer: {
        boxStatus: null,
        switchState: null,
        securityStatus: null,
        qOutput: null,
        startupWarning: null,
        lastStateChangeAt: null,
        lastSecurityEvent: null,
        lastSecurityAlertAt: null,
        lastUpdatedAt: null,
        lastSeenAt: null,
        usbConnected: false,
        usbStatus: 'NOT_CONFIGURED',
        heartbeatStatus: 'NONE',
        connectionStatus: 'NOT_CONFIGURED',
        portPath: '',
        baudRate: 9600,
        isStale: false,
        lastError: null,
      },
      inner: {
        gateStatus: null,
        servoAngle: null,
        lastAccessResult: 'NONE',
        grantedCount: 0,
        deniedCount: 0,
        lastAccessAt: null,
        lastGateActivity: null,
        lastGateActivityAt: null,
        lastUpdatedAt: null,
        lastHeartbeatAt: null,
        lastSeenAt: null,
        usbConnected: false,
        usbStatus: 'NOT_CONFIGURED',
        heartbeatStatus: 'NONE',
        connectionStatus: 'NOT_CONFIGURED',
        portPath: '',
        baudRate: 9600,
        isStale: false,
        lastError: null,
      },
    };

    // Session tracking for transition & reconnect detection
    this.outerHasBaseline = false;
    this.outerWasConnected = false;
    this.innerWasConnected = false;
    this.lastInnerEvent = { name: null, atMs: 0 };
  }

  init(io = null) {
    this.io = io;
    notificationService.setIo(io);
    securityEventService.setIo(io);
    if (!this.initialized) {
      this.loadPersistedMetrics();
      this.recordActivity({
        eventName: 'System started',
        eventCode: 'SYSTEM_STARTED',
        sourceDevice: 'SYSTEM',
        category: 'SYSTEM',
        severity: 'INFO',
        status: 'ONLINE',
        details: 'SMART SECURITY BOX backend gateway initialized.',
      });
      this.initialized = true;
    } else if (io) {
      this.io = io;
    }
  }

  setIo(io) {
    this.io = io;
    notificationService.setIo(io);
    securityEventService.setIo(io);
  }

  loadPersistedMetrics() {
    const db = getDb();
    const rows = db.prepare('SELECT key, value FROM box_metrics').all();
    const map = new Map(rows.map((r) => [r.key, r.value]));

    this.state.inner.grantedCount = Number.parseInt(map.get('inner_granted_count') || '0', 10) || 0;
    this.state.inner.deniedCount = Number.parseInt(map.get('inner_denied_count') || '0', 10) || 0;
    if (map.get('inner_last_access_result')) {
      this.state.inner.lastAccessResult = map.get('inner_last_access_result');
    }
    if (map.get('inner_last_access_at')) {
      this.state.inner.lastAccessAt = map.get('inner_last_access_at');
    }
  }

  saveMetric(key, value) {
    const db = getDb();
    db.prepare(
      `INSERT INTO box_metrics (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at`
    ).run(key, String(value), new Date().toISOString());
  }

  recordGatewayHeartbeat() {
    const now = new Date().toISOString();
    this.state.gateway.lastGatewayHeartbeatAt = now;
    this.state.gateway.gatewayOnline = true;
  }

  getState() {
    const snapshot = JSON.parse(JSON.stringify(this.state));
    if (snapshot.gateway?.lastGatewayHeartbeatAt) {
      const elapsed = Date.now() - Date.parse(snapshot.gateway.lastGatewayHeartbeatAt);
      snapshot.gateway.gatewayOnline = elapsed <= 30000;
    }
    return snapshot;
  }

  broadcastState() {
    if (this.io) {
      this.io.emit('state:update', this.getState());
    }
  }

  recordActivity({ eventName, eventCode, sourceDevice, category, severity, status, details = '' }) {
    const db = getDb();
    const createdAt = new Date().toISOString();

    const result = db
      .prepare(
        `INSERT INTO activity_logs (event_name, event_code, source_device, category, severity, status, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(eventName, eventCode, sourceDevice, category, severity, status, details, createdAt);

    const entry = {
      id: Number(result.lastInsertRowid),
      eventName,
      eventCode,
      sourceDevice,
      category,
      severity,
      status,
      details,
      createdAt,
    };

    if (this.io) {
      this.io.emit('log:new', entry);
    }

    return entry;
  }

  getLogs({ category = 'ALL', search = '', limit = 100, offset = 0 } = {}) {
    const db = getDb();
    const whereClauses = [];
    const params = [];

    if (category && category !== 'ALL') {
      if (category === 'OUTER_BOX' || category === 'INNER_BOX') {
        whereClauses.push('source_device = ?');
        params.push(category);
      } else if (['SECURITY', 'ACCESS', 'CONNECTION', 'SYSTEM'].includes(category)) {
        whereClauses.push('category = ?');
        params.push(category);
      }
    }

    if (search && typeof search === 'string' && search.trim()) {
      const q = `%${search.trim()}%`;
      whereClauses.push('(event_name LIKE ? OR details LIKE ? OR status LIKE ? OR source_device LIKE ?)');
      params.push(q, q, q, q);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), 500);
    const safeOffset = Math.max(Number.parseInt(offset, 10) || 0, 0);

    const rows = db
      .prepare(
        `SELECT id, event_name, event_code, source_device, category, severity, status, details, created_at
         FROM activity_logs
         ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, safeLimit, safeOffset);

    const countRow = db
      .prepare(`SELECT COUNT(*) AS total FROM activity_logs ${whereSql}`)
      .get(...params);

    return {
      total: countRow ? countRow.total : 0,
      logs: rows.map((r) => ({
        id: r.id,
        eventName: r.event_name,
        eventCode: r.event_code,
        sourceDevice: r.source_device,
        category: r.category,
        severity: r.severity,
        status: r.status,
        details: r.details,
        createdAt: r.created_at,
      })),
    };
  }

  clearLogs() {
    const db = getDb();
    db.prepare('DELETE FROM activity_logs').run();
    const entry = this.recordActivity({
      eventName: 'Activity history cleared',
      eventCode: 'LOGS_CLEARED',
      sourceDevice: 'SYSTEM',
      category: 'SYSTEM',
      severity: 'INFO',
      status: 'CLEARED',
      details: 'Historical event logs cleared by operator.',
    });
    if (this.io) {
      this.io.emit('logs:cleared', entry);
    }
    return entry;
  }

  /**
   * Updates connection state for 'outer' or 'inner' without blocking the other board.
   * Keeps physical USB status separate from serial heartbeat status.
   */
  updateConnection(boxKey, { connectionStatus, usbConnected, heartbeatStatus, portPath, baudRate, error = null }) {
    const target = this.state[boxKey];
    if (!target) return;

    const prevStatus = target.connectionStatus;
    const prevUsbConnected = target.usbConnected;
    const isOuter = boxKey === 'outer';
    const sourceDevice = isOuter ? 'OUTER_BOX' : 'INNER_BOX';
    const label = isOuter ? 'Outer Arduino' : 'Inner Arduino';
    const wasEverConnected = isOuter ? this.outerWasConnected : this.innerWasConnected;

    if (portPath !== undefined) target.portPath = portPath;
    if (baudRate !== undefined) target.baudRate = baudRate;
    target.lastError = error;
    target.connectionStatus = connectionStatus;

    // Physical USB state: COM port is physically open for both CONNECTED and STALE
    if (usbConnected !== undefined) {
      target.usbConnected = Boolean(usbConnected);
    } else {
      target.usbConnected = connectionStatus === 'CONNECTED' || connectionStatus === 'STALE';
    }

    if (connectionStatus === 'NOT_CONFIGURED') {
      target.usbStatus = 'NOT_CONFIGURED';
    } else if (connectionStatus === 'CONNECTING') {
      target.usbStatus = 'CONNECTING';
    } else if (target.usbConnected) {
      target.usbStatus = 'CONNECTED';
    } else {
      target.usbStatus = 'DISCONNECTED';
    }

    if (heartbeatStatus !== undefined) {
      target.heartbeatStatus = heartbeatStatus;
    } else if (connectionStatus === 'CONNECTED') {
      target.heartbeatStatus = 'ACTIVE';
    } else if (connectionStatus === 'STALE') {
      target.heartbeatStatus = 'STALE';
    } else if (!target.usbConnected) {
      target.heartbeatStatus = target.lastSeenAt ? 'STALE' : 'NONE';
    }

    if (connectionStatus === 'DISCONNECTED' || connectionStatus === 'NOT_CONFIGURED' || connectionStatus === 'STALE') {
      // Preserve last known readings, mark stale if we had readings
      if (target.lastUpdatedAt) {
        target.isStale = true;
      }
    } else if (connectionStatus === 'CONNECTED') {
      target.isStale = false;
    }

    if (prevStatus !== connectionStatus) {
      // Only log hardware connect/reconnect when USB actually transitions from disconnected/initial to connected
      if (connectionStatus === 'CONNECTED' && !prevUsbConnected) {
        const isReconnect = wasEverConnected;
        if (isOuter) this.outerWasConnected = true;
        else this.innerWasConnected = true;

        this.recordActivity({
          eventName: isReconnect ? `${label} reconnected` : `${label} connected`,
          eventCode: isReconnect ? 'ARDUINO_RECONNECTED' : 'ARDUINO_CONNECTED',
          sourceDevice,
          category: 'CONNECTION',
          severity: 'SUCCESS',
          status: 'CONNECTED',
          details: `${label} connected on ${target.portPath} (${target.baudRate} baud).`,
        });

        if (isReconnect) {
          notificationService.notifySecurityEvent('ARDUINO_RECONNECTED', { sourceDevice }).catch(() => {});
        }
      } else if (connectionStatus === 'DISCONNECTED' && prevUsbConnected) {
        this.recordActivity({
          eventName: `${label} disconnected`,
          eventCode: 'ARDUINO_DISCONNECTED',
          sourceDevice,
          category: 'CONNECTION',
          severity: 'CRITICAL',
          status: 'DISCONNECTED',
          details: error ? `Lost USB connection on ${target.portPath}: ${error}` : `USB connection lost on ${target.portPath}.`,
        });

        notificationService.notifySecurityEvent('ARDUINO_DISCONNECTED', { sourceDevice }).catch(() => {});
      } else if (connectionStatus === 'STALE' && prevStatus === 'CONNECTED') {
        this.recordActivity({
          eventName: `${label} heartbeat stale`,
          eventCode: 'ARDUINO_STALE',
          sourceDevice,
          category: 'CONNECTION',
          severity: 'WARNING',
          status: 'STALE',
          details: `COM port ${target.portPath} remains open, but no heartbeat was received within timeout.`,
        });
      }
    }

    this.broadcastState();
  }

  /**
   * Handles parsed telemetry or startup from the Outer Box Arduino.
   */
  handleOuterParsed(parsed) {
    if (!parsed || parsed.type === 'UNKNOWN') {
      return;
    }

    const now = new Date().toISOString();
    const wasStale = this.state.outer.connectionStatus === 'STALE' || this.state.outer.heartbeatStatus !== 'ACTIVE';
    this.state.lastHardwareCommunicationAt = now;
    this.state.outer.lastUpdatedAt = now;
    this.state.outer.lastSeenAt = now;
    this.state.outer.heartbeatStatus = 'ACTIVE';
    this.state.outer.isStale = false;
    if (this.state.outer.connectionStatus === 'STALE' && this.state.outer.usbConnected) {
      this.state.outer.connectionStatus = 'CONNECTED';
      this.state.outer.lastError = null;
    }

    if (parsed.type === 'STARTUP') {
      this.recordActivity({
        eventName: 'Outer Box firmware initialized',
        eventCode: 'OUTER_STARTUP',
        sourceDevice: 'OUTER_BOX',
        category: 'OUTER_BOX',
        severity: 'INFO',
        status: 'READY',
        details: 'Outer Arduino reported SMART SECURITY BOX STARTED.',
      });
      this.broadcastState();
      return;
    }

    if (parsed.type !== 'TELEMETRY') {
      return;
    }

    const prevBox = this.state.outer.boxStatus;
    const prevSec = this.state.outer.securityStatus;
    const prevQ = this.state.outer.qOutput;

    this.state.outer.boxStatus = parsed.boxStatus;
    this.state.outer.switchState = parsed.switchState;
    this.state.outer.securityStatus = parsed.securityStatus;
    this.state.outer.qOutput = parsed.qOutput;

    const isFirstReading = !this.outerHasBaseline;
    this.outerHasBaseline = true;

    let stateChanged = false;

    // 1. Box Open / Closed state transition
    if (isFirstReading) {
      this.state.outer.lastStateChangeAt = now;
      if (parsed.boxStatus === 'OPEN') {
        // Requirement 12: If first received status is already OPEN, display warning
        // and log baseline warning, but DO NOT treat as a new opening event or send push.
        stateChanged = true;
        this.state.outer.startupWarning =
          'Outer box was already OPEN when monitoring started. Warning displayed without firing a new opening alert.';
        this.recordActivity({
          eventName: 'Outer box already open at startup',
          eventCode: 'OUTER_OPEN_AT_STARTUP',
          sourceDevice: 'OUTER_BOX',
          category: 'OUTER_BOX',
          severity: 'WARNING',
          status: 'OPEN',
          details: 'Initial status check detected outer enclosure already OPEN; no new opening notification sent.',
        });
      } else {
        this.state.outer.startupWarning = null;
        this.recordActivity({
          eventName: 'Outer box closed',
          eventCode: 'OUTER_BOX_CLOSED',
          sourceDevice: 'OUTER_BOX',
          category: 'OUTER_BOX',
          severity: 'SUCCESS',
          status: 'CLOSED',
          details: 'Initial status check: outer enclosure is CLOSED.',
        });
      }
    } else if (prevBox !== parsed.boxStatus) {
      stateChanged = true;
      this.state.outer.lastStateChangeAt = now;
      this.state.outer.startupWarning = null;
      if (prevBox === 'CLOSED' && parsed.boxStatus === 'OPEN') {
        this.state.lastSecurityAlertAt = now;
        this.state.outer.lastSecurityAlertAt = now;
        this.recordActivity({
          eventName: 'Outer box opened',
          eventCode: 'OUTER_BOX_OPENED',
          sourceDevice: 'OUTER_BOX',
          category: 'OUTER_BOX',
          severity: 'CRITICAL',
          status: 'OPEN',
          details: 'Tamper switch transitioned from CLOSED to OPEN (HIGH).',
        });

        // Create persistent security event & trigger automatic laptop webcam capture (CLOSED -> OPEN only)
        const activeClients = this.io?.sockets?.sockets?.size ?? 0;
        const secEvent = securityEventService.createOpeningEvent({
          sourceDevice: 'OUTER_BOX',
          eventType: 'OUTER_BOX_OPENED',
          openedAt: now,
          hasActiveDashboard: activeClients > 0,
        });

        if (this.io && secEvent) {
          this.io.emit('security:outer-opened', {
            eventId: secEvent.eventId,
            eventType: 'OUTER_BOX_OPENED',
            timestamp: now,
            captureCount: config.camera.captureCount || 3,
            captureIntervalMs: config.camera.captureIntervalMs || 700,
          });
        }

        notificationService
          .notifySecurityEvent('OUTER_OPENED', {
            sourceDevice: 'OUTER_BOX',
            eventId: secEvent ? secEvent.eventId : '',
            eventType: 'OUTER_BOX_OPENED',
            timestamp: now,
            url: secEvent
              ? `/?view=security-monitoring&eventId=${encodeURIComponent(secEvent.eventId)}`
              : '/?view=security-monitoring',
          })
          .catch(() => {});
      } else if (parsed.boxStatus === 'CLOSED') {
        this.recordActivity({
          eventName: 'Outer box closed',
          eventCode: 'OUTER_BOX_CLOSED',
          sourceDevice: 'OUTER_BOX',
          category: 'OUTER_BOX',
          severity: 'SUCCESS',
          status: 'CLOSED',
          details: 'Tamper switch returned to CLOSED (LOW).',
        });
      }
    }

    // 2. 74HC74 Security state transition
    if (isFirstReading) {
      if (parsed.securityStatus === 'DETECTED') {
        stateChanged = true;
        this.state.outer.lastStateChangeAt = now;
        this.state.outer.lastSecurityEvent = `Already HIGH at startup (${new Date(now).toLocaleTimeString()})`;
        this.recordActivity({
          eventName: 'Security signal already active at startup',
          eventCode: 'SECURITY_DETECTED_AT_STARTUP',
          sourceDevice: 'OUTER_BOX',
          category: 'SECURITY',
          severity: 'WARNING',
          status: 'DETECTED',
          details: '74HC74 Q output was already HIGH at startup; waiting for new state transitions.',
        });
      } else {
        this.state.outer.lastSecurityEvent = 'Normal (Q: LOW)';
      }
    } else if (prevSec !== parsed.securityStatus || prevQ !== parsed.qOutput) {
      stateChanged = true;
      this.state.outer.lastStateChangeAt = now;
      if (parsed.securityStatus === 'DETECTED') {
        this.state.lastSecurityAlertAt = now;
        this.state.outer.lastSecurityAlertAt = now;
        this.state.outer.lastSecurityEvent = `Tampering detected (${new Date(now).toLocaleTimeString()})`;
        this.recordActivity({
          eventName: 'Security alert detected',
          eventCode: 'SECURITY_DETECTED',
          sourceDevice: 'OUTER_BOX',
          category: 'SECURITY',
          severity: 'CRITICAL',
          status: 'DETECTED',
          details: '74HC74 Q output changed from LOW to HIGH.',
        });
        notificationService.notifySecurityEvent('TAMPER_DETECTED', { sourceDevice: 'OUTER_BOX' }).catch(() => {});
      } else {
        this.state.outer.lastSecurityEvent = `Returned to normal (${new Date(now).toLocaleTimeString()})`;
        this.recordActivity({
          eventName: 'Security returned to normal',
          eventCode: 'SECURITY_NORMAL',
          sourceDevice: 'OUTER_BOX',
          category: 'SECURITY',
          severity: 'SUCCESS',
          status: 'NORMAL',
          details: '74HC74 Q output returned to LOW.',
        });
      }
    }

    // Always broadcast updated timestamp / live state (no duplicate DB logs on 500ms repeat)
    if (stateChanged || isFirstReading || wasStale) {
      this.broadcastState();
    } else if (this.io) {
      this.io.emit('state:heartbeat', {
        boxKey: 'outer',
        lastUpdatedAt: now,
        lastSeenAt: now,
        usbConnected: this.state.outer.usbConnected,
        usbStatus: this.state.outer.usbStatus,
        heartbeatStatus: 'ACTIVE',
        connectionStatus: this.state.outer.connectionStatus,
        isStale: false,
      });
    }
  }

  /**
   * Handles parsed events or 1-second heartbeats from the Inner Box Arduino.
   */
  handleInnerParsed(parsed) {
    if (!parsed || parsed.type === 'UNKNOWN') {
      return;
    }

    const now = new Date().toISOString();
    const nowMs = Date.now();
    const wasStale = this.state.inner.connectionStatus === 'STALE' || this.state.inner.heartbeatStatus !== 'ACTIVE';

    this.state.lastHardwareCommunicationAt = now;
    this.state.inner.lastUpdatedAt = now;
    this.state.inner.lastSeenAt = now;
    this.state.inner.heartbeatStatus = 'ACTIVE';
    this.state.inner.isStale = false;

    if (this.state.inner.usbConnected) {
      this.state.inner.connectionStatus = 'CONNECTED';
      this.state.inner.lastError = null;
    }

    // 1. Heartbeat messages update timestamps & gate/servo state WITHOUT creating logs,
    //    incrementing counters, or triggering push notifications.
    if (parsed.type === 'HEARTBEAT') {
      this.state.inner.lastHeartbeatAt = now;

      const changed =
        wasStale ||
        this.state.inner.gateStatus !== parsed.gateStatus ||
        this.state.inner.servoAngle !== parsed.servoAngle;

      this.state.inner.gateStatus = parsed.gateStatus;
      this.state.inner.servoAngle = parsed.servoAngle;
      if (!this.state.inner.lastGateActivity) {
        this.state.inner.lastGateActivity = `Gate ${parsed.gateStatus} (${parsed.servoAngle}° commanded)`;
        this.state.inner.lastGateActivityAt = now;
      }

      if (changed) {
        this.broadcastState();
      } else if (this.io) {
        this.io.emit('state:heartbeat', {
          boxKey: 'inner',
          lastUpdatedAt: now,
          lastHeartbeatAt: now,
          lastSeenAt: now,
          usbConnected: this.state.inner.usbConnected,
          usbStatus: this.state.inner.usbStatus,
          heartbeatStatus: 'ACTIVE',
          connectionStatus: this.state.inner.connectionStatus,
          isStale: false,
        });
      }
      return;
    }

    // 2. Event messages: deduplicate rapid serial bounce or redundant gate state repeats
    if (parsed.type === 'EVENT') {
      const isRapidBounce =
        this.lastInnerEvent.name === parsed.event && nowMs - this.lastInnerEvent.atMs < 250;
      if (isRapidBounce) {
        return;
      }
      if (
        parsed.event === 'GATE_OPEN' &&
        this.state.inner.gateStatus === 'OPEN' &&
        this.lastInnerEvent.name === 'GATE_OPEN' &&
        nowMs - this.lastInnerEvent.atMs < 1500
      ) {
        return;
      }
      if (
        parsed.event === 'GATE_CLOSED' &&
        this.state.inner.gateStatus === 'CLOSED' &&
        this.lastInnerEvent.name === 'GATE_CLOSED' &&
        nowMs - this.lastInnerEvent.atMs < 1500
      ) {
        return;
      }

      this.lastInnerEvent = { name: parsed.event, atMs: nowMs };

      switch (parsed.event) {
        case 'ACCESS_GRANTED': {
          this.state.inner.lastAccessResult = 'GRANTED';
          this.state.inner.lastAccessAt = now;
          this.state.inner.grantedCount += 1;
          this.saveMetric('inner_granted_count', this.state.inner.grantedCount);
          this.saveMetric('inner_last_access_result', 'GRANTED');
          this.saveMetric('inner_last_access_at', now);

          this.recordActivity({
            eventName: 'Password access granted',
            eventCode: 'ACCESS_GRANTED',
            sourceDevice: 'INNER_BOX',
            category: 'ACCESS',
            severity: 'SUCCESS',
            status: 'GRANTED',
            details: 'Valid keypad passcode verified on inner box hardware.',
          });
          notificationService.notifySecurityEvent('ACCESS_GRANTED', { sourceDevice: 'INNER_BOX' }).catch(() => {});
          break;
        }
        case 'ACCESS_DENIED': {
          this.state.inner.lastAccessResult = 'DENIED';
          this.state.inner.lastAccessAt = now;
          this.state.inner.deniedCount += 1;
          this.saveMetric('inner_denied_count', this.state.inner.deniedCount);
          this.saveMetric('inner_last_access_result', 'DENIED');
          this.saveMetric('inner_last_access_at', now);

          this.recordActivity({
            eventName: 'Password access denied',
            eventCode: 'ACCESS_DENIED',
            sourceDevice: 'INNER_BOX',
            category: 'ACCESS',
            severity: 'CRITICAL',
            status: 'DENIED',
            details: 'Incorrect keypad password entered on inner box.',
          });
          notificationService.notifySecurityEvent('ACCESS_DENIED', { sourceDevice: 'INNER_BOX' }).catch(() => {});
          break;
        }
        case 'GATE_OPEN': {
          this.state.inner.gateStatus = 'OPEN';
          this.state.inner.servoAngle = 90;
          this.state.inner.lastGateActivity = 'Gate opened (90° commanded)';
          this.state.inner.lastGateActivityAt = now;

          this.recordActivity({
            eventName: 'Inner gate opened',
            eventCode: 'GATE_OPEN',
            sourceDevice: 'INNER_BOX',
            category: 'INNER_BOX',
            severity: 'INFO',
            status: 'OPEN',
            details: 'SG90 servo commanded to 90° for 5-second access window.',
          });
          notificationService.notifySecurityEvent('GATE_OPEN', { sourceDevice: 'INNER_BOX' }).catch(() => {});
          break;
        }
        case 'GATE_CLOSED': {
          this.state.inner.gateStatus = 'CLOSED';
          this.state.inner.servoAngle = 0;
          this.state.inner.lastGateActivity = 'Gate automatically closed (0° commanded)';
          this.state.inner.lastGateActivityAt = now;

          this.recordActivity({
            eventName: 'Inner gate closed',
            eventCode: 'GATE_CLOSED',
            sourceDevice: 'INNER_BOX',
            category: 'INNER_BOX',
            severity: 'INFO',
            status: 'CLOSED',
            details: 'SG90 servo automatically commanded back to 0°.',
          });
          notificationService.notifySecurityEvent('GATE_CLOSED', { sourceDevice: 'INNER_BOX' }).catch(() => {});
          break;
        }
        case 'PASSWORD_CLEARED': {
          this.recordActivity({
            eventName: 'Keypad entry cleared',
            eventCode: 'PASSWORD_CLEARED',
            sourceDevice: 'INNER_BOX',
            category: 'ACCESS',
            severity: 'INFO',
            status: 'CLEARED',
            details: 'Visitor cleared keypad buffer using * key.',
          });
          break;
        }
        default:
          break;
      }

      this.broadcastState();
    }
  }

  recordEsp32Heartbeat(timestamp) {
    const now = timestamp || new Date().toISOString();
    this.state.lastHardwareCommunicationAt = now;
    this.state.outer.lastUpdatedAt = now;
    this.state.outer.lastSeenAt = now;
  }

  /**
   * Integrates ESP32 HTTP tamper events (/api/device/events) into live dashboard state & logs.
   */
  handleEsp32TamperEvent({ deviceId, deviceName, eventType, state, timestamp }) {
    const now = timestamp || new Date().toISOString();
    this.state.lastHardwareCommunicationAt = now;
    this.state.outer.lastUpdatedAt = now;
    this.state.outer.lastSeenAt = now;
    this.state.outer.lastStateChangeAt = now;
    this.state.outer.startupWarning = null;

    if (eventType === 'TAMPER_OPEN' || state === 'OPEN') {
      this.state.outer.boxStatus = 'OPEN';
      this.state.outer.switchState = 'OPEN (ESP32)';
      this.state.outer.securityStatus = 'DETECTED';
      this.state.outer.qOutput = 'HIGH';
      this.state.outer.lastSecurityEvent = `ESP32 tamper detected (${deviceId})`;
      this.state.lastSecurityAlertAt = now;
      this.state.outer.lastSecurityAlertAt = now;

      this.recordActivity({
        eventName: 'Outer box opened (ESP32)',
        eventCode: 'ESP32_TAMPER_OPEN',
        sourceDevice: 'OUTER_BOX',
        category: 'SECURITY',
        severity: 'CRITICAL',
        status: 'OPEN',
        details: `${deviceName || 'Smart Security Box'} (${deviceId}) reported outer compartment opened.`,
      });
    } else if (eventType === 'TAMPER_CLOSED' || state === 'SECURE') {
      this.state.outer.boxStatus = 'CLOSED';
      this.state.outer.switchState = 'CLOSED (ESP32)';
      this.state.outer.securityStatus = 'NORMAL';
      this.state.outer.qOutput = 'LOW';
      this.state.outer.lastSecurityEvent = `ESP32 secured (${deviceId})`;

      this.recordActivity({
        eventName: 'Outer box secured (ESP32)',
        eventCode: 'ESP32_TAMPER_CLOSED',
        sourceDevice: 'OUTER_BOX',
        category: 'OUTER_BOX',
        severity: 'SUCCESS',
        status: 'CLOSED',
        details: `${deviceName || 'Smart Security Box'} (${deviceId}) reported outer compartment closed.`,
      });
    }

    this.broadcastState();
  }
}

module.exports = new StateManager();

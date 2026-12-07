const express = require('express');
const { getDb } = require('../../database/db');
const { requireDeviceAuth } = require('../middleware/deviceAuth');
const { sendPushToUser } = require('../services/pushService');
const notificationService = require('../services/notificationService');
const stateManager = require('../services/stateManager');
const { isValidIsoTimestamp, sanitizeText } = require('../utils/validation');

const router = express.Router();

const EVENT_TO_STATE = {
  TAMPER_OPEN: 'OPEN',
  TAMPER_CLOSED: 'SECURE',
};

const VALID_STATES = new Set(['OPEN', 'SECURE']);

function buildEventMessage(eventType, device) {
  if (eventType === 'TAMPER_OPEN') {
    return `Tamper detected: ${device.name} (${device.device_id}) was opened.`;
  }
  if (eventType === 'TAMPER_CLOSED') {
    return `Case secured: ${device.name} (${device.device_id}) is closed.`;
  }
  return `Status update from ${device.device_id}.`;
}

/**
 * Shared handler for tamper events and periodic heartbeats from authenticated ESP32 devices.
 */
async function processDeviceReport(req, res, { defaultEventType }) {
  const rawEventType = sanitizeText(req.body?.eventType || defaultEventType, 32).toUpperCase();
  const rawState = sanitizeText(req.body?.state, 16).toUpperCase();
  const rawTimestamp = req.body?.timestamp;

  if (!['TAMPER_OPEN', 'TAMPER_CLOSED', 'HEARTBEAT'].includes(rawEventType)) {
    return res.status(400).json({
      error: 'Invalid eventType. Expected TAMPER_OPEN, TAMPER_CLOSED, or HEARTBEAT.',
    });
  }

  let nextState = rawState;
  if (rawEventType in EVENT_TO_STATE) {
    const expectedState = EVENT_TO_STATE[rawEventType];
    if (nextState && nextState !== expectedState) {
      return res.status(400).json({
        error: `State "${nextState}" does not match eventType "${rawEventType}".`,
      });
    }
    nextState = expectedState;
  } else if (!VALID_STATES.has(nextState)) {
    nextState = req.device.current_state !== 'UNKNOWN' ? req.device.current_state : 'SECURE';
  }

  let deviceTimestamp = null;
  if (rawTimestamp !== undefined && rawTimestamp !== null && rawTimestamp !== '') {
    if (!isValidIsoTimestamp(rawTimestamp)) {
      return res.status(400).json({ error: 'Invalid ISO-8601 timestamp.' });
    }
    deviceTimestamp = new Date(rawTimestamp).toISOString();
  }

  const db = getDb();
  const now = new Date().toISOString();

  // Always refresh last_seen_at so the dashboard reflects that the ESP32 is online.
  if (rawEventType === 'HEARTBEAT') {
    const updatedState = req.device.current_state === 'UNKNOWN' ? nextState : req.device.current_state;
    db.prepare('UPDATE devices SET last_seen_at = ?, current_state = ? WHERE id = ?').run(
      now,
      updatedState,
      req.device.id
    );
    stateManager.recordEsp32Heartbeat(now);

    return res.json({
      ok: true,
      eventType: 'HEARTBEAT',
      state: updatedState,
      lastSeenAt: now,
    });
  }

  // Deduplicate repeated alerts while the switch remains in the same physical state.
  if (req.device.current_state === nextState && req.device.last_event_type === rawEventType) {
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now, req.device.id);
    return res.json({
      ok: true,
      deduplicated: true,
      state: nextState,
      lastSeenAt: now,
    });
  }

  const message = buildEventMessage(rawEventType, req.device);

  let eventId = null;
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      `UPDATE devices
       SET current_state = ?, last_event_type = ?, last_activity_at = ?, last_seen_at = ?
       WHERE id = ?`
    ).run(nextState, rawEventType, now, now, req.device.id);

    const insertResult = db
      .prepare(
        `INSERT INTO events (device_id, event_type, state, message, device_timestamp, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(req.device.device_id, rawEventType, nextState, message, deviceTimestamp, now);

    eventId = Number(insertResult.lastInsertRowid);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  // Update live dashboard state & SQLite activity logs for Smart Security Box UI
  stateManager.handleEsp32TamperEvent({
    deviceId: req.device.device_id,
    deviceName: req.device.name,
    eventType: rawEventType,
    state: nextState,
    timestamp: now,
  });

  let pushResult = null;
  let fcmResult = null;
  if (rawEventType === 'TAMPER_OPEN') {
    const [webPushRes, fcmPushRes] = await Promise.all([
      sendPushToUser(req.device.owner_id, {
        title: 'SECURITY ALERT!',
        body: 'Your Smart Security Box outer compartment has been opened.',
        tag: `caseguard-tamper-${req.device.device_id}`,
        renotify: true,
        requireInteraction: true,
        data: {
          url: '/',
          deviceId: req.device.device_id,
          deviceName: req.device.name,
          eventType: rawEventType,
          state: nextState,
          timestamp: now,
        },
      }),
      notificationService.notifyEsp32TamperOpen(req.device, {
        eventId,
        timestamp: now,
      }),
    ]);
    pushResult = webPushRes;
    fcmResult = fcmPushRes;
  }

  return res.status(201).json({
    ok: true,
    deduplicated: false,
    eventId,
    deviceId: req.device.device_id,
    eventType: rawEventType,
    state: nextState,
    timestamp: now,
    pushResult,
    fcmResult,
  });
}

/**
 * POST /api/device/events
 * Receives tamper state-change events from an authenticated ESP32.
 */
router.post('/events', requireDeviceAuth, async (req, res) => {
  try {
    return await processDeviceReport(req, res, { defaultEventType: '' });
  } catch (err) {
    console.error('[DeviceEvents] Error handling event:', err);
    return res.status(500).json({ error: 'Internal server error processing device event.' });
  }
});

/**
 * POST /api/device/heartbeat
 * Receives periodic keepalive pings from an authenticated ESP32.
 */
router.post('/heartbeat', requireDeviceAuth, async (req, res) => {
  try {
    return await processDeviceReport(req, res, { defaultEventType: 'HEARTBEAT' });
  } catch (err) {
    console.error('[DeviceEvents] Error handling heartbeat:', err);
    return res.status(500).json({ error: 'Internal server error processing heartbeat.' });
  }
});

module.exports = router;

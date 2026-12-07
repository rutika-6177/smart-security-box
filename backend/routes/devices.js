const express = require('express');
const config = require('../../config/env');
const { getDb } = require('../../database/db');
const { requireAuth } = require('../middleware/auth');
const {
  sanitizeText,
  normalizeDeviceId,
  isValidDeviceId,
  generateDeviceSecret,
  hashSecret,
} = require('../utils/validation');

const router = express.Router();

// All device management routes require an authenticated owner session.
router.use(requireAuth);

function computeConnectionStatus(lastSeenAt) {
  if (!lastSeenAt) return 'OFFLINE';
  const lastSeenMs = Date.parse(lastSeenAt);
  if (Number.isNaN(lastSeenMs)) return 'OFFLINE';
  const ageSeconds = (Date.now() - lastSeenMs) / 1000;
  return ageSeconds <= config.deviceOnlineTimeoutSec ? 'ONLINE' : 'OFFLINE';
}

function formatDevice(row) {
  return {
    id: row.id,
    deviceId: row.device_id,
    name: row.name,
    currentState: row.current_state,
    lastEventType: row.last_event_type,
    lastActivityAt: row.last_activity_at,
    lastSeenAt: row.last_seen_at,
    connectionStatus: computeConnectionStatus(row.last_seen_at),
    createdAt: row.created_at,
  };
}

function getOwnedDevice(db, deviceId, ownerId) {
  return db
    .prepare(
      `SELECT id, device_id, name, owner_id, current_state, last_event_type, last_activity_at, last_seen_at, created_at
       FROM devices
       WHERE device_id = ? AND owner_id = ?`
    )
    .get(deviceId, ownerId);
}

/**
 * GET /api/devices
 * Lists all devices owned by the logged-in user.
 */
router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, device_id, name, current_state, last_event_type, last_activity_at, last_seen_at, created_at
       FROM devices
       WHERE owner_id = ?
       ORDER BY created_at ASC`
    )
    .all(req.user.id);

  return res.json({
    devices: rows.map(formatDevice),
    onlineTimeoutSec: config.deviceOnlineTimeoutSec,
  });
});

/**
 * POST /api/devices
 * Registers a new ESP32 device for the logged-in owner and returns its secret once.
 */
router.post('/', (req, res) => {
  const deviceId = normalizeDeviceId(req.body?.deviceId);
  const name = sanitizeText(req.body?.name, 80) || 'Security Case';

  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({
      error: 'Device ID must be 3-32 characters (letters, numbers, hyphens, or underscores).',
    });
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM devices WHERE device_id = ?').get(deviceId);
  if (existing) {
    return res.status(409).json({
      error: `Device ID "${deviceId}" is already registered.`,
    });
  }

  const deviceSecret = generateDeviceSecret();
  const secretHash = hashSecret(deviceSecret);
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      `INSERT INTO devices (device_id, name, owner_id, device_secret_hash, current_state, created_at)
       VALUES (?, ?, ?, ?, 'UNKNOWN', ?)`
    ).run(deviceId, name, req.user.id, secretHash, now);

    db.prepare(
      `INSERT INTO events (device_id, event_type, state, message, created_at)
       VALUES (?, 'DEVICE_REGISTERED', 'UNKNOWN', ?, ?)`
    ).run(deviceId, `Device ${deviceId} registered by ${req.user.name}.`, now);

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const created = getOwnedDevice(db, deviceId, req.user.id);
  return res.status(201).json({
    device: formatDevice(created),
    deviceSecret,
  });
});

/**
 * POST /api/devices/:deviceId/rotate-secret
 * Generates a fresh device secret for the ESP32 and returns it once.
 */
router.post('/:deviceId/rotate-secret', (req, res) => {
  const deviceId = normalizeDeviceId(req.params.deviceId);
  const db = getDb();
  const device = getOwnedDevice(db, deviceId, req.user.id);

  if (!device) {
    return res.status(404).json({ error: 'Device not found for this account.' });
  }

  const deviceSecret = generateDeviceSecret();
  const secretHash = hashSecret(deviceSecret);

  db.prepare('UPDATE devices SET device_secret_hash = ? WHERE id = ?').run(secretHash, device.id);

  return res.json({
    deviceId: device.device_id,
    deviceSecret,
  });
});

/**
 * GET /api/devices/:deviceId/events
 * Returns recent tamper and status events for a device owned by the user.
 */
router.get('/:deviceId/events', (req, res) => {
  const deviceId = normalizeDeviceId(req.params.deviceId);
  const limitRaw = Number.parseInt(req.query.limit || '50', 10);
  const limit = Number.isNaN(limitRaw) ? 50 : Math.min(Math.max(limitRaw, 1), 200);

  const db = getDb();
  const device = getOwnedDevice(db, deviceId, req.user.id);
  if (!device) {
    return res.status(404).json({ error: 'Device not found for this account.' });
  }

  const events = db
    .prepare(
      `SELECT id, device_id AS deviceId, event_type AS eventType, state, message, device_timestamp AS deviceTimestamp, created_at AS createdAt
       FROM events
       WHERE device_id = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(device.device_id, limit);

  return res.json({ events });
});

/**
 * DELETE /api/devices/:deviceId/events
 * Clears event history for a device owned by the user.
 */
router.delete('/:deviceId/events', (req, res) => {
  const deviceId = normalizeDeviceId(req.params.deviceId);
  const db = getDb();
  const device = getOwnedDevice(db, deviceId, req.user.id);
  if (!device) {
    return res.status(404).json({ error: 'Device not found for this account.' });
  }

  db.prepare('DELETE FROM events WHERE device_id = ?').run(device.device_id);
  return res.json({ ok: true });
});

/**
 * DELETE /api/devices/:deviceId
 * Unregisters a device owned by the user.
 */
router.delete('/:deviceId', (req, res) => {
  const deviceId = normalizeDeviceId(req.params.deviceId);
  const db = getDb();
  const device = getOwnedDevice(db, deviceId, req.user.id);
  if (!device) {
    return res.status(404).json({ error: 'Device not found for this account.' });
  }

  db.prepare('DELETE FROM devices WHERE id = ?').run(device.id);
  return res.json({ ok: true });
});

module.exports = router;

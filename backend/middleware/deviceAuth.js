const { getDb } = require('../../database/db');
const { normalizeDeviceId, isValidDeviceId, verifySecret } = require('../utils/validation');

/**
 * Authenticates incoming ESP32 requests using deviceId and X-Device-Secret header.
 */
function requireDeviceAuth(req, res, next) {
  const rawDeviceId = req.body?.deviceId || req.header('X-Device-Id');
  const deviceId = normalizeDeviceId(rawDeviceId);
  const deviceSecret = req.header('X-Device-Secret');

  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ error: 'Invalid or missing deviceId.' });
  }

  if (!deviceSecret || typeof deviceSecret !== 'string') {
    return res.status(401).json({ error: 'Missing X-Device-Secret header.' });
  }

  const db = getDb();
  const device = db
    .prepare(
      'SELECT id, device_id, name, owner_id, device_secret_hash, current_state, last_event_type, last_activity_at, last_seen_at FROM devices WHERE device_id = ?'
    )
    .get(deviceId);

  if (!device || !verifySecret(deviceSecret, device.device_secret_hash)) {
    return res.status(401).json({ error: 'Invalid device credentials.' });
  }

  req.device = {
    id: device.id,
    device_id: device.device_id,
    name: device.name,
    owner_id: device.owner_id,
    current_state: device.current_state,
    last_event_type: device.last_event_type,
    last_activity_at: device.last_activity_at,
    last_seen_at: device.last_seen_at,
  };

  return next();
}

module.exports = {
  requireDeviceAuth,
};

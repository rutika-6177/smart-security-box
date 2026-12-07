const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb } = require('../../database/db');
const {
  signAuthToken,
  setAuthCookie,
  clearAuthCookie,
  requireAuth,
} = require('../middleware/auth');
const {
  sanitizeText,
  isValidEmail,
  normalizeDeviceId,
  isValidDeviceId,
  generateDeviceSecret,
  hashSecret,
} = require('../utils/validation');

const router = express.Router();

/**
 * POST /api/auth/register
 * Registers a new case owner and optionally pairs their first ESP32 case device.
 */
router.post('/register', async (req, res) => {
  try {
    const name = sanitizeText(req.body?.name, 80);
    const email = sanitizeText(req.body?.email, 254).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const rawDeviceId = req.body?.deviceId;
    const deviceId = rawDeviceId ? normalizeDeviceId(rawDeviceId) : '';
    const deviceName = sanitizeText(req.body?.deviceName, 80) || 'Primary Security Case';

    if (name.length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    }
    if (deviceId && !isValidDeviceId(deviceId)) {
      return res.status(400).json({
        error: 'Device ID must be 3-32 characters (letters, numbers, hyphens, or underscores).',
      });
    }

    const db = getDb();
    const existingUser = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    if (deviceId) {
      const existingDevice = db.prepare('SELECT id FROM devices WHERE device_id = ?').get(deviceId);
      if (existingDevice) {
        return res.status(409).json({
          error: `Device ID "${deviceId}" is already registered to another owner.`,
        });
      }
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const now = new Date().toISOString();

    let createdUser = null;
    let createdDevice = null;

    db.exec('BEGIN IMMEDIATE;');
    try {
      const userInsert = db
        .prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(name, email, passwordHash, now);

      const userId = Number(userInsert.lastInsertRowid);
      createdUser = { id: userId, name, email, created_at: now };

      if (deviceId) {
        const deviceSecret = generateDeviceSecret();
        const secretHash = hashSecret(deviceSecret);

        db.prepare(
          `INSERT INTO devices (device_id, name, owner_id, device_secret_hash, current_state, created_at)
           VALUES (?, ?, ?, ?, 'UNKNOWN', ?)`
        ).run(deviceId, deviceName, userId, secretHash, now);

        db.prepare(
          `INSERT INTO events (device_id, event_type, state, message, created_at)
           VALUES (?, 'DEVICE_REGISTERED', 'UNKNOWN', ?, ?)`
        ).run(deviceId, `Device ${deviceId} registered to ${name}.`, now);

        createdDevice = {
          deviceId,
          name: deviceName,
          deviceSecret,
        };
      }

      db.exec('COMMIT;');
    } catch (txErr) {
      db.exec('ROLLBACK;');
      throw txErr;
    }

    const token = signAuthToken(createdUser);
    setAuthCookie(res, token);

    return res.status(201).json({
      user: createdUser,
      device: createdDevice,
    });
  } catch (err) {
    console.error('[Auth] Register error:', err);
    return res.status(500).json({ error: 'Failed to create account. Please try again.' });
  }
});

/**
 * POST /api/auth/login
 * Authenticates an existing case owner and sets an HttpOnly JWT session cookie.
 */
router.post('/login', async (req, res) => {
  try {
    const email = sanitizeText(req.body?.email, 254).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!isValidEmail(email) || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const db = getDb();
    const userRow = db
      .prepare('SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?')
      .get(email);

    if (!userRow) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const validPassword = await bcrypt.compare(password, userRow.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = {
      id: userRow.id,
      name: userRow.name,
      email: userRow.email,
      created_at: userRow.created_at,
    };

    const token = signAuthToken(user);
    setAuthCookie(res, token);

    return res.json({ user });
  } catch (err) {
    console.error('[Auth] Login error:', err);
    return res.status(500).json({ error: 'Failed to log in. Please try again.' });
  }
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  return res.json({ ok: true });
});

/**
 * GET /api/auth/me
 */
router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

module.exports = router;

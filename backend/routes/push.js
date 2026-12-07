const express = require('express');
const config = require('../../config/env');
const { getDb } = require('../../database/db');
const { requireAuth } = require('../middleware/auth');
const { sendPushToUser } = require('../services/pushService');
const { sanitizeText } = require('../utils/validation');

const router = express.Router();

router.use(requireAuth);

/**
 * GET /api/push/vapid-public-key
 * Returns only the public VAPID key so the browser can create a push subscription.
 */
router.get('/vapid-public-key', (req, res) => {
  if (!config.vapid.enabled) {
    return res.status(503).json({
      error: 'Web Push is not configured on the server. Generate VAPID keys and set them in .env.',
    });
  }

  return res.json({ publicKey: config.vapid.publicKey });
});

/**
 * GET /api/push/status
 */
router.get('/status', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?')
    .get(req.user.id);

  return res.json({
    vapidConfigured: config.vapid.enabled,
    subscriptionCount: row ? row.count : 0,
  });
});

/**
 * POST /api/push/subscribe
 * Saves or updates a browser PushSubscription for the authenticated user.
 */
router.post('/subscribe', (req, res) => {
  const subscription = req.body?.subscription || req.body;
  const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
  const p256dh = typeof subscription?.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
  const auth = typeof subscription?.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';

  if (!endpoint || !endpoint.startsWith('https://') || !p256dh || !auth) {
    return res.status(400).json({ error: 'Invalid Web Push subscription object.' });
  }

  const userAgent = sanitizeText(req.header('User-Agent') || '', 200);
  const now = new Date().toISOString();
  const db = getDb();

  db.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       user_agent = excluded.user_agent,
       updated_at = excluded.updated_at`
  ).run(req.user.id, endpoint, p256dh, auth, userAgent, now, now);

  return res.status(201).json({ ok: true });
});

/**
 * DELETE /api/push/subscribe
 * Removes a browser PushSubscription (or all for this user if endpoint not provided).
 */
router.delete('/subscribe', (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  const db = getDb();

  if (endpoint) {
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(
      req.user.id,
      endpoint
    );
  } else {
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(req.user.id);
  }

  return res.json({ ok: true });
});

/**
 * POST /api/push/test
 * Sends a test push notification to all subscribed browsers for the authenticated user.
 */
router.post('/test', async (req, res) => {
  try {
    const result = await sendPushToUser(req.user.id, {
      title: 'CaseGuard Test Notification',
      body: 'Browser push alerts are active for your CaseGuard account.',
      tag: 'caseguard-test-alert',
      renotify: true,
      data: {
        url: '/',
        eventType: 'TEST_ALERT',
        timestamp: new Date().toISOString(),
      },
    });

    if (result.skipped && result.sent === 0) {
      return res.status(400).json({
        error: result.reason || 'No active push subscription found.',
        result,
      });
    }

    return res.json({ ok: true, result });
  } catch (err) {
    console.error('[Push] Test notification error:', err);
    return res.status(500).json({ error: 'Failed to send test push notification.' });
  }
});

module.exports = router;

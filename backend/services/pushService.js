const webpush = require('web-push');
const config = require('../../config/env');
const { getDb } = require('../../database/db');

let vapidConfigured = false;

function initPushService() {
  if (config.vapid.enabled && !vapidConfigured) {
    webpush.setVapidDetails(
      config.vapid.subject,
      config.vapid.publicKey,
      config.vapid.privateKey
    );
    vapidConfigured = true;
  }
}

/**
 * Sends a Web Push notification to all active browser subscriptions of a specific user.
 * Automatically removes expired or unsubscribed endpoints (HTTP 404 / 410).
 */
async function sendPushToUser(userId, payload) {
  initPushService();

  if (!config.vapid.enabled) {
    return {
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: true,
      reason: 'VAPID keys are not configured on the server.',
    };
  }

  const db = getDb();
  const subscriptions = db
    .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?')
    .all(userId);

  if (subscriptions.length === 0) {
    return {
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: true,
      reason: 'No push subscriptions registered for this owner.',
    };
  }

  const serializedPayload = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  let removed = 0;

  const deleteSubStmt = db.prepare('DELETE FROM push_subscriptions WHERE id = ?');

  await Promise.all(
    subscriptions.map(async (sub) => {
      const pushSubscription = {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      };

      try {
        await webpush.sendNotification(pushSubscription, serializedPayload, {
          TTL: 3600,
          urgency: 'high',
        });
        sent += 1;
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          deleteSubStmt.run(sub.id);
          removed += 1;
        } else {
          failed += 1;
          console.error('[Push] Failed to send notification:', err?.statusCode || err?.message);
        }
      }
    })
  );

  return { sent, failed, removed, skipped: false };
}

module.exports = {
  initPushService,
  sendPushToUser,
};

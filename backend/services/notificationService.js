const fs = require('node:fs');
const { initializeApp, getApps, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const config = require('../../config/env');
const { getDb } = require('../../database/db');

let firebaseApp = null;
let initError = null;
let initializedAttempted = false;
let remoteRelayOnly = false;
let customMessagingSender = null;
let ioInstance = null;

const recentDispatchMap = new Map();
const DEDUP_WINDOW_MS = 2000;

function setIo(io) {
  ioInstance = io;
}

function setRemoteRelayOnly(enabled) {
  remoteRelayOnly = Boolean(enabled);
}

function setCustomMessagingSender(fn) {
  customMessagingSender = typeof fn === 'function' ? fn : null;
}

function resetAdminForTest() {
  firebaseApp = null;
  initError = null;
  initializedAttempted = false;
  recentDispatchMap.clear();
}

const NOTIFICATION_TEMPLATES = {
  OUTER_OPENED: {
    title: 'SECURITY ALERT!',
    body: 'Your outer box has been opened. Security photographs are being captured. Open the dashboard to view the photographs.',
    critical: true,
    prefKey: 'criticalSecurityAlerts',
  },
  ESP32_OUTER_OPENED: {
    title: 'SECURITY ALERT!',
    body: 'Your Smart Security Box outer compartment has been opened.',
    critical: true,
    prefKey: 'criticalSecurityAlerts',
  },
  TAMPER_DETECTED: {
    title: 'SMART SECURITY BOX',
    body: 'TAMPERING DETECTED – Security signal received from the outer box.',
    critical: true,
    prefKey: 'criticalSecurityAlerts',
  },
  ACCESS_DENIED: {
    title: 'SMART SECURITY BOX',
    body: 'ACCESS DENIED – An incorrect password was entered.',
    critical: true,
    prefKey: 'accessDeniedAlerts',
  },
  ACCESS_GRANTED: {
    title: 'SMART SECURITY BOX',
    body: 'ACCESS GRANTED – Inner box access was successful.',
    critical: false,
    prefKey: 'accessGrantedAlerts',
  },
  GATE_OPEN: {
    title: 'SMART SECURITY BOX',
    body: 'INNER GATE – Gate opened successfully.',
    critical: false,
    prefKey: 'gateActivityAlerts',
  },
  GATE_CLOSED: {
    title: 'SMART SECURITY BOX',
    body: 'INNER GATE – Gate has automatically closed.',
    critical: false,
    prefKey: 'gateActivityAlerts',
  },
  ARDUINO_DISCONNECTED: {
    title: 'SMART SECURITY BOX',
    body: 'HARDWARE ALERT – An Arduino connection was lost.',
    critical: true,
    prefKey: 'connectionAlerts',
  },
  ARDUINO_RECONNECTED: {
    title: 'SMART SECURITY BOX',
    body: 'HARDWARE STATUS – Arduino connection restored.',
    critical: false,
    prefKey: 'connectionAlerts',
  },
};

function initFirebaseAdmin() {
  if (firebaseApp || initializedAttempted) {
    return Boolean(firebaseApp);
  }
  initializedAttempted = true;

  if (!config.firebase.adminConfigured) {
    initError = 'Firebase Admin credentials are not configured in .env.';
    return false;
  }

  try {
    const existingApps = getApps();
    if (existingApps.length > 0) {
      firebaseApp = existingApps[0];
      initError = null;
      return true;
    }

    let credential;
    if (config.firebase.serviceAccountPath) {
      if (!fs.existsSync(config.firebase.serviceAccountPath)) {
        initError = `Service account file not found at ${config.firebase.serviceAccountPath}`;
        console.warn(`[FCM] ${initError}`);
        return false;
      }
      const raw = fs.readFileSync(config.firebase.serviceAccountPath, 'utf8');
      const serviceAccount = JSON.parse(raw);
      if (!serviceAccount?.project_id || !serviceAccount?.client_email || !serviceAccount?.private_key) {
        initError = 'Service account JSON is missing project_id, client_email, or private_key.';
        console.warn(`[FCM] ${initError}`);
        return false;
      }
      credential = cert(serviceAccount);
    } else {
      credential = cert({
        projectId: config.firebase.projectId,
        clientEmail: config.firebase.clientEmail,
        privateKey: config.firebase.privateKey,
      });
    }

    firebaseApp = initializeApp({
      credential,
    });
    initError = null;
    console.log('[FCM] Firebase Admin SDK initialized.');
    return true;
  } catch (err) {
    initError = err?.message || 'Failed to initialize Firebase Admin SDK.';
    console.error('[FCM] Initialization failed:', initError);
    firebaseApp = null;
    return false;
  }
}

function getFirebaseApp() {
  initFirebaseAdmin();
  return firebaseApp;
}

function getPreferences() {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM notification_preferences WHERE id = 1')
    .get();

  if (!row) {
    return {
      pushEnabled: true,
      criticalSecurityAlerts: true,
      accessDeniedAlerts: true,
      accessGrantedAlerts: true,
      gateActivityAlerts: false,
      connectionAlerts: true,
      nonCriticalEnabled: true,
    };
  }

  return {
    pushEnabled: Boolean(row.push_enabled),
    criticalSecurityAlerts: Boolean(row.critical_security_alerts),
    accessDeniedAlerts: Boolean(row.access_denied_alerts),
    accessGrantedAlerts: Boolean(row.access_granted_alerts),
    gateActivityAlerts: Boolean(row.gate_activity_alerts),
    connectionAlerts: Boolean(row.connection_alerts),
    nonCriticalEnabled: Boolean(row.non_critical_enabled),
  };
}

function updatePreferences(updates) {
  const current = getPreferences();
  const next = {
    pushEnabled: updates.pushEnabled !== undefined ? Boolean(updates.pushEnabled) : current.pushEnabled,
    criticalSecurityAlerts:
      updates.criticalSecurityAlerts !== undefined
        ? Boolean(updates.criticalSecurityAlerts)
        : current.criticalSecurityAlerts,
    accessDeniedAlerts:
      updates.accessDeniedAlerts !== undefined
        ? Boolean(updates.accessDeniedAlerts)
        : current.accessDeniedAlerts,
    accessGrantedAlerts:
      updates.accessGrantedAlerts !== undefined
        ? Boolean(updates.accessGrantedAlerts)
        : current.accessGrantedAlerts,
    gateActivityAlerts:
      updates.gateActivityAlerts !== undefined
        ? Boolean(updates.gateActivityAlerts)
        : current.gateActivityAlerts,
    connectionAlerts:
      updates.connectionAlerts !== undefined
        ? Boolean(updates.connectionAlerts)
        : current.connectionAlerts,
    nonCriticalEnabled:
      updates.nonCriticalEnabled !== undefined
        ? Boolean(updates.nonCriticalEnabled)
        : current.nonCriticalEnabled,
  };

  // If user toggles off non-critical notifications as a quick preset
  if (updates.nonCriticalEnabled === false && updates.gateActivityAlerts === undefined) {
    next.gateActivityAlerts = false;
  }

  const db = getDb();
  db.prepare(
    `UPDATE notification_preferences SET
      push_enabled = ?,
      critical_security_alerts = ?,
      access_denied_alerts = ?,
      access_granted_alerts = ?,
      gate_activity_alerts = ?,
      connection_alerts = ?,
      non_critical_enabled = ?,
      updated_at = ?
     WHERE id = 1`
  ).run(
    next.pushEnabled ? 1 : 0,
    next.criticalSecurityAlerts ? 1 : 0,
    next.accessDeniedAlerts ? 1 : 0,
    next.accessGrantedAlerts ? 1 : 0,
    next.gateActivityAlerts ? 1 : 0,
    next.connectionAlerts ? 1 : 0,
    next.nonCriticalEnabled ? 1 : 0,
    new Date().toISOString()
  );

  return next;
}

function registerToken(token, deviceLabel = 'Android / Browser', userAgent = '', userId = null) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO fcm_tokens (token, user_id, device_label, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET
       user_id = COALESCE(excluded.user_id, fcm_tokens.user_id),
       device_label = excluded.device_label,
       user_agent = excluded.user_agent,
       updated_at = excluded.updated_at`
  ).run(token, userId, deviceLabel, userAgent, now, now);
}

function removeToken(token) {
  const db = getDb();
  if (token) {
    db.prepare('DELETE FROM fcm_tokens WHERE token = ?').run(token);
  } else {
    db.prepare('DELETE FROM fcm_tokens').run();
  }
}

function listRegisteredDevices() {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, token, device_label, user_agent, created_at, updated_at FROM fcm_tokens ORDER BY updated_at DESC')
    .all();

  return rows.map((row) => ({
    id: row.id,
    tokenPreview: row.token.length > 16 ? `${row.token.slice(0, 8)}...${row.token.slice(-6)}` : '***',
    deviceLabel: row.device_label,
    userAgent: row.user_agent,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

function recordNotificationHistory({
  eventKey,
  title,
  body,
  sourceDevice = 'SYSTEM',
  sentCount = 0,
  failedCount = 0,
  status = 'DISPATCHED',
  reason = '',
}) {
  const db = getDb();
  const createdAt = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO notification_history (event_key, title, body, source_device, sent_count, failed_count, status, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(eventKey, title, body, sourceDevice, sentCount, failedCount, status, reason, createdAt);

  const entry = {
    id: Number(result.lastInsertRowid),
    eventKey,
    title,
    body,
    sourceDevice,
    sentCount,
    failedCount,
    status,
    reason,
    createdAt,
  };

  if (ioInstance) {
    ioInstance.emit('notification:new', entry);
  }
  return entry;
}

function getNotificationHistory(limit = 50) {
  const db = getDb();
  const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const rows = db
    .prepare(
      `SELECT id, event_key, title, body, source_device, sent_count, failed_count, status, reason, created_at
       FROM notification_history
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
    .all(safeLimit);

  return rows.map((r) => ({
    id: r.id,
    eventKey: r.event_key,
    title: r.title,
    body: r.body,
    sourceDevice: r.source_device,
    sentCount: r.sent_count,
    failedCount: r.failed_count,
    status: r.status,
    reason: r.reason,
    createdAt: r.created_at,
  }));
}

function getStatus() {
  const db = getDb();
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM fcm_tokens').get();
  const lastAlertRow = db
    .prepare(
      `SELECT created_at FROM notification_history
       WHERE event_key IN ('OUTER_OPENED', 'ESP32_OUTER_OPENED', 'TAMPER_DETECTED', 'ACCESS_DENIED')
       ORDER BY created_at DESC, id DESC LIMIT 1`
    )
    .get();

  return {
    fcmAdminReady: Boolean(firebaseApp) || initFirebaseAdmin(),
    fcmWebReady: config.firebase.webConfigured,
    vapidKeyConfigured: Boolean(config.firebase.webConfig?.vapidKey),
    initError,
    registeredTokenCount: countRow ? countRow.count : 0,
    lastSecurityAlertAt: lastAlertRow ? lastAlertRow.created_at : null,
    preferences: getPreferences(),
  };
}

function shouldNotifyForEvent(eventKey) {
  const template = NOTIFICATION_TEMPLATES[eventKey];
  if (!template) return false;

  const prefs = getPreferences();
  if (!prefs.pushEnabled) return false;
  if (!template.critical && !prefs.nonCriticalEnabled) return false;
  return Boolean(prefs[template.prefKey]);
}

async function sendMulticastPush({ title, body, eventKey, metadata = {}, targetUserId = null }) {
  const sourceDevice = metadata.sourceDevice || 'SYSTEM';
  if (remoteRelayOnly) {
    return {
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: true,
      reason: 'Delegated to remote HTTPS notification backend.',
    };
  }

  const ready = customMessagingSender ? true : initFirebaseAdmin();
  if (!ready) {
    const reason = initError || 'Firebase Admin SDK is not configured.';
    recordNotificationHistory({
      eventKey,
      title,
      body,
      sourceDevice,
      status: 'SKIPPED',
      reason,
    });
    return {
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: true,
      reason,
    };
  }

  const db = getDb();
  let rows = [];
  if (targetUserId !== null && targetUserId !== undefined) {
    rows = db
      .prepare('SELECT id, token FROM fcm_tokens WHERE user_id = ? OR user_id IS NULL')
      .all(targetUserId);
  } else {
    rows = db.prepare('SELECT id, token FROM fcm_tokens').all();
  }
  if (rows.length === 0) {
    const reason = 'No mobile or browser FCM device tokens registered yet.';
    recordNotificationHistory({
      eventKey,
      title,
      body,
      sourceDevice,
      status: 'SKIPPED',
      reason,
    });
    return {
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: true,
      reason,
    };
  }

  const tokens = rows.map((r) => r.token);
  const tag = `ssb-${String(eventKey || 'alert').toLowerCase()}`;
  // Data-only payload ensures consistent handling by firebase-messaging-sw.js
  // onBackgroundMessage() in the background and messaging.onMessage() in foreground
  // without causing duplicate notifications.
  const message = {
    tokens,
    data: {
      eventKey: String(eventKey || 'SECURITY_EVENT'),
      title: String(title),
      body: String(body),
      icon: '/pwa/icons/icon-192.png',
      badge: '/pwa/icons/badge-72.png',
      tag,
      timestamp: new Date().toISOString(),
      url: '/',
      ...Object.fromEntries(
        Object.entries(metadata).map(([k, v]) => [String(k), String(v)])
      ),
    },
    webpush: {
      headers: {
        Urgency: 'high',
        TTL: '3600',
      },
      fcmOptions: {
        link: String(metadata.url || '/'),
      },
    },
  };

  try {
    const response = customMessagingSender
      ? await customMessagingSender(message)
      : await getMessaging(firebaseApp).sendEachForMulticast(message);
    let removed = 0;
    const deleteStmt = db.prepare('DELETE FROM fcm_tokens WHERE token = ?');

    response.responses.forEach((resp, index) => {
      if (!resp.success && resp.error) {
        const code = resp.error.code || '';
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          deleteStmt.run(tokens[index]);
          removed += 1;
        } else {
          console.error(`[FCM] Delivery error (${code}):`, resp.error.message);
        }
      }
    });

    recordNotificationHistory({
      eventKey,
      title,
      body,
      sourceDevice,
      sentCount: response.successCount,
      failedCount: response.failureCount,
      status: response.successCount > 0 ? 'SENT' : 'FAILED',
      reason: removed > 0 ? `Removed ${removed} stale token(s).` : '',
    });

    return {
      sent: response.successCount,
      failed: response.failureCount,
      removed,
      skipped: false,
    };
  } catch (err) {
    console.error('[FCM] Multicast send failed:', err?.message || err);
    recordNotificationHistory({
      eventKey,
      title,
      body,
      sourceDevice,
      sentCount: 0,
      failedCount: tokens.length,
      status: 'FAILED',
      reason: err?.message || 'Unknown FCM delivery error.',
    });
    return {
      sent: 0,
      failed: tokens.length,
      removed: 0,
      skipped: false,
      error: err?.message || 'Unknown FCM delivery error.',
    };
  }
}

/**
 * Triggers a security/system push notification for a named event key.
 * Deduplicates rapid repeated triggers and respects user notification preferences.
 */
async function notifySecurityEvent(eventKey, metadata = {}) {
  const template = NOTIFICATION_TEMPLATES[eventKey];
  if (!template) {
    return { skipped: true, reason: `Unknown notification event key: ${eventKey}` };
  }

  if (!shouldNotifyForEvent(eventKey)) {
    return { skipped: true, reason: `Notification disabled by user preferences for ${eventKey}.` };
  }

  const now = Date.now();
  const dedupKey = `${eventKey}:${metadata.sourceDevice || ''}`;
  const lastSentAt = recentDispatchMap.get(dedupKey) || 0;
  if (now - lastSentAt < DEDUP_WINDOW_MS) {
    return { skipped: true, reason: 'Deduplicated within cooldown window.' };
  }
  recentDispatchMap.set(dedupKey, now);

  return sendMulticastPush({
    title: template.title,
    body: template.body,
    eventKey,
    metadata,
  });
}

async function notifyEsp32TamperOpen(device, { eventId = null, timestamp = '' } = {}) {
  if (!shouldNotifyForEvent('ESP32_OUTER_OPENED')) {
    return { skipped: true, reason: 'Critical security notifications disabled by preferences.' };
  }

  const now = Date.now();
  const dedupKey = `ESP32_OUTER_OPENED:${device?.device_id || 'ESP32'}`;
  const lastSentAt = recentDispatchMap.get(dedupKey) || 0;
  if (now - lastSentAt < DEDUP_WINDOW_MS) {
    return { skipped: true, reason: 'Deduplicated within cooldown window.' };
  }
  recentDispatchMap.set(dedupKey, now);

  return sendMulticastPush({
    title: 'SECURITY ALERT!',
    body: 'Your Smart Security Box outer compartment has been opened.',
    eventKey: 'ESP32_OUTER_OPENED',
    targetUserId: device?.owner_id ?? null,
    metadata: {
      sourceDevice: device?.device_id || 'ESP32',
      deviceName: device?.name || 'Smart Security Box',
      eventId: eventId || '',
      timestamp: timestamp || new Date().toISOString(),
    },
  });
}

async function sendTestNotification() {
  return sendMulticastPush({
    title: 'SMART SECURITY BOX',
    body: 'TEST ALERT – Push notifications are active on your device.',
    eventKey: 'TEST_NOTIFICATION',
    metadata: { test: 'true', sourceDevice: 'SYSTEM' },
  });
}

module.exports = {
  NOTIFICATION_TEMPLATES,
  setIo,
  setRemoteRelayOnly,
  setCustomMessagingSender,
  resetAdminForTest,
  initFirebaseAdmin,
  getFirebaseApp,
  getPreferences,
  updatePreferences,
  registerToken,
  removeToken,
  listRegisteredDevices,
  getNotificationHistory,
  getStatus,
  shouldNotifyForEvent,
  notifySecurityEvent,
  notifyEsp32TamperOpen,
  sendTestNotification,
};

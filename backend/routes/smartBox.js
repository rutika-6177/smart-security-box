const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../../config/env');
const { getDb } = require('../../database/db');
const stateManager = require('../services/stateManager');
const serialManager = require('../serial/serialManager');
const notificationService = require('../services/notificationService');
const securityEventService = require('../services/securityEventService');
const { sanitizeText } = require('../utils/validation');

const router = express.Router();

// ---------------------------------------------------------------------------
// Hardware State & Activity Logs
// ---------------------------------------------------------------------------

router.get('/box/state', (req, res) => {
  let dbHealthy = false;
  try {
    getDb().prepare('SELECT 1').get();
    dbHealthy = true;
  } catch (err) {
    dbHealthy = false;
  }

  return res.json({
    state: stateManager.getState(),
    serialConfig: serialManager.getConfig(),
    notifications: notificationService.getStatus(),
    system: {
      backendOnline: true,
      dbHealthy,
      serverTime: new Date().toISOString(),
    },
  });
});

router.get('/box/logs', (req, res) => {
  const category = typeof req.query.category === 'string' ? req.query.category.toUpperCase() : 'ALL';
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  const limit = req.query.limit || 100;
  const offset = req.query.offset || 0;

  const result = stateManager.getLogs({ category, search, limit, offset });
  return res.json(result);
});

router.delete('/box/logs', (req, res) => {
  const confirmed = req.body?.confirm === true || req.query.confirm === 'true';
  if (!confirmed) {
    return res.status(400).json({ error: 'Confirmation is required to clear activity history.' });
  }

  const entry = stateManager.clearLogs();
  return res.json({ ok: true, entry });
});

// ---------------------------------------------------------------------------
// Serial COM Port Management (Two Independent Arduinos)
// ---------------------------------------------------------------------------

router.get('/serial/ports', async (req, res) => {
  try {
    const ports = await serialManager.scanPorts();
    return res.json({ ports });
  } catch (err) {
    console.error('[Serial] Failed to scan COM ports:', err);
    return res.status(500).json({ error: 'Unable to scan COM ports on this machine.' });
  }
});

router.get('/serial/config', (req, res) => {
  return res.json(serialManager.getConfig());
});

router.post('/serial/config', async (req, res) => {
  try {
    const updated = await serialManager.saveConfig(req.body || {});
    return res.json({ ok: true, config: updated });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({ error: err.message || 'Failed to save serial configuration.' });
  }
});

router.post('/serial/reconnect/:boxKey', async (req, res) => {
  const { boxKey } = req.params;
  if (boxKey !== 'outer' && boxKey !== 'inner') {
    return res.status(400).json({ error: 'Invalid box key. Expected "outer" or "inner".' });
  }

  try {
    await serialManager.reconnectBox(boxKey);
    return res.json({ ok: true, config: serialManager.getConfig() });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to reconnect Arduino.' });
  }
});

router.post('/serial/disconnect/:boxKey', async (req, res) => {
  const { boxKey } = req.params;
  if (boxKey !== 'outer' && boxKey !== 'inner') {
    return res.status(400).json({ error: 'Invalid box key. Expected "outer" or "inner".' });
  }

  try {
    await serialManager.disconnectBox(boxKey);
    return res.json({ ok: true, config: serialManager.getConfig() });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to disconnect Arduino.' });
  }
});

// ---------------------------------------------------------------------------
// Firebase Cloud Messaging (FCM) Push Notifications
// ---------------------------------------------------------------------------

router.get('/notifications/config', (req, res) => {
  const status = notificationService.getStatus();
  return res.json({
    ...status,
    // Safe public web config only; private admin credentials are never exposed
    webConfig: config.firebase.webConfigured ? config.firebase.webConfig : null,
  });
});

router.get('/notifications/sw-config.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  const payload = config.firebase.webConfigured
    ? {
        apiKey: config.firebase.webConfig.apiKey,
        authDomain: config.firebase.webConfig.authDomain,
        projectId: config.firebase.webConfig.projectId,
        storageBucket: config.firebase.webConfig.storageBucket,
        messagingSenderId: config.firebase.webConfig.messagingSenderId,
        appId: config.firebase.webConfig.appId,
        measurementId: config.firebase.webConfig.measurementId,
      }
    : null;
  return res.send(`self.__SSB_FIREBASE_CONFIG__ = ${JSON.stringify(payload)};`);
});

router.get('/notifications/history', (req, res) => {
  const limit = req.query.limit || 50;
  return res.json({
    history: notificationService.getNotificationHistory(limit),
  });
});

router.get('/notifications/preferences', (req, res) => {
  return res.json({ preferences: notificationService.getPreferences() });
});

router.put('/notifications/preferences', (req, res) => {
  const preferences = notificationService.updatePreferences(req.body || {});
  return res.json({ ok: true, preferences });
});

router.get('/notifications/tokens', (req, res) => {
  return res.json({ devices: notificationService.listRegisteredDevices() });
});

router.post('/notifications/token', (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token || token.length < 20 || token.length > 4096) {
    return res.status(400).json({ error: 'Valid FCM registration token is required.' });
  }

  let optionalUserId = null;
  const authCookie = req.cookies?.caseguard_token;
  if (authCookie) {
    try {
      const decoded = jwt.verify(authCookie, config.jwtSecret);
      if (decoded?.sub) optionalUserId = Number(decoded.sub) || null;
    } catch {
      optionalUserId = null;
    }
  }

  const deviceLabel = sanitizeText(req.body?.deviceLabel || 'Android / Web Browser', 80) || 'Android / Web Browser';
  const userAgent = sanitizeText(req.header('User-Agent') || '', 200);

  notificationService.registerToken(token, deviceLabel, userAgent, optionalUserId);
  return res.status(201).json({
    ok: true,
    status: notificationService.getStatus(),
    devices: notificationService.listRegisteredDevices(),
  });
});

router.delete('/notifications/token', (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  notificationService.removeToken(token || null);
  return res.json({
    ok: true,
    status: notificationService.getStatus(),
    devices: notificationService.listRegisteredDevices(),
  });
});

router.post('/notifications/test', async (req, res) => {
  try {
    const result = await notificationService.sendTestNotification();
    if (result.skipped && result.sent === 0) {
      return res.status(400).json({
        error: result.reason || 'Unable to send test notification.',
        result,
      });
    }
    return res.json({ ok: true, result });
  } catch (err) {
    console.error('[FCM] Test notification error:', err);
    return res.status(500).json({ error: 'Failed to dispatch test notification.' });
  }
});

// Logs sanitized browser push registration diagnostics (never accepts tokens or secrets)
router.post('/notifications/client-diagnostic', (req, res) => {
  const step = sanitizeText(req.body?.step || 'UNKNOWN', 48);
  const errorName = sanitizeText(req.body?.errorName || '', 64);
  const errorCode = sanitizeText(req.body?.errorCode || '', 64);
  const errorMessage = sanitizeText(req.body?.errorMessage || '', 240);
  const permission = sanitizeText(req.body?.permission || '', 24);
  const isSecureContext = Boolean(req.body?.isSecureContext);
  const ua = sanitizeText(req.header('User-Agent') || '', 140);

  console.warn(
    `[FCM:ClientDiagnostic] step=${step} perm=${permission} secure=${isSecureContext} err=${errorName}${errorCode ? `(${errorCode})` : ''}: ${errorMessage} | ua=${ua}`
  );

  return res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Security Monitoring Events & Laptop Webcam Photo Capture (Supabase Storage)
// ---------------------------------------------------------------------------

router.get('/security-events', (req, res) => {
  const limit = req.query.limit || 50;
  return res.json(securityEventService.listEvents({ limit }));
});

router.get('/security-events/:eventId', (req, res) => {
  const event = securityEventService.getEventById(req.params.eventId);
  if (!event) {
    return res.status(404).json({ error: 'Security event not found.' });
  }
  return res.json({ event });
});

router.post(
  '/security-events/:eventId/photos/:index',
  express.raw({ type: 'image/jpeg', limit: '5mb' }),
  async (req, res) => {
    try {
      const updated = await securityEventService.uploadEventPhoto(
        req.params.eventId,
        req.params.index,
        req.body
      );
      return res.status(201).json({ ok: true, event: updated });
    } catch (err) {
      const statusCode = err.statusCode || 500;
      return res.status(statusCode).json({ error: err.message || 'Failed to upload security photo.' });
    }
  }
);

router.get('/security-events/:eventId/photos/:index', async (req, res) => {
  try {
    const buffer = await securityEventService.downloadEventPhoto(
      req.params.eventId,
      req.params.index
    );
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    return res.send(buffer);
  } catch (err) {
    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({ error: err.message || 'Unable to fetch security photo.' });
  }
});

router.patch('/security-events/:eventId/capture-status', async (req, res) => {
  try {
    const updated = await securityEventService.updateCaptureStatus(req.params.eventId, {
      cameraCaptureStatus: req.body?.cameraCaptureStatus,
      photoUploadStatus: req.body?.photoUploadStatus,
      errorMessage: req.body?.errorMessage,
    });
    return res.json({ ok: true, event: updated });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({ error: err.message || 'Failed to update capture status.' });
  }
});

router.patch('/security-events/:eventId/verify', async (req, res) => {
  try {
    const verificationStatus = String(req.body?.verificationStatus || '').trim();
    const updated = await securityEventService.updateVerificationStatus(
      req.params.eventId,
      verificationStatus
    );

    stateManager.recordActivity({
      eventName: `Security event classified: ${verificationStatus}`,
      eventCode: 'SECURITY_EVENT_VERIFIED',
      sourceDevice: 'SYSTEM',
      category: 'SECURITY',
      severity: verificationStatus === 'Unauthorized Person' ? 'CRITICAL' : 'INFO',
      status: verificationStatus,
      details: `Operator classified ${updated.eventId} as ${verificationStatus}.`,
    });

    return res.json({ ok: true, event: updated });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({ error: err.message || 'Failed to update verification status.' });
  }
});

// ---------------------------------------------------------------------------
// Secure Local Serial Gateway Ingestion (Windows Laptop -> Public HTTPS Backend)
// ---------------------------------------------------------------------------

function verifyGatewaySecret(provided, expected) {
  if (!provided || !expected || typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

router.post('/gateway/ingest', (req, res) => {
  const configuredSecret = process.env.GATEWAY_SHARED_SECRET
    ? process.env.GATEWAY_SHARED_SECRET.trim()
    : config.gateway.sharedSecret;

  if (!configuredSecret) {
    return res.status(503).json({
      error: 'GATEWAY_SHARED_SECRET is not configured on the notification backend.',
    });
  }

  const providedSecret = req.header('X-Gateway-Secret') || '';
  if (!verifyGatewaySecret(providedSecret, configuredSecret)) {
    return res.status(401).json({ error: 'Unauthorized gateway request.' });
  }

  const { type, boxKey, parsed, payload } = req.body || {};
  stateManager.recordGatewayHeartbeat();

  if (type === 'GATEWAY_HEARTBEAT') {
    return res.json({ ok: true });
  }

  if (type === 'CONNECTION' && (boxKey === 'outer' || boxKey === 'inner') && payload) {
    stateManager.updateConnection(boxKey, {
      connectionStatus: String(payload.connectionStatus || 'DISCONNECTED'),
      usbConnected: payload.usbConnected,
      heartbeatStatus: payload.heartbeatStatus,
      portPath: typeof payload.portPath === 'string' ? payload.portPath : undefined,
      baudRate: Number.isFinite(Number(payload.baudRate)) ? Number(payload.baudRate) : undefined,
      error: typeof payload.error === 'string' ? payload.error : null,
    });
    return res.json({ ok: true });
  }

  if (type === 'OUTER_PARSED' && parsed && typeof parsed === 'object') {
    stateManager.handleOuterParsed(parsed);
    return res.json({ ok: true });
  }

  if (type === 'INNER_PARSED' && parsed && typeof parsed === 'object') {
    // Never accept raw password data over gateway ingest
    if (parsed.type === 'HEARTBEAT' || parsed.type === 'EVENT') {
      stateManager.handleInnerParsed(parsed);
    }
    return res.json({ ok: true });
  }

  return res.status(400).json({ error: 'Unsupported gateway ingest payload.' });
});

module.exports = router;

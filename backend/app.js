const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const config = require('../config/env');

const authRoutes = require('./routes/auth');
const devicesRoutes = require('./routes/devices');
const deviceEventsRoutes = require('./routes/deviceEvents');
const pushRoutes = require('./routes/push');
const smartBoxRoutes = require('./routes/smartBox');
const notificationService = require('./services/notificationService');
const supabaseStorageService = require('./services/supabaseStorageService');

function getImportMapCspHash(frontendDir) {
  try {
    const html = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf8');
    const match = html.match(/<script\s+type="importmap">([\s\S]*?)<\/script>/i);
    if (!match) return null;
    const digest = crypto.createHash('sha256').update(match[1], 'utf8').digest('base64');
    return `'sha256-${digest}'`;
  } catch {
    return null;
  }
}

function createApp() {
  const app = express();
  const frontendDir = path.join(config.rootDir, 'frontend');
  const importMapHash = getImportMapCspHash(frontendDir);
  const scriptSources = ["'self'", 'https://www.gstatic.com', 'https://www.googletagmanager.com'];
  if (importMapHash) {
    scriptSources.push(importMapHash);
  }

  // Required when deployed behind reverse proxies (Render, Railway, Cloudflare, ngrok)
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: scriptSources,
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: [
            "'self'",
            'ws:',
            'wss:',
            'https://fcm.googleapis.com',
            'https://fcmregistrations.googleapis.com',
            'https://firebaseinstallations.googleapis.com',
            'https://firebase.googleapis.com',
            'https://www.google-analytics.com',
            'https://*.google-analytics.com',
            'https://*.googleapis.com',
          ],
          manifestSrc: ["'self'"],
          workerSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    })
  );

  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());

  // Strict CORS middleware for configured origins (never allows wildcard '*')
  app.use('/api', (req, res, next) => {
    const requestOrigin = typeof req.headers.origin === 'string'
      ? req.headers.origin.trim().replace(/\/+$/, '')
      : '';
    if (!requestOrigin) {
      return next();
    }

    res.setHeader('Vary', 'Origin');
    const allowedCorsOrigins = new Set(
      (config.corsOrigins || []).map((origin) => String(origin).trim().replace(/\/+$/, '')).filter(Boolean)
    );
    const hostHeader = req.get('host');
    const sameOrigin = hostHeader ? `${req.protocol}://${hostHeader}` : '';
    const isAllowed = requestOrigin === sameOrigin || allowedCorsOrigins.has(requestOrigin);

    if (isAllowed) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Device-Secret, X-Gateway-Secret'
      );
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
      return next();
    }

    if (req.method === 'OPTIONS') {
      return res.status(403).json({ error: 'CORS origin not allowed.' });
    }
    return next();
  });

  // Rate limiters
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.nodeEnv === 'test' ? 1000 : 40,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again later.' },
  });

  const deviceLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.nodeEnv === 'test' ? 1000 : 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many device requests. Slow down.' },
  });

  // Health check endpoint (reflects real initialized Firebase Admin state)
  app.get('/api/health', (req, res) => {
    const notifStatus = notificationService.getStatus();
    res.json({
      status: 'ok',
      service: 'SMART SECURITY BOX',
      serverUrl: config.serverUrl,
      fcmAdminReady: notifStatus.fcmAdminReady,
      fcmWebReady: notifStatus.fcmWebReady,
      supabaseStorageConfigured: supabaseStorageService.isConfigured(),
      vapidKeyConfigured: notifStatus.vapidKeyConfigured,
      vapidConfigured: config.vapid.enabled,
      timestamp: new Date().toISOString(),
    });
  });

  // SMART SECURITY BOX API Routes
  app.use('/api', smartBoxRoutes);

  // Legacy CaseGuard API Routes (preserved without altering existing behavior)
  app.use('/api/auth', authLimiter, authRoutes);
  app.use('/api/devices', devicesRoutes);
  app.use('/api/device', deviceLimiter, deviceEventsRoutes);
  app.use('/api/push', pushRoutes);

  // Return JSON 404 for unknown API paths
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Serve local Bootstrap 5, Lucide, Socket.IO, and Firebase SDK assets cleanly
  const nodeModulesDir = path.join(config.rootDir, 'node_modules');
  app.use('/vendor/bootstrap', express.static(path.join(nodeModulesDir, 'bootstrap', 'dist')));
  app.use('/vendor/lucide', express.static(path.join(nodeModulesDir, 'lucide', 'dist', 'umd')));
  app.use('/vendor/socket.io', express.static(path.join(nodeModulesDir, 'socket.io', 'client-dist')));
  app.use('/vendor/firebase', express.static(path.join(nodeModulesDir, 'firebase')));

  // Serve frontend and PWA assets

  app.get('/service-worker.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(path.join(frontendDir, 'service-worker.js'));
  });

  app.get('/firebase-messaging-sw.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(path.join(frontendDir, 'firebase-messaging-sw.js'));
  });

  app.use(
    express.static(frontendDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('manifest.json') || filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  // SPA fallback
  app.get('*', (req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
  });

  // Global error handler
  app.use((err, req, res, next) => {
    console.error('[Server] Unhandled error:', err);
    if (res.headersSent) {
      return next(err);
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON payload.' });
    }
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };

const http = require('node:http');
const { Server: SocketIOServer } = require('socket.io');
const config = require('../config/env');
const { initDatabase, closeDatabase } = require('../database/db');
const { initPushService } = require('./services/pushService');
const notificationService = require('./services/notificationService');
const stateManager = require('./services/stateManager');
const serialManager = require('./serial/serialManager');
const { createApp } = require('./app');

function startServer({ skipSerial = false } = {}) {
  initDatabase(config.dbPath);
  initPushService();
  notificationService.initFirebaseAdmin();

  const app = createApp();
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: {
      origin: config.corsOrigins.length > 0 ? config.corsOrigins : true,
      credentials: true,
    },
  });

  stateManager.init(io);

  io.on('connection', (socket) => {
    socket.emit('state:update', stateManager.getState());
  });

  if (!skipSerial && process.env.DISABLE_SERIAL_AUTOSTART !== 'true') {
    serialManager.init();
  }

  server.listen(config.port, () => {
    const notifStatus = notificationService.getStatus();
    console.log(`\n[SMART SECURITY BOX] Server listening on http://localhost:${config.port}`);
    console.log(`[SMART SECURITY BOX] Public/Configured URL: ${config.serverUrl}`);
    console.log(`[SMART SECURITY BOX] Environment: ${config.nodeEnv}`);
    console.log(`[SMART SECURITY BOX] SQLite DB: ${config.dbPath}`);
    console.log(
      `[SMART SECURITY BOX] Firebase Admin FCM: ${
        notifStatus.fcmAdminReady ? 'READY' : `NOT READY (${notifStatus.initError || 'credentials missing'})`
      }`
    );
    console.log(
      `[SMART SECURITY BOX] Firebase Web Push VAPID: ${
        notifStatus.vapidKeyConfigured ? 'CONFIGURED' : 'NOT CONFIGURED (add FIREBASE_WEB_VAPID_KEY to .env)'
      }\n`
    );
  });

  const shutdown = async (signal) => {
    console.log(`\n[SMART SECURITY BOX] Received ${signal}. Shutting down gracefully...`);
    await serialManager.shutdown();
    io.close();
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { server, io };
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };

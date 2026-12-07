/**
 * Standalone Local USB Serial Gateway for Windows 11.
 * Use this when your web dashboard & FCM notification backend are hosted
 * on a public HTTPS server (e.g. Render, Railway, VPS) and this Windows laptop
 * forwards genuine hardware events from both USB-connected Arduinos securely.
 *
 * Required .env settings:
 *   REMOTE_BACKEND_URL=https://your-public-backend.example.com
 *   GATEWAY_SHARED_SECRET=<same secret configured on remote backend>
 */
const config = require('../config/env');
const { initDatabase, closeDatabase } = require('../database/db');
const stateManager = require('../backend/services/stateManager');
const notificationService = require('../backend/services/notificationService');
const serialManager = require('../backend/serial/serialManager');
const gatewayRelay = require('../backend/serial/gatewayRelay');

if (!config.gateway.remoteBackendUrl || !config.gateway.sharedSecret) {
  console.error(
    '[Gateway] ERROR: REMOTE_BACKEND_URL and GATEWAY_SHARED_SECRET must be configured in .env before running the standalone gateway.'
  );
  process.exit(1);
}

initDatabase(config.dbPath);
// In standalone relay mode, the public HTTPS backend sends FCM push alerts
notificationService.setRemoteRelayOnly(true);
stateManager.init(null);
gatewayRelay.start();
serialManager.init();

console.log(`\n[SMART SECURITY BOX] Local USB Serial Gateway active`);
console.log(`[SMART SECURITY BOX] Forwarding hardware events -> ${config.gateway.remoteBackendUrl}/api/gateway/ingest`);
console.log('[SMART SECURITY BOX] Keep Arduino IDE Serial Monitor closed. Press Ctrl+C to exit.\n');

const shutdown = async (signal) => {
  console.log(`\n[Gateway] Received ${signal}. Closing serial ports...`);
  gatewayRelay.stop();
  await serialManager.shutdown();
  closeDatabase();
  process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

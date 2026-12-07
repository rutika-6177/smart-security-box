/**
 * End-to-end integration test for CaseGuard backend, database, auth,
 * device authorization, event deduplication, push subscription CRUD, and PWA static serving.
 */
const assert = require('node:assert/strict');
const webpush = require('web-push');

// Configure test environment before loading config/app
const vapidKeys = webpush.generateVAPIDKeys();
process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test_jwt_secret_for_caseguard_integration_suite_12345';
process.env.COOKIE_SECURE = 'false';
process.env.VAPID_SUBJECT = 'mailto:test@caseguard.local';
process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;

const { initDatabase, closeDatabase } = require('../database/db');
const { initPushService } = require('../backend/services/pushService');
const { createApp } = require('../backend/app');

function extractCookie(response) {
  const setCookie = response.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

async function runTests() {
  initDatabase(':memory:');
  initPushService();
  const app = createApp();

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  try {
    let ownerACookie = '';
    let ownerBCookie = '';
    let deviceSecret = '';

    await test('GET /api/health returns ok and VAPID configured', async () => {
      const res = await fetch(`${baseUrl}/api/health`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.status, 'ok');
      assert.equal(data.vapidConfigured, true);
    });

    await test('Unauthenticated GET /api/devices is rejected with 401', async () => {
      const res = await fetch(`${baseUrl}/api/devices`);
      assert.equal(res.status, 401);
    });

    await test('Owner A registration creates user, CASE001 device, and returns one-time secret', async () => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Alice Owner',
          email: 'alice@example.com',
          password: 'Password123!',
          deviceId: 'CASE001',
          deviceName: 'Studio Gear Case',
        }),
      });
      assert.equal(res.status, 201);
      ownerACookie = extractCookie(res);
      assert.ok(ownerACookie.includes('caseguard_token='));

      const data = await res.json();
      assert.equal(data.user.email, 'alice@example.com');
      assert.equal(data.device.deviceId, 'CASE001');
      assert.ok(data.device.deviceSecret && data.device.deviceSecret.length >= 32);
      deviceSecret = data.device.deviceSecret;
    });

    await test('Owner B cannot claim already-registered CASE001', async () => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bob Intruder',
          email: 'bob@example.com',
          password: 'Password123!',
          deviceId: 'CASE001',
        }),
      });
      assert.equal(res.status, 409);
    });

    await test('Owner B registers cleanly without device and cannot access Owner A device', async () => {
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bob User',
          email: 'bob@example.com',
          password: 'Password123!',
        }),
      });
      assert.equal(regRes.status, 201);
      ownerBCookie = extractCookie(regRes);

      const eventsRes = await fetch(`${baseUrl}/api/devices/CASE001/events`, {
        headers: { Cookie: ownerBCookie },
      });
      assert.equal(eventsRes.status, 404);

      const rotateRes = await fetch(`${baseUrl}/api/devices/CASE001/rotate-secret`, {
        method: 'POST',
        headers: { Cookie: ownerBCookie },
      });
      assert.equal(rotateRes.status, 404);
    });

    await test('ESP32 event with wrong secret is rejected with 401', async () => {
      const res = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': 'wrong_secret',
        },
        body: JSON.stringify({
          deviceId: 'CASE001',
          eventType: 'TAMPER_OPEN',
          state: 'OPEN',
          timestamp: new Date().toISOString(),
        }),
      });
      assert.equal(res.status, 401);
    });

    await test('ESP32 TAMPER_OPEN updates state to OPEN and logs event', async () => {
      const res = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'CASE001',
          eventType: 'TAMPER_OPEN',
          state: 'OPEN',
          timestamp: new Date().toISOString(),
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.deduplicated, false);
      assert.equal(data.state, 'OPEN');
    });

    await test('Repeated ESP32 TAMPER_OPEN in same state is deduplicated', async () => {
      const res = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'CASE001',
          eventType: 'TAMPER_OPEN',
          state: 'OPEN',
          timestamp: new Date().toISOString(),
        }),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.deduplicated, true);
    });

    await test('ESP32 TAMPER_CLOSED transitions state to SECURE', async () => {
      const res = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'CASE001',
          eventType: 'TAMPER_CLOSED',
          state: 'SECURE',
          timestamp: new Date().toISOString(),
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.deduplicated, false);
      assert.equal(data.state, 'SECURE');
    });

    await test('ESP32 heartbeat succeeds without adding duplicate tamper events', async () => {
      const hbRes = await fetch(`${baseUrl}/api/device/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'CASE001',
          state: 'SECURE',
          timestamp: new Date().toISOString(),
        }),
      });
      assert.equal(hbRes.status, 200);

      const devRes = await fetch(`${baseUrl}/api/devices`, {
        headers: { Cookie: ownerACookie },
      });
      assert.equal(devRes.status, 200);
      const devData = await devRes.json();
      assert.equal(devData.devices.length, 1);
      assert.equal(devData.devices[0].connectionStatus, 'ONLINE');
      assert.equal(devData.devices[0].currentState, 'SECURE');
      assert.equal(devData.devices[0].device_secret_hash, undefined);

      const evRes = await fetch(`${baseUrl}/api/devices/CASE001/events`, {
        headers: { Cookie: ownerACookie },
      });
      assert.equal(evRes.status, 200);
      const evData = await evRes.json();
      // Expected 3 events: DEVICE_REGISTERED, TAMPER_OPEN, TAMPER_CLOSED
      assert.equal(evData.events.length, 3);
      assert.equal(evData.events[0].eventType, 'TAMPER_CLOSED');
      assert.equal(evData.events[1].eventType, 'TAMPER_OPEN');
    });

    await test('Push subscription lifecycle (VAPID key, subscribe, status, unsubscribe)', async () => {
      const keyRes = await fetch(`${baseUrl}/api/push/vapid-public-key`, {
        headers: { Cookie: ownerACookie },
      });
      assert.equal(keyRes.status, 200);
      const keyData = await keyRes.json();
      assert.equal(keyData.publicKey, vapidKeys.publicKey);

      const subEndpoint = 'https://fcm.googleapis.com/fcm/send/fake-test-endpoint-123';
      const subRes = await fetch(`${baseUrl}/api/push/subscribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerACookie,
        },
        body: JSON.stringify({
          subscription: {
            endpoint: subEndpoint,
            keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-key' },
          },
        }),
      });
      assert.equal(subRes.status, 201);

      const statusRes1 = await fetch(`${baseUrl}/api/push/status`, {
        headers: { Cookie: ownerACookie },
      });
      const status1 = await statusRes1.json();
      assert.equal(status1.subscriptionCount, 1);

      const unsubRes = await fetch(`${baseUrl}/api/push/subscribe`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerACookie,
        },
        body: JSON.stringify({ endpoint: subEndpoint }),
      });
      assert.equal(unsubRes.status, 200);

      const statusRes2 = await fetch(`${baseUrl}/api/push/status`, {
        headers: { Cookie: ownerACookie },
      });
      const status2 = await statusRes2.json();
      assert.equal(status2.subscriptionCount, 0);
    });

    await test('PWA assets and frontend HTML are served cleanly', async () => {
      const htmlRes = await fetch(`${baseUrl}/`);
      assert.equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes('CaseGuard'));

      const swRes = await fetch(`${baseUrl}/service-worker.js`);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get('service-worker-allowed'), '/');

      const manifestRes = await fetch(`${baseUrl}/pwa/manifest.json`);
      assert.equal(manifestRes.status, 200);
      const manifest = await manifestRes.json();
      assert.equal(manifest.short_name, 'CaseGuard');

      const iconRes = await fetch(`${baseUrl}/pwa/icons/icon-192.png`);
      assert.equal(iconRes.status, 200);
      assert.equal(iconRes.headers.get('content-type'), 'image/png');
    });

    console.log(`\nAll ${passed} integration tests passed!\n`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    closeDatabase();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

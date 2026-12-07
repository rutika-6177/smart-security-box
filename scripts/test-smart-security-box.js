/**
 * Comprehensive integration test suite for SMART SECURITY BOX:
 * - Dual-Arduino simultaneous USB serial communication (mocked SerialPort streams + real ReadlineParser)
 * - Outer & Inner box telemetry parsing and password redaction
 * - State-transition detection & SQLite deduplication (no repeated 500 ms logs)
 * - Independent disconnection & reconnection handling
 * - Activity logs filtering, search, and confirmed clearing
 * - Notification preferences & secret-safe config API
 * - Frontend, Bootstrap/Lucide/Socket.IO vendor assets, & PWA service workers
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const http = require('node:http');
const { Server: SocketIOServer } = require('socket.io');
const { getApps, deleteApp } = require('firebase-admin/app');

process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.DB_PATH = ':memory:';
process.env.DISABLE_SERIAL_AUTOSTART = 'true';
process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';
process.env.FIREBASE_PROJECT_ID = '';
process.env.FIREBASE_CLIENT_EMAIL = '';
process.env.FIREBASE_PRIVATE_KEY = '';
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_STORAGE_BUCKET = 'security-events';

const vm = require('node:vm');
const config = require('../config/env');
const { initDatabase, closeDatabase } = require('../database/db');
const stateManager = require('../backend/services/stateManager');
const serialManager = require('../backend/serial/serialManager');
const gatewayRelay = require('../backend/serial/gatewayRelay');
const notificationService = require('../backend/services/notificationService');
const securityEventService = require('../backend/services/securityEventService');
const supabaseStorageService = require('../backend/services/supabaseStorageService');
const { createApp } = require('../backend/app');

// In-memory mock SerialPort implementation compatible with SerialPort + ReadlineParser
const mockPortInstances = new Map();

class MockSerialPort extends PassThrough {
  constructor(options) {
    super();
    this.path = options.path;
    this.baudRate = options.baudRate;
    this.isOpen = false;
    mockPortInstances.set(this.path, this);
  }

  open(cb) {
    this.isOpen = true;
    if (cb) setImmediate(() => cb(null));
  }

  close(cb) {
    this.isOpen = false;
    this.emit('close');
    if (cb) setImmediate(() => cb(null));
  }

  simulateLine(line) {
    this.write(`${line}\n`);
  }

  simulateDisconnect() {
    this.isOpen = false;
    this.emit('close');
  }

  static async list() {
    return [
      {
        path: 'COM5',
        friendlyName: 'Arduino Uno (COM5)',
        manufacturer: 'Arduino LLC',
        pnpId: 'USB\\VID_2341&PID_0043\\55736303839351F04170',
      },
      {
        path: 'COM12',
        friendlyName: 'USB-SERIAL CH340 (COM12)',
        manufacturer: 'wch.cn',
        pnpId: 'USB\\VID_1A86&PID_7523\\6&123456&0&2',
      },
    ];
  }
}

async function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTests() {
  initDatabase(':memory:');
  serialManager.setSerialPortImplementation(MockSerialPort);

  const app = createApp();
  const server = http.createServer(app);
  const io = new SocketIOServer(server);
  stateManager.init(io);
  serialManager.init();

  const dispatchedFcmMessages = [];
  notificationService.setCustomMessagingSender(async (message) => {
    dispatchedFcmMessages.push(message);
    return {
      successCount: message.tokens.length,
      failureCount: 0,
      responses: message.tokens.map(() => ({ success: true })),
    };
  });

  const mockStorageFiles = new Map();
  const mockFirestoreDocs = new Map();
  securityEventService.setTestHandlers({
    uploadPhoto: async (storagePath, buffer) => {
      mockStorageFiles.set(storagePath, Buffer.from(buffer));
    },
    downloadPhoto: async (storagePath) => {
      if (!mockStorageFiles.has(storagePath)) throw new Error('Not found in mock storage');
      return mockStorageFiles.get(storagePath);
    },
    syncFirestore: async (docId, payload) => {
      mockFirestoreDocs.set(docId, payload);
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  try {
    await test('GET /api/health returns SMART SECURITY BOX status', async () => {
      const res = await fetch(`${baseUrl}/api/health`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.status, 'ok');
      assert.equal(data.service, 'SMART SECURITY BOX');
    });

    await test('Initial hardware state has no fake readings', async () => {
      const res = await fetch(`${baseUrl}/api/box/state`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.state.outer.boxStatus, null);
      assert.equal(data.state.outer.connectionStatus, 'NOT_CONFIGURED');
      assert.equal(data.state.inner.gateStatus, null);
      assert.equal(data.state.inner.connectionStatus, 'NOT_CONFIGURED');
      assert.equal(data.system.dbHealthy, true);
    });

    await test('GET /api/serial/ports discovers available COM ports', async () => {
      const res = await fetch(`${baseUrl}/api/serial/ports`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ports.length, 2);
      assert.equal(data.ports[0].isLikelyArduino, true);
    });

    await test('POST /api/serial/config rejects duplicate COM port assignment', async () => {
      const res = await fetch(`${baseUrl}/api/serial/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outer: { portPath: 'COM5', baudRate: 9600 },
          inner: { portPath: 'COM5', baudRate: 9600 },
        }),
      });
      assert.equal(res.status, 400);
    });

    await test('POST /api/serial/config opens Outer (COM5) and Inner (COM12) simultaneously', async () => {
      const res = await fetch(`${baseUrl}/api/serial/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outer: { portPath: 'COM5', baudRate: 9600, enabled: true },
          inner: { portPath: 'COM12', baudRate: 9600, enabled: true },
        }),
      });
      assert.equal(res.status, 200);
      await waitMs(40);

      const stateRes = await fetch(`${baseUrl}/api/box/state`);
      const { state } = await stateRes.json();
      assert.equal(state.outer.connectionStatus, 'CONNECTED');
      assert.equal(state.inner.connectionStatus, 'CONNECTED');
      assert.equal(state.outer.portPath, 'COM5');
      assert.equal(state.inner.portPath, 'COM12');
    });

    await test('Outer Box already OPEN at startup displays warning without firing opening notification', async () => {
      // Register an Android FCM token first so any accidental push would be captured
      await fetch(`${baseUrl}/api/notifications/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'fcm_android_test_token_1234567890_abcdefghijklmnop',
          deviceLabel: 'Test Android Phone',
        }),
      });

      const outerPort = mockPortInstances.get('COM5');
      outerPort.simulateLine('SMART SECURITY BOX STARTED');
      outerPort.simulateLine('OUTER_BOX:OPEN,SECURITY:DETECTED,Q:HIGH');
      await waitMs(50);

      const state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.outer.boxStatus, 'OPEN');
      assert.ok(state.outer.startupWarning);

      const logsData = await (await fetch(`${baseUrl}/api/box/logs?category=OUTER_BOX`)).json();
      assert.equal(logsData.logs.filter((l) => l.eventCode === 'OUTER_OPEN_AT_STARTUP').length, 1);
      assert.equal(logsData.logs.filter((l) => l.eventCode === 'OUTER_BOX_OPENED').length, 0);
      assert.equal(dispatchedFcmMessages.filter((m) => m.data.eventKey === 'OUTER_OPENED').length, 0);
    });

    await test('Outer Box transitions OPEN -> CLOSED and deduplicates repeated 500ms CLOSED lines', async () => {
      const outerPort = mockPortInstances.get('COM5');
      for (let i = 0; i < 5; i += 1) {
        outerPort.simulateLine('OUTER_BOX:CLOSED,SECURITY:NORMAL,Q:LOW');
      }
      await waitMs(50);

      const state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.outer.boxStatus, 'CLOSED');
      assert.equal(state.outer.securityStatus, 'NORMAL');
      assert.equal(state.outer.qOutput, 'LOW');
      assert.equal(state.outer.startupWarning, null);

      const logsData = await (await fetch(`${baseUrl}/api/box/logs?category=OUTER_BOX`)).json();
      const closedCount = logsData.logs.filter((l) => l.eventCode === 'OUTER_BOX_CLOSED').length;
      assert.equal(closedCount, 1);
    });

    await test('Outer Box CLOSED -> OPEN sends exactly ONE FCM push notification despite repeated 500ms lines', async () => {
      const outerPort = mockPortInstances.get('COM5');
      for (let i = 0; i < 5; i += 1) {
        outerPort.simulateLine('OUTER_BOX:OPEN,SECURITY:DETECTED,Q:HIGH');
      }
      await waitMs(60);

      const state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.outer.boxStatus, 'OPEN');
      assert.equal(state.outer.securityStatus, 'DETECTED');
      assert.equal(state.outer.qOutput, 'HIGH');

      const openedPushes = dispatchedFcmMessages.filter((m) => m.data.eventKey === 'OUTER_OPENED');
      assert.equal(openedPushes.length, 1);
      assert.equal(
        openedPushes[0].data.body,
        'Your outer box has been opened. Security photographs are being captured. Open the dashboard to view the photographs.'
      );
      assert.ok(openedPushes[0].data.eventId.startsWith('EVT-'));
      assert.equal(openedPushes[0].data.eventType, 'OUTER_BOX_OPENED');
      assert.ok(openedPushes[0].data.url.includes('view=security-monitoring'));

      const logsData = await (await fetch(`${baseUrl}/api/box/logs?category=SECURITY`)).json();
      assert.equal(logsData.logs.filter((l) => l.eventCode === 'SECURITY_DETECTED').length, 1);
    });

    await test('Outer Box opening creates unique security event, uploads 3 JPEGs to Storage, syncs Firestore, and allows manual verification', async () => {
      const listRes = await fetch(`${baseUrl}/api/security-events`);
      assert.equal(listRes.status, 200);
      const listData = await listRes.json();
      assert.equal(listData.total, 1);
      const evt = listData.events[0];
      assert.equal(evt.verificationStatus, 'Awaiting Verification');
      assert.equal(evt.eventType, 'OUTER_BOX_OPENED');

      // Upload 3 JPEG captures simulating automatic laptop webcam capture
      for (let i = 1; i <= 3; i += 1) {
        const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, i, 0xff, 0xd9]);
        const upRes = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/photos/${i}`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: fakeJpeg,
        });
        assert.equal(upRes.status, 201);
      }

      const afterUpload = await (await fetch(`${baseUrl}/api/security-events/${evt.eventId}`)).json();
      assert.equal(afterUpload.event.photoCount, 3);
      assert.equal(afterUpload.event.cameraCaptureStatus, 'CAPTURED');
      assert.equal(afterUpload.event.photoUploadStatus, 'UPLOADED');
      assert.equal(afterUpload.event.firestoreSynced, true);
      assert.equal(mockStorageFiles.has(`security-events/${evt.eventId}/capture-1.jpg`), true);
      assert.equal(mockStorageFiles.has(`security-events/${evt.eventId}/capture-2.jpg`), true);
      assert.equal(mockStorageFiles.has(`security-events/${evt.eventId}/capture-3.jpg`), true);
      assert.equal(mockFirestoreDocs.get(evt.eventId).photoUploadStatus, 'UPLOADED');

      // Download photo #2 via secure backend route
      const dlRes = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/photos/2`);
      assert.equal(dlRes.status, 200);
      assert.equal(dlRes.headers.get('content-type'), 'image/jpeg');
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      assert.equal(dlBuf[6], 2);

      // Manual classification: invalid rejected, valid persists
      const badVer = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/verify`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verificationStatus: 'Intruder' }),
      });
      assert.equal(badVer.status, 400);

      const okVer = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/verify`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verificationStatus: 'Authorized Person' }),
      });
      assert.equal(okVer.status, 200);
      const okVerData = await okVer.json();
      assert.equal(okVerData.event.verificationStatus, 'Authorized Person');
      assert.equal(mockFirestoreDocs.get(evt.eventId).verificationStatus, 'Authorized Person');

      // Camera unavailable / permission denied still preserves event cleanly
      const capStatusRes = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/capture-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cameraCaptureStatus: 'PERMISSION_DENIED',
          photoUploadStatus: 'SKIPPED',
          errorMessage: 'Camera permission denied by user.',
        }),
      });
      assert.equal(capStatusRes.status, 200);
      const capData = await capStatusRes.json();
      assert.equal(capData.event.cameraCaptureStatus, 'PERMISSION_DENIED');
    });

    await test('Supabase Storage integration: uploads to private security-events bucket, handles missing creds/failures & retries, and keeps service_role out of frontend', async () => {
      assert.equal(
        supabaseStorageService.toObjectKey('security-events/EVT-TEST/capture-1.jpg', 'security-events'),
        'EVT-TEST/capture-1.jpg'
      );

      // Clear customStorageHandler so real supabaseStorageService executes
      securityEventService.setTestHandlers({ uploadPhoto: null, downloadPhoto: null });
      supabaseStorageService.resetClientForTest();

      const healthBefore = await (await fetch(`${baseUrl}/api/health`)).json();
      assert.equal(healthBefore.supabaseStorageConfigured, false);

      // Create a fresh security event for isolated Supabase Storage verification
      const evt = securityEventService.createOpeningEvent({
        boxName: 'OUTER_BOX',
        switchState: 'OPEN (HIGH)',
        qOutput: 'HIGH',
        source: 'SUPABASE_TEST',
      });

      // 1) Missing Supabase credentials preserves event and sets photoUploadStatus = FAILED
      const fakeJpeg1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 11, 0xff, 0xd9]);
      const noCredRes = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/photos/1`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg' },
        body: fakeJpeg1,
      });
      assert.equal(noCredRes.status, 502);
      const afterMissing = await (await fetch(`${baseUrl}/api/security-events/${evt.eventId}`)).json();
      assert.equal(afterMissing.event.photoUploadStatus, 'FAILED');
      assert.ok(afterMissing.event.errorMessage.includes('Supabase Storage'));

      // 2) Inject mock Supabase client & simulate transient upload failure then retry + full 3-photo upload
      const supabaseBucketStore = new Map();
      let failOnce = true;
      supabaseStorageService.setClientForTest({
        storage: {
          from(bucketName) {
            assert.equal(bucketName, 'security-events');
            return {
              async upload(objectKey, buf, opts) {
                assert.equal(opts.contentType, 'image/jpeg');
                if (failOnce) {
                  failOnce = false;
                  return { data: null, error: { message: 'Simulated Supabase network error' } };
                }
                supabaseBucketStore.set(objectKey, Buffer.from(buf));
                return { data: { path: objectKey }, error: null };
              },
              async download(objectKey) {
                if (!supabaseBucketStore.has(objectKey)) {
                  return { data: null, error: { message: 'Object not found', statusCode: 404 } };
                }
                const buf = supabaseBucketStore.get(objectKey);
                return {
                  data: {
                    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
                  },
                  error: null,
                };
              },
            };
          },
        },
      });

      const healthWithSupa = await (await fetch(`${baseUrl}/api/health`)).json();
      assert.equal(healthWithSupa.supabaseStorageConfigured, true);

      // Transient error triggers FAILED state
      const failRes = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/photos/1`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg' },
        body: fakeJpeg1,
      });
      assert.equal(failRes.status, 502);
      const afterFail = await (await fetch(`${baseUrl}/api/security-events/${evt.eventId}`)).json();
      assert.equal(afterFail.event.photoUploadStatus, 'FAILED');

      // Retry all 3 photos -> succeeds cleanly to security-events/{eventId}/capture-{1..3}.jpg
      for (let i = 1; i <= 3; i += 1) {
        const buf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 20 + i, 0xff, 0xd9]);
        const retryRes = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/photos/${i}`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: buf,
        });
        assert.equal(retryRes.status, 201);
      }

      assert.equal(supabaseBucketStore.has(`${evt.eventId}/capture-1.jpg`), true);
      assert.equal(supabaseBucketStore.has(`${evt.eventId}/capture-2.jpg`), true);
      assert.equal(supabaseBucketStore.has(`${evt.eventId}/capture-3.jpg`), true);

      const finalEvt = await (await fetch(`${baseUrl}/api/security-events/${evt.eventId}`)).json();
      assert.equal(finalEvt.event.photoUploadStatus, 'UPLOADED');
      assert.equal(finalEvt.event.cameraCaptureStatus, 'CAPTURED');
      assert.equal(finalEvt.event.photoCount, 3);
      assert.equal(mockFirestoreDocs.get(evt.eventId).photoUploadStatus, 'UPLOADED');

      // Download photo #2 via private backend endpoint
      const supaDl = await fetch(`${baseUrl}/api/security-events/${evt.eventId}/photos/2`);
      assert.equal(supaDl.status, 200);
      assert.equal(supaDl.headers.get('content-type'), 'image/jpeg');
      assert.ok((supaDl.headers.get('cache-control') || '').includes('private'));
      const supaDlBuf = Buffer.from(await supaDl.arrayBuffer());
      assert.equal(supaDlBuf[6], 22);

      // Verify zero Supabase backend secrets leaked anywhere in frontend files
      const frontendFiles = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (/\.(js|html|json)$/i.test(entry.name)) frontendFiles.push(full);
        }
      };
      walk(path.join(__dirname, '..', 'frontend'));
      for (const file of frontendFiles) {
        const content = fs.readFileSync(file, 'utf8');
        assert.equal(
          /SUPABASE_SERVICE_ROLE_KEY/i.test(content),
          false,
          `Frontend file must never contain SUPABASE_SERVICE_ROLE_KEY: ${file}`
        );
      }

      // Restore mock handlers cleanly
      supabaseStorageService.resetClientForTest();
      securityEventService.setTestHandlers({
        uploadPhoto: async (storagePath, buffer) => {
          mockStorageFiles.set(storagePath, Buffer.from(buffer));
        },
        downloadPhoto: async (storagePath) => {
          if (!mockStorageFiles.has(storagePath)) throw new Error('Not found in mock storage');
          return mockStorageFiles.get(storagePath);
        },
      });
    });

    await test('POST /api/notifications/test dispatches FCM test notification', async () => {
      const res = await fetch(`${baseUrl}/api/notifications/test`, { method: 'POST' });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.result.sent, 1);
      const testPushes = dispatchedFcmMessages.filter((m) => m.data.eventKey === 'TEST_NOTIFICATION');
      assert.equal(testPushes.length, 1);
    });

    await test('Secure gateway ingest rejects unauthorized requests and forwards genuine CLOSED -> OPEN over HTTP/HTTPS', async () => {
      process.env.GATEWAY_SHARED_SECRET = 'super_secret_gateway_key_test_12345';

      // Unauthorized request rejected with 401
      const unauthRes = await fetch(`${baseUrl}/api/gateway/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Gateway-Secret': 'wrong' },
        body: JSON.stringify({ type: 'GATEWAY_HEARTBEAT' }),
      });
      assert.equal(unauthRes.status, 401);

      // Reset Outer Box to CLOSED via authenticated gateway relay, then trigger a new CLOSED -> OPEN
      gatewayRelay.configure({
        remoteUrl: baseUrl,
        sharedSecret: process.env.GATEWAY_SHARED_SECRET,
      });

      const statusClosed = await gatewayRelay.postIngest({
        type: 'OUTER_PARSED',
        parsed: {
          type: 'TELEMETRY',
          boxStatus: 'CLOSED',
          switchState: 'CLOSED (LOW)',
          securityStatus: 'NORMAL',
          qOutput: 'LOW',
        },
      });
      assert.equal(statusClosed, 200);

      // Wait past 2s dedup window or verify state returned to CLOSED, then send new opening after resetting dedup
      const beforeCount = dispatchedFcmMessages.filter((m) => m.data.eventKey === 'OUTER_OPENED').length;
      await waitMs(2050);
      const statusOpen = await gatewayRelay.postIngest({
        type: 'OUTER_PARSED',
        parsed: {
          type: 'TELEMETRY',
          boxStatus: 'OPEN',
          switchState: 'OPEN (HIGH)',
          securityStatus: 'DETECTED',
          qOutput: 'HIGH',
        },
      });
      assert.equal(statusOpen, 200);
      await waitMs(50);

      const afterCount = dispatchedFcmMessages.filter((m) => m.data.eventKey === 'OUTER_OPENED').length;
      assert.equal(afterCount, beforeCount + 1);
      gatewayRelay.configure({ remoteUrl: '', sharedSecret: '' });
    });

    await test('Inner Box parses 1s heartbeats without logs/counters, handles events, and redacts raw digits', async () => {
      const secCountBefore = (await (await fetch(`${baseUrl}/api/security-events`)).json()).total;
      const innerPort = mockPortInstances.get('COM12');
      const logsBeforeHb = (await (await fetch(`${baseUrl}/api/box/logs?category=INNER_BOX`)).json()).total;

      // Repeated 1s heartbeats while idle or open must NOT create logs or increment counters
      innerPort.simulateLine('INNER_STATUS:READY,GATE:CLOSED,SERVO:0');
      innerPort.simulateLine('INNER_STATUS:READY,GATE:CLOSED,SERVO:0');
      await waitMs(50);

      let state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.usbConnected, true);
      assert.equal(state.inner.usbStatus, 'CONNECTED');
      assert.equal(state.inner.heartbeatStatus, 'ACTIVE');
      assert.equal(state.inner.connectionStatus, 'CONNECTED');
      assert.ok(state.inner.lastHeartbeatAt);
      assert.ok(state.inner.lastSeenAt);
      assert.equal(state.inner.gateStatus, 'CLOSED');
      assert.equal(state.inner.servoAngle, 0);
      assert.equal(state.inner.grantedCount, 0);
      assert.equal(state.inner.deniedCount, 0);

      const logsAfterHb = (await (await fetch(`${baseUrl}/api/box/logs?category=INNER_BOX`)).json()).total;
      assert.equal(logsAfterHb, logsBeforeHb);

      innerPort.simulateLine('1234'); // Should be ignored/redacted
      innerPort.simulateLine('INNER_EVENT:ACCESS_DENIED');
      await waitMs(30);
      innerPort.simulateLine('INNER_EVENT:ACCESS_GRANTED');
      innerPort.simulateLine('INNER_EVENT:GATE_OPEN');
      innerPort.simulateLine('INNER_EVENT:GATE_OPEN'); // rapid duplicate bounce should be ignored
      innerPort.simulateLine('INNER_STATUS:READY,GATE:OPEN,SERVO:90');
      await waitMs(50);

      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.gateStatus, 'OPEN');
      assert.equal(state.inner.servoAngle, 90);
      assert.equal(state.inner.lastAccessResult, 'GRANTED');
      assert.equal(state.inner.grantedCount, 1);
      assert.equal(state.inner.deniedCount, 1);

      innerPort.simulateLine('INNER_EVENT:GATE_CLOSED');
      innerPort.simulateLine('INNER_STATUS:READY,GATE:CLOSED,SERVO:0');
      await waitMs(50);

      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.gateStatus, 'CLOSED');
      assert.equal(state.inner.servoAngle, 0);

      const allLogs = await (await fetch(`${baseUrl}/api/box/logs?category=ALL`)).json();
      const gateOpenLogs = allLogs.logs.filter((l) => l.eventCode === 'GATE_OPEN');
      assert.equal(gateOpenLogs.length, 1);
      const serialized = JSON.stringify(allLogs);
      assert.equal(serialized.includes('1234'), false);

      const secCountAfter = (await (await fetch(`${baseUrl}/api/security-events`)).json()).total;
      assert.equal(secCountAfter, secCountBefore);
    });

    await test('Missed Inner Box heartbeat marks STALE without falsely marking USB DISCONNECTED', async () => {
      // Simulate 13 seconds of silence while COM12 remains physically open
      serialManager.connections.inner.lastDataMs = Date.now() - 13000;
      serialManager.checkStale('inner', 12000);
      await waitMs(30);

      let state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.usbConnected, true);
      assert.equal(state.inner.usbStatus, 'CONNECTED');
      assert.equal(state.inner.heartbeatStatus, 'STALE');
      assert.equal(state.inner.connectionStatus, 'STALE');

      // Resuming 1s heartbeat restores ACTIVE + CONNECTED while Outer stays unaffected
      const innerPort = mockPortInstances.get('COM12');
      innerPort.simulateLine('INNER_STATUS:READY,GATE:CLOSED,SERVO:0');
      await waitMs(40);

      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.usbConnected, true);
      assert.equal(state.inner.heartbeatStatus, 'ACTIVE');
      assert.equal(state.inner.connectionStatus, 'CONNECTED');
      assert.equal(state.outer.connectionStatus, 'CONNECTED');
    });

    await test('Disconnecting Outer Box keeps Inner Box running independently and allows reconnect', async () => {
      const outerPort = mockPortInstances.get('COM5');
      const innerPort = mockPortInstances.get('COM12');

      outerPort.simulateDisconnect();
      await waitMs(40);

      let state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.outer.connectionStatus, 'DISCONNECTED');
      assert.equal(state.outer.isStale, true);
      assert.equal(state.inner.connectionStatus, 'CONNECTED');

      // Inner box continues processing while outer box is disconnected
      innerPort.simulateLine('INNER_EVENT:ACCESS_GRANTED');
      await waitMs(40);

      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.grantedCount, 2);

      // Reconnect outer box
      const recRes = await fetch(`${baseUrl}/api/serial/reconnect/outer`, { method: 'POST' });
      assert.equal(recRes.status, 200);
      await waitMs(40);

      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.outer.connectionStatus, 'CONNECTED');
    });

    await test('Disconnecting Inner Box marks DISCONNECTED while Outer Box stays CONNECTED, and reconnect restores Inner', async () => {
      const outerPort = mockPortInstances.get('COM5');
      const innerPort = mockPortInstances.get('COM12');

      innerPort.simulateDisconnect();
      await waitMs(40);

      let state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.usbConnected, false);
      assert.equal(state.inner.usbStatus, 'DISCONNECTED');
      assert.equal(state.inner.connectionStatus, 'DISCONNECTED');
      assert.equal(state.outer.usbConnected, true);
      assert.equal(state.outer.connectionStatus, 'CONNECTED');

      // Outer box continues independently while inner box is disconnected
      outerPort.simulateLine('OUTER_BOX:CLOSED,SECURITY:NORMAL,Q:LOW');
      await waitMs(40);
      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.outer.boxStatus, 'CLOSED');
      assert.equal(state.outer.securityStatus, 'NORMAL');

      // Reconnect inner box and resume heartbeat
      const recRes = await fetch(`${baseUrl}/api/serial/reconnect/inner`, { method: 'POST' });
      assert.equal(recRes.status, 200);
      await waitMs(40);
      const reconnectedInner = mockPortInstances.get('COM12');
      reconnectedInner.simulateLine('INNER_STATUS:READY,GATE:CLOSED,SERVO:0');
      await waitMs(40);

      state = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(state.inner.usbConnected, true);
      assert.equal(state.inner.heartbeatStatus, 'ACTIVE');
      assert.equal(state.inner.connectionStatus, 'CONNECTED');
    });

    await test('Activity logs filter, search, and require confirmation to clear', async () => {
      const searchRes = await fetch(`${baseUrl}/api/box/logs?search=denied`);
      const searchData = await searchRes.json();
      assert.ok(searchData.logs.length >= 1);

      const badClear = await fetch(`${baseUrl}/api/box/logs`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: false }),
      });
      assert.equal(badClear.status, 400);

      const goodClear = await fetch(`${baseUrl}/api/box/logs`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      assert.equal(goodClear.status, 200);

      const afterClear = await (await fetch(`${baseUrl}/api/box/logs`)).json();
      assert.equal(afterClear.total, 1);
      assert.equal(afterClear.logs[0].eventCode, 'LOGS_CLEARED');
    });

    await test('Notification preferences, duplicate token upsert, invalid token cleanup, and secret protection', async () => {
      const tokRes = await fetch(`${baseUrl}/api/notifications/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'fcm_mock_token_1234567890_abcdefghijklmnopqrstuvwxyz',
          deviceLabel: 'Test Android Chrome',
        }),
      });
      assert.equal(tokRes.status, 201);

      // Re-registering the exact same token must upsert, not duplicate
      const dupRes = await fetch(`${baseUrl}/api/notifications/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: 'fcm_mock_token_1234567890_abcdefghijklmnopqrstuvwxyz',
          deviceLabel: 'Test Android Chrome Updated',
        }),
      });
      assert.equal(dupRes.status, 201);
      const dupData = await dupRes.json();
      assert.equal(dupData.devices.length, 2);

      // Simulate Firebase reporting an unregistered/invalid token -> must auto-remove from SQLite
      notificationService.setCustomMessagingSender(async (message) => {
        return {
          successCount: message.tokens.length - 1,
          failureCount: 1,
          responses: message.tokens.map((t) =>
            t === 'fcm_mock_token_1234567890_abcdefghijklmnopqrstuvwxyz'
              ? { success: false, error: { code: 'messaging/registration-token-not-registered', message: 'NotRegistered' } }
              : { success: true }
          ),
        };
      });
      const cleanupRes = await fetch(`${baseUrl}/api/notifications/test`, { method: 'POST' });
      assert.equal(cleanupRes.status, 200);
      const cleanupData = await cleanupRes.json();
      assert.equal(cleanupData.result.removed, 1);

      const tokensAfterCleanup = await (await fetch(`${baseUrl}/api/notifications/tokens`)).json();
      assert.equal(tokensAfterCleanup.devices.length, 1);

      // Restore mock sender for subsequent tests
      notificationService.setCustomMessagingSender(async (message) => {
        dispatchedFcmMessages.push(message);
        return {
          successCount: message.tokens.length,
          failureCount: 0,
          responses: message.tokens.map(() => ({ success: true })),
        };
      });

      const prefRes = await fetch(`${baseUrl}/api/notifications/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gateActivityAlerts: false,
          nonCriticalEnabled: false,
        }),
      });
      assert.equal(prefRes.status, 200);
      assert.equal(notificationService.shouldNotifyForEvent('OUTER_OPENED'), true);
      assert.equal(notificationService.shouldNotifyForEvent('GATE_OPEN'), false);

      const cfgRes = await fetch(`${baseUrl}/api/notifications/config`);
      const cfgText = await cfgRes.text();
      assert.equal(cfgText.includes('privateKey'), false);
      const cfgJson = JSON.parse(cfgText);
      assert.equal(cfgJson.webConfig.projectId, 'smart-security-box-f1a22');
      assert.equal(cfgJson.fcmAdminReady, false);
    });

    await test('ESP32 TAMPER_OPEN & TAMPER_CLOSED trigger FCM alerts, deduplicate, and update live dashboard', async () => {
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Box Owner',
          email: 'owner@smartsecuritybox.local',
          password: 'Password123!',
          deviceId: 'SSB001',
          deviceName: 'Outer Compartment ESP32',
        }),
      });
      assert.equal(regRes.status, 201);
      const regData = await regRes.json();
      const deviceSecret = regData.device.deviceSecret;
      assert.ok(deviceSecret);

      const emittedSocketEvents = [];
      const origEmit = io.emit.bind(io);
      io.emit = (ev, payload) => {
        emittedSocketEvents.push({ ev, payload });
        return origEmit(ev, payload);
      };

      const beforeEsp32Count = dispatchedFcmMessages.filter((m) => m.data.eventKey === 'ESP32_OUTER_OPENED').length;

      const eventRes = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'SSB001',
          eventType: 'TAMPER_OPEN',
          state: 'OPEN',
        }),
      });
      assert.equal(eventRes.status, 201);
      const eventData = await eventRes.json();
      assert.equal(eventData.state, 'OPEN');
      assert.ok(eventData.fcmResult);
      assert.equal(eventData.fcmResult.sent, 1);

      // Repeated TAMPER_OPEN in the same OPEN state must be deduplicated
      const dupOpenRes = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'SSB001',
          eventType: 'TAMPER_OPEN',
          state: 'OPEN',
        }),
      });
      assert.equal(dupOpenRes.status, 200);
      const dupOpenData = await dupOpenRes.json();
      assert.equal(dupOpenData.deduplicated, true);

      const afterEsp32Pushes = dispatchedFcmMessages.filter((m) => m.data.eventKey === 'ESP32_OUTER_OPENED');
      assert.equal(afterEsp32Pushes.length, beforeEsp32Count + 1);
      const latestPush = afterEsp32Pushes[afterEsp32Pushes.length - 1];
      assert.equal(latestPush.data.title, 'SECURITY ALERT!');
      assert.equal(latestPush.data.body, 'Your Smart Security Box outer compartment has been opened.');

      let stateData = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(stateData.outer.boxStatus, 'OPEN');
      assert.ok(stateData.lastSecurityAlertAt);

      // ESP32 TAMPER_CLOSED returns outer box to CLOSED without firing TAMPER_OPEN push
      const closeRes = await fetch(`${baseUrl}/api/device/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Secret': deviceSecret,
        },
        body: JSON.stringify({
          deviceId: 'SSB001',
          eventType: 'TAMPER_CLOSED',
          state: 'SECURE',
        }),
      });
      assert.equal(closeRes.status, 201);
      stateData = (await (await fetch(`${baseUrl}/api/box/state`)).json()).state;
      assert.equal(stateData.outer.boxStatus, 'CLOSED');
      assert.equal(stateData.outer.securityStatus, 'NORMAL');

      assert.ok(emittedSocketEvents.some((e) => e.ev === 'state:update'));
      assert.ok(emittedSocketEvents.some((e) => e.ev === 'notification:new'));

      const histRes = await fetch(`${baseUrl}/api/notifications/history`);
      assert.equal(histRes.status, 200);
      const histData = await histRes.json();
      assert.ok(histData.history.some((h) => h.eventKey === 'ESP32_OUTER_OPENED' && h.status === 'SENT'));

      // Verify missing Firebase Admin credentials gracefully skips without crashing
      notificationService.setCustomMessagingSender(null);
      notificationService.resetAdminForTest();
      assert.equal(notificationService.initFirebaseAdmin(), false);
      const skippedRes = await fetch(`${baseUrl}/api/notifications/test`, { method: 'POST' });
      assert.equal(skippedRes.status, 400);
    });

    await test('Firebase Admin SDK initializes exactly once with valid service account JSON', async () => {
      const config = require('../config/env');
      const { privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });

      const tmpJsonPath = path.join(os.tmpdir(), `ssb-test-sa-${Date.now()}.json`);
      fs.writeFileSync(
        tmpJsonPath,
        JSON.stringify({
          type: 'service_account',
          project_id: 'smart-security-box-f1a22',
          private_key_id: 'test-key-id',
          private_key: privateKey,
          client_email: 'firebase-adminsdk-test@smart-security-box-f1a22.iam.gserviceaccount.com',
          client_id: '1234567890',
          auth_uri: 'https://accounts.google.com/o/oauth2/auth',
          token_uri: 'https://oauth2.googleapis.com/token',
        }),
        'utf8'
      );

      const prevAdminCfg = config.firebase.adminConfigured;
      const prevSaPath = config.firebase.serviceAccountPath;
      try {
        config.firebase.adminConfigured = true;
        config.firebase.serviceAccountPath = tmpJsonPath;
        notificationService.resetAdminForTest();

        assert.equal(notificationService.initFirebaseAdmin(), true);
        // Second call must reuse existing single Firebase app
        assert.equal(notificationService.initFirebaseAdmin(), true);
        assert.equal(getApps().length, 1);

        const healthData = await (await fetch(`${baseUrl}/api/health`)).json();
        assert.equal(healthData.fcmAdminReady, true);
      } finally {
        config.firebase.adminConfigured = prevAdminCfg;
        config.firebase.serviceAccountPath = prevSaPath;
        notificationService.resetAdminForTest();
        for (const appInstance of getApps()) {
          await deleteApp(appInstance);
        }
        if (fs.existsSync(tmpJsonPath)) fs.unlinkSync(tmpJsonPath);
      }
    });

    await test('Socket.IO handshake, Frontend, Firebase SDK modules, vendor assets, and PWA service workers are served cleanly', async () => {
      const sioRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
      assert.equal(sioRes.status, 200);
      const sioBody = await sioRes.text();
      assert.ok(sioBody.includes('sid'));

      const paths = [
        '/',
        '/css/styles.css',
        '/js/firebase.js',
        '/js/cameraCapture.js',
        '/js/securityMonitoring.js',
        '/pwa/manifest.json',
        '/service-worker.js',
        '/firebase-messaging-sw.js',
        '/api/notifications/sw-config.js',
        '/vendor/bootstrap/css/bootstrap.min.css',
        '/vendor/lucide/lucide.min.js',
        '/vendor/socket.io/socket.io.min.js',
        '/vendor/firebase/firebase-app.js',
        '/vendor/firebase/firebase-analytics.js',
        '/vendor/firebase/firebase-messaging.js',
        '/vendor/firebase/firebase-app-compat.js',
        '/vendor/firebase/firebase-messaging-compat.js',
      ];
      for (const p of paths) {
        const res = await fetch(`${baseUrl}${p}`);
        assert.equal(res.status, 200, `Expected 200 for ${p}`);
      }
      const diagRes = await fetch(`${baseUrl}/api/notifications/client-diagnostic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          step: 'PUSH_MANAGER_SUBSCRIBE',
          errorName: 'AbortError',
          errorMessage: 'Registration failed - push service error',
          permission: 'granted',
          isSecureContext: true,
        }),
      });
      assert.equal(diagRes.status, 200);
    });

    await test('Deployment prep: vercel.json config, strict Express CORS, frontend remote Socket.IO resolution, and gateway timeout', async () => {
      // 1. Validate vercel.json structure, rewrite ordering, headers, and zero secrets
      const vercelRaw = fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8');
      assert.equal(/SUPABASE_SERVICE_ROLE_KEY|FIREBASE_PRIVATE_KEY|GATEWAY_SHARED_SECRET/i.test(vercelRaw), false);
      const vercelCfg = JSON.parse(vercelRaw);
      assert.equal(vercelCfg.outputDirectory, 'frontend');
      assert.ok(Array.isArray(vercelCfg.rewrites) && vercelCfg.rewrites.length >= 3);
      assert.equal(vercelCfg.rewrites[0].source, '/api/:path*');
      assert.ok(vercelCfg.rewrites[0].destination.endsWith('/api/:path*'));
      assert.equal(vercelCfg.rewrites[1].source, '/vendor/:path*');
      assert.ok(vercelCfg.rewrites[1].destination.endsWith('/vendor/:path*'));
      assert.equal(vercelCfg.rewrites[2].destination, '/index.html');

      for (const swPath of ['/service-worker.js', '/firebase-messaging-sw.js']) {
        const hdrRule = vercelCfg.headers.find((h) => h.source === swPath);
        assert.ok(hdrRule, `Missing vercel.json headers for ${swPath}`);
        const hdrMap = Object.fromEntries(hdrRule.headers.map((x) => [x.key, x.value]));
        assert.equal(hdrMap['Service-Worker-Allowed'], '/');
        assert.equal(hdrMap['Cache-Control'], 'no-cache, no-store, must-revalidate');
      }

      // 2. Validate strict Express CORS middleware using config.corsOrigins
      const prevCorsOrigins = [...config.corsOrigins];
      const vercelOrigin = 'https://smart-security-box.vercel.app';
      config.corsOrigins.push(vercelOrigin);
      try {
        const allowedGet = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: vercelOrigin },
        });
        assert.equal(allowedGet.status, 200);
        assert.equal(allowedGet.headers.get('access-control-allow-origin'), vercelOrigin);
        assert.equal(allowedGet.headers.get('access-control-allow-credentials'), 'true');

        const allowedPreflight = await fetch(`${baseUrl}/api/box/state`, {
          method: 'OPTIONS',
          headers: { Origin: vercelOrigin },
        });
        assert.equal(allowedPreflight.status, 204);
        assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), vercelOrigin);

        const blockedGet = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: 'https://untrusted.example' },
        });
        assert.equal(blockedGet.status, 200);
        assert.equal(blockedGet.headers.get('access-control-allow-origin'), null);

        const blockedPreflight = await fetch(`${baseUrl}/api/box/state`, {
          method: 'OPTIONS',
          headers: { Origin: 'https://untrusted.example' },
        });
        assert.equal(blockedPreflight.status, 403);
      } finally {
        config.corsOrigins.length = 0;
        config.corsOrigins.push(...prevCorsOrigins);
      }

      // 3. Validate frontend/js/app.js Socket.IO direct backend origin resolution & local/error behavior
      const appJsCode = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'app.js'), 'utf8');
      async function runAppBootstrap({ origin, hostname, healthHandler }) {
        const ioCalls = [];
        const timers = [];
        const domReadyHandlers = [];
        const noop = () => {};
        const mockWindow = {
          location: { origin, hostname, search: '' },
          SSB: {
            ui: { refreshIcons: noop, setText: noop },
            dashboard: { render: noop },
            outerBox: { render: noop },
            innerBox: { render: noop },
            settings: { init: noop, renderState: noop, refresh: async () => {} },
            logs: { fetchAllSummaryLogs: async () => {}, init: noop, onNewLog: noop },
            notifications: { refresh: async () => {}, init: noop },
            securityMonitoring: { init: noop, refresh: async () => {}, setHighlightedEvent: noop },
            cameraCapture: { init: noop },
            api: { request: async () => ({ state: {}, system: {} }) },
          },
          addEventListener: noop,
        };
        const sandbox = {
          window: mockWindow,
          document: {
            querySelectorAll: () => [],
            getElementById: () => null,
            addEventListener: (ev, fn) => {
              if (ev === 'DOMContentLoaded') domReadyHandlers.push(fn);
            },
          },
          navigator: {},
          URL,
          URLSearchParams,
          AbortController,
          console: { warn: noop, log: noop, error: noop },
          setTimeout: (fn, ms) => {
            timers.push(ms);
            return timers.length;
          },
          clearTimeout: noop,
          fetch: async (url) => {
            if (url === '/api/health') return healthHandler();
            throw new Error(`Unexpected fetch ${url}`);
          },
          io: (...args) => {
            ioCalls.push(args);
            return { on: noop };
          },
        };
        vm.runInNewContext(appJsCode, sandbox);
        for (const fn of domReadyHandlers) fn();
        await waitMs(20);
        return { ioCalls, timers };
      }

      // Remote Vercel page + Render /api/health -> connects directly to Render URL
      const remoteSim = await runAppBootstrap({
        origin: 'https://smart-security-box.vercel.app',
        hostname: 'smart-security-box.vercel.app',
        healthHandler: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ status: 'ok', serverUrl: 'https://ssb-backend.onrender.com' }),
        }),
      });
      assert.equal(remoteSim.ioCalls.length, 1);
      assert.equal(remoteSim.ioCalls[0][0], 'https://ssb-backend.onrender.com');
      assert.equal(remoteSim.ioCalls[0][1].withCredentials, true);

      // Local dev -> preserves same-origin io() with no URL override
      const localSim = await runAppBootstrap({
        origin: 'http://localhost:3000',
        hostname: 'localhost',
        healthHandler: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ status: 'ok', serverUrl: 'http://localhost:3000' }),
        }),
      });
      assert.equal(localSim.ioCalls.length, 1);
      assert.equal(localSim.ioCalls[0].length, 0);

      // Backend unreachable -> does not point io() at Vercel; schedules graceful retry
      const offlineSim = await runAppBootstrap({
        origin: 'https://smart-security-box.vercel.app',
        hostname: 'smart-security-box.vercel.app',
        healthHandler: async () => ({ ok: false, status: 502 }),
      });
      assert.equal(offlineSim.ioCalls.length, 0);
      assert.ok(offlineSim.timers.includes(5000));

      // 4. Verify gatewayRelay uses configured config.gateway.timeoutMs
      const prevTimeoutMs = config.gateway.timeoutMs;
      const prevFetch = global.fetch;
      try {
        config.gateway.timeoutMs = 1000;
        gatewayRelay.configure({ remoteUrl: 'https://example.invalid', sharedSecret: 'gw_test_secret' });
        let observedSignal = null;
        global.fetch = async (url, opts) => {
          observedSignal = opts.signal;
          return { ok: true, status: 200 };
        };
        const st = await gatewayRelay.postIngest({ type: 'GATEWAY_HEARTBEAT' });
        assert.equal(st, 200);
        assert.ok(observedSignal && observedSignal.aborted === false);
      } finally {
        global.fetch = prevFetch;
        config.gateway.timeoutMs = prevTimeoutMs;
        gatewayRelay.configure({ remoteUrl: '', sharedSecret: '' });
      }
    });

    await test('Firebase Admin private key normalization handles quoted, escaped, CRLF, flattened, and invalid PEMs safely', async () => {
      const { privateKey: syntheticPem } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });

      const variants = [
        ['validPem', syntheticPem],
        ['singleQuotedPem', `'${syntheticPem}'`],
        ['doubleQuotedJsonPem', JSON.stringify(syntheticPem)],
        ['trailingCommaJsonPem', `${JSON.stringify(syntheticPem)},`],
        ['escapedNewlines', syntheticPem.replace(/\n/g, '\\n')],
        ['escapedCrlf', syntheticPem.replace(/\n/g, '\\r\\n')],
        ['doubleEscapedNewlines', syntheticPem.replace(/\n/g, '\\\\n')],
        ['windowsCrlf', syntheticPem.replace(/\n/g, '\r\n')],
        ['spaceFlattenedPem', syntheticPem.replace(/\n+/g, ' ').trim()],
      ];

      const prevCfg = {
        adminConfigured: config.firebase.adminConfigured,
        serviceAccountPath: config.firebase.serviceAccountPath,
        projectId: config.firebase.projectId,
        clientEmail: config.firebase.clientEmail,
        privateKey: config.firebase.privateKey,
      };

      try {
        for (const [label, rawVariant] of variants) {
          const normalized = config.firebase.normalizePrivateKey(rawVariant);
          assert.equal(normalized, syntheticPem, `Expected clean PEM output for ${label}`);

          for (const appInstance of getApps()) {
            await deleteApp(appInstance);
          }
          notificationService.resetAdminForTest();
          config.firebase.serviceAccountPath = '';
          config.firebase.projectId = 'smart-security-box-synthetic-test';
          config.firebase.clientEmail = 'firebase-adminsdk-test@smart-security-box-synthetic-test.iam.gserviceaccount.com';
          config.firebase.privateKey = normalized;
          config.firebase.adminConfigured = true;

          const ok = notificationService.initFirebaseAdmin();
          assert.equal(ok, true, `initFirebaseAdmin should succeed for ${label}`);
          assert.equal(notificationService.getStatus().initError, null);
        }

        // Empty quotes normalize to '' cleanly
        assert.equal(config.firebase.normalizePrivateKey('""'), '');

        // Incomplete / invalid key fails safely with clear diagnostic error
        for (const appInstance of getApps()) {
          await deleteApp(appInstance);
        }
        notificationService.resetAdminForTest();
        config.firebase.serviceAccountPath = '';
        config.firebase.projectId = 'smart-security-box-synthetic-test';
        config.firebase.clientEmail = 'firebase-adminsdk-test@smart-security-box-synthetic-test.iam.gserviceaccount.com';
        config.firebase.privateKey = config.firebase.normalizePrivateKey('"-----BEGIN PRIVATE KEY----- incomplete-body"');
        config.firebase.adminConfigured = true;

        const invalidOk = notificationService.initFirebaseAdmin();
        assert.equal(invalidOk, false);
        const st = notificationService.getStatus();
        assert.equal(st.fcmAdminReady, false);
        assert.ok(st.initError && st.initError.toLowerCase().includes('private key'));
      } finally {
        for (const appInstance of getApps()) {
          await deleteApp(appInstance);
        }
        config.firebase.adminConfigured = prevCfg.adminConfigured;
        config.firebase.serviceAccountPath = prevCfg.serviceAccountPath;
        config.firebase.projectId = prevCfg.projectId;
        config.firebase.clientEmail = prevCfg.clientEmail;
        config.firebase.privateKey = prevCfg.privateKey;
        notificationService.resetAdminForTest();
      }
    });

    console.log(`\nAll ${passed} SMART SECURITY BOX integration tests passed!`);
  } finally {
    await serialManager.shutdown();
    io.close();
    await new Promise((resolve) => server.close(resolve));
    closeDatabase();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});

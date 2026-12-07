const path = require('node:path');
const crypto = require('node:crypto');
const dotenv = require('dotenv');

const ROOT_DIR = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const isProd = process.env.NODE_ENV === 'production';

/**
 * Normalizes a Supabase URL so trailing slashes or pasted API suffixes
 * like `/rest/v1` or `/storage/v1` resolve to the project base URL.
 */
function normalizeSupabaseUrl(rawUrl) {
  return String(rawUrl || '')
    .trim()
    .replace(/\/+(rest|storage)\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || jwtSecret.startsWith('replace_with_')) {
  if (isProd && process.env.ENABLE_LEGACY_AUTH === 'true') {
    throw new Error('FATAL: JWT_SECRET must be set in environment variables in production.');
  }
  jwtSecret = crypto.randomBytes(32).toString('hex');
}

const dbPathEnv = process.env.DB_PATH || './database/smart_security_box.db';
const dbPath = dbPathEnv === ':memory:'
  ? ':memory:'
  : (path.isAbsolute(dbPathEnv) ? dbPathEnv : path.resolve(ROOT_DIR, dbPathEnv));

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY && !process.env.VAPID_PUBLIC_KEY.startsWith('replace_with_')
  ? process.env.VAPID_PUBLIC_KEY.trim()
  : '';
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY && !process.env.VAPID_PRIVATE_KEY.startsWith('replace_with_')
  ? process.env.VAPID_PRIVATE_KEY.trim()
  : '';
const vapidSubject = (process.env.VAPID_SUBJECT || 'mailto:admin@smartsecuritybox.local').trim();

const serviceAccountPathEnv = (process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '').trim();
const firebaseServiceAccountPath = serviceAccountPathEnv
  ? (path.isAbsolute(serviceAccountPathEnv) ? serviceAccountPathEnv : path.resolve(ROOT_DIR, serviceAccountPathEnv))
  : '';

/**
 * Normalizes a Firebase Admin PEM private key pasted from JSON or environment
 * dashboards (quotes, trailing commas, single/double-escaped newlines, CRLF,
 * or single-line space-flattened PEM) while preserving valid PEM formatting.
 */
function normalizeFirebasePrivateKey(rawKey) {
  let key = String(rawKey || '').trim();
  if (!key) return '';

  if (key.endsWith(',')) {
    key = key.slice(0, -1).trim();
  }

  if (key.startsWith('"') && key.endsWith('"') && key.length >= 2) {
    try {
      const parsed = JSON.parse(key);
      key = typeof parsed === 'string' ? parsed.trim() : key.slice(1, -1).trim();
    } catch {
      key = key.slice(1, -1).trim();
    }
  } else if (key.startsWith("'") && key.endsWith("'") && key.length >= 2) {
    key = key.slice(1, -1).trim();
  }

  key = key
    .replace(/\\\\r\\\\n/g, '\n')
    .replace(/\\\\n/g, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  const pemMatch = key.match(/^(-----BEGIN [A-Z0-9 ]+-----)([\s\S]+?)(-----END [A-Z0-9 ]+-----)$/);
  if (pemMatch) {
    const [, header, bodyRaw, footer] = pemMatch;
    if (!bodyRaw.includes('\n')) {
      const compactBody = bodyRaw.replace(/\s+/g, '');
      if (compactBody.length > 0 && /^[A-Za-z0-9+/=]+$/.test(compactBody)) {
        const lines = compactBody.match(/.{1,64}/g) || [];
        return `${header}\n${lines.join('\n')}\n${footer}\n`;
      }
    } else {
      const normalizedLines = key
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return `${normalizedLines.join('\n')}\n`;
    }
  }

  return key;
}

const firebaseProjectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
const firebaseClientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
const firebasePrivateKey = normalizeFirebasePrivateKey(process.env.FIREBASE_PRIVATE_KEY);

const firebaseAdminConfigured = Boolean(
  firebaseServiceAccountPath || (firebaseProjectId && firebaseClientEmail && firebasePrivateKey)
);

const firebaseWeb = {
  apiKey: (process.env.FIREBASE_WEB_API_KEY || 'AIzaSyC8qAIxiOzHa-lv0mETOaTeD1jAgQXFDck').trim(),
  authDomain: (process.env.FIREBASE_WEB_AUTH_DOMAIN || 'smart-security-box-f1a22.firebaseapp.com').trim(),
  projectId: (process.env.FIREBASE_WEB_PROJECT_ID || firebaseProjectId || 'smart-security-box-f1a22').trim(),
  storageBucket: (process.env.FIREBASE_WEB_STORAGE_BUCKET || 'smart-security-box-f1a22.firebasestorage.app').trim(),
  messagingSenderId: (process.env.FIREBASE_WEB_MESSAGING_SENDER_ID || '561634058400').trim(),
  appId: (process.env.FIREBASE_WEB_APP_ID || '1:561634058400:web:7057c00fb2f2914561a9c5').trim(),
  measurementId: (process.env.FIREBASE_WEB_MEASUREMENT_ID || 'G-M8ZG908LRH').trim(),
  vapidKey: (process.env.FIREBASE_WEB_VAPID_KEY || '').trim(),
};

const firebaseWebConfigured = Boolean(
  firebaseWeb.apiKey &&
  firebaseWeb.projectId &&
  firebaseWeb.messagingSenderId &&
  firebaseWeb.appId
);

const serverUrl = (process.env.SERVER_URL || `http://localhost:${process.env.PORT || '3000'}`).trim().replace(/\/+$/, '');
const corsOriginsRaw = (process.env.CORS_ORIGINS || '').trim();
const corsOrigins = corsOriginsRaw
  ? corsOriginsRaw.split(',').map((o) => o.trim()).filter(Boolean)
  : (serverUrl.startsWith('https://') ? [serverUrl] : []);

const config = {
  rootDir: ROOT_DIR,
  port: Number.parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  serverUrl,
  corsOrigins,
  dbPath,
  jwtSecret,
  jwtExpiresIn: '7d',
  cookieSecure: process.env.COOKIE_SECURE === 'true' || isProd,
  serial: {
    outerPort: (process.env.OUTER_COM_PORT || '').trim(),
    outerBaud: Number.parseInt(process.env.OUTER_BAUD_RATE || '9600', 10) || 9600,
    innerPort: (process.env.INNER_COM_PORT || '').trim(),
    innerBaud: Number.parseInt(process.env.INNER_BAUD_RATE || '9600', 10) || 9600,
    outerStaleMs: Number.parseInt(process.env.OUTER_STALE_MS || '6000', 10) || 6000,
    innerHeartbeatIntervalMs: Number.parseInt(process.env.INNER_HEARTBEAT_INTERVAL_MS || '1000', 10) || 1000,
    innerStaleMs: Number.parseInt(process.env.INNER_STALE_MS || '12000', 10) || 12000,
    reconnectIntervalMs: Number.parseInt(process.env.SERIAL_RECONNECT_MS || '4000', 10) || 4000,
  },
  gateway: {
    sharedSecret: (process.env.GATEWAY_SHARED_SECRET || '').trim(),
    remoteBackendUrl: (process.env.REMOTE_BACKEND_URL || '').trim().replace(/\/+$/, ''),
    timeoutMs: Number.parseInt(process.env.GATEWAY_TIMEOUT_MS || '25000', 10) || 25000,
  },
  firebase: {
    normalizePrivateKey: normalizeFirebasePrivateKey,
    adminConfigured: firebaseAdminConfigured,
    serviceAccountPath: firebaseServiceAccountPath,
    projectId: firebaseProjectId,
    clientEmail: firebaseClientEmail,
    privateKey: firebasePrivateKey,
    webConfigured: firebaseWebConfigured,
    webConfig: firebaseWeb,
  },
  supabase: {
    normalizeUrl: normalizeSupabaseUrl,
    url: normalizeSupabaseUrl(process.env.SUPABASE_URL),
    serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    storageBucket: (process.env.SUPABASE_STORAGE_BUCKET || 'security-events').trim() || 'security-events',
    get configured() {
      return Boolean(this.url && this.serviceRoleKey && this.storageBucket);
    },
  },
  camera: {
    captureCount: 3,
    captureIntervalMs: Number.parseInt(process.env.CAMERA_CAPTURE_INTERVAL_MS || '700', 10) || 700,
  },
  vapid: {
    subject: vapidSubject,
    publicKey: vapidPublicKey,
    privateKey: vapidPrivateKey,
    enabled: Boolean(vapidPublicKey && vapidPrivateKey),
  },
  deviceOnlineTimeoutSec: Number.parseInt(process.env.DEVICE_ONLINE_TIMEOUT_SEC || '120', 10),
};

module.exports = config;

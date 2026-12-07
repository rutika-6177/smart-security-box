const { createClient } = require('@supabase/supabase-js');
const config = require('../../config/env');

let cachedClient = null;
let cachedKey = '';
let testClientOverride = null;

function getStorageConfig() {
  const rawUrl = config.supabase?.url || process.env.SUPABASE_URL || '';
  const url = config.supabase?.normalizeUrl
    ? config.supabase.normalizeUrl(rawUrl)
    : String(rawUrl).trim().replace(/\/+(rest|storage)\/v1\/?$/i, '').replace(/\/+$/, '');
  const serviceRoleKey = (config.supabase?.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const bucketName = (
    config.supabase?.storageBucket ||
    process.env.SUPABASE_STORAGE_BUCKET ||
    'security-events'
  ).trim() || 'security-events';

  return { url, serviceRoleKey, bucketName };
}

function isConfigured() {
  if (testClientOverride) return true;
  const { url, serviceRoleKey, bucketName } = getStorageConfig();
  return Boolean(url && serviceRoleKey && bucketName);
}

/**
 * Strips a leading bucket prefix (`security-events/...`) so object keys inside
 * the private `security-events` bucket resolve cleanly to `{eventId}/capture-{n}.jpg`.
 */
function toObjectKey(storagePath, bucketName) {
  const clean = String(storagePath || '').replace(/^\/+/, '');
  if (bucketName && clean.startsWith(`${bucketName}/`)) {
    return clean.slice(bucketName.length + 1);
  }
  if (clean.startsWith('security-events/')) {
    return clean.slice('security-events/'.length);
  }
  return clean;
}

function getClient() {
  if (testClientOverride) {
    return testClientOverride;
  }

  const { url, serviceRoleKey } = getStorageConfig();
  if (!url || !serviceRoleKey) {
    const err = new Error(
      'Supabase Storage is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the backend .env file.'
    );
    err.statusCode = 503;
    throw err;
  }

  const key = `${url}::${serviceRoleKey}`;
  if (!cachedClient || cachedKey !== key) {
    cachedClient = createClient(url, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedKey = key;
  }

  return cachedClient;
}

function setClientForTest(client) {
  testClientOverride = client || null;
}

function resetClientForTest() {
  testClientOverride = null;
  cachedClient = null;
  cachedKey = '';
}

async function uploadPhoto(storagePath, jpegBuffer, { contentType = 'image/jpeg', upsert = true } = {}) {
  const { bucketName } = getStorageConfig();
  const client = getClient();
  const objectKey = toObjectKey(storagePath, bucketName);

  const { error } = await client.storage.from(bucketName).upload(objectKey, jpegBuffer, {
    contentType,
    upsert,
    cacheControl: '3600',
  });

  if (error) {
    const err = new Error(`Supabase Storage upload failed: ${error.message || 'Unknown storage error'}`);
    err.statusCode = 502;
    throw err;
  }

  return {
    bucket: bucketName,
    objectKey,
    storagePath,
  };
}

async function downloadPhoto(storagePath) {
  const { bucketName } = getStorageConfig();
  const client = getClient();
  const objectKey = toObjectKey(storagePath, bucketName);

  const { data, error } = await client.storage.from(bucketName).download(objectKey);
  if (error) {
    const msg = error.message || 'Supabase Storage download failed.';
    const err = new Error(`Supabase Storage download failed: ${msg}`);
    err.statusCode = error.statusCode === 404 || /not found/i.test(msg) ? 404 : 502;
    throw err;
  }

  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data && typeof data.arrayBuffer === 'function') {
    return Buffer.from(await data.arrayBuffer());
  }
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return Buffer.from(data);
  }

  const err = new Error('Supabase Storage returned an empty or unsupported photo payload.');
  err.statusCode = 502;
  throw err;
}

module.exports = {
  getStorageConfig,
  isConfigured,
  toObjectKey,
  getClient,
  uploadPhoto,
  downloadPhoto,
  setClientForTest,
  resetClientForTest,
};

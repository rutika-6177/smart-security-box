const crypto = require('node:crypto');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEVICE_ID_REGEX = /^[A-Z0-9_-]{3,32}$/;

function sanitizeText(value, maxLen = 100) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && EMAIL_REGEX.test(email.trim());
}

function normalizeDeviceId(deviceId) {
  if (typeof deviceId !== 'string') return '';
  return deviceId.trim().toUpperCase();
}

function isValidDeviceId(deviceId) {
  return DEVICE_ID_REGEX.test(normalizeDeviceId(deviceId));
}

function generateDeviceSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret), 'utf8').digest('hex');
}

function verifySecret(providedSecret, expectedHashHex) {
  if (typeof providedSecret !== 'string' || !providedSecret || typeof expectedHashHex !== 'string') {
    return false;
  }
  const providedHash = Buffer.from(hashSecret(providedSecret), 'hex');
  const expectedHash = Buffer.from(expectedHashHex, 'hex');
  if (providedHash.length !== expectedHash.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed);
}

module.exports = {
  sanitizeText,
  isValidEmail,
  normalizeDeviceId,
  isValidDeviceId,
  generateDeviceSecret,
  hashSecret,
  verifySecret,
  isValidIsoTimestamp,
};

const crypto = require('node:crypto');
const { getFirestore } = require('firebase-admin/firestore');
const config = require('../../config/env');
const { getDb } = require('../../database/db');
const notificationService = require('./notificationService');
const supabaseStorageService = require('./supabaseStorageService');

const VALID_VERIFICATION_STATUSES = new Set([
  'Awaiting Verification',
  'Authorized Person',
  'Unauthorized Person',
]);

const VALID_CAPTURE_STATUSES = new Set([
  'CAPTURE_PENDING',
  'CAPTURING',
  'CAPTURED',
  'PARTIAL',
  'PERMISSION_DENIED',
  'CAMERA_UNAVAILABLE',
  'CAMERA_DISCONNECTED',
  'CAPTURE_FAILED',
  'NO_DASHBOARD_ACTIVE',
]);

class SecurityEventService {
  constructor() {
    this.io = null;
    this.customStorageHandler = null;
    this.customFirestoreHandler = null;
  }

  setIo(io) {
    this.io = io;
  }

  /**
   * Test hooks for verifying Supabase Storage & Firestore integrations safely.
   */
  setTestHandlers({ uploadPhoto, downloadPhoto, syncFirestore } = {}) {
    if (uploadPhoto !== undefined || downloadPhoto !== undefined) {
      this.customStorageHandler = uploadPhoto || downloadPhoto
        ? { uploadPhoto, downloadPhoto }
        : null;
    }
    if (syncFirestore !== undefined) {
      this.customFirestoreHandler = syncFirestore || null;
    }
  }

  generateEventId(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(
      date.getUTCHours()
    )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `EVT-${stamp}-${rand}`;
  }

  formatRow(row) {
    if (!row) return null;
    let photoPaths = [];
    let photoUrls = [];
    try {
      photoPaths = JSON.parse(row.photo_paths_json || '[]');
    } catch {
      photoPaths = [];
    }
    try {
      photoUrls = JSON.parse(row.photo_urls_json || '[]');
    } catch {
      photoUrls = [];
    }

    return {
      id: row.id,
      eventId: row.event_id,
      eventType: row.event_type,
      sourceDevice: row.source_device,
      openedAt: row.opened_at,
      cameraCaptureStatus: row.camera_capture_status,
      photoUploadStatus: row.photo_upload_status,
      verificationStatus: row.verification_status,
      photoCount: row.photo_count,
      photoPaths,
      photoUrls,
      firestoreSynced: Boolean(row.firestore_synced),
      errorMessage: row.error_message || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async syncToFirestore(eventObj) {
    if (!eventObj) return false;

    const docPayload = {
      eventId: eventObj.eventId,
      eventType: eventObj.eventType,
      sourceDevice: eventObj.sourceDevice,
      openedAt: eventObj.openedAt,
      cameraCaptureStatus: eventObj.cameraCaptureStatus,
      photoUploadStatus: eventObj.photoUploadStatus,
      verificationStatus: eventObj.verificationStatus,
      photoCount: eventObj.photoCount,
      photoStoragePaths: eventObj.photoPaths,
      photoDownloadUrls: eventObj.photoUrls,
      errorMessage: eventObj.errorMessage || '',
      updatedAt: eventObj.updatedAt,
    };

    try {
      if (this.customFirestoreHandler) {
        await this.customFirestoreHandler(eventObj.eventId, docPayload);
      } else {
        const fbApp = notificationService.getFirebaseApp();
        if (!fbApp) {
          return false;
        }
        const firestore = getFirestore(fbApp);
        await firestore.collection('security_events').doc(eventObj.eventId).set(docPayload, { merge: true });
      }

      const db = getDb();
      db.prepare('UPDATE security_events SET firestore_synced = 1 WHERE event_id = ?').run(eventObj.eventId);
      return true;
    } catch (err) {
      console.warn(`[SecurityEvent] Firestore metadata sync skipped/failed for ${eventObj.eventId}:`, err?.message || err);
      return false;
    }
  }

  createOpeningEvent({
    sourceDevice = 'OUTER_BOX',
    eventType = 'OUTER_BOX_OPENED',
    openedAt = new Date().toISOString(),
    hasActiveDashboard = true,
  } = {}) {
    const db = getDb();
    const eventId = this.generateEventId(new Date(openedAt));
    const cameraStatus = hasActiveDashboard ? 'CAPTURE_PENDING' : 'NO_DASHBOARD_ACTIVE';
    const uploadStatus = hasActiveDashboard ? 'PENDING' : 'SKIPPED';
    const errorMsg = hasActiveDashboard ? '' : 'No active security dashboard browser tab connected to capture webcam photos.';

    db.prepare(
      `INSERT INTO security_events (
         event_id, event_type, source_device, opened_at,
         camera_capture_status, photo_upload_status, verification_status,
         photo_count, photo_paths_json, photo_urls_json, error_message, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'Awaiting Verification', 0, '[]', '[]', ?, ?, ?)`
    ).run(eventId, eventType, sourceDevice, openedAt, cameraStatus, uploadStatus, errorMsg, openedAt, openedAt);

    const created = this.getEventById(eventId);
    if (this.io && created) {
      this.io.emit('security:event-created', created);
    }

    // Async Firestore metadata sync (non-blocking)
    if (created) {
      this.syncToFirestore(created).catch(() => {});
    }

    return created;
  }

  getEventById(eventId) {
    if (!eventId || typeof eventId !== 'string') return null;
    const db = getDb();
    const row = db.prepare('SELECT * FROM security_events WHERE event_id = ?').get(eventId.trim());
    return this.formatRow(row);
  }

  listEvents({ limit = 50 } = {}) {
    const db = getDb();
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
    const rows = db
      .prepare('SELECT * FROM security_events ORDER BY opened_at DESC, id DESC LIMIT ?')
      .all(safeLimit);
    const countRow = db.prepare('SELECT COUNT(*) AS total FROM security_events').get();
    return {
      total: countRow ? countRow.total : 0,
      events: rows.map((r) => this.formatRow(r)),
    };
  }

  async uploadEventPhoto(eventId, photoIndex, jpegBuffer) {
    const idx = Number.parseInt(photoIndex, 10);
    if (![1, 2, 3].includes(idx)) {
      const err = new Error('Photo index must be 1, 2, or 3.');
      err.statusCode = 400;
      throw err;
    }

    if (!Buffer.isBuffer(jpegBuffer) || jpegBuffer.length === 0) {
      const err = new Error('Valid JPEG image buffer is required.');
      err.statusCode = 400;
      throw err;
    }

    const existing = this.getEventById(eventId);
    if (!existing) {
      const err = new Error(`Security event "${eventId}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    const storagePath = `security-events/${existing.eventId}/capture-${idx}.jpg`;
    const db = getDb();
    const now = new Date().toISOString();

    try {
      if (this.customStorageHandler?.uploadPhoto) {
        await this.customStorageHandler.uploadPhoto(storagePath, jpegBuffer, {
          contentType: 'image/jpeg',
          eventId: existing.eventId,
          index: idx,
        });
      } else {
        await supabaseStorageService.uploadPhoto(storagePath, jpegBuffer, {
          contentType: 'image/jpeg',
          upsert: true,
        });
      }
    } catch (uploadErr) {
      const errMsg = uploadErr?.message || 'Supabase Storage upload failed.';
      db.prepare(
        `UPDATE security_events
         SET photo_upload_status = 'FAILED', error_message = ?, updated_at = ?
         WHERE event_id = ?`
      ).run(errMsg, now, existing.eventId);

      const failedEvent = this.getEventById(existing.eventId);
      if (this.io && failedEvent) {
        this.io.emit('security:event-updated', failedEvent);
      }
      this.syncToFirestore(failedEvent).catch(() => {});

      const err = new Error(errMsg);
      err.statusCode = 502;
      throw err;
    }

    // Merge stored photo slot cleanly (1..3)
    const pathsMap = new Map();
    const urlsMap = new Map();

    existing.photoPaths.forEach((p) => {
      const m = p.match(/capture-(\d+)\.jpg$/);
      if (m) pathsMap.set(Number(m[1]), p);
    });
    existing.photoUrls.forEach((u) => {
      const m = u.match(/\/photos\/(\d+)$/);
      if (m) urlsMap.set(Number(m[1]), u);
    });

    pathsMap.set(idx, storagePath);
    urlsMap.set(idx, `/api/security-events/${encodeURIComponent(existing.eventId)}/photos/${idx}`);

    const sortedKeys = Array.from(pathsMap.keys()).sort((a, b) => a - b);
    const nextPaths = sortedKeys.map((k) => pathsMap.get(k));
    const nextUrls = sortedKeys.map((k) => urlsMap.get(k));
    const count = nextPaths.length;

    const targetCount = config.camera.captureCount || 3;
    const nextCaptureStatus = count >= targetCount ? 'CAPTURED' : 'CAPTURING';
    const nextUploadStatus = count >= targetCount ? 'UPLOADED' : 'UPLOADING';

    db.prepare(
      `UPDATE security_events
       SET photo_count = ?,
           photo_paths_json = ?,
           photo_urls_json = ?,
           camera_capture_status = ?,
           photo_upload_status = ?,
           error_message = '',
           updated_at = ?
       WHERE event_id = ?`
    ).run(count, JSON.stringify(nextPaths), JSON.stringify(nextUrls), nextCaptureStatus, nextUploadStatus, now, existing.eventId);

    const updated = this.getEventById(existing.eventId);
    if (this.io && updated) {
      this.io.emit('security:event-updated', updated);
    }
    await this.syncToFirestore(updated);
    return updated;
  }

  async downloadEventPhoto(eventId, photoIndex) {
    const idx = Number.parseInt(photoIndex, 10);
    if (![1, 2, 3].includes(idx)) {
      const err = new Error('Photo index must be 1, 2, or 3.');
      err.statusCode = 400;
      throw err;
    }

    const existing = this.getEventById(eventId);
    if (!existing) {
      const err = new Error('Security event not found.');
      err.statusCode = 404;
      throw err;
    }

    const expectedPath = `security-events/${existing.eventId}/capture-${idx}.jpg`;
    if (!existing.photoPaths.includes(expectedPath)) {
      const err = new Error('Requested photograph has not been uploaded for this event.');
      err.statusCode = 404;
      throw err;
    }

    if (this.customStorageHandler?.downloadPhoto) {
      return this.customStorageHandler.downloadPhoto(expectedPath);
    }

    return supabaseStorageService.downloadPhoto(expectedPath);
  }

  async updateCaptureStatus(eventId, { cameraCaptureStatus, photoUploadStatus, errorMessage = '' } = {}) {
    const existing = this.getEventById(eventId);
    if (!existing) {
      const err = new Error(`Security event "${eventId}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    const nextCapture = VALID_CAPTURE_STATUSES.has(cameraCaptureStatus)
      ? cameraCaptureStatus
      : existing.cameraCaptureStatus;
    const nextUpload = photoUploadStatus || existing.photoUploadStatus;
    const now = new Date().toISOString();

    const db = getDb();
    db.prepare(
      `UPDATE security_events
       SET camera_capture_status = ?, photo_upload_status = ?, error_message = ?, updated_at = ?
       WHERE event_id = ?`
    ).run(nextCapture, nextUpload, String(errorMessage || '').slice(0, 300), now, existing.eventId);

    const updated = this.getEventById(existing.eventId);
    if (this.io && updated) {
      this.io.emit('security:event-updated', updated);
    }
    await this.syncToFirestore(updated);
    return updated;
  }

  async updateVerificationStatus(eventId, verificationStatus) {
    if (!VALID_VERIFICATION_STATUSES.has(verificationStatus)) {
      const err = new Error(
        `Invalid verification status. Expected one of: ${Array.from(VALID_VERIFICATION_STATUSES).join(', ')}`
      );
      err.statusCode = 400;
      throw err;
    }

    const existing = this.getEventById(eventId);
    if (!existing) {
      const err = new Error(`Security event "${eventId}" not found.`);
      err.statusCode = 404;
      throw err;
    }

    const now = new Date().toISOString();
    const db = getDb();
    db.prepare(
      `UPDATE security_events
       SET verification_status = ?, updated_at = ?
       WHERE event_id = ?`
    ).run(verificationStatus, now, existing.eventId);

    const updated = this.getEventById(existing.eventId);
    if (this.io && updated) {
      this.io.emit('security:event-updated', updated);
    }
    await this.syncToFirestore(updated);
    return updated;
  }
}

module.exports = new SecurityEventService();

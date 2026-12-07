window.SSB = window.SSB || {};

window.SSB.cameraCapture = {
  stream: null,
  status: 'INITIALIZING', // READY | PERMISSION_REQUIRED | UNAVAILABLE | DISCONNECTED | CAPTURING | VIEWER_ONLY
  statusMessage: 'Initializing webcam...',
  isCapturing: false,
  captureProgress: '',
  processedEventIds: new Set(),
  pendingUploads: [],
  retryTimer: null,
  captureIntervalMs: 700,
  cameraEnabledOnDevice: true,

  isMobileViewerDevice() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  },

  init() {
    const savedInterval = Number.parseInt(localStorage.getItem('ssb_capture_interval_ms') || '700', 10);
    if (savedInterval >= 300 && savedInterval <= 3000) {
      this.captureIntervalMs = savedInterval;
    }

    // Only activate laptop/desktop webcam automatically; mobile phones act as viewer/notification devices
    const savedOverride = localStorage.getItem('ssb_force_mobile_cam');
    if (this.isMobileViewerDevice() && savedOverride !== 'true') {
      this.cameraEnabledOnDevice = false;
      this.setStatus('VIEWER_ONLY', 'Mobile Viewer Mode (Laptop webcam handles automatic capture).');
    } else {
      this.cameraEnabledOnDevice = true;
      this.startCamera();
    }

    window.addEventListener('online', () => {
      this.processPendingUploads();
    });

    window.addEventListener('beforeunload', () => {
      this.stopCamera();
    });

    this.retryTimer = setInterval(() => {
      this.processPendingUploads();
    }, 10000);
  },

  setIntervalMs(ms) {
    const parsed = Number.parseInt(ms, 10);
    if (parsed >= 300 && parsed <= 3000) {
      this.captureIntervalMs = parsed;
      localStorage.setItem('ssb_capture_interval_ms', String(parsed));
    }
  },

  setStatus(status, message = '') {
    this.status = status;
    this.statusMessage = message;
    const topCam = document.getElementById('topbar-camera-indicator');
    if (topCam) {
      topCam.className = 'status-pill';
      if (status === 'READY') {
        topCam.classList.add('pill-green');
        topCam.innerHTML = '<span class="status-dot pulse"></span><span>Camera: Ready</span>';
      } else if (status === 'CAPTURING') {
        topCam.classList.add('pill-accent');
        topCam.innerHTML = '<span class="status-dot pulse"></span><span>Camera: Capturing</span>';
      } else if (status === 'PERMISSION_REQUIRED') {
        topCam.classList.add('pill-amber');
        topCam.innerHTML = '<span class="status-dot"></span><span>Camera: Permission Needed</span>';
      } else if (status === 'VIEWER_ONLY') {
        topCam.classList.add('pill-grey');
        topCam.innerHTML = '<span class="status-dot"></span><span>Viewer Mode</span>';
      } else {
        topCam.classList.add('pill-grey');
        topCam.innerHTML = '<span class="status-dot"></span><span>Camera: Unavailable</span>';
      }
    }
    if (window.SSB.securityMonitoring?.renderCameraStatus) {
      window.SSB.securityMonitoring.renderCameraStatus(this.getStatusSnapshot());
    }
  },

  getStatusSnapshot() {
    return {
      status: this.status,
      message: this.statusMessage,
      isCapturing: this.isCapturing,
      captureProgress: this.captureProgress,
      pendingRetries: this.pendingUploads.length,
      captureIntervalMs: this.captureIntervalMs,
      cameraEnabledOnDevice: this.cameraEnabledOnDevice,
    };
  },

  async startCamera() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      this.setStatus('UNAVAILABLE', 'Webcam MediaDevices API is unavailable (requires HTTPS or localhost).');
      return false;
    }

    try {
      // Stop any stale tracks first
      this.stopCamera(false);

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.stream = stream;
      const videoEl = document.getElementById('sec-webcam-video');
      if (videoEl) {
        videoEl.srcObject = stream;
        videoEl.play().catch(() => {});
      }
      const visiblePreview = document.getElementById('sec-webcam-preview-visible');
      if (visiblePreview) {
        visiblePreview.srcObject = stream;
        visiblePreview.play().catch(() => {});
      }

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          this.stream = null;
          this.setStatus('DISCONNECTED', 'Laptop webcam was disconnected. Reconnect camera and click Retry Camera.');
        });
      }

      this.setStatus('READY', 'Built-in webcam active and ready for automatic capture on outer box opening.');
      return true;
    } catch (err) {
      this.stream = null;
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.setStatus('PERMISSION_REQUIRED', 'Camera permission denied. Allow webcam access in browser settings.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        this.setStatus('UNAVAILABLE', 'No built-in or connected webcam detected on this device.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        this.setStatus('UNAVAILABLE', 'Webcam is currently in use by another application.');
      } else {
        this.setStatus('UNAVAILABLE', err?.message || 'Unable to access webcam.');
      }
      return false;
    }
  },

  stopCamera(updateUi = true) {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {
          // ignore track stop error
        }
      });
      this.stream = null;
    }
    const videoEl = document.getElementById('sec-webcam-video');
    if (videoEl) {
      videoEl.srcObject = null;
    }
    const visiblePreview = document.getElementById('sec-webcam-preview-visible');
    if (visiblePreview) {
      visiblePreview.srcObject = null;
    }
    if (updateUi) {
      this.setStatus('DISCONNECTED', 'Camera stream stopped.');
    }
  },

  isCameraReady() {
    if (!this.stream) return false;
    const tracks = this.stream.getVideoTracks();
    return tracks.length > 0 && tracks[0].readyState === 'live';
  },

  waitMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },

  captureFrameAsJpegBlob() {
    const videoEl = document.getElementById('sec-webcam-video');
    if (!videoEl || !this.isCameraReady()) {
      throw new Error('Webcam stream is not active.');
    }

    const width = videoEl.videoWidth || 640;
    const height = videoEl.videoHeight || 480;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable.');
    }
    ctx.drawImage(videoEl, 0, 0, width, height);

    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob && blob.size > 0) {
            resolve(blob);
          } else {
            reject(new Error('Failed to encode webcam frame as JPEG.'));
          }
        },
        'image/jpeg',
        0.85
      );
    });
  },

  async uploadSinglePhoto(eventId, index, blob) {
    const res = await fetch(`/api/security-events/${encodeURIComponent(eventId)}/photos/${index}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/jpeg',
      },
      body: blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Photo upload failed (HTTP ${res.status})`);
    }
    return data;
  },

  async reportCaptureStatus(eventId, { cameraCaptureStatus, photoUploadStatus, errorMessage }) {
    try {
      await window.SSB.api.request(`/api/security-events/${encodeURIComponent(eventId)}/capture-status`, {
        method: 'PATCH',
        body: JSON.stringify({ cameraCaptureStatus, photoUploadStatus, errorMessage }),
      });
    } catch (err) {
      console.warn('[Camera] Failed to report capture status:', err);
    }
  },

  async handleOuterBoxOpened(payload) {
    const eventId = payload?.eventId;
    if (!eventId) return;

    // Mobile viewer devices do not trigger laptop webcam capture
    if (!this.cameraEnabledOnDevice) {
      return;
    }

    // Prevent duplicate captures for the same eventId
    if (this.processedEventIds.has(eventId)) {
      return;
    }
    this.processedEventIds.add(eventId);

    // Ensure camera is ready; try quick recovery if previously disconnected
    if (!this.isCameraReady()) {
      await this.startCamera();
    }

    if (!this.isCameraReady()) {
      const mappedStatus =
        this.status === 'PERMISSION_REQUIRED'
          ? 'PERMISSION_DENIED'
          : this.status === 'DISCONNECTED'
          ? 'CAMERA_DISCONNECTED'
          : 'CAMERA_UNAVAILABLE';

      await this.reportCaptureStatus(eventId, {
        cameraCaptureStatus: mappedStatus,
        photoUploadStatus: 'SKIPPED',
        errorMessage: this.statusMessage || 'Laptop webcam unavailable during opening event.',
      });
      window.SSB.ui.toast(`Outer box opened (${eventId}), but webcam is unavailable.`, 'error');
      return;
    }

    const totalFrames = Number.parseInt(payload?.captureCount || '3', 10) || 3;
    const intervalMs = Number.parseInt(payload?.captureIntervalMs || String(this.captureIntervalMs), 10) || this.captureIntervalMs;

    this.isCapturing = true;
    this.captureProgress = `Capturing 0/${totalFrames}`;
    this.setStatus('CAPTURING', `Outer box opened! Capturing ${totalFrames} security photographs...`);

    await this.reportCaptureStatus(eventId, {
      cameraCaptureStatus: 'CAPTURING',
      photoUploadStatus: 'UPLOADING',
      errorMessage: '',
    });

    const capturedFrames = [];
    try {
      for (let i = 1; i <= totalFrames; i += 1) {
        this.captureProgress = `Capturing photo ${i}/${totalFrames}`;
        this.setStatus('CAPTURING', `Capturing photograph ${i} of ${totalFrames}...`);

        const blob = await this.captureFrameAsJpegBlob();
        capturedFrames.push({ index: i, blob });

        if (i < totalFrames) {
          await this.waitMs(intervalMs);
        }
      }
    } catch (capErr) {
      await this.reportCaptureStatus(eventId, {
        cameraCaptureStatus: capturedFrames.length > 0 ? 'PARTIAL' : 'CAPTURE_FAILED',
        photoUploadStatus: capturedFrames.length > 0 ? 'UPLOADING' : 'FAILED',
        errorMessage: capErr?.message || 'Webcam frame capture failed.',
      });
    }

    // Upload captured JPEGs to backend -> private Supabase Storage
    let uploadedCount = 0;
    for (const frame of capturedFrames) {
      this.captureProgress = `Uploading ${frame.index}/${capturedFrames.length}`;
      this.setStatus('CAPTURING', `Uploading photo ${frame.index}/${capturedFrames.length} to Supabase Storage...`);

      try {
        await this.uploadSinglePhoto(eventId, frame.index, frame.blob);
        uploadedCount += 1;
      } catch (uploadErr) {
        console.warn(`[Camera] Upload failed for ${eventId} #${frame.index}:`, uploadErr);
        this.pendingUploads.push({
          eventId,
          index: frame.index,
          blob: frame.blob,
          attempts: 1,
        });
      }
    }

    this.isCapturing = false;
    this.captureProgress = '';
    if (this.isCameraReady()) {
      this.setStatus('READY', 'Built-in webcam active and ready for automatic capture on outer box opening.');
    }

    if (uploadedCount === totalFrames) {
      window.SSB.ui.toast(`Captured and uploaded ${uploadedCount}/${totalFrames} security photos (${eventId}).`, 'success');
    } else if (this.pendingUploads.length > 0) {
      window.SSB.ui.toast(
        `Photo upload incomplete (${uploadedCount}/${totalFrames}). Queued for automatic retry.`,
        'error'
      );
    }
  },

  async processPendingUploads() {
    if (this.pendingUploads.length === 0 || !navigator.onLine) {
      return;
    }

    const remaining = [];
    for (const item of this.pendingUploads) {
      if (item.attempts >= 5) continue;
      try {
        await this.uploadSinglePhoto(item.eventId, item.index, item.blob);
        window.SSB.ui.toast(`Retried & uploaded photo #${item.index} for ${item.eventId}.`, 'success');
      } catch {
        remaining.push({ ...item, attempts: item.attempts + 1 });
      }
    }
    this.pendingUploads = remaining;
    if (window.SSB.securityMonitoring?.renderCameraStatus) {
      window.SSB.securityMonitoring.renderCameraStatus(this.getStatusSnapshot());
    }
  },
};

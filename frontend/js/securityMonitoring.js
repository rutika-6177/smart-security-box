/* global bootstrap */
window.SSB = window.SSB || {};

window.SSB.securityMonitoring = {
  events: [],
  totalEvents: 0,
  highlightedEventId: null,

  init() {
    document.getElementById('sec-retry-camera-btn')?.addEventListener('click', () => {
      localStorage.setItem('ssb_force_mobile_cam', 'true');
      window.SSB.cameraCapture.cameraEnabledOnDevice = true;
      window.SSB.cameraCapture.startCamera();
    });

    const intervalSelect = document.getElementById('sec-capture-interval');
    if (intervalSelect) {
      intervalSelect.value = String(window.SSB.cameraCapture?.captureIntervalMs || 700);
      intervalSelect.addEventListener('change', () => {
        window.SSB.cameraCapture?.setIntervalMs(intervalSelect.value);
        window.SSB.ui.toast(`Capture interval set to ${intervalSelect.value} ms.`, 'success');
      });
    }

    document.getElementById('sec-refresh-events-btn')?.addEventListener('click', () => this.refresh());

    // Delegate verification status dropdown & full-size lightbox click events
    const container = document.getElementById('view-security-monitoring');
    container?.addEventListener('change', async (e) => {
      const select = e.target.closest('.sec-verify-select');
      if (!select) return;
      const eventId = select.dataset.eventId;
      const verificationStatus = select.value;
      try {
        await window.SSB.api.request(`/api/security-events/${encodeURIComponent(eventId)}/verify`, {
          method: 'PATCH',
          body: JSON.stringify({ verificationStatus }),
        });
        window.SSB.ui.toast(`Event ${eventId} marked as "${verificationStatus}".`, 'success');
        await this.refresh();
      } catch (err) {
        window.SSB.ui.toast(err.message || 'Failed to update verification status.', 'error');
      }
    });

    container?.addEventListener('click', (e) => {
      const photoBtn = e.target.closest('.sec-photo-open-btn');
      if (!photoBtn) return;
      const url = photoBtn.dataset.photoUrl;
      const caption = photoBtn.dataset.caption || 'Security Photograph';
      this.openLightbox(url, caption);
    });
  },

  setHighlightedEvent(eventId) {
    this.highlightedEventId = eventId || null;
  },

  openLightbox(photoUrl, caption) {
    const imgEl = document.getElementById('lightbox-photo-img');
    const titleEl = document.getElementById('photoLightboxModalLabel');
    const openRawEl = document.getElementById('lightbox-open-newtab');
    if (imgEl) imgEl.src = photoUrl;
    if (titleEl) titleEl.textContent = caption;
    if (openRawEl) openRawEl.href = photoUrl;

    const modalEl = document.getElementById('photoLightboxModal');
    if (modalEl && window.bootstrap?.Modal) {
      const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
      modal.show();
    }
  },

  async refresh() {
    try {
      const data = await window.SSB.api.request('/api/security-events?limit=50');
      this.events = data.events || [];
      this.totalEvents = data.total || this.events.length;
      this.render();
    } catch (err) {
      console.error('[SecurityMonitoring] Failed to fetch events:', err);
    }
  },

  onEventCreated(ev) {
    if (!ev) return;
    this.events = [ev, ...this.events.filter((x) => x.eventId !== ev.eventId)];
    this.totalEvents = Math.max(this.totalEvents + 1, this.events.length);
    this.render();
  },

  onEventUpdated(ev) {
    if (!ev) return;
    const idx = this.events.findIndex((x) => x.eventId === ev.eventId);
    if (idx >= 0) {
      this.events[idx] = ev;
    } else {
      this.events = [ev, ...this.events];
    }
    this.render();
  },

  renderCameraStatus(snap) {
    const ui = window.SSB.ui;
    const pill = document.getElementById('sec-camera-pill');
    const msgEl = document.getElementById('sec-camera-message');
    const retryCountEl = document.getElementById('sec-pending-retries');
    const videoWrap = document.getElementById('sec-webcam-preview-wrap');
    const placeholder = document.getElementById('sec-webcam-placeholder');

    if (pill && snap) {
      pill.className = 'status-pill';
      if (snap.status === 'READY') {
        pill.classList.add('pill-green');
        pill.innerHTML = '<span class="status-dot pulse"></span><span>Ready</span>';
      } else if (snap.status === 'CAPTURING') {
        pill.classList.add('pill-accent');
        pill.innerHTML = `<span class="status-dot pulse"></span><span>${ui.escapeHtml(snap.captureProgress || 'Capturing...')}</span>`;
      } else if (snap.status === 'PERMISSION_REQUIRED') {
        pill.classList.add('pill-amber');
        pill.innerHTML = '<span class="status-dot"></span><span>Permission Required</span>';
      } else if (snap.status === 'VIEWER_ONLY') {
        pill.classList.add('pill-grey');
        pill.innerHTML = '<span class="status-dot"></span><span>Viewer Mode</span>';
      } else {
        pill.classList.add('pill-grey');
        pill.innerHTML = '<span class="status-dot"></span><span>Unavailable</span>';
      }
    }

    if (msgEl && snap) {
      msgEl.textContent = snap.message || '';
    }
    if (retryCountEl && snap) {
      retryCountEl.textContent = String(snap.pendingRetries || 0);
    }

    const activeReady = snap && (snap.status === 'READY' || snap.status === 'CAPTURING');
    if (videoWrap && placeholder) {
      videoWrap.classList.toggle('d-none', !activeReady);
      placeholder.classList.toggle('d-none', activeReady);
    }
  },

  statusBadgeHtml(value, type = 'capture') {
    const ui = window.SSB.ui;
    const val = String(value || '');
    let cls = 'pill-grey';
    if (type === 'capture') {
      if (val === 'CAPTURED') cls = 'pill-green';
      else if (val === 'CAPTURING' || val === 'CAPTURE_PENDING') cls = 'pill-amber';
      else if (val.includes('DENIED') || val.includes('FAILED') || val.includes('DISCONNECTED')) cls = 'pill-red';
    } else if (type === 'upload') {
      if (val === 'UPLOADED') cls = 'pill-green';
      else if (val === 'UPLOADING' || val === 'PENDING') cls = 'pill-amber';
      else if (val === 'FAILED') cls = 'pill-red';
    } else if (type === 'verify') {
      if (val === 'Authorized Person') cls = 'pill-green';
      else if (val === 'Unauthorized Person') cls = 'pill-red';
      else cls = 'pill-amber';
    }
    return `<span class="status-pill ${cls}">${ui.escapeHtml(val)}</span>`;
  },

  renderPhotoGalleryHtml(ev) {
    const ui = window.SSB.ui;
    if (!ev.photoUrls || ev.photoUrls.length === 0) {
      return `<div class="small text-muted-slate py-2">${ui.escapeHtml(
        ev.errorMessage || 'No photographs captured or uploaded yet for this event.'
      )}</div>`;
    }

    return `
      <div class="row g-2 mt-1">
        ${ev.photoUrls
          .map((url, idx) => {
            const num = idx + 1;
            const cacheBustUrl = `${url}?t=${encodeURIComponent(ev.updatedAt || '')}`;
            const caption = `${ev.eventId} · Capture #${num} (${ui.formatDateTime(ev.openedAt)})`;
            return `
              <div class="col-12 col-sm-4">
                <div class="p-2 rounded-3" style="background-color: var(--bg-alabaster); border: 1px solid var(--border-sand);">
                  <img
                    src="${ui.escapeHtml(cacheBustUrl)}"
                    alt="${ui.escapeHtml(caption)}"
                    class="w-100 rounded-2 mb-2 sec-photo-open-btn"
                    data-photo-url="${ui.escapeHtml(cacheBustUrl)}"
                    data-caption="${ui.escapeHtml(caption)}"
                    style="height: 130px; object-fit: cover; cursor: pointer;"
                    loading="lazy"
                  />
                  <div class="d-flex align-items-center justify-content-between">
                    <span class="small mono-value text-muted-slate">capture-${num}.jpg</span>
                    <button
                      type="button"
                      class="btn btn-editorial-outline btn-sm py-0 px-2 sec-photo-open-btn"
                      data-photo-url="${ui.escapeHtml(cacheBustUrl)}"
                      data-caption="${ui.escapeHtml(caption)}"
                    >
                      Full Size
                    </button>
                  </div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  },

  renderVerifySelectHtml(ev) {
    const ui = window.SSB.ui;
    const options = ['Awaiting Verification', 'Authorized Person', 'Unauthorized Person'];
    return `
      <select class="form-select form-select-sm sec-verify-select" data-event-id="${ui.escapeHtml(ev.eventId)}" aria-label="Verification status">
        ${options
          .map(
            (opt) =>
              `<option value="${ui.escapeHtml(opt)}"${ev.verificationStatus === opt ? ' selected' : ''}>${ui.escapeHtml(
                opt
              )}</option>`
          )
          .join('')}
      </select>
    `;
  },

  render() {
    const ui = window.SSB.ui;
    const totalEl = document.getElementById('sec-total-events-count');
    if (totalEl) totalEl.textContent = String(this.totalEvents);

    const latestContainer = document.getElementById('sec-latest-event-card');
    const historyContainer = document.getElementById('sec-events-history-list');

    if (window.SSB.cameraCapture?.getStatusSnapshot) {
      this.renderCameraStatus(window.SSB.cameraCapture.getStatusSnapshot());
    }

    if (!this.events || this.events.length === 0) {
      if (latestContainer) {
        latestContainer.innerHTML =
          '<div class="text-muted-slate small py-3">No outer box opening events recorded yet. When the outer box transitions from CLOSED to OPEN, 3 webcam photographs will be captured automatically.</div>';
      }
      if (historyContainer) {
        historyContainer.innerHTML = '<div class="text-muted-slate small py-3">No historical security events yet.</div>';
      }
      return;
    }

    const latest = this.events[0];
    if (latestContainer) {
      latestContainer.innerHTML = `
        <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
          <div>
            <div class="mono-value fw-semibold">${ui.escapeHtml(latest.eventId)}</div>
            <div class="small text-muted-slate">${ui.escapeHtml(ui.formatDateTime(latest.openedAt))} · ${ui.escapeHtml(latest.eventType)}</div>
          </div>
          <div class="d-flex flex-wrap gap-2">
            ${this.statusBadgeHtml(latest.cameraCaptureStatus, 'capture')}
            ${this.statusBadgeHtml(latest.photoUploadStatus, 'upload')}
          </div>
        </div>
        <div class="row g-3 align-items-center mb-2">
          <div class="col-12 col-md-6">
            <label class="form-label small text-muted-slate mb-1">Manual Verification Classification</label>
            ${this.renderVerifySelectHtml(latest)}
          </div>
          <div class="col-12 col-md-6 text-md-end">
            <div class="small text-muted-slate mb-1">Current Classification</div>
            ${this.statusBadgeHtml(latest.verificationStatus, 'verify')}
          </div>
        </div>
        ${this.renderPhotoGalleryHtml(latest)}
      `;
    }

    if (historyContainer) {
      historyContainer.innerHTML = this.events
        .map((ev) => {
          const isHighlighted = this.highlightedEventId && ev.eventId === this.highlightedEventId;
          const borderStyle = isHighlighted
            ? 'border: 2px solid var(--accent-terracotta);'
            : 'border: 1px solid var(--border-sand);';
          return `
            <div class="p-3 rounded-3" style="background-color: var(--surface-white); ${borderStyle}">
              <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                <div>
                  <span class="mono-value fw-semibold">${ui.escapeHtml(ev.eventId)}</span>
                  <span class="small text-muted-slate ms-2">${ui.escapeHtml(ui.formatDateTime(ev.openedAt))}</span>
                </div>
                <div class="d-flex flex-wrap gap-2">
                  ${this.statusBadgeHtml(ev.cameraCaptureStatus, 'capture')}
                  ${this.statusBadgeHtml(ev.photoUploadStatus, 'upload')}
                  ${this.statusBadgeHtml(ev.verificationStatus, 'verify')}
                </div>
              </div>
              <div class="row g-2 align-items-center mb-2">
                <div class="col-12 col-sm-6 col-md-4">
                  ${this.renderVerifySelectHtml(ev)}
                </div>
                <div class="col-12 col-sm-6 col-md-8 small text-muted-slate">
                  Photos: <strong class="mono-value">${ev.photoCount}/3</strong>
                  ${ev.firestoreSynced ? ' · <span class="text-state-green">Firestore Synced</span>' : ''}
                </div>
              </div>
              ${this.renderPhotoGalleryHtml(ev)}
            </div>
          `;
        })
        .join('');
    }
  },
};

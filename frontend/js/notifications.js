window.SSB = window.SSB || {};

window.SSB.notifications = {
  configState: null,
  swRegistration: null,
  foregroundListenerAttached: false,

  init() {
    document.getElementById('enable-push-btn')?.addEventListener('click', () => this.enableNotifications());
    document.getElementById('test-push-btn')?.addEventListener('click', () => this.sendTest());

    const prefIds = [
      'pref-push-enabled',
      'pref-critical-security',
      'pref-access-denied',
      'pref-access-granted',
      'pref-gate-activity',
      'pref-connection-alerts',
      'pref-non-critical',
    ];

    prefIds.forEach((id) => {
      document.getElementById(id)?.addEventListener('change', () => this.savePreferences());
    });

    window.addEventListener('ssb:firebase-ready', () => {
      if (this.configState) {
        this.renderStatus(this.configState);
      }
      if ('Notification' in window && Notification.permission === 'granted') {
        this.attachForegroundHandler().catch(() => {});
      }
    });
  },

  urlBase64ToUint8Array(base64String) {
    const clean = String(base64String || '').trim();
    const padding = '='.repeat((4 - (clean.length % 4)) % 4);
    const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  },

  uint8ArraysEqual(a, b) {
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  },

  showDiagnosticError(step, err, hintHtml = '') {
    const ui = window.SSB.ui;
    const box = document.getElementById('notif-diagnostic-detail');
    const errName = err?.name || 'Error';
    const errCode = err?.code || '';
    const errMsg = err?.message || String(err || 'Unknown registration error');

    if (box) {
      box.classList.remove('d-none');
      box.innerHTML = `
        <div class="fw-semibold mb-1">Push Registration Diagnostic (${ui.escapeHtml(step)})</div>
        <div class="mb-1"><strong>${ui.escapeHtml(errName)}${errCode ? ` (${ui.escapeHtml(errCode)})` : ''}:</strong> ${ui.escapeHtml(errMsg)}</div>
        ${hintHtml ? `<div class="mt-2 pt-2 border-top border-danger-subtle">${hintHtml}</div>` : ''}
      `;
    }

    // Report sanitized diagnostic to backend logs (never includes tokens or secrets)
    window.SSB.api
      .request('/api/notifications/client-diagnostic', {
        method: 'POST',
        body: JSON.stringify({
          step,
          errorName: errName,
          errorCode: errCode,
          errorMessage: errMsg,
          permission: 'Notification' in window ? Notification.permission : 'unsupported',
          isSecureContext: Boolean(window.isSecureContext),
        }),
      })
      .catch(() => {});
  },

  clearDiagnosticError() {
    const box = document.getElementById('notif-diagnostic-detail');
    if (box) {
      box.classList.add('d-none');
      box.innerHTML = '';
    }
  },

  async waitForSwActive(registration) {
    if (!registration) return null;
    if (registration.active) return registration;

    const sw = registration.installing || registration.waiting;
    if (!sw) return registration;

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Service worker activation timed out.')), 10000);
      sw.addEventListener('statechange', () => {
        if (sw.state === 'activated') {
          clearTimeout(timeout);
          resolve();
        } else if (sw.state === 'redundant') {
          clearTimeout(timeout);
          reject(new Error('Firebase messaging service worker became redundant.'));
        }
      });
    });

    return registration;
  },

  async ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      throw new Error('Service workers are not supported in this browser.');
    }

    // Clean up any legacy /firebase-messaging-sw.js registered at '/' so it does not conflict
    // with the PWA app-shell service worker or hold a stale PushSubscription.
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const r of regs) {
      const scriptUrl = r.active?.scriptURL || r.installing?.scriptURL || r.waiting?.scriptURL || '';
      const scopePath = new URL(r.scope).pathname;
      if (scriptUrl.endsWith('/firebase-messaging-sw.js') && scopePath === '/') {
        await r.unregister().catch(() => {});
      }
    }

    const reg = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
      scope: '/firebase-cloud-messaging-push-scope',
      updateViaCache: 'none',
    });
    await reg.update().catch(() => {});
    await this.waitForSwActive(reg);
    this.swRegistration = reg;
    return this.swRegistration;
  },

  async attachForegroundHandler() {
    if (this.foregroundListenerAttached || !window.SSB.firebase) {
      return;
    }
    this.foregroundListenerAttached = true;
    await this.ensureServiceWorker();

    await window.SSB.firebase.subscribeForegroundMessages((payload) => {
      const title = payload?.data?.title || payload?.notification?.title || 'SECURITY ALERT!';
      const body =
        payload?.data?.body ||
        payload?.notification?.body ||
        'Your Smart Security Box outer compartment has been opened.';
      const tag = payload?.data?.tag || 'ssb-foreground-alert';

      window.SSB.ui.toast(`${title} ${body}`, 'default');

      if ('Notification' in window && Notification.permission === 'granted' && this.swRegistration) {
        this.swRegistration
          .showNotification(title, {
            body,
            icon: payload?.data?.icon || '/pwa/icons/icon-192.png',
            badge: payload?.data?.badge || '/pwa/icons/badge-72.png',
            tag,
            renotify: true,
            requireInteraction: true,
            data: { url: payload?.data?.url || '/' },
          })
          .catch(() => {});
      }
    });
  },

  async refresh() {
    try {
      const [cfg, devicesData, historyData] = await Promise.all([
        window.SSB.api.request('/api/notifications/config'),
        window.SSB.api.request('/api/notifications/tokens'),
        window.SSB.api.request('/api/notifications/history?limit=25'),
      ]);
      this.configState = cfg;
      this.renderStatus(cfg);
      this.renderPreferences(cfg.preferences);
      this.renderDevices(devicesData.devices || []);
      this.renderHistory(historyData.history || []);

      if ('Notification' in window && Notification.permission === 'granted' && window.SSB.firebase) {
        this.attachForegroundHandler().catch(() => {});
      }
    } catch (err) {
      console.error('[Notifications] Refresh failed:', err);
    }
  },

  renderStatus(cfg) {
    const ui = window.SSB.ui;
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    document.getElementById('notif-permission-state').textContent = perm.toUpperCase();

    const sdkStatusEl = document.getElementById('notif-firebase-sdk-status');
    if (sdkStatusEl) {
      const fb = window.SSB.firebase;
      if (fb?.app) {
        sdkStatusEl.textContent = `Connected (${fb.firebaseConfig.projectId})`;
        sdkStatusEl.className = 'metric-value text-state-green';
      } else {
        sdkStatusEl.textContent = 'Initializing SDK...';
        sdkStatusEl.className = 'metric-value text-state-amber';
      }
    }

    const enableLabel = document.getElementById('enable-push-label');
    if (enableLabel) {
      enableLabel.textContent =
        perm === 'granted' && cfg.registeredTokenCount > 0
          ? 'Notifications Enabled (Refresh Device)'
          : 'Enable Notifications';
    }

    document.getElementById('notif-admin-status').textContent = cfg.fcmAdminReady
      ? 'Ready (Service Account Loaded)'
      : 'Not Configured';
    document.getElementById('notif-admin-status').className = `metric-value ${
      cfg.fcmAdminReady ? 'text-state-green' : 'text-state-amber'
    }`;

    const hasVapid = Boolean(cfg.vapidKeyConfigured || cfg.webConfig?.vapidKey);
    document.getElementById('notif-web-status').textContent =
      cfg.fcmWebReady && hasVapid ? 'Configured (VAPID Ready)' : 'VAPID Key Needed';
    document.getElementById('notif-web-status').className = `metric-value ${
      cfg.fcmWebReady && hasVapid ? 'text-state-green' : 'text-state-amber'
    }`;

    document.getElementById('notif-device-count').textContent = String(cfg.registeredTokenCount || 0);

    const lastAlertEl = document.getElementById('notif-last-security-alert');
    if (lastAlertEl) {
      lastAlertEl.textContent = ui.formatDateTime(cfg.lastSecurityAlertAt);
    }

    const badge = document.getElementById('notif-overall-badge');
    badge.className = 'status-pill';
    if (cfg.fcmAdminReady && cfg.fcmWebReady && hasVapid && cfg.registeredTokenCount > 0 && perm === 'granted') {
      badge.classList.add('pill-green');
      badge.innerHTML = '<span class="status-dot pulse"></span><span>Push Active</span>';
    } else if (!cfg.fcmAdminReady || !hasVapid) {
      badge.classList.add('pill-amber');
      badge.innerHTML = '<span class="status-dot"></span><span>Firebase Setup Needed</span>';
    } else {
      badge.classList.add('pill-grey');
      badge.innerHTML = '<span class="status-dot"></span><span>Not Registered</span>';
    }

    const warnBox = document.getElementById('notif-config-warning');
    if (!cfg.fcmAdminReady || !hasVapid) {
      warnBox.classList.remove('d-none');
      const missingParts = [];
      if (!hasVapid) missingParts.push('<code>FIREBASE_WEB_VAPID_KEY</code>');
      if (!cfg.fcmAdminReady) missingParts.push('<code>FIREBASE_SERVICE_ACCOUNT_PATH</code> (Admin SDK)');
      warnBox.innerHTML = `<strong>Firebase Setup Incomplete:</strong> Set ${missingParts.join(' and ')} in <code>.env</code> to enable end-to-end Android push notifications.`;
    } else if (perm === 'denied') {
      warnBox.classList.remove('d-none');
      warnBox.innerHTML =
        '<strong>Browser Permission Blocked:</strong> Notifications are blocked in this browser. Allow notifications in Chrome site settings to enable alerts.';
    } else {
      warnBox.classList.add('d-none');
    }
  },

  renderPreferences(prefs) {
    if (!prefs) return;
    document.getElementById('pref-push-enabled').checked = Boolean(prefs.pushEnabled);
    document.getElementById('pref-critical-security').checked = Boolean(prefs.criticalSecurityAlerts);
    document.getElementById('pref-access-denied').checked = Boolean(prefs.accessDeniedAlerts);
    document.getElementById('pref-access-granted').checked = Boolean(prefs.accessGrantedAlerts);
    document.getElementById('pref-gate-activity').checked = Boolean(prefs.gateActivityAlerts);
    document.getElementById('pref-connection-alerts').checked = Boolean(prefs.connectionAlerts);
    document.getElementById('pref-non-critical').checked = Boolean(prefs.nonCriticalEnabled);
  },

  renderDevices(devices) {
    const ui = window.SSB.ui;
    const container = document.getElementById('registered-devices-list');
    if (!devices || devices.length === 0) {
      container.innerHTML = '<div class="small text-muted-slate">No FCM device tokens registered yet.</div>';
      return;
    }

    container.innerHTML = devices
      .map(
        (d) => `
          <div class="d-flex align-items-center justify-content-between gap-2 p-2 rounded-3" style="background-color: var(--bg-alabaster); border: 1px solid var(--border-sand);">
            <div class="min-w-0">
              <div class="small fw-semibold">${ui.escapeHtml(d.deviceLabel)}</div>
              <div class="small text-muted-slate mono-value text-truncate">${ui.escapeHtml(d.tokenPreview)} · Updated ${ui.formatTime(d.updatedAt)}</div>
              ${d.userAgent ? `<div class="small text-muted-slate text-truncate" style="max-width: 340px;">${ui.escapeHtml(d.userAgent)}</div>` : ''}
            </div>
            <span class="status-pill pill-green flex-shrink-0">Registered</span>
          </div>
        `
      )
      .join('');
  },

  renderHistory(history) {
    const ui = window.SSB.ui;
    const container = document.getElementById('notification-history-list');
    if (!container) return;

    if (!history || history.length === 0) {
      container.innerHTML = '<div class="small text-muted-slate">No notifications dispatched yet.</div>';
      return;
    }

    container.innerHTML = history
      .slice(0, 12)
      .map((item) => {
        const pillCls =
          item.status === 'SENT' ? 'pill-green' : item.status === 'FAILED' ? 'pill-red' : 'pill-amber';
        return `
          <div class="d-flex align-items-start justify-content-between gap-2 p-2 rounded-3" style="background-color: var(--bg-alabaster); border: 1px solid var(--border-sand);">
            <div>
              <div class="small fw-semibold">${ui.escapeHtml(item.title)} — ${ui.escapeHtml(item.body)}</div>
              <div class="small text-muted-slate">${ui.escapeHtml(item.sourceDevice)} · Sent: ${item.sentCount}${item.reason ? ` · ${ui.escapeHtml(item.reason)}` : ''}</div>
            </div>
            <div class="text-end flex-shrink-0">
              <span class="status-pill ${pillCls}">${ui.escapeHtml(item.status)}</span>
              <div class="small text-muted-slate mono-value mt-1">${ui.formatTime(item.createdAt)}</div>
            </div>
          </div>
        `;
      })
      .join('');
  },

  async savePreferences() {
    const payload = {
      pushEnabled: document.getElementById('pref-push-enabled').checked,
      criticalSecurityAlerts: document.getElementById('pref-critical-security').checked,
      accessDeniedAlerts: document.getElementById('pref-access-denied').checked,
      accessGrantedAlerts: document.getElementById('pref-access-granted').checked,
      gateActivityAlerts: document.getElementById('pref-gate-activity').checked,
      connectionAlerts: document.getElementById('pref-connection-alerts').checked,
      nonCriticalEnabled: document.getElementById('pref-non-critical').checked,
    };

    try {
      const res = await window.SSB.api.request('/api/notifications/preferences', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      this.renderPreferences(res.preferences);
      window.SSB.ui.toast('Notification preferences saved.', 'success');
    } catch (err) {
      window.SSB.ui.toast(err.message, 'error');
    }
  },

  async enableNotifications() {
    const ui = window.SSB.ui;
    this.clearDiagnosticError();

    if (!window.isSecureContext) {
      const err = new Error('Push notifications require HTTPS (or localhost).');
      this.showDiagnosticError('SECURE_CONTEXT_CHECK', err);
      ui.toast(err.message, 'error');
      return;
    }

    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      const err = new Error('Push API or Service Worker is not supported in this browser.');
      this.showDiagnosticError('BROWSER_SUPPORT_CHECK', err);
      ui.toast(err.message, 'error');
      return;
    }

    const btn = document.getElementById('enable-push-btn');
    if (btn) btn.disabled = true;

    try {
      // 1. Fetch & validate VAPID public key from backend
      const cfg = await window.SSB.api.request('/api/notifications/config');
      const vapidKey = cfg.webConfig?.vapidKey || '';
      if (!vapidKey) {
        const err = new Error('Missing FIREBASE_WEB_VAPID_KEY in backend .env.');
        this.showDiagnosticError('VAPID_CONFIG_CHECK', err);
        ui.toast(err.message, 'error');
        return;
      }

      let vapidBytes;
      try {
        vapidBytes = this.urlBase64ToUint8Array(vapidKey);
        if (vapidBytes.length !== 65 || vapidBytes[0] !== 0x04) {
          throw new Error(`Invalid VAPID public key byte length (${vapidBytes.length}; expected 65).`);
        }
      } catch (vapidErr) {
        this.showDiagnosticError('VAPID_FORMAT_CHECK', vapidErr);
        ui.toast(vapidErr.message, 'error');
        return;
      }

      // 2. Request browser notification permission
      const permission = await Notification.requestPermission();
      if (permission === 'denied') {
        const err = new Error('Notification permission denied in browser settings.');
        this.showDiagnosticError('PERMISSION_REQUEST', err);
        ui.toast(err.message, 'error');
        await this.refresh();
        return;
      }
      if (permission !== 'granted') {
        ui.toast('Notification permission prompt was dismissed.', 'error');
        await this.refresh();
        return;
      }

      if (!window.SSB.firebase) {
        const err = new Error('Firebase Web SDK module did not finish loading.');
        this.showDiagnosticError('FIREBASE_SDK_CHECK', err);
        ui.toast(err.message, 'error');
        return;
      }

      // 3. Register /firebase-messaging-sw.js cleanly
      let swRegistration;
      try {
        swRegistration = await this.ensureServiceWorker();
      } catch (swErr) {
        this.showDiagnosticError('SERVICE_WORKER_REGISTER', swErr);
        ui.toast(`Service worker registration failed: ${swErr.message}`, 'error');
        return;
      }

      // 4. Verify PushManager subscription & clean up any mismatched applicationServerKey
      try {
        const existingSub = await swRegistration.pushManager.getSubscription();
        if (existingSub) {
          const existingKey = existingSub.options?.applicationServerKey
            ? new Uint8Array(existingSub.options.applicationServerKey)
            : null;
          if (!this.uint8ArraysEqual(existingKey, vapidBytes)) {
            await existingSub.unsubscribe();
          }
        }

        const currentSub = await swRegistration.pushManager.getSubscription();
        if (!currentSub) {
          await swRegistration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: vapidBytes,
          });
        }
      } catch (pushErr) {
        const hint = `
          <strong>Why "Push service error" happens on Android Chrome:</strong>
          <ul class="mb-0 ps-3 mt-1">
            <li><strong>College / Restricted Wi-Fi:</strong> Many campus or office Wi-Fi networks block Google FCM port <code>5228</code>. Switch your phone to <strong>4G/5G Mobile Data</strong> and try again.</li>
            <li><strong>Incognito / Non-Chrome Browser:</strong> Do not use Incognito mode. If using Brave on Android, enable <em>Settings → Privacy → Use Google services for push messaging</em>.</li>
            <li><strong>Google Play Services / Site Data:</strong> Ensure standard Android Chrome is updated, Google Play Services has unrestricted data, and reload this HTTPS URL cleanly.</li>
          </ul>
        `;
        this.showDiagnosticError('PUSH_MANAGER_SUBSCRIBE', pushErr, hint);
        ui.toast(`Push subscribe failed: ${pushErr.message}`, 'error');
        await this.refresh();
        return;
      }

      await this.attachForegroundHandler();

      // 5. Retrieve real FCM registration token via Firebase getToken()
      let token;
      try {
        token = await window.SSB.firebase.requestFcmToken(vapidKey, swRegistration);
      } catch (fcmErr) {
        const hint =
          'Ensure <strong>Firebase Installations API</strong> and <strong>Firebase Cloud Messaging API</strong> are enabled for project <code>smart-security-box-f1a22</code> and your API key is not restricted against this HTTPS domain.';
        this.showDiagnosticError('FIREBASE_GET_TOKEN', fcmErr, hint);
        ui.toast(`Firebase getToken() failed: ${fcmErr.message}`, 'error');
        await this.refresh();
        return;
      }

      if (!token) {
        const err = new Error('Firebase getToken() returned an empty token.');
        this.showDiagnosticError('FIREBASE_GET_TOKEN', err);
        ui.toast(err.message, 'error');
        return;
      }

      // 6. Store token on backend SQLite fcm_tokens table and require confirmation
      const isAndroid = /Android/i.test(navigator.userAgent);
      const deviceLabel = isAndroid ? 'Android Mobile Chrome' : 'Desktop Browser';

      const saveRes = await window.SSB.api.request('/api/notifications/token', {
        method: 'POST',
        body: JSON.stringify({ token, deviceLabel }),
      });

      if (!saveRes?.ok || !(saveRes.status?.registeredTokenCount > 0)) {
        throw new Error('Backend did not confirm FCM token storage.');
      }

      this.clearDiagnosticError();
      ui.toast('Notifications enabled and device token saved in database!', 'success');
      await this.refresh();
    } catch (err) {
      console.error('[FCM] Enable Notifications error:', err);
      this.showDiagnosticError('TOKEN_REGISTRATION', err);
      ui.toast(err.message || 'Failed to enable Firebase push notifications.', 'error');
      await this.refresh();
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async sendTest() {
    try {
      const res = await window.SSB.api.request('/api/notifications/test', {
        method: 'POST',
      });
      window.SSB.ui.toast(`Test notification sent (${res.result?.sent || 0} delivered).`, 'success');
      await this.refresh();
    } catch (err) {
      window.SSB.ui.toast(err.message, 'error');
      await this.refresh();
    }
  },
};

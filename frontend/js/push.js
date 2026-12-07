window.CaseGuard = window.CaseGuard || {};

(function (ns) {
  let swRegistration = null;

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function isPushSupported() {
    return (
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      return null;
    }
    if (swRegistration) {
      return swRegistration;
    }
    swRegistration = await navigator.serviceWorker.register('/service-worker.js', {
      scope: '/',
    });
    await navigator.serviceWorker.ready;
    return swRegistration;
  }

  async function refreshPushUI() {
    const supportEl = document.getElementById('setting-browser-support');
    const permEl = document.getElementById('setting-permission');
    const subEl = document.getElementById('setting-subscription');
    const countEl = document.getElementById('setting-server-count');
    const quickPill = document.getElementById('push-quick-pill');
    const helpNote = document.getElementById('push-help-note');
    const enableBtn = document.getElementById('enable-push-btn');
    const disableBtn = document.getElementById('disable-push-btn');
    const testBtn = document.getElementById('test-push-btn');

    if (!isPushSupported()) {
      supportEl.textContent = 'Unsupported in this browser';
      permEl.textContent = 'Unavailable';
      subEl.textContent = 'Inactive';
      countEl.textContent = '0';
      quickPill.textContent = 'Push: Unsupported';
      quickPill.className = 'status-chip chip-warn';
      helpNote.textContent =
        'Your browser does not support Web Push. On iOS/iPadOS 16.4+, first add CaseGuard to your Home Screen via Share -> Add to Home Screen, then open the installed app.';
      enableBtn.disabled = true;
      disableBtn.disabled = true;
      testBtn.disabled = true;
      return;
    }

    supportEl.textContent = 'Supported';
    const permission = Notification.permission;
    permEl.textContent = permission.toUpperCase();

    let localSub = null;
    try {
      const reg = await registerServiceWorker();
      if (reg) {
        localSub = await reg.pushManager.getSubscription();
      }
    } catch (err) {
      console.error('[Push] SW registration error:', err);
    }

    let serverStatus = { vapidConfigured: false, subscriptionCount: 0 };
    try {
      serverStatus = await ns.api.request('/api/push/status');
    } catch (_) {
      // User may not be logged in yet
    }

    subEl.textContent = localSub ? 'Subscribed' : 'Not Subscribed';
    countEl.textContent = String(serverStatus.subscriptionCount || 0);

    if (!serverStatus.vapidConfigured) {
      quickPill.textContent = 'Push: Server VAPID Missing';
      quickPill.className = 'status-chip chip-warn';
      helpNote.textContent =
        'Server VAPID keys are not configured yet. Run "npm run generate-vapid", paste them into .env, and restart the backend.';
      enableBtn.disabled = true;
      disableBtn.disabled = !localSub;
      testBtn.disabled = true;
      return;
    }

    if (permission === 'denied') {
      quickPill.textContent = 'Push: Blocked';
      quickPill.className = 'status-chip chip-warn';
      helpNote.textContent =
        'Notifications are blocked in your browser site settings. Reset notification permission for this site and reload.';
      enableBtn.disabled = true;
      disableBtn.disabled = !localSub;
      testBtn.disabled = serverStatus.subscriptionCount === 0;
      return;
    }

    if (localSub) {
      quickPill.textContent = 'Push: Enabled';
      quickPill.className = 'status-chip chip-ok';
      helpNote.textContent =
        'This browser is subscribed and will receive instant alerts when your ESP32 detects case tampering.';
      enableBtn.disabled = false;
      disableBtn.disabled = false;
      testBtn.disabled = false;
    } else {
      quickPill.textContent = 'Push: Off';
      quickPill.className = 'status-chip chip-muted';
      helpNote.textContent =
        'Click "Enable Push Notifications" to grant permission and subscribe this device.';
      enableBtn.disabled = false;
      disableBtn.disabled = true;
      testBtn.disabled = serverStatus.subscriptionCount === 0;
    }
  }

  async function enablePush() {
    if (!isPushSupported()) {
      ns.api.showToast('Web Push is not supported in this browser.', true);
      return;
    }

    // Must be called directly inside user click handler for browser permission prompt
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      ns.api.showToast('Notification permission was not granted.', true);
      await refreshPushUI();
      return;
    }

    const reg = await registerServiceWorker();
    const { publicKey } = await ns.api.request('/api/push/vapid-public-key');

    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    await ns.api.request('/api/push/subscribe', {
      method: 'POST',
      body: { subscription: subscription.toJSON() },
    });

    ns.api.showToast('Push notifications enabled for this browser.');
    await refreshPushUI();
  }

  async function disablePush() {
    const reg = await registerServiceWorker();
    const subscription = reg ? await reg.pushManager.getSubscription() : null;
    const endpoint = subscription ? subscription.endpoint : '';

    if (subscription) {
      await subscription.unsubscribe();
    }

    await ns.api.request('/api/push/subscribe', {
      method: 'DELETE',
      body: endpoint ? { endpoint } : {},
    });

    ns.api.showToast('Push notifications disabled for this browser.');
    await refreshPushUI();
  }

  async function sendTestPush() {
    const res = await ns.api.request('/api/push/test', { method: 'POST' });
    ns.api.showToast(`Test notification sent (${res.result?.sent || 0} device(s) notified).`);
    await refreshPushUI();
  }

  function initPushControls() {
    document.getElementById('enable-push-btn').addEventListener('click', () => {
      enablePush().catch((err) => ns.api.showToast(err.message, true));
    });
    document.getElementById('disable-push-btn').addEventListener('click', () => {
      disablePush().catch((err) => ns.api.showToast(err.message, true));
    });
    document.getElementById('test-push-btn').addEventListener('click', () => {
      sendTestPush().catch((err) => ns.api.showToast(err.message, true));
    });
  }

  ns.push = {
    registerServiceWorker,
    refreshPushUI,
    initPushControls,
  };
})(window.CaseGuard);

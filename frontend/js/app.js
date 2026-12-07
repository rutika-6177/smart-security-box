/* global io */
window.SSB = window.SSB || {};

(function bootstrapApp() {
  const PAGE_META = {
    overview: {
      title: 'Overview Dashboard',
      subtitle: 'Live dual-Arduino telemetry & tamper intelligence',
    },
    'outer-box': {
      title: 'Outer Box Monitoring',
      subtitle: 'Arduino UNO #1 · Tamper limit switch (D2) & 74HC74 latch (D4/D8)',
    },
    'inner-box': {
      title: 'Inner Box Access Control',
      subtitle: 'Arduino UNO #2 · 4×4 Keypad, SG90 Servo (D10) & Buzzer (D13)',
    },
    'security-monitoring': {
      title: 'SECURITY MONITORING',
      subtitle: 'Automatic laptop webcam capture, Supabase Storage gallery & manual verification',
    },
    logs: {
      title: 'Activity Logs',
      subtitle: 'Deduplicated SQLite audit trail of security, access, and connection events',
    },
    notifications: {
      title: 'Push Notifications',
      subtitle: 'Firebase Cloud Messaging (FCM) alerts for Android mobile & web',
    },
    settings: {
      title: 'System & Hardware Settings',
      subtitle: 'Configure dual USB COM ports, baud rates, and gateway diagnostics',
    },
  };

  let currentState = null;
  let systemInfo = null;
  let backendOnline = false;
  let deferredInstallPrompt = null;
  let socketInstance = null;
  let socketRetryTimer = null;

  function switchView(viewKey) {
    if (!PAGE_META[viewKey]) return;

    document.querySelectorAll('.view-section').forEach((sec) => sec.classList.remove('active'));
    document.getElementById(`view-${viewKey}`)?.classList.add('active');

    document.querySelectorAll('#sidebar-nav .nav-item-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewKey);
    });

    document.getElementById('topbar-page-title').textContent = PAGE_META[viewKey].title;
    document.getElementById('topbar-page-subtitle').textContent = PAGE_META[viewKey].subtitle;

    // Close mobile sidebar drawer
    document.getElementById('app-sidebar')?.classList.remove('open');
    document.getElementById('sidebar-backdrop')?.classList.remove('show');

    if (viewKey === 'logs') {
      window.SSB.logs.fetchAndRender();
    } else if (viewKey === 'security-monitoring') {
      window.SSB.securityMonitoring.refresh();
    } else if (viewKey === 'notifications') {
      window.SSB.notifications.refresh();
    } else if (viewKey === 'settings') {
      window.SSB.settings.refresh();
    }
  }

  function updateGlobalIndicators() {
    const topPill = document.getElementById('live-connection-indicator');
    const sidePill = document.getElementById('sidebar-system-status');
    const outerConn = currentState?.outer?.connectionStatus;
    const innerConn = currentState?.inner?.connectionStatus;
    const outerUsb = Boolean(currentState?.outer?.usbConnected) || outerConn === 'CONNECTED' || outerConn === 'STALE';
    const innerUsb = Boolean(currentState?.inner?.usbConnected) || innerConn === 'CONNECTED' || innerConn === 'STALE';
    const outerLive = outerConn === 'CONNECTED' && !currentState?.outer?.isStale;
    const innerLive = innerConn === 'CONNECTED' && !currentState?.inner?.isStale;

    let cls = 'pill-grey';
    let text = 'Gateway Offline';
    let pulse = false;

    if (!backendOnline) {
      cls = 'pill-red';
      text = 'Backend Offline';
    } else if (outerLive && innerLive) {
      cls = 'pill-green';
      text = 'Both Arduinos Live';
      pulse = true;
    } else if (outerUsb && innerUsb) {
      cls = 'pill-amber';
      text = 'Both USB Open · Heartbeat Stale';
    } else if (outerLive || innerLive || outerUsb || innerUsb) {
      cls = 'pill-amber';
      text = '1 Arduino Connected';
      pulse = outerLive || innerLive;
    } else {
      cls = 'pill-grey';
      text = 'Gateway Online · No Boards';
    }

    [topPill, sidePill].forEach((el) => {
      if (!el) return;
      el.className = `status-pill ${cls}`;
      el.innerHTML = `<span class="status-dot${pulse ? ' pulse' : ''}"></span><span>${text}</span>`;
    });
  }

  function renderAll() {
    window.SSB.dashboard.render(currentState, backendOnline);
    window.SSB.outerBox.render(currentState);
    window.SSB.innerBox.render(currentState);
    window.SSB.settings.renderState(currentState, systemInfo, backendOnline);
    updateGlobalIndicators();
  }

  async function loadInitialData() {
    try {
      const data = await window.SSB.api.request('/api/box/state');
      currentState = data.state;
      systemInfo = data.system;
      backendOnline = true;
      renderAll();
      await window.SSB.logs.fetchAllSummaryLogs();
      await window.SSB.notifications.refresh();
      await window.SSB.settings.refresh();
    } catch (err) {
      backendOnline = false;
      renderAll();
    }
  }

  function isLocalHostname(hostname) {
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname === '::1'
    );
  }

  async function resolveSocketOrigin() {
    const pageOrigin = window.location.origin;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;

    try {
      const res = await fetch('/api/health', {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        return { ok: false, socketOrigin: null, reason: `HTTP ${res.status}` };
      }

      const health = await res.json().catch(() => null);
      if (!health || health.status !== 'ok') {
        return { ok: false, socketOrigin: null, reason: 'Invalid /api/health payload' };
      }

      const rawServerUrl =
        typeof health.serverUrl === 'string' ? health.serverUrl.trim().replace(/\/+$/, '') : '';
      if (!rawServerUrl) {
        return { ok: true, socketOrigin: pageOrigin };
      }

      let parsedServerUrl;
      try {
        parsedServerUrl = new URL(rawServerUrl);
      } catch {
        return { ok: true, socketOrigin: pageOrigin };
      }

      if (parsedServerUrl.protocol !== 'http:' && parsedServerUrl.protocol !== 'https:') {
        return { ok: true, socketOrigin: pageOrigin };
      }

      // Preserve same-origin local/tunnel behavior when SERVER_URL is still localhost
      if (isLocalHostname(parsedServerUrl.hostname) && !isLocalHostname(window.location.hostname)) {
        return { ok: true, socketOrigin: pageOrigin };
      }

      return { ok: true, socketOrigin: parsedServerUrl.origin };
    } catch (err) {
      return { ok: false, socketOrigin: null, reason: err?.message || 'Backend unreachable' };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  function scheduleSocketRetry() {
    if (socketRetryTimer || socketInstance) return;
    socketRetryTimer = setTimeout(() => {
      socketRetryTimer = null;
      initSocket();
    }, 5000);
  }

  async function initSocket() {
    if (typeof io !== 'function' || socketInstance) return;

    const resolved = await resolveSocketOrigin();
    if (!resolved.ok || !resolved.socketOrigin) {
      backendOnline = false;
      renderAll();
      console.warn('[Socket.IO] Waiting for backend /api/health before connecting:', resolved.reason);
      scheduleSocketRetry();
      return;
    }

    const isCrossOrigin = resolved.socketOrigin !== window.location.origin;
    const socket = isCrossOrigin
      ? io(resolved.socketOrigin, {
          withCredentials: true,
          transports: ['websocket', 'polling'],
        })
      : io();
    socketInstance = socket;

    socket.on('connect', () => {
      backendOnline = true;
      loadInitialData();
    });

    socket.on('connect_error', (err) => {
      backendOnline = false;
      renderAll();
      console.warn('[Socket.IO] Connection error:', err?.message || err);
    });

    socket.on('disconnect', () => {
      backendOnline = false;
      renderAll();
    });

    socket.on('state:update', (state) => {
      backendOnline = true;
      currentState = state;
      renderAll();
    });

    socket.on('state:heartbeat', (hb) => {
      if (!currentState || !hb?.boxKey) return;
      if (currentState[hb.boxKey]) {
        currentState[hb.boxKey].lastUpdatedAt = hb.lastUpdatedAt;
        if (hb.lastHeartbeatAt !== undefined) {
          currentState[hb.boxKey].lastHeartbeatAt = hb.lastHeartbeatAt;
        }
        if (hb.lastSeenAt !== undefined) {
          currentState[hb.boxKey].lastSeenAt = hb.lastSeenAt;
        }
        if (hb.usbConnected !== undefined) {
          currentState[hb.boxKey].usbConnected = hb.usbConnected;
        }
        if (hb.usbStatus !== undefined) {
          currentState[hb.boxKey].usbStatus = hb.usbStatus;
        }
        if (hb.heartbeatStatus !== undefined) {
          currentState[hb.boxKey].heartbeatStatus = hb.heartbeatStatus;
        }
        currentState[hb.boxKey].connectionStatus = hb.connectionStatus;
        currentState[hb.boxKey].isStale = hb.isStale;
        currentState.lastHardwareCommunicationAt = hb.lastUpdatedAt;
        renderAll();
      }
    });

    socket.on('log:new', (entry) => {
      window.SSB.logs.onNewLog(entry);
    });

    socket.on('notification:new', () => {
      window.SSB.notifications.refresh();
    });

    socket.on('security:outer-opened', (payload) => {
      window.SSB.cameraCapture.handleOuterBoxOpened(payload);
    });

    socket.on('security:event-created', (ev) => {
      window.SSB.securityMonitoring.onEventCreated(ev);
    });

    socket.on('security:event-updated', (ev) => {
      window.SSB.securityMonitoring.onEventUpdated(ev);
    });

    socket.on('logs:cleared', () => {
      window.SSB.logs.fetchAllSummaryLogs();
    });
  }

  function initNavigation() {
    document.querySelectorAll('#sidebar-nav .nav-item-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.querySelectorAll('[data-goto-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.gotoView));
    });

    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
      sidebar?.classList.add('open');
      backdrop?.classList.add('show');
    });
    backdrop?.addEventListener('click', () => {
      sidebar?.classList.remove('open');
      backdrop?.classList.remove('show');
    });
  }

  function initPwa() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/service-worker.js', { scope: '/' }).catch((err) => {
        console.warn('[PWA] Service worker registration skipped:', err);
      });
    }

    const installBtn = document.getElementById('install-pwa-btn');
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn?.classList.remove('d-none');
    });

    installBtn?.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installBtn.classList.add('d-none');
    });
  }

  function handleInitialRoute() {
    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('view');
    const eventIdParam = params.get('eventId');
    if (eventIdParam) {
      window.SSB.securityMonitoring.setHighlightedEvent(eventIdParam);
    }
    if (viewParam && PAGE_META[viewParam]) {
      switchView(viewParam);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'SSB_NAVIGATE') {
          if (event.data.eventId) {
            window.SSB.securityMonitoring.setHighlightedEvent(event.data.eventId);
          }
          switchView('security-monitoring');
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.SSB.ui.refreshIcons();
    initNavigation();
    window.SSB.securityMonitoring.init();
    window.SSB.cameraCapture.init();
    window.SSB.logs.init();
    window.SSB.notifications.init();
    window.SSB.settings.init();
    initPwa();
    initSocket();
    loadInitialData();
    window.SSB.securityMonitoring.refresh();
    handleInitialRoute();
  });
})();

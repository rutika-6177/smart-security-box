window.SSB = window.SSB || {};

window.SSB.dashboard = {
  render(state, backendOnline = true) {
    const ui = window.SSB.ui;
    const outer = state?.outer || {};
    const inner = state?.inner || {};

    // Hardware status banner
    const banner = document.getElementById('hardware-status-banner');
    const bannerText = document.getElementById('hardware-banner-text');
    const outerUsbOpen = Boolean(outer.usbConnected) || outer.connectionStatus === 'CONNECTED' || outer.connectionStatus === 'STALE';
    const innerUsbOpen = Boolean(inner.usbConnected) || inner.connectionStatus === 'CONNECTED' || inner.connectionStatus === 'STALE';
    const outerStale = outer.connectionStatus === 'STALE' || outer.heartbeatStatus === 'STALE';
    const innerStale = inner.connectionStatus === 'STALE' || inner.heartbeatStatus === 'STALE';

    const startupSuffix = outer.startupWarning
      ? `<div class="mt-1"><strong>Startup State Warning:</strong> ${ui.escapeHtml(outer.startupWarning)}</div>`
      : '';
    const outerOpenBanner =
      outer.boxStatus === 'OPEN' && !outer.startupWarning
        ? '<div class="mt-1"><strong>SECURITY ALERT!</strong> Outer Box compartment is currently <strong>OPEN</strong>.</div>'
        : '';

    if (!backendOnline) {
      banner.classList.remove('d-none');
      banner.classList.add('critical');
      bannerText.innerHTML =
        '<strong>Backend Offline:</strong> Live hardware monitoring is unavailable. Start the Node.js gateway on your Windows 11 laptop and ensure both Arduino UNOs are connected via USB.';
    } else if (outer.boxStatus === 'OPEN' && !outer.startupWarning) {
      banner.classList.remove('d-none');
      banner.classList.add('critical');
      bannerText.innerHTML =
        '<strong>SECURITY ALERT!</strong> Your Smart Security Box outer compartment is currently <strong>OPEN</strong>.';
    } else if (!outerUsbOpen && !innerUsbOpen) {
      banner.classList.remove('d-none', 'critical');
      bannerText.innerHTML =
        '<strong>Live Hardware Monitoring Unavailable:</strong> Neither Arduino UNO is currently connected via USB. Connect both boards and assign their COM ports in <strong>Settings</strong>.';
    } else if (!outerUsbOpen || !innerUsbOpen) {
      const missing = !outerUsbOpen ? 'Outer Box Arduino' : 'Inner Box Arduino';
      banner.classList.remove('d-none', 'critical');
      bannerText.innerHTML = `<strong>Partial Hardware Connection:</strong> ${ui.escapeHtml(missing)} USB COM port is disconnected. The other box continues monitoring independently.${startupSuffix}${outerOpenBanner}`;
    } else if (outerStale || innerStale) {
      const staleBox = outerStale && innerStale ? 'Both Arduinos' : outerStale ? 'Outer Box Arduino' : 'Inner Box Arduino';
      banner.classList.remove('d-none', 'critical');
      bannerText.innerHTML = `<strong>No Recent Heartbeat / Stale:</strong> ${ui.escapeHtml(staleBox)} USB COM port is open, but no recent heartbeat arrived within the timeout window.${startupSuffix}`;
    } else if (outer.startupWarning) {
      banner.classList.remove('d-none', 'critical');
      bannerText.innerHTML = `<strong>Startup State Warning:</strong> ${ui.escapeHtml(outer.startupWarning)}`;
    } else {
      banner.classList.add('d-none');
    }

    // Card 1: OUTER BOX
    const outerStatusEl = document.getElementById('ov-outer-status');
    const outerIconEl = document.getElementById('ov-outer-icon');
    const outerDisconnected = outer.connectionStatus === 'DISCONNECTED' || outer.connectionStatus === 'NOT_CONFIGURED';
    const outerVal = outer.boxStatus || 'UNAVAILABLE';

    outerStatusEl.textContent = outerVal;
    outerStatusEl.className = 'status-hero-value';
    outerIconEl.className = 'icon-box';
    if (!outer.boxStatus || outerDisconnected) {
      outerStatusEl.classList.add(outer.boxStatus === 'OPEN' ? 'text-state-red' : 'text-state-grey');
      outerIconEl.classList.add(outer.boxStatus === 'OPEN' ? 'red' : 'grey');
    } else if (outer.boxStatus === 'OPEN') {
      outerStatusEl.classList.add('text-state-red');
      outerIconEl.classList.add('red');
    } else {
      outerStatusEl.classList.add('text-state-green');
      outerIconEl.classList.add('green');
    }
    ui.setConnectionPill(document.getElementById('ov-outer-conn-pill'), outer.connectionStatus, outer.isStale);
    document.getElementById('ov-outer-switch').textContent = outer.switchState || '—';
    document.getElementById('ov-outer-updated').textContent = ui.formatTime(outer.lastUpdatedAt);

    // Card 2: SECURITY STATUS
    const secStatusEl = document.getElementById('ov-sec-status');
    const secIconEl = document.getElementById('ov-sec-icon');
    const secQPill = document.getElementById('ov-sec-q-pill');
    const secVal = outer.securityStatus || 'UNAVAILABLE';

    secStatusEl.textContent = secVal;
    secStatusEl.className = 'status-hero-value';
    secIconEl.className = 'icon-box';
    secQPill.className = 'status-pill';

    if (!outer.securityStatus) {
      secStatusEl.classList.add('text-state-grey');
      secIconEl.classList.add('grey');
      secQPill.classList.add('pill-grey');
      secQPill.innerHTML = '<span class="status-dot"></span><span>Q: —</span>';
    } else if (outer.securityStatus === 'DETECTED') {
      secStatusEl.classList.add('text-state-red');
      secIconEl.classList.add('red');
      secQPill.classList.add('pill-red');
      secQPill.innerHTML = `<span class="status-dot pulse"></span><span>Q: ${ui.escapeHtml(outer.qOutput || 'HIGH')}</span>`;
    } else {
      secStatusEl.classList.add('text-state-green');
      secIconEl.classList.add('green');
      secQPill.classList.add('pill-green');
      secQPill.innerHTML = `<span class="status-dot"></span><span>Q: ${ui.escapeHtml(outer.qOutput || 'LOW')}</span>`;
    }
    document.getElementById('ov-sec-q').textContent = outer.qOutput || '—';
    document.getElementById('ov-sec-last').textContent = outer.lastSecurityEvent || '—';

    // Card 3: INNER GATE
    const gateStatusEl = document.getElementById('ov-gate-status');
    const gateIconEl = document.getElementById('ov-gate-icon');
    const gateVal = inner.gateStatus || 'UNAVAILABLE';

    gateStatusEl.textContent = gateVal;
    gateStatusEl.className = 'status-hero-value';
    gateIconEl.className = 'icon-box';

    if (!inner.gateStatus) {
      gateStatusEl.classList.add('text-state-grey');
      gateIconEl.classList.add('grey');
    } else if (inner.gateStatus === 'OPEN') {
      gateStatusEl.classList.add('text-state-amber');
      gateIconEl.classList.add('accent');
    } else {
      gateStatusEl.classList.add('text-state-green');
      gateIconEl.classList.add('green');
    }
    ui.setConnectionPill(document.getElementById('ov-inner-conn-pill'), inner.connectionStatus, inner.isStale);
    document.getElementById('ov-gate-servo').textContent =
      inner.servoAngle !== null && inner.servoAngle !== undefined ? `${inner.servoAngle}°` : '—';
    document.getElementById('ov-gate-last').textContent = inner.lastGateActivity || '—';

    // Card 4: ACCESS STATUS
    const accessStatusEl = document.getElementById('ov-access-status');
    const accessIconEl = document.getElementById('ov-access-icon');
    const accessPill = document.getElementById('ov-access-pill');
    const accessRes = inner.lastAccessResult || 'NONE';

    accessStatusEl.textContent = accessRes;
    accessStatusEl.className = 'status-hero-value';
    accessIconEl.className = 'icon-box';
    accessPill.className = 'status-pill';

    if (accessRes === 'GRANTED') {
      accessStatusEl.classList.add('text-state-green');
      accessIconEl.classList.add('green');
      accessPill.classList.add('pill-green');
      accessPill.innerHTML = `<span class="status-dot"></span><span>Last: ${ui.formatTime(inner.lastAccessAt)}</span>`;
    } else if (accessRes === 'DENIED') {
      accessStatusEl.classList.add('text-state-red');
      accessIconEl.classList.add('red');
      accessPill.classList.add('pill-red');
      accessPill.innerHTML = `<span class="status-dot pulse"></span><span>Last: ${ui.formatTime(inner.lastAccessAt)}</span>`;
    } else {
      accessStatusEl.classList.add('text-state-grey');
      accessIconEl.classList.add('grey');
      accessPill.classList.add('pill-grey');
      accessPill.innerHTML = '<span class="status-dot"></span><span>No attempts yet</span>';
    }

    document.getElementById('ov-access-granted').textContent = String(inner.grantedCount ?? 0);
    document.getElementById('ov-access-denied').textContent = String(inner.deniedCount ?? 0);

    // Gateway summary strip
    ui.setConnectionPill(document.getElementById('gw-outer-badge'), outer.connectionStatus, outer.isStale);
    document.getElementById('gw-outer-port').textContent = outer.portPath || 'Unassigned';
    document.getElementById('gw-outer-baud').textContent = String(outer.baudRate || 9600);

    ui.setConnectionPill(document.getElementById('gw-inner-badge'), inner.connectionStatus, inner.isStale);
    document.getElementById('gw-inner-port').textContent = inner.portPath || 'Unassigned';
    document.getElementById('gw-inner-baud').textContent = String(inner.baudRate || 9600);
  },

  renderRecentLogs(logs) {
    const container = document.getElementById('ov-recent-events');
    window.SSB.ui.renderCompactEvents(container, (logs || []).slice(0, 5), 'No events recorded yet.');
  },
};

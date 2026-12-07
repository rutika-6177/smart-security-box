window.SSB = window.SSB || {};

window.SSB.innerBox = {
  render(state) {
    const ui = window.SSB.ui;
    const inner = state?.inner || {};

    ui.setConnectionPill(document.getElementById('ib-conn-pill'), inner.connectionStatus, inner.isStale);

    // A. Physical USB Connection status
    const usbEl = document.getElementById('ib-usb-status');
    if (usbEl) {
      const usbStatus = inner.usbStatus || (inner.usbConnected ? 'CONNECTED' : 'DISCONNECTED');
      usbEl.className = 'status-pill';
      if (usbStatus === 'CONNECTED') {
        usbEl.classList.add('pill-green');
        usbEl.innerHTML = '<span class="status-dot pulse"></span><span>CONNECTED</span>';
      } else if (usbStatus === 'CONNECTING') {
        usbEl.classList.add('pill-amber');
        usbEl.innerHTML = '<span class="status-dot pulse"></span><span>CONNECTING</span>';
      } else if (usbStatus === 'NOT_CONFIGURED') {
        usbEl.classList.add('pill-grey');
        usbEl.innerHTML = '<span class="status-dot"></span><span>NOT CONFIGURED</span>';
      } else {
        usbEl.classList.add('pill-grey');
        usbEl.innerHTML = '<span class="status-dot"></span><span>DISCONNECTED</span>';
      }
    }

    // B. Serial Heartbeat status
    const hbEl = document.getElementById('ib-heartbeat-status');
    if (hbEl) {
      const hbStatus = inner.heartbeatStatus || 'NONE';
      hbEl.className = 'status-pill';
      if (hbStatus === 'ACTIVE') {
        hbEl.classList.add('pill-green');
        hbEl.innerHTML = '<span class="status-dot pulse"></span><span>ACTIVE</span>';
      } else if (hbStatus === 'WAITING') {
        hbEl.classList.add('pill-amber');
        hbEl.innerHTML = '<span class="status-dot pulse"></span><span>WAITING</span>';
      } else if (hbStatus === 'STALE') {
        hbEl.classList.add('pill-amber');
        hbEl.innerHTML = '<span class="status-dot"></span><span>STALE</span>';
      } else {
        hbEl.classList.add('pill-grey');
        hbEl.innerHTML = '<span class="status-dot"></span><span>NONE</span>';
      }
    }

    const lastHbEl = document.getElementById('ib-last-heartbeat');
    if (lastHbEl) {
      lastHbEl.textContent = ui.formatDateTime(inner.lastHeartbeatAt || inner.lastSeenAt);
    }

    const gateEl = document.getElementById('ib-gate-status');
    gateEl.textContent = inner.gateStatus || 'UNAVAILABLE';
    gateEl.className = 'status-hero-value mb-0';
    if (!inner.gateStatus) gateEl.classList.add('text-state-grey');
    else if (inner.gateStatus === 'OPEN') gateEl.classList.add('text-state-amber');
    else gateEl.classList.add('text-state-green');

    const servoEl = document.getElementById('ib-servo-angle');
    const hasAngle = inner.servoAngle !== null && inner.servoAngle !== undefined;
    servoEl.textContent = hasAngle ? `${inner.servoAngle}°` : '—';
    servoEl.className = 'status-hero-value mono-value mb-0';
    servoEl.classList.add(hasAngle ? (inner.servoAngle === 90 ? 'text-state-amber' : 'text-state-green') : 'text-state-grey');

    const accessEl = document.getElementById('ib-last-access-result');
    accessEl.textContent = inner.lastAccessResult || 'NONE';
    accessEl.className = 'metric-value';
    if (inner.lastAccessResult === 'GRANTED') accessEl.classList.add('text-state-green');
    else if (inner.lastAccessResult === 'DENIED') accessEl.classList.add('text-state-red');

    document.getElementById('ib-last-access-time').textContent = ui.formatDateTime(inner.lastAccessAt);
    document.getElementById('ib-granted-count').textContent = String(inner.grantedCount ?? 0);
    document.getElementById('ib-denied-count').textContent = String(inner.deniedCount ?? 0);
    document.getElementById('ib-last-gate-activity').textContent = inner.lastGateActivity || '—';
    document.getElementById('ib-port-info').textContent = inner.portPath
      ? `${inner.portPath} @ ${inner.baudRate || 9600} baud`
      : 'Not Configured';
  },

  renderEvents(logs) {
    const innerEvents = (logs || []).filter((l) => l.sourceDevice === 'INNER_BOX').slice(0, 6);
    window.SSB.ui.renderCompactEvents(
      document.getElementById('ib-recent-events'),
      innerEvents,
      'No inner-box events recorded yet.'
    );
  },
};

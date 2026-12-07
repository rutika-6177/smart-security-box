window.SSB = window.SSB || {};

window.SSB.outerBox = {
  render(state) {
    const ui = window.SSB.ui;
    const outer = state?.outer || {};

    ui.setConnectionPill(document.getElementById('ob-conn-pill'), outer.connectionStatus, outer.isStale);

    const boxEl = document.getElementById('ob-box-status');
    boxEl.textContent = outer.boxStatus || 'UNAVAILABLE';
    boxEl.className = 'status-hero-value mb-0';
    if (!outer.boxStatus) boxEl.classList.add('text-state-grey');
    else if (outer.boxStatus === 'OPEN') boxEl.classList.add('text-state-red');
    else boxEl.classList.add('text-state-green');

    const secEl = document.getElementById('ob-sec-status');
    secEl.textContent = outer.securityStatus || 'UNAVAILABLE';
    secEl.className = 'status-hero-value mb-0';
    if (!outer.securityStatus) secEl.classList.add('text-state-grey');
    else if (outer.securityStatus === 'DETECTED') secEl.classList.add('text-state-red');
    else secEl.classList.add('text-state-green');

    document.getElementById('ob-switch-state').textContent = outer.switchState || '—';
    document.getElementById('ob-q-output').textContent = outer.qOutput || '—';
    document.getElementById('ob-last-change').textContent = ui.formatDateTime(outer.lastStateChangeAt);
    document.getElementById('ob-last-updated').textContent = ui.formatDateTime(outer.lastUpdatedAt);
    document.getElementById('ob-port-info').textContent = outer.portPath
      ? `${outer.portPath} @ ${outer.baudRate || 9600} baud`
      : 'Not Configured';
  },

  renderEvents(logs) {
    const outerEvents = (logs || []).filter((l) => l.sourceDevice === 'OUTER_BOX').slice(0, 6);
    window.SSB.ui.renderCompactEvents(
      document.getElementById('ob-recent-events'),
      outerEvents,
      'No outer-box events recorded yet.'
    );
  },
};

window.SSB = window.SSB || {};

window.SSB.settings = {
  detectedPorts: [],

  init() {
    document.getElementById('scan-ports-btn')?.addEventListener('click', () => this.scanPorts());
    document.getElementById('serial-config-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveConfig();
    });

    document.getElementById('reconnect-outer-btn')?.addEventListener('click', () => this.reconnect('outer'));
    document.getElementById('disconnect-outer-btn')?.addEventListener('click', () => this.disconnect('outer'));
    document.getElementById('reconnect-inner-btn')?.addEventListener('click', () => this.reconnect('inner'));
    document.getElementById('disconnect-inner-btn')?.addEventListener('click', () => this.disconnect('inner'));
  },

  async refresh() {
    await this.scanPorts();
  },

  async scanPorts() {
    try {
      const [portsData, cfg] = await Promise.all([
        window.SSB.api.request('/api/serial/ports'),
        window.SSB.api.request('/api/serial/config'),
      ]);

      this.detectedPorts = portsData.ports || [];
      this.renderPortDropdown('set-outer-port', cfg.outer?.portPath || '', this.detectedPorts);
      this.renderPortDropdown('set-inner-port', cfg.inner?.portPath || '', this.detectedPorts);

      document.getElementById('set-outer-baud').value = String(cfg.outer?.baudRate || 9600);
      document.getElementById('set-inner-baud').value = String(cfg.inner?.baudRate || 9600);

      this.renderDetectedList(this.detectedPorts);
    } catch (err) {
      window.SSB.ui.toast(err.message || 'Failed to scan COM ports.', 'error');
    }
  },

  renderPortDropdown(selectId, selectedPath, ports) {
    const ui = window.SSB.ui;
    const select = document.getElementById(selectId);
    if (!select) return;

    const options = ['<option value="">-- Unassigned --</option>'];
    const seen = new Set();

    ports.forEach((p) => {
      seen.add(p.path.toUpperCase());
      const tag = p.isLikelyArduino ? ' [Arduino/USB]' : p.isBluetooth ? ' [Bluetooth]' : '';
      options.push(
        `<option value="${ui.escapeHtml(p.path)}">${ui.escapeHtml(p.path)} — ${ui.escapeHtml(p.friendlyName)}${ui.escapeHtml(tag)}</option>`
      );
    });

    if (selectedPath && !seen.has(selectedPath.toUpperCase())) {
      options.push(
        `<option value="${ui.escapeHtml(selectedPath)}">${ui.escapeHtml(selectedPath)} (Saved — Currently Unplugged)</option>`
      );
    }

    select.innerHTML = options.join('');
    select.value = selectedPath || '';
  },

  renderDetectedList(ports) {
    const ui = window.SSB.ui;
    const container = document.getElementById('detected-ports-list');
    if (!container) return;

    if (!ports || ports.length === 0) {
      container.innerHTML =
        '<div class="small text-muted-slate">No COM ports detected on this computer. Plug in both Arduino boards via USB and click Rescan.</div>';
      return;
    }

    container.innerHTML = ports
      .map((p) => {
        const badge = p.isLikelyArduino
          ? '<span class="status-pill pill-green">USB / Arduino</span>'
          : p.isBluetooth
          ? '<span class="status-pill pill-grey">Bluetooth</span>'
          : '<span class="status-pill pill-amber">Serial</span>';

        return `
          <div class="d-flex align-items-center justify-content-between gap-2 p-2 rounded-3" style="background-color: var(--bg-alabaster); border: 1px solid var(--border-sand);">
            <div>
              <div class="small fw-semibold mono-value">${ui.escapeHtml(p.path)}</div>
              <div class="small text-muted-slate">${ui.escapeHtml(p.friendlyName)}</div>
            </div>
            ${badge}
          </div>
        `;
      })
      .join('');
  },

  renderState(state, systemInfo, backendOnline) {
    const ui = window.SSB.ui;
    const outer = state?.outer || {};
    const inner = state?.inner || {};

    ui.setConnectionPill(document.getElementById('set-outer-conn-pill'), outer.connectionStatus, outer.isStale);
    ui.setConnectionPill(document.getElementById('set-inner-conn-pill'), inner.connectionStatus, inner.isStale);

    const backendEl = document.getElementById('sys-backend-status');
    backendEl.textContent = backendOnline ? 'ONLINE (Socket.IO Connected)' : 'OFFLINE';
    backendEl.className = `metric-value ${backendOnline ? 'text-state-green' : 'text-state-red'}`;

    const dbEl = document.getElementById('sys-db-status');
    if (systemInfo) {
      dbEl.textContent = systemInfo.dbHealthy ? 'HEALTHY (SQLite WAL)' : 'ERROR';
      dbEl.className = `metric-value ${systemInfo.dbHealthy ? 'text-state-green' : 'text-state-red'}`;
    }

    document.getElementById('sys-last-hw').textContent = ui.formatDateTime(state?.lastHardwareCommunicationAt);
  },

  async saveConfig() {
    const errEl = document.getElementById('serial-save-error');
    errEl.classList.add('d-none');

    const outerPort = document.getElementById('set-outer-port').value.trim();
    const innerPort = document.getElementById('set-inner-port').value.trim();
    const outerBaud = Number.parseInt(document.getElementById('set-outer-baud').value, 10);
    const innerBaud = Number.parseInt(document.getElementById('set-inner-baud').value, 10);

    if (outerPort && innerPort && outerPort.toUpperCase() === innerPort.toUpperCase()) {
      errEl.textContent = 'Outer Box and Inner Box must use two different COM ports.';
      errEl.classList.remove('d-none');
      return;
    }

    try {
      await window.SSB.api.request('/api/serial/config', {
        method: 'POST',
        body: JSON.stringify({
          outer: { portPath: outerPort, baudRate: outerBaud, enabled: true },
          inner: { portPath: innerPort, baudRate: innerBaud, enabled: true },
        }),
      });
      window.SSB.ui.toast('Serial port configuration saved.', 'success');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('d-none');
    }
  },

  async reconnect(boxKey) {
    try {
      await window.SSB.api.request(`/api/serial/reconnect/${boxKey}`, { method: 'POST' });
      window.SSB.ui.toast(`Reconnecting ${boxKey.toUpperCase()} Arduino...`, 'default');
    } catch (err) {
      window.SSB.ui.toast(err.message, 'error');
    }
  },

  async disconnect(boxKey) {
    try {
      await window.SSB.api.request(`/api/serial/disconnect/${boxKey}`, { method: 'POST' });
      window.SSB.ui.toast(`Disconnected ${boxKey.toUpperCase()} Arduino.`, 'default');
    } catch (err) {
      window.SSB.ui.toast(err.message, 'error');
    }
  },
};

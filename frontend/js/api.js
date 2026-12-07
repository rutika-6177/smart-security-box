/* global bootstrap, lucide */
window.SSB = window.SSB || {};

window.SSB.api = {
  async request(path, options = {}) {
    const res = await fetch(path, {
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  },
};

window.SSB.ui = {
  escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  },

  formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: '2-digit' });
  },

  formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return `${this.formatDate(iso)}, ${this.formatTime(iso)}`;
  },

  setConnectionPill(el, status, isStale = false) {
    if (!el) return;
    el.className = 'status-pill';
    let label = 'Disconnected';
    let pillClass = 'pill-grey';
    let pulse = false;

    if (status === 'CONNECTED' && !isStale) {
      pillClass = 'pill-green';
      label = 'Connected';
      pulse = true;
    } else if (status === 'STALE' || (status === 'CONNECTED' && isStale)) {
      pillClass = 'pill-amber';
      label = 'No Recent Data / Stale';
    } else if (status === 'CONNECTING') {
      pillClass = 'pill-amber';
      label = 'Connecting...';
      pulse = true;
    } else if (status === 'NOT_CONFIGURED') {
      pillClass = 'pill-grey';
      label = 'Not Configured';
    } else {
      pillClass = 'pill-grey';
      label = 'Disconnected';
    }

    el.classList.add(pillClass);
    el.innerHTML = `<span class="status-dot${pulse ? ' pulse' : ''}"></span><span>${this.escapeHtml(label)}</span>`;
  },

  severityBadgeHtml(severity) {
    const sev = String(severity || 'INFO').toUpperCase();
    let cls = 'pill-grey';
    if (sev === 'CRITICAL') cls = 'pill-red';
    else if (sev === 'SUCCESS') cls = 'pill-green';
    else if (sev === 'WARNING') cls = 'pill-amber';
    return `<span class="status-pill ${cls}">${this.escapeHtml(sev)}</span>`;
  },

  renderCompactEvents(container, events, emptyText) {
    if (!container) return;
    if (!events || events.length === 0) {
      container.innerHTML = `<div class="text-muted-slate small py-2">${this.escapeHtml(emptyText)}</div>`;
      return;
    }

    container.innerHTML = events
      .map((ev) => {
        const dotColor =
          ev.severity === 'CRITICAL'
            ? 'var(--state-red)'
            : ev.severity === 'SUCCESS'
            ? 'var(--state-green)'
            : ev.severity === 'WARNING'
            ? 'var(--state-amber)'
            : 'var(--text-muted)';

        return `
          <div class="d-flex align-items-start justify-content-between gap-2 p-2 rounded-3" style="background-color: var(--bg-alabaster); border: 1px solid var(--border-sand);">
            <div class="d-flex align-items-start gap-2">
              <span style="width: 8px; height: 8px; border-radius: 50%; background: ${dotColor}; margin-top: 6px; flex-shrink: 0;"></span>
              <div>
                <div class="small fw-semibold">${this.escapeHtml(ev.eventName)}</div>
                <div class="small text-muted-slate">${this.escapeHtml(ev.sourceDevice)} · ${this.escapeHtml(ev.status)}</div>
              </div>
            </div>
            <span class="small text-muted-slate mono-value text-nowrap">${this.formatTime(ev.createdAt)}</span>
          </div>
        `;
      })
      .join('');
  },

  toast(message, variant = 'default') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const div = document.createElement('div');
    div.className = `ssb-toast mt-2 ${variant === 'error' ? 'error' : variant === 'success' ? 'success' : ''}`;
    div.textContent = message;
    container.appendChild(div);

    setTimeout(() => {
      div.remove();
    }, 4000);
  },

  refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  },
};

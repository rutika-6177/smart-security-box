/* global bootstrap */
window.SSB = window.SSB || {};

window.SSB.logs = {
  currentCategory: 'ALL',
  currentSearch: '',
  cachedLogs: [],
  searchTimer: null,

  init() {
    const chipsContainer = document.getElementById('log-filter-chips');
    if (chipsContainer) {
      chipsContainer.addEventListener('click', (e) => {
        const btn = e.target.closest('.filter-chip');
        if (!btn) return;
        chipsContainer.querySelectorAll('.filter-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.currentCategory = btn.dataset.category || 'ALL';
        this.fetchAndRender();
      });
    }

    const searchInput = document.getElementById('log-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => {
          this.currentSearch = searchInput.value.trim();
          this.fetchAndRender();
        }, 220);
      });
    }

    const refreshBtn = document.getElementById('refresh-logs-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => this.fetchAndRender());
    }

    const confirmClearBtn = document.getElementById('confirm-clear-logs-btn');
    if (confirmClearBtn) {
      confirmClearBtn.addEventListener('click', async () => {
        try {
          await window.SSB.api.request('/api/box/logs', {
            method: 'DELETE',
            body: JSON.stringify({ confirm: true }),
          });
          const modalEl = document.getElementById('clearLogsModal');
          const modal = bootstrap.Modal.getInstance(modalEl);
          if (modal) modal.hide();
          window.SSB.ui.toast('Activity history cleared.', 'success');
          await this.fetchAndRender();
        } catch (err) {
          window.SSB.ui.toast(err.message, 'error');
        }
      });
    }
  },

  async fetchAndRender() {
    try {
      const params = new URLSearchParams({
        category: this.currentCategory,
        search: this.currentSearch,
        limit: '150',
      });
      const data = await window.SSB.api.request(`/api/box/logs?${params.toString()}`);
      this.cachedLogs = data.logs || [];
      this.renderTable(this.cachedLogs, data.total || 0);

      // Refresh overview & box recent feeds when viewing ALL without search
      if (this.currentCategory === 'ALL' && !this.currentSearch) {
        window.SSB.dashboard.renderRecentLogs(this.cachedLogs);
        window.SSB.outerBox.renderEvents(this.cachedLogs);
        window.SSB.innerBox.renderEvents(this.cachedLogs);
      }
    } catch (err) {
      console.error('[Logs] Fetch failed:', err);
    }
  },

  async fetchAllSummaryLogs() {
    try {
      const data = await window.SSB.api.request('/api/box/logs?category=ALL&limit=50');
      const allLogs = data.logs || [];
      window.SSB.dashboard.renderRecentLogs(allLogs);
      window.SSB.outerBox.renderEvents(allLogs);
      window.SSB.innerBox.renderEvents(allLogs);
      if (this.currentCategory === 'ALL' && !this.currentSearch) {
        this.cachedLogs = allLogs;
        this.renderTable(allLogs, data.total || allLogs.length);
      }
    } catch (err) {
      console.error('[Logs] Summary fetch failed:', err);
    }
  },

  onNewLog(entry) {
    // Re-query filtered logs or update views smoothly
    this.fetchAllSummaryLogs();
    if (this.currentCategory !== 'ALL' || this.currentSearch) {
      this.fetchAndRender();
    }
  },

  renderTable(logs, total) {
    const ui = window.SSB.ui;
    const tbody = document.getElementById('logs-table-body');
    const countEl = document.getElementById('logs-total-count');
    if (countEl) {
      countEl.textContent = `${total} ${total === 1 ? 'event' : 'events'}`;
    }
    if (!tbody) return;

    if (!logs || logs.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="6" class="text-center text-muted-slate py-4">No matching activity events found.</td></tr>';
      return;
    }

    tbody.innerHTML = logs
      .map((ev) => {
        return `
          <tr>
            <td>
              <div class="fw-semibold">${ui.escapeHtml(ev.eventName)}</div>
              ${ev.details ? `<div class="small text-muted-slate">${ui.escapeHtml(ev.details)}</div>` : ''}
            </td>
            <td class="mono-value text-nowrap">${ui.escapeHtml(ui.formatDate(ev.createdAt))}</td>
            <td class="mono-value text-nowrap">${ui.escapeHtml(ui.formatTime(ev.createdAt))}</td>
            <td><span class="status-pill pill-grey">${ui.escapeHtml(ev.sourceDevice)}</span></td>
            <td>${ui.severityBadgeHtml(ev.severity)}</td>
            <td class="mono-value fw-semibold">${ui.escapeHtml(ev.status)}</td>
          </tr>
        `;
      })
      .join('');
  },
};

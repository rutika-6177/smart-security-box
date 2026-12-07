const config = require('../../config/env');

class GatewayRelay {
  constructor() {
    this.remoteUrl = config.gateway.remoteBackendUrl;
    this.sharedSecret = config.gateway.sharedSecret;
    this.heartbeatTimer = null;
    this.lastOuterSnapshot = '';
    this.lastOuterForwardMs = 0;
    this.lastInnerForwardMs = 0;
    this.keepaliveIntervalMs = 3000;
  }

  isEnabled() {
    return Boolean(this.remoteUrl && this.sharedSecret);
  }

  configure({ remoteUrl, sharedSecret } = {}) {
    if (remoteUrl !== undefined) {
      this.remoteUrl = String(remoteUrl || '').trim().replace(/\/+$/, '');
    }
    if (sharedSecret !== undefined) {
      this.sharedSecret = String(sharedSecret || '').trim();
    }
  }

  start() {
    if (!this.isEnabled() || this.heartbeatTimer) {
      return;
    }

    this.postIngest({ type: 'GATEWAY_HEARTBEAT' }).catch(() => {});
    this.heartbeatTimer = setInterval(() => {
      this.postIngest({ type: 'GATEWAY_HEARTBEAT' }).catch(() => {});
    }, 10000);
  }

  stop() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async postIngest(payload) {
    if (!this.isEnabled()) return null;

    const timeoutMs = Math.max(Number.parseInt(config.gateway?.timeoutMs, 10) || 25000, 1000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${this.remoteUrl}/api/gateway/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gateway-Secret': this.sharedSecret,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        console.warn(`[GatewayRelay] Remote backend returned HTTP ${res.status}: ${errBody}`);
      }
      return res.status;
    } catch (err) {
      console.warn(`[GatewayRelay] Failed to reach remote backend: ${err?.message || err}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  forwardConnection(boxKey, payload) {
    if (!this.isEnabled()) return;
    this.postIngest({
      type: 'CONNECTION',
      boxKey,
      payload,
    }).catch(() => {});
  }

  forwardOuter(parsed) {
    if (!this.isEnabled() || !parsed || parsed.type === 'UNKNOWN') return;

    if (parsed.type === 'STARTUP') {
      this.postIngest({ type: 'OUTER_PARSED', parsed }).catch(() => {});
      return;
    }

    if (parsed.type === 'TELEMETRY') {
      const snapshot = `${parsed.boxStatus}|${parsed.securityStatus}|${parsed.qOutput}`;
      const now = Date.now();
      const changed = snapshot !== this.lastOuterSnapshot;

      if (changed || now - this.lastOuterForwardMs >= this.keepaliveIntervalMs) {
        this.lastOuterSnapshot = snapshot;
        this.lastOuterForwardMs = now;
        this.postIngest({ type: 'OUTER_PARSED', parsed }).catch(() => {});
      }
    }
  }

  forwardInner(parsed) {
    if (!this.isEnabled() || !parsed || parsed.type === 'UNKNOWN') return;

    if (parsed.type === 'EVENT') {
      this.postIngest({ type: 'INNER_PARSED', parsed }).catch(() => {});
      return;
    }

    if (parsed.type === 'HEARTBEAT') {
      const now = Date.now();
      if (now - this.lastInnerForwardMs >= this.keepaliveIntervalMs) {
        this.lastInnerForwardMs = now;
        this.postIngest({ type: 'INNER_PARSED', parsed }).catch(() => {});
      }
    }
  }
}

module.exports = new GatewayRelay();

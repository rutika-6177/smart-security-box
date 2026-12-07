/**
 * Parser for Outer Box Arduino UNO serial lines.
 * Expected formats:
 *   SMART SECURITY BOX STARTED
 *   OUTER_BOX:OPEN,SECURITY:DETECTED,Q:HIGH
 *   OUTER_BOX:CLOSED,SECURITY:NORMAL,Q:LOW
 */

const VALID_BOX_STATES = new Set(['OPEN', 'CLOSED']);
const VALID_SECURITY_STATES = new Set(['NORMAL', 'DETECTED']);
const VALID_Q_STATES = new Set(['HIGH', 'LOW']);

function parseOuterBoxLine(rawLine) {
  if (typeof rawLine !== 'string') {
    return null;
  }

  const line = rawLine.trim();
  if (!line) {
    return null;
  }

  if (line === 'SMART SECURITY BOX STARTED') {
    return {
      type: 'STARTUP',
      raw: line,
    };
  }

  // Parse key:value comma-separated tokens
  const parts = line.split(',');
  const fields = {};

  for (const part of parts) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toUpperCase();
    const value = part.slice(idx + 1).trim().toUpperCase();
    fields[key] = value;
  }

  const boxStatus = fields.OUTER_BOX;
  const securityStatus = fields.SECURITY;
  const qOutput = fields.Q;

  if (
    !VALID_BOX_STATES.has(boxStatus) ||
    !VALID_SECURITY_STATES.has(securityStatus) ||
    !VALID_Q_STATES.has(qOutput)
  ) {
    return {
      type: 'UNKNOWN',
      raw: line,
    };
  }

  // With INPUT_PULLUP on D2: HIGH means switch open (box open), LOW means switch closed (box closed)
  const switchState = boxStatus === 'OPEN' ? 'OPEN (HIGH)' : 'CLOSED (LOW)';

  return {
    type: 'TELEMETRY',
    boxStatus,
    switchState,
    securityStatus,
    qOutput,
    raw: line,
  };
}

module.exports = {
  parseOuterBoxLine,
};

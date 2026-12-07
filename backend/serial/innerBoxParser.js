/**
 * Parser for Inner Box Arduino UNO serial lines.
 * Separates periodic heartbeat messages from access/gate events:
 *
 * Heartbeats (1-second interval):
 *   INNER_STATUS:READY,GATE:CLOSED,SERVO:0
 *   INNER_STATUS:READY,GATE:OPEN,SERVO:90
 *
 * Events:
 *   INNER_EVENT:ACCESS_GRANTED
 *   INNER_EVENT:ACCESS_DENIED
 *   INNER_EVENT:GATE_OPEN
 *   INNER_EVENT:GATE_CLOSED
 *   INNER_EVENT:PASSWORD_CLEARED
 *
 * Security rule: Never parse, forward, or log raw password characters.
 */

const VALID_GATE_STATES = new Set(['OPEN', 'CLOSED']);
const VALID_EVENTS = new Set([
  'ACCESS_GRANTED',
  'ACCESS_DENIED',
  'GATE_OPEN',
  'GATE_CLOSED',
  'PASSWORD_CLEARED',
]);

function parseInnerBoxLine(rawLine) {
  if (typeof rawLine !== 'string') {
    return null;
  }

  const line = rawLine.trim();
  if (!line) {
    return null;
  }

  // 1. Parse access & gate event messages (kept separate from heartbeat parsing)
  if (line.startsWith('INNER_EVENT:')) {
    const eventName = line.slice('INNER_EVENT:'.length).trim().toUpperCase();
    if (!VALID_EVENTS.has(eventName)) {
      return { type: 'UNKNOWN', raw: '[UNRECOGNIZED_LINE]' };
    }
    return {
      type: 'EVENT',
      event: eventName,
    };
  }

  // 2. Parse periodic INNER_STATUS heartbeat messages
  if (line.startsWith('INNER_STATUS:')) {
    const parts = line.split(',');
    const fields = {};
    for (const part of parts) {
      const idx = part.indexOf(':');
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim().toUpperCase();
      const value = part.slice(idx + 1).trim().toUpperCase();
      fields[key] = value;
    }

    const readyState = fields.INNER_STATUS || '';
    const gateStatus = VALID_GATE_STATES.has(fields.GATE) ? fields.GATE : null;
    const servoParsed = Number.parseInt(fields.SERVO, 10);
    const servoAngle = servoParsed === 0 || servoParsed === 90 ? servoParsed : null;

    if (!readyState || !gateStatus || servoAngle === null) {
      return { type: 'UNKNOWN', raw: '[MALFORMED_HEARTBEAT]' };
    }

    return {
      type: 'HEARTBEAT',
      status: readyState,
      gateStatus,
      servoAngle,
    };
  }

  // Redact unrecognized lines so accidental keypad output is never logged
  return {
    type: 'UNKNOWN',
    raw: '[IGNORED_UNSTRUCTURED_LINE]',
  };
}

module.exports = {
  parseInnerBoxLine,
};

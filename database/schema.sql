-- SMART SECURITY BOX & CaseGuard SQLite Database Schema
-- Enables foreign key constraints on every connection.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Smart Security Box Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS serial_config (
  box_key TEXT PRIMARY KEY CHECK (box_key IN ('outer', 'inner')),
  port_path TEXT NOT NULL DEFAULT '',
  baud_rate INTEGER NOT NULL DEFAULT 9600,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS box_metrics (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_name TEXT NOT NULL,
  event_code TEXT NOT NULL,
  source_device TEXT NOT NULL CHECK (source_device IN ('SYSTEM', 'OUTER_BOX', 'INNER_BOX')),
  category TEXT NOT NULL CHECK (category IN ('SYSTEM', 'OUTER_BOX', 'INNER_BOX', 'SECURITY', 'ACCESS', 'CONNECTION')),
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'SUCCESS', 'WARNING', 'CRITICAL')),
  status TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_category ON activity_logs(category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_source ON activity_logs(source_device, created_at DESC);

CREATE TABLE IF NOT EXISTS fcm_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  user_id INTEGER,
  device_label TEXT NOT NULL DEFAULT 'Mobile / Browser',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS notification_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source_device TEXT NOT NULL DEFAULT 'SYSTEM',
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DISPATCHED',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_notification_history_created ON notification_history(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  source_device TEXT NOT NULL DEFAULT 'OUTER_BOX',
  opened_at TEXT NOT NULL,
  camera_capture_status TEXT NOT NULL DEFAULT 'CAPTURE_PENDING',
  photo_upload_status TEXT NOT NULL DEFAULT 'PENDING',
  verification_status TEXT NOT NULL DEFAULT 'Awaiting Verification' CHECK (
    verification_status IN ('Awaiting Verification', 'Authorized Person', 'Unauthorized Person')
  ),
  photo_count INTEGER NOT NULL DEFAULT 0,
  photo_paths_json TEXT NOT NULL DEFAULT '[]',
  photo_urls_json TEXT NOT NULL DEFAULT '[]',
  firestore_synced INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_security_events_opened ON security_events(opened_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS notification_preferences (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  push_enabled INTEGER NOT NULL DEFAULT 1,
  critical_security_alerts INTEGER NOT NULL DEFAULT 1,
  access_denied_alerts INTEGER NOT NULL DEFAULT 1,
  access_granted_alerts INTEGER NOT NULL DEFAULT 1,
  gate_activity_alerts INTEGER NOT NULL DEFAULT 0,
  connection_alerts INTEGER NOT NULL DEFAULT 1,
  non_critical_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO notification_preferences (
  id, push_enabled, critical_security_alerts, access_denied_alerts,
  access_granted_alerts, gate_activity_alerts, connection_alerts, non_critical_enabled
) VALUES (1, 1, 1, 1, 1, 0, 1, 1);

-- ---------------------------------------------------------------------------
-- Existing CaseGuard Tables (Preserved for compatibility)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  owner_id INTEGER NOT NULL,
  device_secret_hash TEXT NOT NULL,
  current_state TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (current_state IN ('SECURE', 'OPEN', 'UNKNOWN')),
  last_event_type TEXT,
  last_activity_at TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('SECURE', 'OPEN', 'UNKNOWN')),
  message TEXT NOT NULL,
  device_timestamp TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_devices_owner_id ON devices(owner_id);
CREATE INDEX IF NOT EXISTS idx_events_device_created ON events(device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_push_subs_user_id ON push_subscriptions(user_id);

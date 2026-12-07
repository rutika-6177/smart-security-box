const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

let dbInstance = null;

/**
 * Initializes (or returns) the SQLite database connection and applies schema.sql.
 * @param {string} dbFilePath - Absolute path to the SQLite database file (or ':memory:').
 * @returns {DatabaseSync}
 */
function initDatabase(dbFilePath) {
  if (dbInstance) {
    return dbInstance;
  }

  if (dbFilePath !== ':memory:') {
    const dir = path.dirname(dbFilePath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbFilePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schemaSql);

  // Safe migration for existing databases created prior to fcm_tokens.user_id
  const fcmCols = db.prepare('PRAGMA table_info(fcm_tokens)').all();
  if (!fcmCols.some((c) => c.name === 'user_id')) {
    db.exec('ALTER TABLE fcm_tokens ADD COLUMN user_id INTEGER;');
  }

  dbInstance = db;
  return dbInstance;
}

function getDb() {
  if (!dbInstance) {
    throw new Error('Database has not been initialized. Call initDatabase() first.');
  }
  return dbInstance;
}

function closeDatabase() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

module.exports = {
  initDatabase,
  getDb,
  closeDatabase,
};

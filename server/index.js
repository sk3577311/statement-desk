'use strict';
const cfg = require('./config');
const { open } = require('./db');
const { createApp } = require('./app');

const db = open(cfg.DB_PATH);
// Housekeeping: drop expired sessions, tokens and invitations every hour.
setInterval(() => {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('DELETE FROM tokens WHERE expires_at < ?').run(now - 86400e3);
  db.prepare('DELETE FROM invites WHERE accepted_at IS NULL AND expires_at < ?').run(now - 30 * 86400e3);
  db.prepare('DELETE FROM webhook_events WHERE received_at < ?').run(now - 30 * 86400e3);
}, 3600e3).unref();

const server = createApp(db).listen(cfg.PORT, () => console.log(`${cfg.APP_NAME} listening on ${cfg.PORT} (${cfg.NODE_ENV}) → ${cfg.APP_URL}`));
const stop = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGTERM', stop); process.on('SIGINT', stop);

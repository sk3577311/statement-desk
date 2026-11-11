'use strict';
const cfg = require('./config');
const { open } = require('./db');
const { createApp } = require('./app');

(async () => {
  const db = open(cfg.DATABASE_URL);
  await db.migrate();
  // Housekeeping: drop expired sessions, tokens and invitations every hour.
  setInterval(async () => {
    try {
      const now = Date.now();
      await db.query('DELETE FROM sessions WHERE expires_at < $1', [now]);
      await db.query('DELETE FROM tokens WHERE expires_at < $1', [now - 86400e3]);
      await db.query('DELETE FROM invites WHERE accepted_at IS NULL AND expires_at < $1', [now - 30 * 86400e3]);
      await db.query('DELETE FROM webhook_events WHERE received_at < $1', [now - 30 * 86400e3]);
    } catch (e) { console.error('housekeeping failed:', e.message); }
  }, 3600e3).unref();
  // Automatic reminders: at start-up (Render's free tier sleeps; a morning ping wakes it) and every hour.
  const { remindTick, digestTick } = require('./collections');
  const tick = () => remindTick(db).then(n => n && console.log(`sent ${n} reminders`), e => console.error('reminders failed:', e.message))
    .then(() => digestTick(db)).then(n => n && console.log(`sent ${n} digests`), e => console.error('digest failed:', e.message));
  setTimeout(tick, 5000).unref(); setInterval(tick, 3600e3).unref();
  const server = createApp(db).listen(cfg.PORT, () => console.log(`${cfg.APP_NAME} listening on ${cfg.PORT} (${cfg.NODE_ENV}) → ${cfg.APP_URL}`));
  const stop = () => server.close(async () => { await db.close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
})().catch(e => { console.error('Startup failed:', e.message); process.exit(1); });

'use strict';
// Throwaway Postgres databases for tests.
//   node tests/pg-test-db.js create        → prints a DATABASE_URL for a new empty database
//   node tests/pg-test-db.js drop URL      → drops it
//   node tests/pg-test-db.js dump URL      → prints every row of every table as JSON (privacy scan)
// The server to use is TEST_DATABASE_ADMIN_URL (default: local postgres superuser).
const { Client } = require('pg');
const crypto = require('node:crypto');
const ADMIN = process.env.TEST_DATABASE_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';

async function create() {
  const name = 'sd_test_' + crypto.randomBytes(5).toString('hex');
  const c = new Client({ connectionString: ADMIN }); await c.connect();
  await c.query(`CREATE DATABASE ${name}`); await c.end();
  const u = new URL(ADMIN); u.pathname = '/' + name; return u.toString();
}
async function drop(url) {
  const name = new URL(url).pathname.slice(1);
  if (!/^sd_test_[0-9a-f]+$/.test(name)) throw new Error('refusing to drop ' + name);
  const c = new Client({ connectionString: ADMIN }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await c.end();
}
async function dump(url) {
  const c = new Client({ connectionString: url }); await c.connect();
  const tables = (await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).rows.map(r => r.tablename);
  const out = {};
  for (const t of tables) out[t] = (await c.query(`SELECT * FROM "${t}"`)).rows;
  await c.end(); return out;
}
module.exports = { create, drop, dump };
if (require.main === module) {
  const [cmd, arg] = process.argv.slice(2);
  ({ create: () => create().then(u => console.log(u)), drop: () => drop(arg), dump: () => dump(arg).then(d => console.log(JSON.stringify(d))) })[cmd]()
    .catch(e => { console.error(e.message); process.exit(1); });
}

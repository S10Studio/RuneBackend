const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. See .env.example.');
  process.exit(1);
}

// Most free/managed Postgres providers (Render, Supabase, Neon, ElephantSQL) require SSL
// but hand you a self-signed-ish chain, so we don't try to verify it.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
});

async function query(text, params) {
  return pool.query(text, params);
}

/** Runs schema.sql on startup. Every statement is CREATE-IF-NOT-EXISTS, so this is safe to
 *  run on every boot (handy since Render free web services restart often after spin-down). */
async function migrate() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);
  console.log('[db] schema is up to date');
}

module.exports = { pool, query, migrate };

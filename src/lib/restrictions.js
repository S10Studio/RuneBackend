const { query } = require('../db');

const COOLDOWN_MINUTES = Number(process.env.ACCOUNT_COOLDOWN_MINUTES || 30);

/** Returns the current status for an account: null (clear), { action: 'ban' }, or
 *  { action: 'timeout', expiresAt }. Mirrors the "latest row wins" logic the original
 *  Apps Script moderation sheet used. */
async function getAccountRestriction(accountId) {
  const { rows } = await query(
    'SELECT action, expires_at FROM account_restrictions WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1',
    [accountId]
  );
  return evaluateRestriction(rows[0]);
}

async function getIpRestriction(ip) {
  const { rows } = await query(
    'SELECT action, expires_at FROM ip_restrictions WHERE ip = $1 ORDER BY created_at DESC LIMIT 1',
    [ip]
  );
  return evaluateRestriction(rows[0]);
}

function evaluateRestriction(row) {
  if (!row) return null;
  if (row.action === 'ban') return { action: 'ban' };
  if (row.action === 'timeout') {
    if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) return null; // expired
    return { action: 'timeout', expiresAt: row.expires_at };
  }
  return null; // 'lifted' or anything else counts as clear
}

/** Blocks a new account being registered from an IP that created (or had banned) an
 *  account here within the last COOLDOWN_MINUTES. Returns null if clear, or
 *  { remainingMinutes } if still cooling down. */
async function checkIpCooldown(ip) {
  const { rows } = await query(
    `SELECT created_at FROM ip_events
     WHERE ip = $1 AND event_type IN ('account_created', 'account_banned')
     ORDER BY created_at DESC LIMIT 1`,
    [ip]
  );
  if (!rows[0]) return null;

  const elapsedMs = Date.now() - new Date(rows[0].created_at).getTime();
  const remainingMs = COOLDOWN_MINUTES * 60 * 1000 - elapsedMs;
  if (remainingMs <= 0) return null;

  return { remainingMinutes: Math.ceil(remainingMs / 60000) };
}

async function recordIpEvent(ip, eventType, accountId) {
  await query('INSERT INTO ip_events (ip, event_type, account_id) VALUES ($1, $2, $3)', [ip, eventType, accountId]);
}

async function recordDeviceSighting(accountId, deviceHash) {
  if (!deviceHash) return;
  await query('INSERT INTO device_sightings (account_id, device_hash) VALUES ($1, $2)', [accountId, deviceHash]);
}

/** When an account gets banned, starts the same-IP cooldown on every IP that account has
 *  ever registered or logged in from — not just its most recent one. */
async function fanOutBanToKnownIps(accountId) {
  const { rows } = await query(
    `SELECT ip FROM login_events WHERE account_id = $1
     UNION
     SELECT created_ip AS ip FROM accounts WHERE id = $1 AND created_ip IS NOT NULL`,
    [accountId]
  );
  for (const row of rows) {
    await recordIpEvent(row.ip, 'account_banned', accountId);
  }
}

/** Checks a device fingerprint against every device this account's fellow devices have ever
 *  been seen on. If the fingerprint matches a device tied to a currently-banned account,
 *  raises a flag for moderator review (does not block registration by default — see
 *  AUTO_ACTION_ON_DEVICE_MATCH in the mod routes for the optional stricter mode). */
async function checkDeviceAgainstBannedAccounts(newAccountId, deviceHash) {
  if (!deviceHash) return [];

  const { rows } = await query(
    `SELECT DISTINCT ds.account_id
     FROM device_sightings ds
     WHERE ds.device_hash = $1 AND ds.account_id != $2`,
    [deviceHash, newAccountId]
  );

  const flags = [];
  for (const row of rows) {
    const restriction = await getAccountRestriction(row.account_id);
    if (restriction && restriction.action === 'ban') {
      const { rows: inserted } = await query(
        `INSERT INTO alt_flags (new_account_id, matched_account_id, device_hash)
         VALUES ($1, $2, $3) RETURNING id`,
        [newAccountId, row.account_id, deviceHash]
      );
      flags.push({ id: inserted[0].id, matchedAccountId: row.account_id });
    }
  }
  return flags;
}

module.exports = {
  getAccountRestriction,
  getIpRestriction,
  checkIpCooldown,
  recordIpEvent,
  recordDeviceSighting,
  fanOutBanToKnownIps,
  checkDeviceAgainstBannedAccounts,
  COOLDOWN_MINUTES
};

const express = require('express');
const { query } = require('../db');
const { requireAuth, requireModerator } = require('../lib/auth');
const { getAccountRestriction, getIpRestriction, recordIpEvent, fanOutBanToKnownIps } = require('../lib/restrictions');

const router = express.Router();
router.use(requireAuth, requireModerator);

/* ---------------------------- Message logs ---------------------------- */

/** GET /api/mod/logs?lobby=&username=&q=&page=1&pageSize=50 */
router.get('/logs', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 50));
    const offset = (page - 1) * pageSize;

    const conditions = [];
    const params = [];

    if (req.query.lobby) {
      params.push(req.query.lobby);
      conditions.push(`l.name = $${params.length}`);
    }
    if (req.query.username) {
      params.push(`%${req.query.username}%`);
      conditions.push(`m.username ILIKE $${params.length}`);
    }
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      conditions.push(`m.text ILIKE $${params.length}`);
    }
    if (req.query.ip) {
      params.push(req.query.ip);
      conditions.push(`m.ip = $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows } = await query(
      `SELECT m.id, m.username, m.is_mod, m.text, m.ip, m.device_hash, m.created_at,
              l.name AS lobby_name, m.file_id IS NOT NULL AS has_file
       FROM messages m
       JOIN lobbies l ON l.id = m.lobby_id
       ${where}
       ORDER BY m.id DESC
       LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );

    const { rows: countRows } = await query(
      `SELECT COUNT(*) FROM messages m JOIN lobbies l ON l.id = m.lobby_id ${where}`,
      params
    );

    res.json({
      entries: rows.map(r => ({
        id: r.id,
        username: r.username,
        isMod: r.is_mod,
        text: r.text,
        ip: r.ip,
        deviceHash: r.device_hash,
        lobby: r.lobby_name,
        hasFile: r.has_file,
        timestamp: r.created_at
      })),
      page,
      pageSize,
      total: Number(countRows[0].count)
    });
  } catch (err) {
    next(err);
  }
});

/* ---------------------------- Users ---------------------------- */

/** GET /api/mod/users/search?q=name */
router.get('/users/search', async (req, res, next) => {
  try {
    const q = (req.query.q || '').toString().trim();
    if (!q) return res.status(400).json({ error: 'Provide a username to search for.' });

    const { rows } = await query(
      `SELECT id, username, email, email_verified, role, created_at, created_ip
       FROM accounts WHERE username ILIKE $1 ORDER BY username ASC LIMIT 25`,
      [`%${q}%`]
    );

    const results = [];
    for (const a of rows) {
      const restriction = await getAccountRestriction(a.id);
      results.push({ ...basicAccount(a), restriction });
    }
    res.json({ results });
  } catch (err) {
    next(err);
  }
});

/** GET /api/mod/users/:id — full moderator-facing detail on one account */
router.get('/users/:id', async (req, res, next) => {
  try {
    const { rows } = await query('SELECT * FROM accounts WHERE id = $1', [req.params.id]);
    const account = rows[0];
    if (!account) return res.status(404).json({ error: 'Account not found.' });

    const restriction = await getAccountRestriction(account.id);

    const { rows: ips } = await query(
      `SELECT DISTINCT ip FROM (
         SELECT ip FROM login_events WHERE account_id = $1
         UNION
         SELECT created_ip AS ip FROM accounts WHERE id = $1 AND created_ip IS NOT NULL
       ) t`,
      [account.id]
    );

    const { rows: devices } = await query(
      'SELECT DISTINCT device_hash FROM device_sightings WHERE account_id = $1',
      [account.id]
    );

    const { rows: flagsAsNew } = await query(
      `SELECT af.*, a.username AS matched_username FROM alt_flags af
       JOIN accounts a ON a.id = af.matched_account_id
       WHERE af.new_account_id = $1 ORDER BY af.created_at DESC`,
      [account.id]
    );
    const { rows: flagsAsMatched } = await query(
      `SELECT af.*, a.username AS new_username FROM alt_flags af
       JOIN accounts a ON a.id = af.new_account_id
       WHERE af.matched_account_id = $1 ORDER BY af.created_at DESC`,
      [account.id]
    );

    const { rows: messageCount } = await query('SELECT COUNT(*) FROM messages WHERE account_id = $1', [account.id]);

    res.json({
      account: basicAccount(account),
      restriction,
      knownIps: ips.map(r => r.ip),
      knownDeviceHashes: devices.map(r => r.device_hash),
      flaggedAsPossibleAltOf: flagsAsNew.map(f => ({ matchedUsername: f.matched_username, deviceHash: f.device_hash, createdAt: f.created_at, reviewed: f.reviewed })),
      othersFlaggedAsPossibleAlt: flagsAsMatched.map(f => ({ newUsername: f.new_username, deviceHash: f.device_hash, createdAt: f.created_at, reviewed: f.reviewed })),
      messageCount: Number(messageCount[0].count)
    });
  } catch (err) {
    next(err);
  }
});

router.post('/users/:id/ban', async (req, res, next) => {
  try {
    const accountId = Number(req.params.id);
    const reason = (req.body.reason || '').toString().slice(0, 500);
    await query('INSERT INTO account_restrictions (account_id, action, reason, created_by) VALUES ($1, $2, $3, $4)', [
      accountId, 'ban', reason, req.account.id
    ]);
    await fanOutBanToKnownIps(accountId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/users/:id/timeout', async (req, res, next) => {
  try {
    const accountId = Number(req.params.id);
    const minutes = Number(req.body.minutes) || 10;
    const reason = (req.body.reason || '').toString().slice(0, 500);
    const expiresAt = new Date(Date.now() + minutes * 60 * 1000);
    await query('INSERT INTO account_restrictions (account_id, action, expires_at, reason, created_by) VALUES ($1, $2, $3, $4, $5)', [
      accountId, 'timeout', expiresAt, reason, req.account.id
    ]);
    res.json({ ok: true, expiresAt });
  } catch (err) {
    next(err);
  }
});

router.post('/users/:id/unrestrict', async (req, res, next) => {
  try {
    const accountId = Number(req.params.id);
    await query('INSERT INTO account_restrictions (account_id, action, created_by) VALUES ($1, $2, $3)', [
      accountId, 'lifted', req.account.id
    ]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/promote', async (req, res, next) => {
  try {
    const username = (req.body.username || '').toString().trim().toLowerCase();
    const { rows } = await query('UPDATE accounts SET role = \'moderator\' WHERE username_lower = $1 RETURNING id, username', [username]);
    if (!rows[0]) return res.status(404).json({ error: 'No account with that username.' });
    res.json({ ok: true, username: rows[0].username });
  } catch (err) {
    next(err);
  }
});

/* ---------------------------- IP management ---------------------------- */

router.get('/ip/:ip', async (req, res, next) => {
  try {
    const ip = req.params.ip;
    const restriction = await getIpRestriction(ip);
    const { rows: accounts } = await query(
      `SELECT DISTINCT a.id, a.username FROM accounts a
       LEFT JOIN login_events le ON le.account_id = a.id
       WHERE a.created_ip = $1 OR le.ip = $1`,
      [ip]
    );
    res.json({ ip, restriction, accounts });
  } catch (err) {
    next(err);
  }
});

router.post('/ip/:ip/ban', async (req, res, next) => {
  try {
    const ip = req.params.ip;
    const reason = (req.body.reason || '').toString().slice(0, 500);
    await query('INSERT INTO ip_restrictions (ip, action, reason, created_by) VALUES ($1, $2, $3, $4)', [
      ip, 'ban', reason, req.account.id
    ]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/ip/:ip/timeout', async (req, res, next) => {
  try {
    const ip = req.params.ip;
    const minutes = Number(req.body.minutes) || 10;
    const reason = (req.body.reason || '').toString().slice(0, 500);
    const expiresAt = new Date(Date.now() + minutes * 60 * 1000);
    await query('INSERT INTO ip_restrictions (ip, action, expires_at, reason, created_by) VALUES ($1, $2, $3, $4, $5)', [
      ip, 'timeout', expiresAt, reason, req.account.id
    ]);
    res.json({ ok: true, expiresAt });
  } catch (err) {
    next(err);
  }
});

router.post('/ip/:ip/unrestrict', async (req, res, next) => {
  try {
    const ip = req.params.ip;
    await query('INSERT INTO ip_restrictions (ip, action, created_by) VALUES ($1, $2, $3)', [ip, 'lifted', req.account.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ---------------------------- Alt-account flags ---------------------------- */

router.get('/flags', async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT af.id, af.device_hash, af.created_at, af.reviewed,
              n.id AS new_account_id, n.username AS new_username,
              m.id AS matched_account_id, m.username AS matched_username
       FROM alt_flags af
       JOIN accounts n ON n.id = af.new_account_id
       JOIN accounts m ON m.id = af.matched_account_id
       ORDER BY af.reviewed ASC, af.created_at DESC
       LIMIT 100`
    );
    res.json({ flags: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/flags/:id/review', async (req, res, next) => {
  try {
    await query('UPDATE alt_flags SET reviewed = TRUE WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

function basicAccount(a) {
  return {
    id: a.id,
    username: a.username,
    email: a.email,
    emailVerified: a.email_verified,
    role: a.role,
    createdAt: a.created_at,
    createdIp: a.created_ip
  };
}

module.exports = router;

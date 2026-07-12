const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { query } = require('../db');
const { getClientIp } = require('../lib/ip');
const { sendVerificationEmail } = require('../lib/email');
const { hashPassword, comparePassword, issueToken, requireAuth } = require('../lib/auth');
const {
  getAccountRestriction,
  getIpRestriction,
  checkIpCooldown,
  recordIpEvent,
  recordDeviceSighting,
  checkDeviceAgainstBannedAccounts
} = require('../lib/restrictions');

const router = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again later.' }
});

/* ---------------------------- Register ---------------------------- */

router.post('/register', authLimiter, async (req, res, next) => {
  try {
    const username = (req.body.username || '').toString().trim();
    const email = (req.body.email || '').toString().trim().toLowerCase();
    const password = (req.body.password || '').toString();
    const deviceHash = (req.body.deviceHash || '').toString().slice(0, 128) || null;
    const ip = getClientIp(req);

    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers, _ or -.' });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }

    const ipRestriction = await getIpRestriction(ip);
    if (ipRestriction && ipRestriction.action === 'ban') {
      return res.status(403).json({ error: 'This network is banned from creating accounts.' });
    }
    if (ipRestriction && ipRestriction.action === 'timeout') {
      return res.status(403).json({ error: 'This network is temporarily restricted. Please try again later.' });
    }

    const cooldown = await checkIpCooldown(ip);
    if (cooldown) {
      return res.status(429).json({
        error: `Please wait ${cooldown.remainingMinutes} more minute(s) before creating another account from this network.`
      });
    }

    const existing = await query('SELECT id FROM accounts WHERE username_lower = $1', [username.toLowerCase()]);
    if (existing.rows[0]) {
      return res.status(409).json({ error: 'That username is already taken.' });
    }

    const passwordHash = await hashPassword(password);

    const { rows } = await query(
      `INSERT INTO accounts (username, username_lower, password_hash, email, created_ip, created_device_hash)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [username, username.toLowerCase(), passwordHash, email, ip, deviceHash]
    );
    const account = rows[0];

    await recordIpEvent(ip, 'account_created', account.id);
    await recordDeviceSighting(account.id, deviceHash);
    const flags = await checkDeviceAgainstBannedAccounts(account.id, deviceHash);
    if (flags.length > 0) {
      console.warn(`[alt-flag] account ${account.id} (${username}) flagged as possible alt of banned account(s): ${flags.map(f => f.matchedAccountId).join(', ')}`);
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await query('INSERT INTO email_verifications (account_id, token, expires_at) VALUES ($1, $2, $3)', [
      account.id, token, expiresAt
    ]);
    await sendVerificationEmail(email, username, token);

    res.json({
      ok: true,
      token: issueToken(account),
      account: publicAccount(account)
    });
  } catch (err) {
    next(err);
  }
});

/* ---------------------------- Email verification ---------------------------- */

router.post('/verify-email', authLimiter, async (req, res, next) => {
  try {
    const token = (req.body.token || '').toString();
    if (!token) return res.status(400).json({ error: 'Missing verification token.' });

    const { rows } = await query('SELECT * FROM email_verifications WHERE token = $1', [token]);
    const record = rows[0];
    if (!record) return res.status(400).json({ error: 'Invalid or already-used verification link.' });
    if (new Date(record.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'This verification link has expired. Request a new one from your account page.' });
    }

    await query('UPDATE accounts SET email_verified = TRUE WHERE id = $1', [record.account_id]);
    await query('DELETE FROM email_verifications WHERE account_id = $1', [record.account_id]);

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/resend-verification', authLimiter, requireAuth, async (req, res, next) => {
  try {
    if (req.account.email_verified) {
      return res.status(400).json({ error: 'This account is already verified.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await query('DELETE FROM email_verifications WHERE account_id = $1', [req.account.id]);
    await query('INSERT INTO email_verifications (account_id, token, expires_at) VALUES ($1, $2, $3)', [
      req.account.id, token, expiresAt
    ]);
    await sendVerificationEmail(req.account.email, req.account.username, token);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ---------------------------- Login ---------------------------- */

router.post('/login', authLimiter, async (req, res, next) => {
  try {
    const username = (req.body.username || '').toString().trim().toLowerCase();
    const password = (req.body.password || '').toString();
    const deviceHash = (req.body.deviceHash || '').toString().slice(0, 128) || null;
    const ip = getClientIp(req);

    const ipRestriction = await getIpRestriction(ip);
    if (ipRestriction && ipRestriction.action === 'ban') {
      return res.status(403).json({ error: 'This network is banned.' });
    }
    if (ipRestriction && ipRestriction.action === 'timeout') {
      return res.status(403).json({ error: 'This network is temporarily restricted. Please try again later.' });
    }

    const { rows } = await query('SELECT * FROM accounts WHERE username_lower = $1', [username]);
    const account = rows[0];
    if (!account || !(await comparePassword(password, account.password_hash))) {
      return res.status(401).json({ error: 'Incorrect username or password.' });
    }

    const restriction = await getAccountRestriction(account.id);
    if (restriction && restriction.action === 'ban') {
      return res.status(403).json({ error: 'This account has been banned.' });
    }
    if (restriction && restriction.action === 'timeout') {
      const minsLeft = Math.max(1, Math.ceil((new Date(restriction.expiresAt).getTime() - Date.now()) / 60000));
      return res.status(403).json({ error: `This account is timed out for ${minsLeft} more minute(s).` });
    }

    await query('INSERT INTO login_events (account_id, ip, device_hash, user_agent) VALUES ($1, $2, $3, $4)', [
      account.id, ip, deviceHash, (req.headers['user-agent'] || '').slice(0, 500)
    ]);
    await recordDeviceSighting(account.id, deviceHash);
    await checkDeviceAgainstBannedAccounts(account.id, deviceHash);

    res.json({ ok: true, token: issueToken(account), account: publicAccount(account) });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({ account: publicAccount(req.account) });
});

router.patch('/me/color', requireAuth, async (req, res, next) => {
  try {
    const color = (req.body.color || '').toString().slice(0, 20);
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      return res.status(400).json({ error: 'Color must be a hex value like #ff2d6d.' });
    }
    await query('UPDATE accounts SET color = $1 WHERE id = $2', [color, req.account.id]);
    res.json({ ok: true, color });
  } catch (err) {
    next(err);
  }
});

function publicAccount(a) {
  return {
    id: a.id,
    username: a.username,
    email: a.email,
    emailVerified: a.email_verified,
    color: a.color,
    role: a.role,
    createdAt: a.created_at
  };
}

module.exports = router;

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('JWT_SECRET is not set. See .env.example.');
  process.exit(1);
}

const TOKEN_TTL = '7d';

function hashPassword(plain) {
  return bcrypt.hash(plain, 12);
}

function comparePassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

function issueToken(account) {
  return jwt.sign({ sub: account.id }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

/** Reads "Authorization: Bearer <token>", verifies it, and loads the current account row
 *  fresh from the DB (never trusts stale claims like role/ban-status baked into the token). */
async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Not logged in.' });

    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
    }

    const { rows } = await query('SELECT * FROM accounts WHERE id = $1', [payload.sub]);
    if (!rows[0]) return res.status(401).json({ error: 'Account no longer exists.' });

    req.account = rows[0];
    next();
  } catch (err) {
    next(err);
  }
}

function requireModerator(req, res, next) {
  if (!req.account || req.account.role !== 'moderator') {
    return res.status(403).json({ error: 'Moderator access required.' });
  }
  next();
}

module.exports = { hashPassword, comparePassword, issueToken, requireAuth, requireModerator };

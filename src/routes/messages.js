const express = require('express');
const rateLimit = require('express-rate-limit');
const { query } = require('../db');
const { requireAuth } = require('../lib/auth');
const { getClientIp } = require('../lib/ip');
const { getAccountRestriction, getIpRestriction } = require('../lib/restrictions');

const router = express.Router();

const MAX_FILE_BYTES = 5 * 1024 * 1024; // ~5MB, same cap as the original Apps Script version

const postLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20, // 20 messages/minute is generous for real chat, tight enough to blunt flood spam
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'You are sending messages too quickly. Slow down a little.' }
});

/** GET /api/messages/:lobby?since=<lastMessageId> */
router.get('/:lobby', requireAuth, async (req, res, next) => {
  try {
    const lobbyRow = await getLobby(req.params.lobby);
    if (!lobbyRow) return res.status(404).json({ error: 'Lobby not found.' });

    const since = Number(req.query.since) || 0;
    const { rows } = await query(
      `SELECT m.id, m.username, m.color, m.is_mod, m.text, m.created_at,
              f.data_base64 AS file_data, f.name AS file_name, f.mime_type AS file_type
       FROM messages m
       LEFT JOIN files f ON f.id = m.file_id
       WHERE m.lobby_id = $1 AND m.id > $2
       ORDER BY m.id ASC
       LIMIT 200`,
      [lobbyRow.id, since]
    );

    const messages = rows.map(formatMessage);
    const lastId = messages.length > 0 ? messages[messages.length - 1].row : since;
    res.json({ messages, lastRow: lastId });
  } catch (err) {
    next(err);
  }
});

/** POST /api/messages/:lobby  { text, file: { data, name, mimeType } } */
router.post('/:lobby', requireAuth, postLimiter, async (req, res, next) => {
  try {
    const lobbyRow = await getLobby(req.params.lobby);
    if (!lobbyRow) return res.status(404).json({ error: 'Lobby not found.' });

    const ip = getClientIp(req);
    const deviceHash = (req.body.deviceHash || '').toString().slice(0, 128) || null;

    const ipRestriction = await getIpRestriction(ip);
    if (ipRestriction && ipRestriction.action === 'ban') {
      return res.status(403).json({ error: 'This network is banned from chatting.' });
    }
    if (ipRestriction && ipRestriction.action === 'timeout') {
      return res.status(403).json({ error: 'This network is temporarily restricted.' });
    }

    const restriction = await getAccountRestriction(req.account.id);
    if (restriction && restriction.action === 'ban') {
      return res.status(403).json({ error: 'Your account has been banned from the chat.' });
    }
    if (restriction && restriction.action === 'timeout') {
      const minsLeft = Math.max(1, Math.ceil((new Date(restriction.expiresAt).getTime() - Date.now()) / 60000));
      return res.status(403).json({ error: `You are timed out for ${minsLeft} more minute(s).` });
    }

    if (!req.account.email_verified) {
      return res.status(403).json({ error: 'Please verify your email before sending messages.' });
    }

    const text = (req.body.text || '').toString().slice(0, 2000);
    const file = req.body.file;
    let fileId = null;

    if (file && file.data) {
      const approxBytes = Math.ceil((file.data.length * 3) / 4);
      if (approxBytes > MAX_FILE_BYTES) {
        return res.status(400).json({ error: 'File is too large. Please keep uploads under ~5MB.' });
      }
      const { rows } = await query(
        'INSERT INTO files (name, mime_type, data_base64, size_bytes) VALUES ($1, $2, $3, $4) RETURNING id',
        [(file.name || 'file').toString().slice(0, 255), (file.mimeType || 'application/octet-stream').toString().slice(0, 100), file.data, approxBytes]
      );
      fileId = rows[0].id;
    }

    if (!text && !fileId) return res.status(400).json({ error: 'Message is empty.' });

    const isMod = req.account.role === 'moderator';
    const { rows: inserted } = await query(
      `INSERT INTO messages (lobby_id, account_id, username, color, is_mod, text, file_id, ip, device_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, username, color, is_mod, text, created_at`,
      [lobbyRow.id, req.account.id, req.account.username, req.account.color, isMod, text, fileId, ip, deviceHash]
    );

    let fileInfo = null;
    if (fileId) {
      fileInfo = { data: file.data, name: file.name, mimeType: file.mimeType };
    }

    const message = formatMessage({ ...inserted[0], file_data: fileInfo ? fileInfo.data : null, file_name: fileInfo ? fileInfo.name : null, file_type: fileInfo ? fileInfo.mimeType : null });
    res.json({ lastRow: message.row, message });
  } catch (err) {
    next(err);
  }
});

async function getLobby(name) {
  const { rows } = await query('SELECT id, name FROM lobbies WHERE name = $1', [name]);
  return rows[0] || null;
}

function formatMessage(row) {
  return {
    row: row.id,
    timestamp: row.created_at,
    username: row.username,
    color: row.color,
    text: row.text || '',
    isMod: row.is_mod,
    fileUrl: row.file_data ? `data:${row.file_type};base64,${row.file_data}` : '',
    fileName: row.file_name || '',
    fileType: row.file_type || ''
  };
}

module.exports = router;

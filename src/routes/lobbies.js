const express = require('express');
const { query } = require('../db');
const { requireAuth } = require('../lib/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await query('SELECT name FROM lobbies ORDER BY (name = \'Main\') DESC, name ASC');
    res.json({ lobbies: rows.map(r => r.name) });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, async (req, res, next) => {
  try {
    let name = (req.body.name || '').toString().trim();
    if (!name) return res.status(400).json({ error: 'Lobby name cannot be empty.' });
    if (name.length > 90) return res.status(400).json({ error: 'Lobby name is too long.' });

    const existing = await query('SELECT id FROM lobbies WHERE name = $1', [name]);
    if (existing.rows[0]) return res.status(409).json({ error: `A lobby called "${name}" already exists.` });

    await query('INSERT INTO lobbies (name) VALUES ($1)', [name]);
    res.json({ ok: true, name });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

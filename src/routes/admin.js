const express = require('express');
const { query } = require('../db');

const router = express.Router();

/** POST /api/admin/bootstrap-moderator
 *  Header: x-bootstrap-key: <ADMIN_BOOTSTRAP_KEY>
 *  Body:   { username }
 *
 *  Promotes an already-registered account to moderator. Meant to be used exactly once
 *  (by you, the site owner) to create your first moderator account after registering
 *  it normally through /api/auth/register. After that, moderators can promote further
 *  moderators via POST /api/mod/promote.
 */
router.post('/bootstrap-moderator', async (req, res, next) => {
  try {
    const key = req.headers['x-bootstrap-key'];
    if (!process.env.ADMIN_BOOTSTRAP_KEY || key !== process.env.ADMIN_BOOTSTRAP_KEY) {
      return res.status(403).json({ error: 'Invalid bootstrap key.' });
    }

    const username = (req.body.username || '').toString().trim().toLowerCase();
    const { rows } = await query(
      'UPDATE accounts SET role = \'moderator\' WHERE username_lower = $1 RETURNING id, username',
      [username]
    );
    if (!rows[0]) return res.status(404).json({ error: 'No account with that username. Register it first.' });

    res.json({ ok: true, username: rows[0].username });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

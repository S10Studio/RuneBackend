require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const { migrate } = require('./db');
const authRoutes = require('./routes/auth');
const lobbyRoutes = require('./routes/lobbies');
const messageRoutes = require('./routes/messages');
const modRoutes = require('./routes/mod');
const adminRoutes = require('./routes/admin');

const app = express();

// Render sits behind a reverse proxy — this makes req.ip resolve to the real client IP
// (from X-Forwarded-For) instead of Render's internal proxy address.
app.set('trust proxy', true);

app.use(helmet());
app.use(express.json({ limit: '8mb' })); // headroom above the 5MB file cap for base64 overhead

const allowedOrigin = process.env.FRONTEND_URL || '*';
app.use(cors({ origin: allowedOrigin }));

app.get('/', (req, res) => res.json({ ok: true, service: 'rune-backend' }));
app.get('/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/lobbies', lobbyRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/mod', modRoutes);
app.use('/api/admin', adminRoutes);

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

const PORT = process.env.PORT || 3000;

migrate()
  .then(() => {
    app.listen(PORT, () => console.log(`[rune-backend] listening on ${PORT}`));
  })
  .catch((err) => {
    console.error('Failed to run database migration:', err);
    process.exit(1);
  });

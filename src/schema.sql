-- ============================================================
--  RUNE — schema
--  Runs automatically (idempotent) on server startup. See db.js.
-- ============================================================

CREATE TABLE IF NOT EXISTS accounts (
  id                  SERIAL PRIMARY KEY,
  username            VARCHAR(40) NOT NULL,
  username_lower      VARCHAR(40) UNIQUE NOT NULL,
  password_hash       TEXT NOT NULL,
  email               VARCHAR(255) NOT NULL,
  email_verified      BOOLEAN NOT NULL DEFAULT FALSE,
  color               VARCHAR(20) NOT NULL DEFAULT '#ff2d6d',
  role                VARCHAR(20) NOT NULL DEFAULT 'user', -- 'user' | 'moderator'
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_ip          VARCHAR(64),
  created_device_hash VARCHAR(128)
);

CREATE TABLE IF NOT EXISTS email_verifications (
  id          SERIAL PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token       VARCHAR(128) UNIQUE NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS login_events (
  id          SERIAL PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ip          VARCHAR(64) NOT NULL,
  device_hash VARCHAR(128),
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_restrictions (
  id          SERIAL PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  action      VARCHAR(20) NOT NULL, -- 'ban' | 'timeout' | 'lifted'
  expires_at  TIMESTAMPTZ,
  reason      TEXT,
  created_by  INTEGER REFERENCES accounts(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ip_restrictions (
  id          SERIAL PRIMARY KEY,
  ip          VARCHAR(64) NOT NULL,
  action      VARCHAR(20) NOT NULL, -- 'ban' | 'timeout' | 'lifted'
  expires_at  TIMESTAMPTZ,
  reason      TEXT,
  created_by  INTEGER REFERENCES accounts(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fuels the 30-minute same-IP cooldown: one row per account-created / account-banned event.
CREATE TABLE IF NOT EXISTS ip_events (
  id          SERIAL PRIMARY KEY,
  ip          VARCHAR(64) NOT NULL,
  event_type  VARCHAR(30) NOT NULL, -- 'account_created' | 'account_banned'
  account_id  INTEGER REFERENCES accounts(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every device-fingerprint hash ever seen from an account (registration + each login).
CREATE TABLE IF NOT EXISTS device_sightings (
  id          SERIAL PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_hash VARCHAR(128) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Raised automatically when a brand-new device fingerprint matches one already tied to a
-- banned account. Moderators review these in the "Flags" tab of mod.html.
CREATE TABLE IF NOT EXISTS alt_flags (
  id                  SERIAL PRIMARY KEY,
  new_account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  matched_account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_hash         VARCHAR(128) NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed            BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS lobbies (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(90) UNIQUE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS files (
  id           SERIAL PRIMARY KEY,
  name         VARCHAR(255),
  mime_type    VARCHAR(100),
  data_base64  TEXT NOT NULL,
  size_bytes   INTEGER,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id          SERIAL PRIMARY KEY,
  lobby_id    INTEGER NOT NULL REFERENCES lobbies(id) ON DELETE CASCADE,
  account_id  INTEGER NOT NULL REFERENCES accounts(id),
  username    VARCHAR(40) NOT NULL, -- snapshot at send-time, survives later username changes
  color       VARCHAR(20) NOT NULL,
  is_mod      BOOLEAN NOT NULL DEFAULT FALSE,
  text        TEXT,
  file_id     INTEGER REFERENCES files(id),
  ip          VARCHAR(64) NOT NULL,
  device_hash VARCHAR(128),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_messages_lobby_id ON messages (lobby_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_account ON messages (account_id);
CREATE INDEX IF NOT EXISTS idx_account_restrictions_account ON account_restrictions (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ip_restrictions_ip ON ip_restrictions (ip, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ip_events_ip ON ip_events (ip, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_device_sightings_hash ON device_sightings (device_hash);
CREATE INDEX IF NOT EXISTS idx_login_events_account ON login_events (account_id, created_at DESC);

INSERT INTO lobbies (name) VALUES ('Main') ON CONFLICT (name) DO NOTHING;

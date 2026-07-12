# RuneBackend

REST API for [RuneFrontend](https://github.com/S10Studio/RuneFrontend), deployed on
[Render](https://render.com)'s free tier. Replaces the old Google Apps Script + Google
Sheets backend with: accounts, email verification, account/IP bans and timeouts, a
30-minute same-IP account-creation cooldown, device-fingerprint alt-account flagging,
and a moderator message-log viewer.

## 1. Set up a database

Render's free web service has **no persistent disk**, and Render's own free Postgres
**auto-deletes 30 days after creation** — fine for a demo, not for real user accounts.

Instead, use a Postgres database that's free indefinitely:

- **[Supabase](https://supabase.com)** (recommended — free forever tier, 500MB) or
- **[Neon](https://neon.tech)** (free forever tier, generous limits)

Create a project on either, then copy the **connection string** (Supabase: Project
Settings → Database → Connection string → URI. Neon: Dashboard → Connection Details).
You'll paste this into `DATABASE_URL` below. The app creates all its own tables on
first boot — no manual migration step needed.

## 2. Deploy to Render

1. Push this repo to `https://github.com/S10Studio/RuneBackend`.
2. On [Render](https://dashboard.render.com), click **New +** → **Web Service** → connect
   this repo.
3. Runtime: **Node**. Build command: `npm install`. Start command: `npm start`. Plan: **Free**.
4. Under **Environment**, add every variable from [`.env.example`](./.env.example):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Your Supabase/Neon connection string |
   | `DATABASE_SSL` | `true` |
   | `JWT_SECRET` | Any long random string (`openssl rand -hex 32`) |
   | `ADMIN_BOOTSTRAP_KEY` | Another long random string — used once, see step 4 below |
   | `FRONTEND_URL` | Your GitHub Pages URL, e.g. `https://s10studio.github.io/RuneFrontend` |
   | `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM` | Your email provider's SMTP details — see step 3 |
   | `ACCOUNT_COOLDOWN_MINUTES` | `30` (or whatever you'd like) |

5. Deploy. Render gives you a URL like `https://rune-backend.onrender.com` — you'll need
   this for the frontend's `config.js`.

**Free-tier heads up:** the service spins down after 15 minutes with no traffic and takes
~30-60 seconds to wake back up on the next request. The chat frontend will just look like
it's "loading messages…" a little longer the first time someone visits after a quiet
period — this is expected on Render's free plan.

## 3. Set up outgoing email (for verification links)

Any SMTP provider works. Two free options that don't require jumping through Gmail's
app-password/2FA setup:

- **[Resend](https://resend.com)** — free tier, straightforward SMTP credentials.
- **[Brevo](https://www.brevo.com)** (formerly Sendinblue) — free tier, ~300 emails/day.

If you leave `SMTP_HOST` unset, the server logs the verification link to its console
instead of emailing it — useful for testing, not for real users.

## 4. Create your first moderator

Moderator access is a role on an account, not a shared code baked into the page source
(the original app's 6-digit `MOD_CODE` lived in public client-side HTML, which anyone
could read — this version fixes that).

1. Register a normal account through the frontend (or `POST /api/auth/register`).
2. Promote it to moderator:

   ```bash
   curl -X POST https://rune-backend.onrender.com/api/admin/bootstrap-moderator \
     -H "Content-Type: application/json" \
     -H "x-bootstrap-key: YOUR_ADMIN_BOOTSTRAP_KEY" \
     -d '{"username":"your-username"}'
   ```

3. From then on, that moderator can promote others from the mod dashboard (no key needed).

## API overview

| Route | Auth | Purpose |
|---|---|---|
| `POST /api/auth/register` | — | Create account (checks IP ban/timeout, 30-min IP cooldown, device match) |
| `POST /api/auth/verify-email` | — | Confirm an emailed token |
| `POST /api/auth/resend-verification` | user | Re-send the verification email |
| `POST /api/auth/login` | — | Log in, returns a JWT |
| `GET /api/auth/me` | user | Current account info |
| `PATCH /api/auth/me/color` | user | Change chat display color |
| `GET/POST /api/lobbies` | user | List/create lobbies |
| `GET/POST /api/messages/:lobby` | user | Poll for new messages / send one |
| `GET /api/mod/logs` | moderator | Search/browse the full message log |
| `GET /api/mod/users/search` | moderator | Find accounts by username |
| `GET /api/mod/users/:id` | moderator | Account detail: IPs, devices, flags |
| `POST /api/mod/users/:id/ban` \| `/timeout` \| `/unrestrict` | moderator | Account moderation |
| `GET/POST /api/mod/ip/:ip` \| `/ban` \| `/timeout` \| `/unrestrict` | moderator | IP moderation |
| `GET /api/mod/flags` | moderator | Alt-account (device match) review queue |
| `POST /api/mod/promote` | moderator | Promote another account to moderator |

## Local development

```bash
npm install
cp .env.example .env   # fill in DATABASE_URL and JWT_SECRET at minimum
npm start
```

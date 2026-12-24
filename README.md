# Krikbuzz Live

A mobile-first match centre for an always-running cricket demo. The first feature covers ball-by-ball playback, a scoreboard, and ordered WebSocket replay. The public match does not require an account.

## Run locally

Use Node.js 22+, npm, and PostgreSQL. Create a dedicated `krikbuzz` database and a separate PostgreSQL login called `krikbuzz_runtime`. In `psql`, run the following as the database administrator. Enter a generated password when prompted.

```sql
CREATE ROLE krikbuzz_runtime LOGIN;
\password krikbuzz_runtime
```

Set `DATABASE_URL` in `.env` to that login using `.env.example` as a template. Set `DATABASE_MIGRATION_URL` in a separate, ignored `.env.migration` file to a role that owns the database and its application tables. Run the migration before starting the server and on release upgrades. It handles both fresh databases and existing Krikbuzz tables. Set `DATABASE_RUNTIME_ROLE` in `.env.migration` if you use a different runtime login name.

Keep migration credentials out of the deployed application's environment and service account. The server requires the migrated schema and rejects a database login with schema creation permissions, table ownership, or the ability to assign account roles.

```powershell
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run build
npm.cmd start
```

Open `http://127.0.0.1:3001`. For frontend development, run `npm.cmd run dev:server` and `npm.cmd run dev` in separate terminals and open the Vite URL. Add `?preview=1` to use the deterministic frontend preview without PostgreSQL. Its playback and connection controls affect only that tab.

## Browser security headers

The server sends a Content Security Policy for same-origin assets and API calls, with an explicit source for the current host's live WebSocket. It blocks framing and sends `X-Content-Type-Options: nosniff`. Keep production assets local so they load under the policy.

When terminating TLS at a reverse proxy, bind Node to `HOST=127.0.0.1`, set `TRUST_LOOPBACK_PROXY=1`, and have the proxy overwrite `X-Forwarded-Proto` with the connection's actual scheme. The server sends HSTS for HTTPS requests. Use a DNS hostname for browser HSTS enforcement. [MDN HSTS reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security)

## Verify the first feature

With the app running on port 3001, exercise the public API, persisted delivery history, and WebSocket replay with 50 local clients. The test measures fan-out from the time the simulator publishes each committed event.

Each Node process allows up to 512 active live sockets, including up to 256 per IPv4 address or IPv6 /56. In a 30-second window it allows up to 400 upgrade attempts per network and 1,200 total. A rejected upgrade returns `429` and `Retry-After`. The browser staggers reconnects and backs off to at most 30 seconds. The server uses WebSocket heartbeats to release dead connections. When using the trusted loopback proxy, configure it to overwrite `X-Forwarded-For` with the client address. [WebSocket heartbeat guidance](https://github.com/websockets/ws#how-to-detect-and-close-broken-connections)

```powershell
npm.cmd run test:live
$env:KRIKBUZZ_TEST_URL = 'http://127.0.0.1:3001'
$env:KRIKBUZZ_TEST_LIVE = '1'
python tests/test_match_preview.py
```

The browser checks use Python Playwright and Chromium. After a delivery is persisted, the API publishes it to connected clients. A reconnecting browser sends its last sequence number. The server subscribes it before reading missed rows, buffers incoming deliveries during replay, then discards buffered duplicates by sequence number and switches to live delivery. PostgreSQL advisory transaction locking and a state reload serialize simulator writes during overlapping restarts. WebSocket fan-out is still process-local, so run one API instance for a single shared live audience; multiple instances need a shared pub/sub channel.

## Accounts and simulation

The public match is available to guests. `POST /api/auth/signup` accepts `username`, `email`, and `password`, and returns `202` with `{ verificationRequired: true }` for valid submissions regardless of account existence. Submit the emailed six-digit `code` to `POST /api/auth/signup/verify` from the same browser or cookie jar within ten minutes. Successful verification creates the account and returns `{ user }` with an HttpOnly session cookie. `POST /api/auth/login` takes `email` and `password`, plus `code` for admins, and issues the same kind of session.

HTTP clients can use a cookie jar and send `X-Krikbuzz-Request: 1` for authenticated writes. Set `NODE_ENV=production` on the HTTPS deployment to enable the cookie's Secure flag.

To enable signup in production, configure `SIGNUP_SMTP_URL` and `SIGNUP_FROM_EMAIL` with a verified sender and SMTP credentials. The service requires TLS. Existing users can still log in if signup email is unavailable. [Nodemailer SMTP configuration](https://nodemailer.com/smtp)

For development without SMTP, set `HOST=127.0.0.1` and `DEV_SIGNUP_OUTBOX=.local/signup-mail` in `.env`. The local app writes each verification message to that ignored directory. Open the latest JSON message for the address you entered. The file outbox is disabled in production.

Usernames contain 3–30 letters, digits, or underscores, starting with a letter or digit. The server stores them lowercase and rejects duplicates regardless of capitalization. The account header, fan chat, and leaderboard all use the username. Existing accounts keep their current usernames and continue to log in with email and password.

New passwords use 8–128 Unicode characters, counted after NFC normalization. Spaces, emoji, passphrases, and pasting from a password manager are supported. On signup, the server checks the entire password against a bundled common-password list, account-specific values, and [Pwned Passwords](https://haveibeenpwned.com/API/v3#PwnedPasswords). The remote lookup sends only a five-character hash prefix and compares suffixes locally. If the service is unavailable, signup asks the user to retry. Existing passwords keep working at login and have no scheduled expiration.

Signup always creates a fan. To enable admin sign-in, set `ADMIN_MFA_KEY` in the server environment or local `.env` to a stable 32-byte random key in hexadecimal. Generate it with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` in a private terminal. Keep a secure copy of the key. Changing it requires re-enrolling existing admins.

After running `npm run db:migrate`, a database operator can enroll an existing account from the project directory using the same key:

```powershell
npm.cmd run admin:grant -- admin@example.com
```

Run this command privately. Enter the printed setup key as a time-based account in the administrator's authenticator app. Use `--rotate` to replace a lost or compromised setup key. Enrollment and rotation revoke that account's existing sessions. The upgrade also revokes existing admin sessions, so current administrators must enroll before signing in again.

With a correct admin password, login without a code returns `202` and `{ mfaRequired: true }` without issuing a session. Resubmit both credentials with the six-digit code to sign in. Each successful code can be used once, and the server limits attempts. [OWASP MFA guidance](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)

`POST /api/matches/demo/simulate` returns the next persisted delivery and publishes it to live viewers. The server returns `401` for a guest and `403` for a fan. Cookie-authenticated writes include the `X-Krikbuzz-Request: 1` header.

For standalone integration tests, start the app against a dedicated local test database using its restricted runtime login and local signup outbox. In the test terminal, set both `DATABASE_URL` and `DATABASE_MIGRATION_URL` to the test database's owner connection. Use the same test-only `ADMIN_MFA_KEY` as the server and set `KRIKBUZZ_TEST_MAIL` to the outbox directory.

```powershell
npm.cmd run test:auth
$env:KRIKBUZZ_TEST_URL = 'http://127.0.0.1:3001'
$env:KRIKBUZZ_TEST_LIVE = '1'
python tests/test_auth_browser.py
```

## Security events and alerts

The app writes one JSON object per security event to standard error. Each record includes an event name, timestamp and level. The records use internal account and room IDs where relevant. Sign-in failures use a pseudonymous network identifier that changes when the process restarts. The logger excludes passwords, email addresses, verification codes, session credentials, invite tokens and chat text. [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)

The fifth failed sign-in from a network within five minutes emits a warning. Repeated room or invite quota refusals emit one warning per account and action until the quota resets. These warning rules run in the app process. Configure your log collector to route records with `log: security` and `level: warning` to your team's alert destination.

Admin grants and authenticator rotations also write `admin_security_audit` rows in the same database transaction as the change. These records include the target account ID, database operator role and timestamp. Use an authorized database operator to review them. The app's runtime role has no access to that table.

## Over predictions

`POST /api/matches/demo/predictions` takes `{ innings, over, bucket }`. The innings ID increases across demo loops. Over numbers start at one, and the buckets are `0-5`, `6-10`, and `11+`. `GET /api/matches/demo/predictions` returns the current prediction window and the signed-in fan's saved pick. `GET /api/matches/demo/leaderboard` returns up to 20 fans ranked by settled points.

The first delivery locks the over, including a wide or no-ball. The API and simulator use the same queue, and a database constraint enforces one pick per fan per over. The final delivery and settlement commit together. An exact bucket earns 10 points. Either adjacent bucket earns 3 points under our interpretation of “the next one.” A final partial over settles if the innings ends all out.

Run `npm.cmd run test:predictions` and `python tests/test_predictions_browser.py` against the same separate test database setup documented above.

## Fan chat

Set `OPENROUTER_API_KEY` in the server environment or local `.env` to enable message moderation. The server sends only message text to OpenRouter and publishes a message after it passes moderation and is stored. Chat history is readable by guests. Posting requires a fan session or Bearer token, and cookie-authenticated writes include `X-Krikbuzz-Request: 1`.

`GET /api/matches/demo/chat` returns the latest 50 messages. `POST /api/matches/demo/chat` takes `{ text }` and returns `422` for blocked content, `429` when a fan submits more than five messages in ten seconds, and `503` if moderation is unavailable. Match clients can subscribe to chat events with `chat=1` on the existing WebSocket. The release runner tests chat delivery in two browsers while the match is live, using an isolated moderation fixture in CI.

## Invite-only watch rooms

Open **Chat** and choose **Create watch room**. The host can share an invite link that expires after 24 hours. Recipients sign in and choose **Join watch room**. Room membership remains available after the invite expires.

Room members can switch between **Room chat** and **Public chat** while following the match. The composer identifies the audience, and the two tabs track their own drafts and unread counts. Room chat has member-only history. Its moderation request sends the submitted text to OpenRouter and DeepInfra. The request omits member identities, room and invite identifiers, and earlier messages. Text can contain information the sender typed. Successful messages are also stored in Krikbuzz so room members can read them.

Room moderation uses Mistral Small 3.2 on DeepInfra's FP8 route. The app checks OpenRouter's registry for zero data retention eligibility without Safety Retention and caches that policy check for one minute. The request disables fallback providers, response caching and web search. If that route is unavailable or no longer qualifies, room posting returns an error and leaves the message unpublished. [OpenRouter routing policy](https://openrouter.ai/docs/guides/routing/provider-selection) and [DeepInfra data handling](https://deepinfra.com/blog/zero-data-retention-llm-api-providers).

OpenRouter account and workspace settings still affect what OpenRouter can keep. Verify that input/output logging, the data discount, content broadcasts and default plugins are disabled for the key's workspace, then set `PRIVATE_ROOM_MODERATION_VERIFIED=1` in the production environment. Until then, production room posting stops before sending text. OpenRouter documents service metadata and exceptions for flagged content or legal preservation. The registry check uses OpenRouter's published endpoint data. [OpenRouter data collection](https://openrouter.ai/docs/guides/privacy/data-collection) and [OpenRouter logging settings](https://learn.openrouter.ai/courses/what-is-openrouter/manage-your-data).

Each account can create five rooms and 15 additional invite links in separate one-hour windows. The first invite is included when you create a room. These quotas are shared across tabs and stored in PostgreSQL. Existing invites stay valid until their normal expiry. When a quota is full, the app shows when to retry.

## Ask the match

New deliveries persist the striker, batter runs, and extras alongside team totals. `POST /api/matches/demo/ask` takes `{ question }` and returns `{ answer }`. It supports the current innings’ top scorer, score, run rate, and extras. OpenRouter classifies the question into a supported category. The server calculates every figure from PostgreSQL and reports when older deliveries lack batter attribution. The model does not see the stored data or write the answer. Unsupported questions get a scope message. Use the same `OPENROUTER_API_KEY` as fan chat.

## Crowd features and batting challenge

The cheer meter aggregates reactions from the last six deliveries. Each signed-in fan can react once per delivery. The simulator pauses automatically for scheduled demo breaks and opens a poll or trivia question. Guests can see the results. Signed-in fans can answer once per break.

Select **Play** to bat for Mumbai or Bengaluru. Bat up to six deliveries. A swing outside the scoring window or a missed ball ends the round immediately. Both teams keep the runs they earned, and their totals carry over in the current browser. The batting game is available without an account.

## Spoiler-free replay

Select **Spoiler-free replay** on the live scoreboard or open `/?replay=1` to start from the first delivery of the current demo match. If the live connection drops, catch-up starts from the last delivery shown in that tab. **Next delivery** and **Play replay** reveal deliveries in order and update the replay score through the last delivery watched.

The replay view pauses live updates. **Reveal live score** displays the current score separately and keeps the replay at its current delivery. **Go live** returns to the live feed. Manual replay progress is saved in the browser, and an interrupted live session can resume catch-up after reloading the same tab.

## AI ball commentary

Set `AI_COMMENTARY_ENABLED=1` and `OPENROUTER_API_KEY` on the server to turn on continuous commentary. The simulator saves and broadcasts each delivery before a background worker sends its facts to OpenRouter. The model picks one of the server-validated lines that fit that delivery. The worker stores the line and publishes a separate `{ type: "commentary", seq, innings, text }` event to WebSocket clients that request `commentary=1`.

Completed lines appear in REST replay and are also sent on reconnect for balls the browser already saw in the current innings. The worker retries temporary failures, and the original delivery description stays available if the model fails. Continuous commentary is off by default in a fresh local setup; the hosted hackathon demo has it enabled. CI enables it with a simulated provider response that delays the commentary while the score continues to advance.

## Rehearse database recovery

Use a source database populated with synthetic data and a fresh destination database on a separate PostgreSQL instance. The example service names refer to libpq connection profiles for those two databases. Keep real archives in restricted storage and keep database credentials and the existing `ADMIN_MFA_KEY` in your secret store.

```powershell
pg_dump --format=custom --dbname='service=krikbuzz-rehearsal-source' --file=krikbuzz-rehearsal.dump
Get-FileHash -Algorithm SHA256 krikbuzz-rehearsal.dump
pg_restore --single-transaction --exit-on-error --no-owner --no-privileges --dbname='service=krikbuzz-rehearsal-target' krikbuzz-rehearsal.dump
```

Point `DATABASE_MIGRATION_URL` at the restored database owner. Provision a separate restricted runtime role on the destination, then run `npm run db:migrate` to reapply its grants. Point a separate app instance at that role and test login, room membership and messages, the prediction leaderboard, and replay. Record the archive checksum and compare source and restored data before testing new writes. This drill tests a logical restore. Managed backup scheduling and point-in-time recovery have their own checks. [PostgreSQL logical backups](https://www.postgresql.org/docs/18/backup-dump.html)

## Release checks and fan load tests

Set `DATABASE_URL` in the test terminal to the owner of a dedicated local PostgreSQL database whose name ends in `_test`. The owner needs permission to create the temporary restricted login that the test server will use. Then run:

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd audit --omit=dev
python tests/run_ci.py --load
```

The runner starts the built app in production mode on a loopback port, runs the API and Chromium regressions, and then runs 100 and 200 concurrent virtual fans. The load scenarios cover authenticated profile reads, predictions, leaderboard reads, delivery of balls, moderated chat and delayed AI commentary over WebSockets, replay after disconnect, and fan denial on the admin route. They use distinct fixture sessions to measure concurrent fan activity without changing the login throttle. The report includes WebSocket latency measured from server publish to receipt on the same machine, plus API latency. The same release check is configured in `.github/workflows/ci.yml`.

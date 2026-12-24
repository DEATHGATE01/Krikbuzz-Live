# Krikbuzz Live architecture

## System overview

```mermaid
flowchart LR
  Browser[React match centre] <-->|HTTP API and WebSocket| API[Node.js Express API]
  API <-->|Scores, sessions, chat, predictions, replay| DB[(PostgreSQL)]
  API -->|Validated commentary and question category| OR[OpenRouter]
  API -->|Private room text for moderation| Providers[OpenRouter and DeepInfra]
  API -->|Static production assets| Browser
```

The browser serves a React single page application and uses the same origin for JSON APIs and the `/ws` live feed. Express serves the built client from `dist`. PostgreSQL is the durable source of truth for deliveries and application records. OpenRouter is used for public chat moderation, match question classification, and optional ball commentary. Private room moderation uses the configured OpenRouter and DeepInfra route.

## Live match and reconnect flow

1. The demo simulator derives the next delivery from persisted current innings state.
2. A PostgreSQL advisory transaction lock serializes delivery writers across overlapping process restarts. The writer reloads the latest sequence and innings before inserting the next ball and settling an over.
3. After commit, that API process publishes the delivery to its connected WebSocket clients.
4. A browser reconnects with its last seen sequence. The server subscribes first, reads later persisted deliveries, buffers concurrent live events, and removes duplicate sequence numbers before continuing live delivery.
5. AI commentary runs asynchronously. A worker claims pending rows, sends delivery facts to OpenRouter, validates the result against permitted lines, stores it, and publishes a commentary event.

WebSocket subscribers and chat broadcasts are currently process-local. PostgreSQL locking protects simulator sequence integrity during a rolling restart, but it does not broadcast events between multiple long-running API instances. The hosted demo should run a single API instance until a shared pub/sub transport is added.

## Main components

| Component | Responsibility |
| --- | --- |
| `src/` | React screens, match state, playback, replay, game, chat, and client API |
| `server/index.ts` | Express app, WebSocket upgrades, routes, simulator, and process-local event fan-out |
| `server/auth.ts` | Signup, login, password checks, sessions, and admin MFA |
| `server/predictions.ts` | Prediction windows, picks, settlement, and leaderboard data |
| `server/chat.ts` and `server/watch-rooms.ts` | Public chat, private rooms, membership, invitations, and moderation |
| `server/ask.ts` | Match question classification and database-backed answers |
| `server/commentary.ts` | Asynchronous AI commentary queue, retries, persistence, and live events |
| `server/replay.ts` and `server/crowd.ts` | Spoiler-free replay, reactions, breaks, and trivia/polls |
| `server/migrate.ts` | Versioned PostgreSQL schema migration and restricted runtime grants |

## Data and trust boundaries

- PostgreSQL stores users, sessions, balls, predictions, chat, rooms, crowd responses, and audit records. The runtime role is separated from the migration owner.
- Passwords are checked server-side against length rules, common weak choices, account data, and the Pwned Passwords range API. The full password hash is never sent to that service.
- Authenticated cookie writes require same-origin request verification. Sessions use HttpOnly cookies; production HTTPS enables Secure cookies.
- Public match answers are computed by the server from persisted ball data. The language model only classifies a question into a supported category; it does not supply score figures.
- Ball commentary is constrained to server-provided lines based on persisted delivery facts. If AI generation fails, the original delivery description remains.
- Public chat messages are moderated before storage and publication. Private room moderation is fail-closed unless the provider route meets the configured privacy check.
- WebSocket upgrades are rate-limited and capped per process and network. Clients reconnect with backoff and replay from their last sequence.

## Deployment

The hackathon demo runs as a Render Node web service with a managed PostgreSQL database. The service builds with `npm ci --include=dev && npm run build` and starts with `npm start`. Continuous commentary is enabled in the hosted service with server-side environment variables; secrets are not stored in this repository. Free-tier capacity and single-process WebSocket fan-out make this suitable for a demo, not a claim of 100,000 concurrent users.

The repository also contains `deploy/staging.yml` for an AWS staging design in `ap-south-1`, with an EC2 app host, private RDS, and Systems Manager administration. It is a separate staging configuration, not the current public demo deployment.

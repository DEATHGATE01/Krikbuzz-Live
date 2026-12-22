import { createHash, randomBytes } from 'node:crypto'
import { Router, json, type Request, type Response } from 'express'
import type { Pool } from 'pg'
import { chatHistoryLimit, type ChatMessage } from '../src/chat-types'
import type { WatchRoom } from '../src/watch-room-types'
import { moderatedChatText } from './chat'

const roomIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const invitePattern = /^[A-Za-z0-9_-]{43}$/
const inviteExpiry = "statement_timestamp() + interval '24 hours'"

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export async function initializeWatchRooms(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS watch_rooms (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      owner_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40)
    );
    CREATE TABLE IF NOT EXISTS watch_room_members (
      room_id uuid REFERENCES watch_rooms(id) ON DELETE CASCADE,
      user_id integer REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (room_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS watch_room_members_user_idx ON watch_room_members (user_id, room_id);
    CREATE TABLE IF NOT EXISTS watch_room_invites (
      digest text PRIMARY KEY,
      room_id uuid NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_room_invites_room_idx ON watch_room_invites (room_id);
    CREATE TABLE IF NOT EXISTS watch_room_messages (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      room_id uuid NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS watch_room_messages_room_idx ON watch_room_messages (room_id, id);
  `)
}

export function watchRoomRoutes({ pool, matchId, findUser, permitsWrite }: {
  pool: Pool
  matchId: string
  findUser: (request: Request) => Promise<ChatMessage['author'] | null>
  permitsWrite: (request: Request) => boolean
}) {
  const router = Router()
  router.use('/rooms', (_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  function roomUnavailable(response: Response) {
    response.status(404).json({ error: 'Watch room unavailable.' })
  }

  async function authorizedUser(request: Request, response: Response) {
    const user = await findUser(request)
    if (!user) { response.status(401).json({ error: 'Log in to use watch rooms.' }); return null }
    if (request.method === 'POST' && !permitsWrite(request)) {
      response.status(403).json({ error: 'The request could not be verified.' })
      return null
    }
    return user
  }

  async function isMember(roomId: string, userId: number) {
    if (!roomIdPattern.test(roomId)) return false
    const result = await pool.query(
      `SELECT 1 FROM watch_room_members m JOIN watch_rooms r ON r.id = m.room_id
       WHERE r.match_id = $1 AND r.id = $2 AND m.user_id = $3`, [matchId, roomId, userId],
    )
    return Boolean(result.rowCount)
  }

  router.get('/rooms', async (request, response) => {
    const user = await authorizedUser(request, response)
    if (!user) return
    const result = await pool.query<WatchRoom>(
      `SELECT r.id, r.name, r.owner_id = $2 AS owner FROM watch_rooms r
       JOIN watch_room_members m ON m.room_id = r.id WHERE r.match_id = $1 AND m.user_id = $2
       ORDER BY r.name, r.id`, [matchId, user.id],
    )
    response.json({ rooms: result.rows })
  })

  router.post('/rooms', json({ limit: '1kb' }), async (request, response) => {
    const user = await authorizedUser(request, response)
    if (!user) return
    const name = typeof request.body?.name === 'string' ? request.body.name.trim() : ''
    if (!name || [...name].length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
      response.status(400).json({ error: 'Enter a room name of 1–40 characters.' })
      return
    }
    const token = randomBytes(32).toString('base64url')
    const { rows: [{ id, expiresAt }] } = await pool.query<{ id: string; expiresAt: Date }>(
      `WITH room AS (INSERT INTO watch_rooms (match_id, owner_id, name) VALUES ($1, $2, $3) RETURNING id),
       member AS (INSERT INTO watch_room_members (room_id, user_id) SELECT id, $2 FROM room),
       invite AS (INSERT INTO watch_room_invites (digest, room_id, expires_at)
                  SELECT $4, id, ${inviteExpiry} FROM room RETURNING room_id, expires_at)
       SELECT room_id AS id, expires_at AS "expiresAt" FROM invite`, [matchId, user.id, name, digest(token)],
    )
    response.status(201).json({ room: { id, name, owner: true }, invite: { token, expiresAt } })
  })

  router.post('/rooms/join', json({ limit: '1kb' }), async (request, response) => {
    const user = await authorizedUser(request, response)
    if (!user) return
    const token = request.body?.token
    if (typeof token !== 'string' || !invitePattern.test(token)) {
      response.status(400).json({ error: 'The invite link is invalid.' })
      return
    }
    const { rows: [room] } = await pool.query<WatchRoom>(
      `WITH target AS (SELECT r.id, r.name, r.owner_id = $3 AS owner FROM watch_room_invites i
                       JOIN watch_rooms r ON r.id = i.room_id
                       WHERE i.digest = $2 AND i.expires_at > statement_timestamp() AND r.match_id = $1),
       member AS (INSERT INTO watch_room_members (room_id, user_id) SELECT id, $3 FROM target ON CONFLICT DO NOTHING)
       SELECT id, name, owner FROM target`, [matchId, digest(token), user.id],
    )
    if (!room) { response.status(404).json({ error: 'This invite is unavailable or has expired.' }); return }
    response.json({ room })
  })

  router.post('/rooms/:roomId/invites', async (request, response) => {
    const user = await authorizedUser(request, response)
    if (!user) return
    const { roomId } = request.params
    if (!roomIdPattern.test(roomId)) { roomUnavailable(response); return }
    const token = randomBytes(32).toString('base64url')
    const { rows: [invite] } = await pool.query<{ expiresAt: Date }>(
      `INSERT INTO watch_room_invites (digest, room_id, expires_at)
       SELECT $4, id, ${inviteExpiry} FROM watch_rooms
       WHERE match_id = $1 AND id = $2 AND owner_id = $3 RETURNING expires_at AS "expiresAt"`, [matchId, roomId, user.id, digest(token)],
    )
    if (!invite) { roomUnavailable(response); return }
    response.status(201).json({ invite: { token, expiresAt: invite.expiresAt } })
  })

  router.get('/rooms/:roomId/chat', async (request, response) => {
    const user = await authorizedUser(request, response)
    if (!user) return
    const { roomId } = request.params
    if (!await isMember(roomId, user.id)) { roomUnavailable(response); return }
    const { rows } = await pool.query<ChatMessage>(
      `SELECT recent.id, recent.text, recent.created_at AS "createdAt",
              json_build_object('id', u.id, 'username', u.username) AS author
       FROM (SELECT id, user_id, text, created_at FROM watch_room_messages WHERE room_id = $1
             ORDER BY id DESC LIMIT $2) recent JOIN users u ON u.id = recent.user_id ORDER BY recent.id`, [roomId, chatHistoryLimit],
    )
    response.json({ messages: rows })
  })

  router.post('/rooms/:roomId/chat', json({ limit: '8kb' }), async (request, response) => {
    const user = await authorizedUser(request, response)
    if (!user) return
    const { roomId } = request.params
    if (!await isMember(roomId, user.id)) { roomUnavailable(response); return }
    const text = await moderatedChatText(pool, matchId, user.id, request.body?.text, response)
    if (text === null) return
    const { rows: [message] } = await pool.query<{ id: number; text: string; createdAt: Date }>(
      `INSERT INTO watch_room_messages (room_id, user_id, text)
       SELECT room_id, user_id, $3 FROM watch_room_members WHERE room_id = $1 AND user_id = $2
       RETURNING id, text, created_at AS "createdAt"`, [roomId, user.id, text],
    )
    if (!message) { roomUnavailable(response); return }
    response.status(201).json({ message: { ...message, author: { id: user.id, username: user.username } } })
  })

  return router
}

import { Router, json, type Request, type Response } from 'express'
import type { Pool } from 'pg'
import { chatHistoryLimit, maxChatLength, type ChatEvent, type ChatMessage } from '../src/chat-types'
import { isBlockedChat } from './chat-moderation'

export async function initializeChat(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      match_id text NOT NULL REFERENCES matches(id),
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS chat_messages_match_id_idx ON chat_messages (match_id, id);
    CREATE TABLE IF NOT EXISTS chat_attempts (
      match_id text REFERENCES matches(id),
      user_id integer REFERENCES users(id) ON DELETE CASCADE,
      attempts timestamptz[] NOT NULL,
      PRIMARY KEY (match_id, user_id)
    );
  `)
}

export async function moderatedChatText(pool: Pool, matchId: string, userId: number, value: unknown, response: Response) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || [...text].length > maxChatLength || text.includes('\0')) {
    response.status(400).json({ error: `Enter a message of 1–${maxChatLength} characters.` })
    return null
  }

  const attempt = await pool.query(
    `INSERT INTO chat_attempts (match_id, user_id, attempts) VALUES ($1, $2, ARRAY[statement_timestamp()])
     ON CONFLICT (match_id, user_id) DO UPDATE SET attempts = array_append(
       ARRAY(SELECT ts FROM unnest(chat_attempts.attempts) ts WHERE ts > statement_timestamp() - interval '10 seconds'),
       statement_timestamp()
     ) WHERE (SELECT count(*) FROM unnest(chat_attempts.attempts) ts WHERE ts > statement_timestamp() - interval '10 seconds') < 5
     RETURNING user_id`, [matchId, userId],
  )
  if (!attempt.rowCount) {
    response.set('Retry-After', '10').status(429).json({ error: 'You’re sending messages too quickly. Try again shortly.' })
    return null
  }

  let blocked: boolean
  try {
    blocked = await isBlockedChat(text)
  } catch {
    response.status(503).json({ error: 'Chat moderation is temporarily unavailable. Try again shortly.' })
    return null
  }
  if (blocked) {
    response.status(422).json({ error: 'This message was blocked by chat moderation.' })
    return null
  }
  return text
}

export function chatRoutes({ pool, matchId, findUser, permitsWrite, publish }: {
  pool: Pool
  matchId: string
  findUser: (request: Request) => Promise<ChatMessage['author'] | null>
  permitsWrite: (request: Request) => boolean
  publish: (event: ChatEvent) => void
}) {
  const router = Router()
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  router.get('/chat', async (_request, response) => {
    const result = await pool.query<ChatMessage>(
      `SELECT recent.id, recent.text, recent.created_at AS "createdAt",
        json_build_object('id', u.id, 'username', u.username) AS author
       FROM (SELECT id, user_id, text, created_at FROM chat_messages WHERE match_id = $1 ORDER BY id DESC LIMIT $2) recent
       JOIN users u ON u.id = recent.user_id ORDER BY recent.id`, [matchId, chatHistoryLimit],
    )
    response.json({ messages: result.rows })
  })

  router.post('/chat', json({ limit: '8kb' }), async (request, response) => {
    const user = await findUser(request)
    if (!user) { response.status(401).json({ error: 'Log in to join the chat.' }); return }
    if (!permitsWrite(request)) { response.status(403).json({ error: 'The request could not be verified.' }); return }
    const text = await moderatedChatText(pool, matchId, user.id, request.body?.text, response)
    if (text === null) return

    const saved = await pool.query<{ id: number; text: string; createdAt: Date }>(
      'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, text, created_at AS "createdAt"',
      [matchId, user.id, text],
    )
    const { id, createdAt } = saved.rows[0]
    const author = { id: user.id, username: user.username }
    const message = { id, author, text: saved.rows[0].text, createdAt: createdAt.toISOString() }
    publish({ type: 'chat', message })
    response.status(201).json({ message })
  })

  return router
}

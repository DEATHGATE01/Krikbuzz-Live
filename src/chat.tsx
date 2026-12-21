import { useEffect, useRef, useState, type FormEvent } from 'react'
import { maxChatLength, mergeChatMessages, type ChatMessage } from './chat-types'

const displayTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

export function FanChat({ matchId, viewerId, visible, connected, liveMessages, onLogin }: {
  matchId: string
  viewerId: number | undefined
  visible: boolean
  connected: boolean
  liveMessages: ChatMessage[]
  onLogin: (trigger: HTMLButtonElement) => void
}) {
  const path = `/api/matches/${matchId}/chat`
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const text = draft.trim()
  const length = [...text].length
  const latestId = messages.at(-1)?.id

  useEffect(() => {
    const request = new AbortController()
    void fetch(path, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw Error('Chat unavailable')
        const data: { messages: ChatMessage[] } = await response.json()
        if (request.signal.aborted) return
        setMessages((existing) => mergeChatMessages(existing, data.messages))
        setLoaded(true)
        setLoadError(false)
      })
      .catch(() => { if (!request.signal.aborted) setLoadError(true) })
    return () => request.abort()
  }, [path, connected, retry])

  useEffect(() => {
    if (liveMessages.length) setMessages((existing) => mergeChatMessages(existing, liveMessages))
  }, [liveMessages])

  useEffect(() => {
    setDraft('')
    setSendError('')
  }, [viewerId])

  useEffect(() => {
    const element = log.current
    if (visible && element) element.scrollTop = element.scrollHeight
  }, [latestId, visible])

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending || length === 0 || length > maxChatLength) return
    setSending(true)
    setSendError('')
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Krikbuzz-Request': '1' },
        body: JSON.stringify({ text }),
      })
      const result = await response.json()
      if (!response.ok) {
        setSendError(result.error ?? 'Could not send your message. Try again.')
        return
      }
      setMessages((current) => mergeChatMessages(current, [result.message]))
      setDraft('')
    } catch {
      setSendError('Could not send your message. Try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="activity-section chat-panel" id="match-chat" tabIndex={-1} aria-labelledby="chat-title">
      <div className="activity-heading">
        <h2 id="chat-title">Fan chat</h2>
        <span className={`chat-status${connected ? ' connected' : ''}`}>{connected ? 'Live' : 'Connecting…'}</span>
      </div>
      {loadError && <p className="chat-notice" role="alert">Chat history could not be loaded. <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}
      <div className="chat-log" role="log" aria-label="Chat messages" tabIndex={0} ref={log}>
        {messages.length === 0 && !loadError && <p>{loaded ? 'No messages yet.' : 'Loading chat…'}</p>}
        {messages.map(({ id, author, text: body, createdAt }) => (
          <article className="chat-message" key={id}>
            <div className="chat-byline"><strong>{author.name}</strong><span>@{author.username}</span><time dateTime={createdAt}>{displayTime.format(new Date(createdAt))}</time></div>
            <p>{body}</p>
          </article>
        ))}
      </div>
      {viewerId === undefined ? (
        <div className="chat-composer"><button type="button" onClick={(event) => onLogin(event.currentTarget)}>Log in to chat</button></div>
      ) : (
        <form className="chat-composer" onSubmit={(event) => void send(event)}>
          <label htmlFor="chat-message">Message</label>
          <textarea id="chat-message" value={draft} onChange={(event) => setDraft(event.target.value)} disabled={sending} rows={2} aria-describedby="chat-count" />
          {sendError && <p role="alert" className="chat-error">{sendError}</p>}
          <div className="chat-compose-footer">
            <span id="chat-count">{length}/{maxChatLength}</span>
            <button className="primary" type="submit" disabled={sending || length === 0 || length > maxChatLength}>{sending ? 'Sending…' : 'Send message'}</button>
          </div>
        </form>
      )}
    </section>
  )
}

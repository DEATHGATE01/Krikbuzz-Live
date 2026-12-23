import { useEffect, useRef, useState, type FormEvent } from 'react'
import { maxChatLength, mergeChatMessages, type ChatMessage } from './chat-types'

const displayTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

export function ChatConversation({ path, channel, viewerId, visible, connected, liveMessages, labelAudience, onUnread, onLogin }: {
  path: string
  channel: 'public' | 'room'
  viewerId: number | undefined
  visible: boolean
  connected: boolean
  liveMessages?: ChatMessage[]
  labelAudience?: boolean
  onUnread: (count: number) => void
  onLogin: (trigger: HTMLButtonElement) => void
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [seen, setSeen] = useState<number | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const text = draft.trim()
  const length = [...text].length
  const latestId = messages.at(-1)?.id
  const fieldId = `${channel}-chat-message`
  const countId = `${channel}-chat-count`
  const privacyNotice = channel === 'room' ? 'room-chat-privacy' : undefined

  useEffect(() => {
    const request = new AbortController()
    let timer: number | undefined
    async function load() {
      try {
        const response = await fetch(path, { signal: request.signal })
        if (!response.ok) throw Error('Chat unavailable')
        const data: { messages: ChatMessage[] } = await response.json()
        if (request.signal.aborted) return
        setMessages((existing) => mergeChatMessages(existing, data.messages))
        setLoaded(true)
        setLoadError(false)
      } catch {
        if (!request.signal.aborted) setLoadError(true)
      } finally {
        if (channel === 'room' && !request.signal.aborted) timer = window.setTimeout(() => void load(), 2000)
      }
    }
    void load()
    return () => { request.abort(); window.clearTimeout(timer) }
  }, [path, channel, connected, retry])

  useEffect(() => {
    if (liveMessages?.length) setMessages((existing) => mergeChatMessages(existing, liveMessages))
  }, [liveMessages])

  useEffect(() => {
    setDraft('')
    setSendError('')
  }, [viewerId])

  useEffect(() => {
    const element = log.current
    if (visible && element && followLatest.current) element.scrollTop = element.scrollHeight
  }, [latestId, visible])

  useEffect(() => {
    if (loaded && (visible || seen === null)) setSeen(latestId ?? 0)
  }, [latestId, loaded, seen, visible])

  useEffect(() => {
    onUnread(visible || seen === null ? 0 : messages.filter((message) => message.id > seen && message.author.id !== viewerId).length)
  }, [messages, onUnread, seen, viewerId, visible])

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
    <>
      {loadError && <p className="chat-notice" role="alert">Chat history could not be loaded. <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}
      <div className="chat-log" role="log" aria-label={labelAudience ? `${channel === 'room' ? 'Room' : 'Public'} chat messages` : 'Chat messages'} tabIndex={0} ref={log} onScroll={(event) => {
        const element = event.currentTarget
        followLatest.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 32
      }}>
        {messages.length === 0 && !loadError && <p>{loaded ? 'No messages yet.' : 'Loading chat…'}</p>}
        {messages.map(({ id, author, text: body, createdAt }) => (
          <article className="chat-message" key={id}>
            <div className="chat-byline"><strong>@{author.username}</strong><time dateTime={createdAt}>{displayTime.format(new Date(createdAt))}</time></div>
            <p>{body}</p>
          </article>
        ))}
      </div>
      {viewerId === undefined ? (
        <div className="chat-composer"><button type="button" onClick={(event) => onLogin(event.currentTarget)}>Log in to chat</button></div>
      ) : (
        <form className="chat-composer" onSubmit={(event) => void send(event)}>
          <label htmlFor={fieldId}>Message</label>
          <textarea id={fieldId} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={sending} rows={2}
            aria-describedby={privacyNotice ? `${privacyNotice} ${countId}` : countId} />
          {privacyNotice && <p className="chat-privacy" id={privacyNotice}>Room messages are sent to OpenRouter and DeepInfra for moderation.</p>}
          {sendError && <p role="alert" className="chat-error">{sendError}</p>}
          <div className="chat-compose-footer">
            <span id={countId}>{length}/{maxChatLength}</span>
            <button className="primary" type="submit" disabled={sending || length === 0 || length > maxChatLength}>
              {sending ? 'Sending…' : channel === 'room' ? 'Send to room' : labelAudience ? 'Send to public chat' : 'Send message'}
            </button>
          </div>
        </form>
      )}
    </>
  )
}

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChatConversation } from './chat'
import type { ChatMessage } from './chat-types'
import { watchInviteFromHash, type WatchRoom, type WatchRoomInvite } from './watch-room-types'

const headers = { 'Content-Type': 'application/json', 'X-Krikbuzz-Request': '1' }

export function WatchRoomChat({ matchId, viewerId, visible, connected, liveMessages, onLogin }: {
  matchId: string
  viewerId: number | undefined
  visible: boolean
  connected: boolean
  liveMessages: ChatMessage[]
  onLogin: (trigger: HTMLButtonElement) => void
}) {
  const matchPath = `/api/matches/${matchId}`
  const path = `${matchPath}/rooms`
  const selectionKey = `krikbuzz-watch-room:${matchId}:${viewerId}`
  const [rooms, setRooms] = useState<WatchRoom[]>([])
  const [selected, setSelected] = useState(() => {
    try { return sessionStorage.getItem(selectionKey) ?? undefined }
    catch { return undefined }
  })
  const [tab, setTab] = useState<'room' | 'public'>('room')
  const [incomingInvite, setIncomingInvite] = useState(() => watchInviteFromHash(window.location.hash))
  const [invite, setInvite] = useState<WatchRoomInvite>()
  const [newRoom, setNewRoom] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [publicUnread, setPublicUnread] = useState(0)
  const [roomUnread, setRoomUnread] = useState(0)
  const roomTab = useRef<HTMLButtonElement>(null)
  const publicTab = useRef<HTMLButtonElement>(null)
  const linkField = useRef<HTMLInputElement>(null)
  const room = rooms.find(({ id }) => id === selected) ?? rooms[0]
  const showingRoom = Boolean(room && tab === 'room')
  const inviteLink = invite ? new URL(`#watch-room=${invite.token}`, window.location.href.split('#')[0]).href : ''

  useEffect(() => {
    if (!room) return
    try { sessionStorage.setItem(selectionKey, room.id) } catch { /* Room switching still works. */ }
  }, [room, selectionKey])

  useEffect(() => {
    const update = () => setIncomingInvite(watchInviteFromHash(window.location.hash))
    window.addEventListener('hashchange', update)
    window.addEventListener('popstate', update)
    return () => {
      window.removeEventListener('hashchange', update)
      window.removeEventListener('popstate', update)
    }
  }, [])

  useEffect(() => {
    if (viewerId === undefined) return
    const request = new AbortController()
    void fetch(path, { signal: request.signal }).then(async (response) => {
      if (!response.ok) return
      const { rooms: existing }: { rooms: WatchRoom[] } = await response.json()
      if (!request.signal.aborted) setRooms((previous) => [
        ...previous, ...existing.filter(({ id }) => !previous.some((room) => room.id === id)),
      ])
    }).catch(() => undefined)
    return () => request.abort()
  }, [path, viewerId])

  function activate(current: WatchRoom) {
    setRooms((previous) => [current, ...previous.filter(({ id }) => id !== current.id)])
    setSelected(current.id)
    setTab('room')
    setRoomUnread(0)
  }

  async function roomAction(route: string, body?: { name: string } | { token: string }) {
    if (busy) return
    setBusy(true)
    setError('')
    setCopied(false)
    try {
      const response = await fetch(`${path}${route}`, { method: 'POST', headers, body: body && JSON.stringify(body) })
      const result: { room?: WatchRoom; invite?: WatchRoomInvite; error?: string } = await response.json().catch(() => ({}))
      if (!response.ok) throw Error(result.error ?? 'The watch room action failed. Try again.')
      if (result.room) activate(result.room)
      if (result.invite) setInvite(result.invite)
      if (route === '/join') {
        setIncomingInvite(undefined)
        if (watchInviteFromHash(window.location.hash)) window.history.replaceState(window.history.state, '', '#match-chat')
      }
      if (route === '') { setNewRoom(false); setName('') }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The watch room action failed. Try again.')
    } finally { setBusy(false) }
  }

  function beginCreate(trigger: HTMLButtonElement) {
    if (viewerId === undefined) { onLogin(trigger); return }
    setInvite(undefined)
    setNewRoom(!newRoom)
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (name.trim()) void roomAction('', { name: name.trim() })
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteLink)
      setCopied(true)
    } catch { linkField.current?.select() }
  }

  function selectTab(next: 'room' | 'public', focus = false) {
    setTab(next)
    if (focus) (next === 'room' ? roomTab : publicTab).current?.focus()
  }

  return <section className="activity-section chat-panel" id="match-chat" tabIndex={-1} aria-labelledby="chat-title">
    <div className="activity-heading">
      <h2 id="chat-title">Fan chat</h2>
      <span className={`chat-status${connected ? ' connected' : ''}`}>{connected ? 'Live' : 'Connecting…'}</span>
    </div>

    {incomingInvite && <div className="room-invitation">
      <strong>You’re invited to a watch room</strong>
      <button type="button" disabled={busy} onClick={(event) => viewerId === undefined
        ? onLogin(event.currentTarget) : void roomAction('/join', { token: incomingInvite })}>Join watch room</button>
    </div>}

    <div className="room-tools">
      {room && (rooms.length > 1 ? <label>Watch room <select value={room.id} onChange={(event) => {
        const next = rooms.find(({ id }) => id === event.target.value)
        if (next) { setInvite(undefined); activate(next) }
      }}>{rooms.map(({ id, name: title }) => <option key={id} value={id}>{title}</option>)}</select></label>
        : <strong className="room-name">{room.name}</strong>)}
      {room?.owner && <button type="button" disabled={busy} onClick={() => void roomAction(`/${room.id}/invites`)}>Invite friends</button>}
      <button type="button" disabled={busy} aria-expanded={newRoom} onClick={(event) => beginCreate(event.currentTarget)}>{room ? 'New room' : 'Create watch room'}</button>
    </div>

    {newRoom && <form className="room-form" onSubmit={create}>
      <label htmlFor="watch-room-name">Room name</label>
      <div><input id="watch-room-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={40} required />
        <button className="primary" type="submit" disabled={busy || !name.trim()}>Create room</button></div>
    </form>}
    {invite && <div className="room-form">
      <label htmlFor="watch-room-invite">Invite link</label>
      <div><input ref={linkField} id="watch-room-invite" readOnly value={inviteLink} onClick={(event) => event.currentTarget.select()} />
        <button type="button" onClick={() => void copyInvite()}>Copy invite</button></div>
      <div className="room-invite-status"><p>{copied ? 'Invite copied.' : `Expires ${new Date(invite.expiresAt).toLocaleString()}.`}</p>
        <button type="button" onClick={() => setInvite(undefined)}>Hide invite link</button></div>
    </div>}
    {error && <p className="chat-error" role="alert">{error}</p>}

    {room && <div className="room-tabs" role="tablist" aria-label="Chat audience" onKeyDown={(event) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        selectTab(showingRoom ? 'public' : 'room', true)
      }
    }}>
      <button ref={roomTab} type="button" id="watch-room-tab" role="tab" aria-label={roomUnread ? `Room chat ${roomUnread} unread` : undefined} aria-selected={showingRoom} tabIndex={showingRoom ? 0 : -1} aria-controls="watch-room-panel" onClick={() => selectTab('room')}>
        Room chat {roomUnread > 0 && <small aria-hidden="true">{roomUnread}</small>}
      </button>
      <button ref={publicTab} type="button" id="watch-public-tab" role="tab" aria-label={publicUnread ? `Public chat ${publicUnread} unread` : undefined} aria-selected={!showingRoom} tabIndex={showingRoom ? -1 : 0} aria-controls="watch-public-panel" onClick={() => selectTab('public')}>
        Public chat {publicUnread > 0 && <small aria-hidden="true">{publicUnread}</small>}
      </button>
    </div>}

    {room && <div id="watch-room-panel" role="tabpanel" aria-labelledby="watch-room-tab" hidden={!showingRoom}>
      <ChatConversation key={room.id} path={`${path}/${room.id}/chat`} channel="room" viewerId={viewerId} visible={visible && showingRoom} connected={connected} labelAudience onUnread={setRoomUnread} onLogin={onLogin} />
    </div>}
    <div id="watch-public-panel" role={room ? 'tabpanel' : undefined} aria-labelledby={room ? 'watch-public-tab' : undefined} hidden={showingRoom}>
      <ChatConversation path={`${matchPath}/chat`} channel="public" viewerId={viewerId} visible={visible && !showingRoom} connected={connected} liveMessages={liveMessages} labelAudience={Boolean(room)} onUnread={setPublicUnread} onLogin={onLogin} />
    </div>
  </section>
}

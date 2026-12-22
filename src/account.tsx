import { useEffect, useRef, useState, type FormEvent } from 'react'
import { maximumPasswordLength, minimumPasswordLength, passwordLengthError } from './password-policy'

export type User = { id: number; email: string; username: string; role: 'fan' | 'admin' }
export type AuthMode = 'login' | 'signup'

const requestHeaders = { 'X-Krikbuzz-Request': '1' }

export function AccountControls({ mode, onOpen, onModeChange, onDismiss, onSessionChange }: {
  mode: AuthMode | null
  onOpen: (mode: AuthMode, trigger: HTMLButtonElement) => void
  onModeChange: (mode: AuthMode | null) => void
  onDismiss: () => void
  onSessionChange: (user: User | null) => void
}) {
  const [user, setUser] = useState<User | null>(null)
  const [checking, setChecking] = useState(true)
  const [accountNotice, setAccountNotice] = useState('')
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    const request = new AbortController()
    void fetch('/api/auth/me', { signal: request.signal })
      .then(async (response) => {
        if (response.ok) {
          const data: { user: User } = await response.json()
          if (!request.signal.aborted) {
            setUser(data.user)
            onSessionChange(data.user)
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!request.signal.aborted) setChecking(false)
      })
    return () => request.abort()
  }, [onSessionChange])

  async function signOut() {
    setSigningOut(true)
    setAccountNotice('')
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', headers: requestHeaders })
      if (!response.ok) throw new Error('Sign-out failed')
      setUser(null)
      onSessionChange(null)
      setAccountNotice('Signed out.')
    } catch {
      setAccountNotice('Could not sign out. Try again.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <div className="account-controls" aria-busy={checking}>
      <span className="account-notice" role="status">{accountNotice}</span>
      {user ? (
        <>
          <span className="account-name" title={`@${user.username}`}>@{user.username}</span>
          <button type="button" disabled={signingOut} onClick={() => void signOut()}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
        </>
      ) : (
        <>
          <button type="button" disabled={checking} onClick={(event) => onOpen('login', event.currentTarget)}>Log in</button>
          <button className="join" type="button" disabled={checking} onClick={(event) => onOpen('signup', event.currentTarget)}>Sign up</button>
        </>
      )}
      {mode && <AuthDialog mode={mode} onModeChange={onModeChange} onDismiss={onDismiss} onSuccess={(account) => {
        setUser(account)
        onSessionChange(account)
        setAccountNotice('')
        onModeChange(null)
      }} />}
    </div>
  )
}

function AuthDialog({ mode, onModeChange, onDismiss, onSuccess }: {
  mode: AuthMode
  onModeChange: (mode: AuthMode) => void
  onDismiss: () => void
  onSuccess: (user: User) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [mfaRequired, setMfaRequired] = useState(false)
  const [pendingEmail, setPendingEmail] = useState('')
  const signup = mode === 'signup'

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => { dialog?.close(); pending.current?.abort() }
  }, [])

  function dismiss() {
    ref.current?.close()
    onDismiss()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const fields = new FormData(event.currentTarget)
    const lengthError = signup && !pendingEmail ? passwordLengthError(String(fields.get('password') ?? '')) : null
    if (lengthError) {
      setError(lengthError)
      return
    }
    const request = new AbortController()
    pending.current = request
    setError('')
    setBusy(true)
    try {
      const response = await fetch(`/api/auth/${pendingEmail ? 'signup/verify' : mode}`, {
        method: 'POST',
        headers: { ...requestHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(fields)),
        signal: request.signal,
      })
      const data = await response.json()
      if (request.signal.aborted) return
      if (signup && !pendingEmail && response.status === 202 && data.verificationRequired === true) {
        setPasswordVisible(false)
        setPendingEmail(String(fields.get('email')).trim())
      } else if (response.status === 202 && data.mfaRequired === true) {
        setPasswordVisible(false)
        setMfaRequired(true)
      } else if (response.ok && data.user) onSuccess(data.user)
      else setError(data.error ?? 'Could not complete the request. Try again.')
    } catch {
      if (!request.signal.aborted) setError('The account service is unavailable. Try again.')
    } finally {
      pending.current = null
      if (!request.signal.aborted) setBusy(false)
    }
  }

  return (
    <dialog ref={ref} className="auth-dialog" aria-labelledby="auth-title" onCancel={(event) => {
      event.preventDefault()
      dismiss()
    }}>
      <h2 id="auth-title">{pendingEmail ? 'Check your email' : signup ? 'Create your fan account' : mfaRequired ? 'Verify admin sign-in' : 'Log in to Krikbuzz Live'}</h2>
      {pendingEmail ? (
        <form key="verify-email" onSubmit={(event) => void submit(event)} aria-busy={busy}>
          <p>Enter the code sent to <strong>{pendingEmail}</strong>. It expires in 10 minutes.</p>
          <p>If the email doesn’t arrive, wait a minute before requesting another code.</p>
          <label>Email code
            <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus />
          </label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify email'}</button>
          <button className="auth-switch" type="button" disabled={busy} onClick={() => {
            setError('')
            setPendingEmail('')
          }}>Back to signup</button>
        </form>
      ) : <form key={mode} onSubmit={(event) => void submit(event)} aria-busy={busy}>
        {signup && <label>Username<input name="username" autoComplete="off" autoFocus autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={30} pattern="[A-Za-z0-9][A-Za-z0-9_]{2,29}" aria-describedby="username-hint" /></label>}
        {signup && <p id="username-hint">Use 3–30 letters, numbers, or underscores. Start with a letter or number.</p>}
        <label>Email<input name="email" type="email" autoComplete="username" autoFocus={!signup} required maxLength={254} /></label>
        <div className="password-field">
          <label>Password<input id="account-password" name="password" type={passwordVisible ? 'text' : 'password'} autoComplete={signup ? 'new-password' : 'current-password'} required aria-describedby={signup ? 'password-hint' : undefined} /></label>
          <button className="password-visibility" type="button" aria-controls="account-password" onClick={() => setPasswordVisible((visible) => !visible)}>{passwordVisible ? 'Hide password' : 'Show password'}</button>
        </div>
        {mfaRequired && !signup && (
          <label>Authenticator code
            <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus />
          </label>
        )}
        {signup && <p id="password-hint">Use {minimumPasswordLength}–{maximumPasswordLength} characters. Spaces are allowed. A unique passphrase or a password manager works well.</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>{busy ? (signup ? 'Sending code…' : 'Logging in…') : (signup ? 'Send verification code' : mfaRequired ? 'Verify and log in' : 'Log in')}</button>
      </form>}
      <button className="auth-switch" type="button" disabled={busy} onClick={() => {
        setError('')
        setPasswordVisible(false)
        setMfaRequired(false)
        setPendingEmail('')
        onModeChange(signup ? 'login' : 'signup')
      }}>{signup ? 'Already have an account? Log in' : 'New here? Sign up'}</button>
      <button className="auth-close" type="button" aria-label="Close account form" onClick={dismiss}>×</button>
    </dialog>
  )
}

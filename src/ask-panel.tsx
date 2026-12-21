import { useState, type FormEvent } from 'react'
import { maxMatchQuestionLength } from './match-question'

export function AskMatch({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const text = question.trim()
  const length = [...text].length

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text || length > maxMatchQuestionLength || pending) return
    setPending(true)
    setError('')
    setAnswer('')
    try {
      const response = await fetch(`/api/matches/${matchId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text }),
      })
      const data = await response.json()
      if (response.ok && typeof data.answer === 'string') setAnswer(data.answer)
      else setError(typeof data.error === 'string' ? data.error : 'The match answer is unavailable. Try again.')
    } catch {
      setError('The match answer is unavailable. Try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="panel ask-panel" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <p>Ask about the current innings.</p>
      <form onSubmit={(event) => void ask(event)}>
        <label htmlFor="match-question">Your question</label>
        <textarea id="match-question" rows={2} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Who is the top scorer?" disabled={pending} aria-describedby="match-question-length" />
        <div className="chat-compose-footer">
          <span id="match-question-length">{length}/{maxMatchQuestionLength}</span>
          <button className="primary" type="submit" disabled={!text || length > maxMatchQuestionLength || pending}>{pending ? 'Checking match data…' : 'Ask'}</button>
        </div>
      </form>
      {error && <p className="chat-error" role="alert">{error}</p>}
      {answer && <p className="match-answer" role="status">{answer}</p>}
    </section>
  )
}

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { maxMatchQuestionLength } from './match-question'

const suggestedQuestions = [
  'Who is the top scorer?',
  'What is the run rate?',
]
const unavailable = 'The match answer is unavailable. Try again.'

type Reply = { question: string } & (
  { status: 'pending' } | { status: 'answered'; answer: string } | { status: 'failed'; error: string }
)

export function AskMatch({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('')
  const [reply, setReply] = useState<Reply>()
  const activeRequest = useRef<AbortController | null>(null)
  const pending = reply?.status === 'pending'
  const length = [...question.trim()].length

  useEffect(() => () => activeRequest.current?.abort(), [])

  async function ask(value: string) {
    const text = value.trim()
    if (!text || [...text].length > maxMatchQuestionLength || activeRequest.current) return
    const request = new AbortController()
    activeRequest.current = request
    setReply({ question: text, status: 'pending' })
    try {
      const response = await fetch(`/api/matches/${matchId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text }),
        signal: request.signal,
      })
      const data = await response.json()
      if (request.signal.aborted) return
      if (response.ok && typeof data.answer === 'string') setReply({ question: text, status: 'answered', answer: data.answer })
      else setReply({ question: text, status: 'failed', error: typeof data.error === 'string' ? data.error : unavailable })
    } catch {
      if (!request.signal.aborted) setReply({ question: text, status: 'failed', error: unavailable })
    } finally {
      activeRequest.current = null
    }
  }

  function submitQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void ask(question)
  }

  return (
    <section className="activity-section ask-panel" id="match-ask" tabIndex={-1} aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <p>Ask about the current innings.</p>
      <div className="ask-suggestions" role="group" aria-label="Suggested match questions">
        {suggestedQuestions.map((suggestion) => <button key={suggestion} type="button" aria-disabled={pending} onClick={() => void ask(suggestion)}>{suggestion}</button>)}
      </div>
      <form onSubmit={submitQuestion}>
        <label htmlFor="match-question">Your question</label>
        <div className="question-composer">
          <textarea id="match-question" rows={2} value={question} onChange={(event) => setQuestion(event.target.value)} aria-describedby="match-question-length" />
          <div className="chat-compose-footer">
            <span id="match-question-length">{length}/{maxMatchQuestionLength}</span>
            <button className="primary" type="submit" disabled={!length || length > maxMatchQuestionLength || pending}>Ask</button>
          </div>
        </div>
      </form>
      {reply && <div className="ask-result">
        <p className="asked-question">{reply.question}</p>
        {reply.status === 'pending' && <p className="ask-pending" role="status">Checking match data…</p>}
        {reply.status === 'failed' && <>
          <p className="chat-error" role="alert">{reply.error}</p>
          <button type="button" onClick={() => void ask(reply.question)}>Retry question</button>
        </>}
        {reply.status === 'answered' && <p className="match-answer" role="status">{reply.answer}</p>}
      </div>}
    </section>
  )
}

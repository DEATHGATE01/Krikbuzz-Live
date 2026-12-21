import { useRef, useState, type FormEvent } from 'react'
import { maxMatchQuestionLength } from './match-question'

const suggestedQuestions = [
  { label: 'Top scorer', question: 'Who is the top scorer?' },
  { label: 'Run rate', question: 'What is the run rate?' },
]

export function AskMatch({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const questionField = useRef<HTMLTextAreaElement>(null)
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
    <section className="activity-section ask-panel" id="match-ask" tabIndex={-1} aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <p>Ask about the current innings.</p>
      <div className="ask-suggestions" role="group" aria-label="Suggested match questions">
        {suggestedQuestions.map(({ label, question }) => <button key={question} type="button" disabled={pending} onClick={() => {
          setQuestion(question)
          questionField.current?.focus()
        }}>{label}</button>)}
      </div>
      <form onSubmit={(event) => void ask(event)}>
        <label htmlFor="match-question">Your question</label>
        <div className="question-composer">
          <textarea ref={questionField} id="match-question" rows={2} value={question} onChange={(event) => setQuestion(event.target.value)} disabled={pending} aria-describedby="match-question-length" />
          <div className="chat-compose-footer">
            <span id="match-question-length">{length}/{maxMatchQuestionLength}</span>
            <button className="primary" type="submit" disabled={!text || length > maxMatchQuestionLength || pending}>{pending ? 'Checking match data…' : 'Ask'}</button>
          </div>
        </div>
      </form>
      {error && <p className="chat-error" role="alert">{error}</p>}
      {answer && <p className="match-answer" role="status">{answer}</p>}
    </section>
  )
}

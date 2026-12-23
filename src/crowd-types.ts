export const reactions = [
  { id: 'cheer', emoji: '🙌', label: 'Cheer' },
  { id: 'fire', emoji: '🔥', label: 'On fire' },
  { id: 'clap', emoji: '👏', label: 'Applause' },
  { id: 'tense', emoji: '😬', label: 'Tense' },
] as const

export type Reaction = typeof reactions[number]['id']

export const breakQuestions = {
  strategic: { label: 'Strategic timeout', kind: 'poll', question: 'What should the batting side do next?', options: ['Attack', 'Rotate the strike', 'Protect wickets'] },
  drinks: { label: 'Drinks break', kind: 'trivia', question: 'How many legal balls make up an over?', options: ['Five', 'Six', 'Eight'] },
  rain: { label: 'Simulated rain delay', kind: 'trivia', question: 'How many runs does a clean hit over the boundary score?', options: ['Four', 'Five', 'Six'] },
} as const

export type BreakKind = keyof typeof breakQuestions
export type MatchBreak = {
  seq: number
  kind: BreakKind
  endsAt: string
  totals: number[]
  myVote: number | null
  correct: number | null
}

export type CrowdSnapshot = {
  seq: number
  counts: Partial<Record<Reaction, number>>
  myReaction: Reaction | null
  matchBreak: MatchBreak | null
}

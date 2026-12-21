export type Ball = {
  type: 'ball'
  seq: number
  innings: number
  runs: number
  legal: boolean
  wicket: boolean
  label: string
  commentary: string
  batter?: string | null
  batterRuns?: number | null
  extras?: number | null
  aiCommentary?: string | null
  commentaryPending?: boolean
  publishedAt?: number
}

export type CommentaryEvent = { type: 'commentary'; seq: number; innings: number; text: string | null }

const deliveries: Omit<Ball, 'type' | 'seq' | 'innings'>[] = [
  { runs: 0, legal: true, wicket: false, label: '0', commentary: 'Iyer blocks the opening delivery into the off side.' },
  { runs: 4, legal: true, wicket: false, label: '4', commentary: 'Iyer drives through cover for the first boundary.' },
  { runs: 1, legal: true, wicket: false, label: '1', commentary: 'A single down to third brings Rao on strike.' },
  { runs: 1, legal: false, wicket: false, label: 'Wd', commentary: 'Wide down leg. Mumbai add one and the ball is bowled again.' },
  { runs: 0, legal: true, wicket: true, label: 'W', commentary: 'Rao edges behind. Bengaluru take the first wicket.' },
  { runs: 1, legal: true, wicket: false, label: '1', commentary: 'Shah gets off the mark with a push to mid-on.' },
  { runs: 6, legal: true, wicket: false, label: '6', commentary: 'Iyer pulls the last ball of the over into the stands.' },
  { runs: 2, legal: true, wicket: false, label: '2', commentary: 'Shah works the ball into the gap and comes back for two.' },
  { runs: 0, legal: true, wicket: false, label: '0', commentary: 'Shah finds the cover fielder. Dot ball.' },
  { runs: 4, legal: true, wicket: false, label: '4', commentary: 'Shah cuts past point. Four more for Mumbai.' },
  { runs: 1, legal: false, wicket: false, label: 'Nb', commentary: 'The bowler oversteps. One extra run and a free hit coming.' },
  { runs: 6, legal: true, wicket: false, label: '6', commentary: 'Shah sends the free hit straight over long-on.' },
  { runs: 1, legal: true, wicket: false, label: '1', commentary: 'Shah guides a single to deep backward point.' },
  { runs: 0, legal: true, wicket: true, label: 'W', commentary: 'Iyer holes out to deep midwicket to end the over.' },
  { runs: 1, legal: true, wicket: false, label: '1', commentary: 'Merchant starts the new over with a single into the leg side.' },
  { runs: 4, legal: true, wicket: false, label: '4', commentary: 'Shah finds the gap at extra cover and the ball races away.' },
]

export const previewBalls: Ball[] = deliveries.map((delivery, index) => ({
  ...delivery,
  type: 'ball',
  seq: index + 1,
  innings: 1,
}))

export const initialDeliveryCount = 10

export function scoreMatch(balls: Ball[]) {
  let runs = 0
  let wickets = 0
  let legalBalls = 0

  const timeline = balls.map((ball) => {
    const over = Math.floor(legalBalls / 6)
    const ballInOver = (legalBalls % 6) + 1
    runs += ball.runs
    wickets += Number(ball.wicket)
    legalBalls += Number(ball.legal)
    return { ...ball, over, delivery: `${over}.${ballInOver}` }
  })

  return {
    runs,
    wickets,
    legalBalls,
    overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
    runRate: legalBalls === 0 ? '—' : ((runs * 6) / legalBalls).toFixed(2),
    timeline,
  }
}

import type { Ball } from '../src/match'

const lineups = [
  ['Iyer', 'Rao', 'Shah', 'Merchant', 'Pawar', 'Patil', 'Rane', 'Naik', 'Desai', 'Gokhale', 'Joshi'],
  ['Gowda', 'Shetty', 'Reddy', 'Hegde', 'Bhat', 'Kulkarni', 'Prakash', 'Kumar', 'Ravi', 'Suresh', 'Murthy'],
]

type BattingState = { striker: number; nonStriker: number; nextBatter: number; legalBalls: number }

export const openingPair: BattingState = { striker: 0, nonStriker: 1, nextBatter: 2, legalBalls: 0 }

export function attributeDelivery(ball: Ball, state: BattingState): Ball {
  const lineup = lineups[(ball.innings - 1) % 2]
  const batterRuns = ball.legal ? ball.runs : 0
  return { ...ball, batter: lineup[state.striker], batterRuns, extras: ball.runs - batterRuns }
}

export function advanceBatting(state: BattingState, ball: Ball): BattingState {
  const batterRuns = ball.batterRuns ?? (ball.legal ? ball.runs : 0)
  const legalBalls = state.legalBalls + Number(ball.legal)
  const bringsInBatter = ball.wicket && state.nextBatter < lineups[0].length
  const striker = bringsInBatter ? state.nextBatter : state.striker
  const switchEnds = (batterRuns % 2 !== 0) !== (ball.legal && legalBalls % 6 === 0)
  return {
    striker: switchEnds ? state.nonStriker : striker,
    nonStriker: switchEnds ? striker : state.nonStriker,
    nextBatter: state.nextBatter + Number(bringsInBatter),
    legalBalls,
  }
}

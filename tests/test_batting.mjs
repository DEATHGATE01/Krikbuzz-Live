import assert from 'node:assert/strict'
import { advanceBatting, attributeDelivery, openingPair } from '../server/batting.ts'
import { answerFromBalls } from '../server/ask.ts'
import { previewBalls } from '../src/match.ts'

let state = openingPair
const innings = previewBalls.map((sample) => {
  const ball = attributeDelivery(sample, state)
  state = advanceBatting(state, ball)
  return ball
})
assert.deepEqual(innings.slice(0, 8).map(({ batter }) => batter), ['Iyer', 'Iyer', 'Iyer', 'Rao', 'Rao', 'Shah', 'Iyer', 'Shah'])
assert.deepEqual(innings.filter(({ legal }) => !legal).map(({ batterRuns, extras }) => [batterRuns, extras]), [[0, 1], [0, 1]])
assert.ok(innings.every(({ runs, batterRuns, extras }) => runs === batterRuns + extras))
assert.deepEqual(innings.reduce(advanceBatting, openingPair), state)
assert.equal(attributeDelivery({ ...previewBalls[0], innings: 2 }, openingPair).batter, 'Gowda')
assert.equal(answerFromBalls('extras', innings), 'This innings has 2 extras.')
assert.match(answerFromBalls('top_scorer', innings), /Shah leads with 15 runs/)
assert.match(answerFromBalls('top_scorer', [previewBalls[0], ...innings.slice(1)]), /Earlier deliveries lack batter data/)
assert.match(answerFromBalls('top_scorer', previewBalls), /team totals only/)
const tie = [{ ...innings[1], batterRuns: 4 }, { ...innings[1], batter: 'Rao', batterRuns: 4 }]
assert.equal(answerFromBalls('top_scorer', tie), 'Iyer and Rao are tied on 4 runs in the current innings.')
console.log('Batting passed: strike rotation, boundary and extra attribution, restart reconstruction, tied leaders, and legacy data.')

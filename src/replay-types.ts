import type { Ball } from './match'

export type ReplayWindow = { start: number; end: number }
export type ReplayPage = { window: ReplayWindow; balls: Ball[]; finished: boolean }
export type LiveScore = { innings: number; runs: number; wickets: number; overs: string }

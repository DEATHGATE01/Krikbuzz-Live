export const buckets = ['0-5', '6-10', '11+'] as const
export type Bucket = (typeof buckets)[number]
export type PredictionWindow = { innings: number; over: number }
export type PredictionStatus = {
  window: PredictionWindow | null
  prediction: { bucket: Bucket } | null
  signedIn: boolean
}
export type Leader = { userId: number; name: string; username: string; points: number }

export function bucketFor(runs: number): Bucket {
  if (runs <= 5) return buckets[0]
  if (runs <= 10) return buckets[1]
  return buckets[2]
}

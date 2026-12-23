export type WatchRoom = { id: string; name: string; owner: boolean }
export type WatchRoomInvite = { token: string; expiresAt: string }

export function watchInviteFromHash(hash: string) {
  return /^#watch-room=([A-Za-z0-9_-]{43})$/.exec(hash)?.[1]
}

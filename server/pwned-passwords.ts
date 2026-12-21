import { createHash } from 'node:crypto'

export async function isPwnedPassword(password: string, fetchRange = fetch) {
  // SHA-1 is the format of the HIBP range API. Account passwords are stored using Argon2id.
  const hash = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase()
  const prefix = hash.slice(0, 5)
  const suffix = hash.slice(5)
  const response = await fetchRange(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { 'Add-Padding': 'true' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (response.status !== 200) throw new Error('Password breach screening is unavailable.')

  const entries = (await response.text()).trim().split(/\r?\n/)
  let found = false
  for (const entry of entries) {
    const match = /^([0-9A-F]{35}):(\d+)$/i.exec(entry)
    if (!match) throw new Error('Invalid password breach screening response.')
    if (match[1].toUpperCase() === suffix && Number(match[2]) > 0) found = true
  }
  return found
}

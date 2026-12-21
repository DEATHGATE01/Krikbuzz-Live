import { createHash } from 'node:crypto'

const breached = createHash('sha1').update('synthetic pwned test phrase').digest('hex').toUpperCase()
const actualFetch = globalThis.fetch

globalThis.fetch = (url, options) => {
  if (typeof url !== 'string' || !url.startsWith('https://api.pwnedpasswords.com/range/')) {
    return actualFetch(url, options)
  }
  const prefix = url.slice(-5)
  if (!/^[0-9A-F]{5}$/.test(prefix) || options?.headers?.['Add-Padding'] !== 'true') {
    throw new Error('Unexpected password range lookup.')
  }
  const body = prefix === breached.slice(0, 5)
    ? `${breached.slice(5)}:12\r\n`
    : `${'0'.repeat(35)}:0\r\n`
  return Promise.resolve(new Response(body))
}

import assert from 'node:assert/strict'
import { isBlockedChat } from '../server/chat-moderation.ts'

const fetchOriginal = globalThis.fetch
const oldNow = Date.now
const oldKey = process.env.OPENROUTER_API_KEY
const oldEnvironment = process.env.NODE_ENV
const oldVerification = process.env.PRIVATE_ROOM_MODERATION_VERIFIED
const route = { model_id: 'mistralai/mistral-small-3.2-24b-instruct', tag: 'deepinfra/fp8', safety_retention: false }
let registry = [route]
let registryStatus = 200
let replyProvider = 'DeepInfra'
let now = 1_000_000
let checks = 0
const deliveries = []

Date.now = () => now
process.env.OPENROUTER_API_KEY = 'private-room-test-fixture'
globalThis.fetch = async (url, options) => {
  if (url === 'https://openrouter.ai/api/v1/endpoints/zdr') {
    checks++
    assert.equal(options.body, undefined)
    assert.equal(options.headers, undefined)
    return Response.json({ data: registry }, { status: registryStatus })
  }
  assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
  const body = JSON.parse(options.body)
  deliveries.push(body)
  assert.deepEqual(body.provider, {
    require_parameters: true, only: [route.tag], allow_fallbacks: false, zdr: true, data_collection: 'deny',
  })
  assert.equal(options.headers['X-OpenRouter-Cache'], 'false')
  assert.equal(body.service_tier, 'default')
  assert.deepEqual(body.plugins, [{ id: 'web', enabled: false }])
  assert.equal(body.tools, undefined)
  assert.equal(body.messages.length, 2)
  assert.deepEqual(JSON.parse(body.messages[1].content), { message: 'Friendly synthetic cricket fixture' })
  return Response.json({
    model: route.model_id, provider: replyProvider,
    choices: [{ message: { content: '{"value":false}' } }],
  })
}

try {
  const classify = () => isBlockedChat('Friendly synthetic cricket fixture', 'room')
  process.env.NODE_ENV = 'production'
  process.env.PRIVATE_ROOM_MODERATION_VERIFIED = '0'
  await assert.rejects(classify, /workspace settings are unverified/)
  assert.equal(checks, 0)
  assert.equal(deliveries.length, 0)
  process.env.PRIVATE_ROOM_MODERATION_VERIFIED = '1'
  assert.deepEqual(await Promise.all([classify(), classify()]), [false, false])
  assert.equal(checks, 1)
  assert.equal(deliveries.length, 2)

  now += 60_001
  registry = [{ ...route, safety_retention: true }]
  await assert.rejects(classify, /route is unavailable/)
  assert.equal(deliveries.length, 2)

  now += 60_001
  registryStatus = 503
  await assert.rejects(classify, /route is unavailable/)
  assert.equal(deliveries.length, 2)

  now += 60_001
  registry = [route]
  registryStatus = 200
  replyProvider = 'Unexpected provider'
  await assert.rejects(classify, /Unexpected private moderation route/)
  assert.equal(deliveries.length, 3)
} finally {
  globalThis.fetch = fetchOriginal
  Date.now = oldNow
  if (oldKey === undefined) delete process.env.OPENROUTER_API_KEY
  else process.env.OPENROUTER_API_KEY = oldKey
  if (oldEnvironment === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = oldEnvironment
  if (oldVerification === undefined) delete process.env.PRIVATE_ROOM_MODERATION_VERIFIED
  else process.env.PRIVATE_ROOM_MODERATION_VERIFIED = oldVerification
}

console.log('Private moderation passed for message-only routing, response-cache opt-out, policy changes and registry outages.')

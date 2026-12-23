const roomRoute = {
  model: 'mistralai/mistral-small-3.2-24b-instruct',
  provider: 'DeepInfra',
  tag: 'deepinfra/fp8',
}
type RegistryEndpoint = { model_id?: string; tag?: string; safety_retention?: boolean }
let roomEligibility: { expiresAt: number; check: Promise<boolean> } | undefined

async function checkRoomRoute() {
  const response = await fetch('https://openrouter.ai/api/v1/endpoints/zdr', {
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) return false
  const { data }: { data?: RegistryEndpoint[] } = await response.json()
  return Array.isArray(data) && data.some(endpoint =>
    endpoint?.model_id === roomRoute.model && endpoint.tag === roomRoute.tag && endpoint.safety_retention === false,
  )
}

function roomRouteEligible() {
  const now = Date.now()
  if (!roomEligibility || now >= roomEligibility.expiresAt) {
    roomEligibility = { expiresAt: now + 60_000, check: checkRoomRoute().catch(() => false) }
  }
  return roomEligibility.check
}

export async function classifyWithOpenRouter({ name, policy, input, valueSchema, privateRoom = false }: {
  name: string
  policy: string
  input: Record<string, string>
  valueSchema: { type: 'boolean' } | { type: 'string'; enum: readonly string[] }
  privateRoom?: boolean
}): Promise<unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw Error('OpenRouter is unavailable')
  if (privateRoom && process.env.NODE_ENV === 'production' && process.env.PRIVATE_ROOM_MODERATION_VERIFIED !== '1') {
    throw Error('Private moderation workspace settings are unverified')
  }
  if (privateRoom && !await roomRouteEligible()) throw Error('Private moderation route is unavailable')

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(privateRoom ? { 'X-OpenRouter-Cache': 'false' } : {}),
    },
    body: JSON.stringify({
      model: privateRoom ? roomRoute.model : 'google/gemini-2.5-flash-lite',
      provider: privateRoom ? {
        require_parameters: true, only: [roomRoute.tag], allow_fallbacks: false, zdr: true, data_collection: 'deny',
      } : { require_parameters: true },
      ...(privateRoom ? { service_tier: 'default', plugins: [{ id: 'web', enabled: false }] } : {}),
      max_tokens: 32,
      temperature: 0,
      messages: [{ role: 'system', content: policy }, { role: 'user', content: JSON.stringify(input) }],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name, strict: true,
          schema: { type: 'object', properties: { value: valueSchema }, required: ['value'], additionalProperties: false },
        },
      },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw Error('OpenRouter is unavailable')
  const result = await response.json()
  if (privateRoom && (result.provider !== roomRoute.provider || result.model !== roomRoute.model)) {
    throw Error('Unexpected private moderation route')
  }
  const content = result.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw Error('OpenRouter returned no decision')
  const decision: unknown = JSON.parse(content)
  if (!decision || typeof decision !== 'object' || !('value' in decision) || Object.keys(decision).length !== 1) {
    throw Error('Invalid OpenRouter decision')
  }
  return decision.value
}

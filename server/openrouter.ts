export async function classifyWithOpenRouter({ name, policy, input, valueSchema }: {
  name: string
  policy: string
  input: Record<string, string>
  valueSchema: { type: 'boolean' } | { type: 'string'; enum: readonly string[] }
}): Promise<unknown> {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw Error('OpenRouter is unavailable')

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'google/gemini-2.5-flash-lite',
      provider: { require_parameters: true },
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
  const content = result.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw Error('OpenRouter returned no decision')
  const decision: unknown = JSON.parse(content)
  if (!decision || typeof decision !== 'object' || !('value' in decision) || Object.keys(decision).length !== 1) {
    throw Error('Invalid OpenRouter decision')
  }
  return decision.value
}

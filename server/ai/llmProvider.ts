export type LlmProviderKind = 'ollama' | 'openai' | 'gemini'

export type LlmToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type LlmToolCall = {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: LlmToolCall[] }
  | { role: 'tool'; toolCallId: string; toolName: string; content: string }

export type LlmTurnResult = {
  content: string
  toolCalls: LlmToolCall[]
  provider: LlmProviderKind
  model: string
}

export class ToolsNotSupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolsNotSupportedError'
  }
}

export type ActiveLlmConfig = {
  provider: LlmProviderKind
  model: string
  baseUrl: string
  apiKey?: string
}

export function getActiveLlmConfig(): ActiveLlmConfig {
  const rawProvider = (process.env.LLM_PROVIDER ?? 'ollama').trim().toLowerCase()
  const ollamaBaseUrl = (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '')
  const ollamaModel = (process.env.OLLAMA_MODEL ?? 'qwen2.5:3b').trim()

  if (rawProvider === 'openai' && process.env.OPENAI_API_KEY?.trim()) {
    return {
      provider: 'openai',
      model: (process.env.OPENAI_MODEL ?? 'gpt-4o-mini').trim(),
      baseUrl: (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, ''),
      apiKey: process.env.OPENAI_API_KEY.trim(),
    }
  }

  if (rawProvider === 'gemini' && process.env.GEMINI_API_KEY?.trim()) {
    return {
      provider: 'gemini',
      model: (process.env.GEMINI_MODEL ?? 'gemini-2.5-flash').trim(),
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: process.env.GEMINI_API_KEY.trim(),
    }
  }

  return {
    provider: 'ollama',
    model: ollamaModel,
    baseUrl: ollamaBaseUrl,
  }
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return {}
    }
  }
  return {}
}

/**
 * Some small local models (like 3B models) occasionally emit a JSON tool call in text
 * instead of populating Ollama's structured `tool_calls` array. Extract it safely if valid.
 */
function extractInlineJsonToolCalls(
  content: string,
  allowedToolNames: Set<string>,
): { toolCalls: LlmToolCall[]; cleanedContent: string } {
  const trimmed = content.trim()
  if (!trimmed) return { toolCalls: [], cleanedContent: content }

  const candidateBlocks: string[] = []
  const fencedRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fencedRegex.exec(trimmed)) !== null) {
    candidateBlocks.push(match[1].trim())
  }
  if (!candidateBlocks.length && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    candidateBlocks.push(trimmed)
  }

  const extracted: LlmToolCall[] = []
  for (const block of candidateBlocks) {
    try {
      const parsed = JSON.parse(block) as unknown
      const items = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of items) {
        if (!item || typeof item !== 'object') continue
        const obj = item as Record<string, unknown>
        const name = typeof obj.name === 'string' ? obj.name : typeof obj.tool === 'string' ? obj.tool : ''
        if (name && allowedToolNames.has(name)) {
          extracted.push({
            id: `inline_${Date.now()}_${extracted.length}`,
            name,
            arguments: safeParseJsonObject(obj.arguments ?? obj.parameters ?? obj.args ?? {}),
          })
        }
      }
    } catch {
      // Not a JSON tool block
    }
  }

  return {
    toolCalls: extracted,
    cleanedContent: extracted.length ? '' : content,
  }
}

async function callOllamaChat(
  config: ActiveLlmConfig,
  messages: LlmMessage[],
  tools: LlmToolDefinition[],
): Promise<LlmTurnResult> {
  const ollamaMessages = messages.map(msg => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        content: msg.content,
        tool_name: msg.toolName,
      }
    }
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      return {
        role: 'assistant',
        content: msg.content || '',
        tool_calls: msg.toolCalls.map(tc => ({
          function: {
            name: tc.name,
            arguments: tc.arguments,
          },
        })),
      }
    }
    return { role: msg.role, content: msg.content }
  })

  const body: Record<string, unknown> = {
    model: config.model,
    stream: false,
    messages: ollamaMessages,
    options: {
      temperature: 0.2,
    },
  }

  if (tools.length > 0) {
    body.tools = tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }))
  }

  const response = await fetch(`${config.baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const details = await response.text()
    if (
      tools.length > 0 &&
      response.status === 400 &&
      /does not support tools|tool/i.test(details)
    ) {
      throw new ToolsNotSupportedError(`Le modèle Ollama ${config.model} ne prend pas en charge le tool-calling natif.`)
    }
    throw new Error(`Ollama a répondu avec le statut ${response.status}: ${details.slice(0, 300)}`)
  }

  const data = (await response.json()) as {
    message?: {
      content?: string
      tool_calls?: Array<{
        id?: string
        function?: { name?: string; arguments?: unknown }
      }>
    }
  }

  const allowedNames = new Set(tools.map(t => t.name))
  const rawCalls = data.message?.tool_calls ?? []
  let toolCalls: LlmToolCall[] = rawCalls
    .filter(tc => tc.function?.name && allowedNames.has(tc.function.name))
    .map((tc, idx) => ({
      id: tc.id || `ollama_call_${Date.now()}_${idx}`,
      name: tc.function!.name!,
      arguments: safeParseJsonObject(tc.function!.arguments),
    }))

  let content = (data.message?.content ?? '').trim()

  if (!toolCalls.length && tools.length > 0 && content) {
    const inline = extractInlineJsonToolCalls(content, allowedNames)
    if (inline.toolCalls.length) {
      toolCalls = inline.toolCalls
      content = inline.cleanedContent
    }
  }

  return {
    content,
    toolCalls,
    provider: 'ollama',
    model: config.model,
  }
}

async function callOpenAiCompatibleChat(
  config: ActiveLlmConfig,
  messages: LlmMessage[],
  tools: LlmToolDefinition[],
): Promise<LlmTurnResult> {
  const openAiMessages = messages.map(msg => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content,
      }
    }
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      return {
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
      }
    }
    return { role: msg.role, content: msg.content }
  })

  const body: Record<string, unknown> = {
    model: config.model,
    temperature: 0.2,
    messages: openAiMessages,
  }

  if (tools.length > 0) {
    body.tools = tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }))
    body.tool_choice = 'auto'
  }

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const details = await response.text()
    throw new Error(`Le fournisseur OpenAI-compatible a répondu avec le statut ${response.status}: ${details.slice(0, 300)}`)
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null
        tool_calls?: Array<{
          id?: string
          function?: { name?: string; arguments?: string }
        }>
      }
    }>
  }

  const choice = data.choices?.[0]?.message
  const allowedNames = new Set(tools.map(t => t.name))
  const toolCalls: LlmToolCall[] = (choice?.tool_calls ?? [])
    .filter(tc => tc.function?.name && allowedNames.has(tc.function.name))
    .map((tc, idx) => ({
      id: tc.id || `openai_call_${Date.now()}_${idx}`,
      name: tc.function!.name!,
      arguments: safeParseJsonObject(tc.function!.arguments),
    }))

  return {
    content: (choice?.content ?? '').trim(),
    toolCalls,
    provider: 'openai',
    model: config.model,
  }
}

function cleanSchemaForGemini(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema
  if (Array.isArray(schema)) return schema.map(cleanSchemaForGemini)
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === '$schema' || key === 'additionalProperties' || key === 'default') continue
    out[key] = cleanSchemaForGemini(value)
  }
  return out
}

async function callGeminiChat(
  config: ActiveLlmConfig,
  messages: LlmMessage[],
  tools: LlmToolDefinition[],
): Promise<LlmTurnResult> {
  const systemText = messages
    .filter(m => m.role === 'system')
    .map(m => m.content)
    .join('\n\n')

  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = []
  for (const msg of messages) {
    if (msg.role === 'system') continue
    if (msg.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: msg.content }] })
    } else if (msg.role === 'assistant') {
      const parts: unknown[] = []
      if (msg.content) parts.push({ text: msg.content })
      for (const tc of msg.toolCalls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: tc.arguments } })
      }
      if (parts.length) contents.push({ role: 'model', parts })
    } else if (msg.role === 'tool') {
      let parsedResp: Record<string, unknown>
      try {
        const parsed = JSON.parse(msg.content) as unknown
        parsedResp = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : { result: parsed }
      } catch {
        parsedResp = { result: msg.content }
      }
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: msg.toolName, response: parsedResp } }],
      })
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: { temperature: 0.2 },
  }
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] }
  }
  if (tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: tools.map(t => ({
          name: t.name,
          description: t.description,
          parameters: cleanSchemaForGemini(t.parameters),
        })),
      },
    ]
  }

  const url = `${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey ?? '')}`
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const details = await response.text()
    throw new Error(`Gemini a répondu avec le statut ${response.status}: ${details.slice(0, 300)}`)
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string
          functionCall?: { name?: string; args?: Record<string, unknown> }
        }>
      }
    }>
  }

  const parts = data.candidates?.[0]?.content?.parts ?? []
  const allowedNames = new Set(tools.map(t => t.name))
  const textParts: string[] = []
  const toolCalls: LlmToolCall[] = []

  for (const part of parts) {
    if (part.text) textParts.push(part.text)
    if (part.functionCall?.name && allowedNames.has(part.functionCall.name)) {
      toolCalls.push({
        id: `gemini_call_${Date.now()}_${toolCalls.length}`,
        name: part.functionCall.name,
        arguments: safeParseJsonObject(part.functionCall.args),
      })
    }
  }

  return {
    content: textParts.join('\n').trim(),
    toolCalls,
    provider: 'gemini',
    model: config.model,
  }
}

export async function chatWithLlm(
  messages: LlmMessage[],
  tools: LlmToolDefinition[],
  config = getActiveLlmConfig(),
): Promise<LlmTurnResult> {
  if (config.provider === 'openai') {
    return callOpenAiCompatibleChat(config, messages, tools)
  }
  if (config.provider === 'gemini') {
    return callGeminiChat(config, messages, tools)
  }
  return callOllamaChat(config, messages, tools)
}

export type LlmHealthStatus = {
  ok: boolean
  status: 'ready' | 'model_missing' | 'unavailable'
  provider: LlmProviderKind
  model: string
  embedModel: string | null
  message: string
}

export async function checkLlmHealth(config = getActiveLlmConfig()): Promise<LlmHealthStatus> {
  if (config.provider === 'openai' || config.provider === 'gemini') {
    return {
      ok: Boolean(config.apiKey),
      status: config.apiKey ? 'ready' : 'unavailable',
      provider: config.provider,
      model: config.model,
      embedModel: null,
      message: config.apiKey
        ? `MCP prêt · ${config.provider === 'gemini' ? 'Gemini' : 'OpenAI'} (${config.model})`
        : `Clé API manquante pour ${config.provider}.`,
    }
  }

  try {
    const response = await fetch(`${config.baseUrl}/api/tags`, { signal: AbortSignal.timeout(4_000) })
    if (!response.ok) {
      return {
        ok: false,
        status: 'unavailable',
        provider: 'ollama',
        model: config.model,
        embedModel: null,
        message: `MCP actif, mais Ollama a répondu ${response.status}.`,
      }
    }

    const result = (await response.json()) as { models?: Array<{ name: string }> }
    const installed = (result.models ?? []).map(m => m.name)
    const available = installed.some(name => name === config.model || name.startsWith(`${config.model}:`))
    const embedCandidates = [
      process.env.OLLAMA_EMBED_MODEL?.trim(),
      'nomic-embed-text',
      'mxbai-embed-large',
      'bge-m3',
    ].filter((x): x is string => Boolean(x && x !== 'none' && x !== 'false'))
    const embedModel =
      embedCandidates.find(cand => installed.some(name => name === cand || name.startsWith(`${cand}:`))) ?? null

    return {
      ok: available,
      status: available ? 'ready' : 'model_missing',
      provider: 'ollama',
      model: config.model,
      embedModel,
      message: available
        ? `MCP prêt · Ollama ${config.model}${embedModel ? ' + RAG vectoriel' : ''}`
        : `MCP prêt, mais le modèle Ollama ${config.model} n’est pas téléchargé (exécutez : ollama pull ${config.model}).`,
    }
  } catch {
    return {
      ok: false,
      status: 'unavailable',
      provider: 'ollama',
      model: config.model,
      embedModel: null,
      message: 'MCP actif, mais Ollama est inaccessible sur le poste local.',
    }
  }
}

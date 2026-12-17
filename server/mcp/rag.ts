import { createHash } from 'node:crypto'
import type { ReferenceDocument } from './types.js'

const FRENCH_STOP_WORDS = new Set([
  'les', 'des', 'une', 'pour', 'dans', 'avec', 'sur', 'par', 'que', 'qui', 'est', 'sont',
  'comment', 'quel', 'quels', 'quelle', 'quelles', 'combien', 'cette', 'fait', 'avoir',
  'etre', 'nous', 'vous', 'mon', 'ton', 'son', 'nos', 'vos', 'leurs', 'plus', 'tout',
  'tous', 'toute', 'toutes', 'aux', 'mais', 'donc', 'alors', 'comme', 'aussi', 'entre',
  'apres', 'avant', 'sans', 'sous', 'chez', 'vers', 'elle', 'elles', 'ils', 'lui', 'leur',
  'tres', 'peu', 'bien', 'mal', 'oui', 'non', 'pas', 'deja', 'encore', 'quand', 'quoi',
  'etre', 'ete', 'etait', 'sera', 'peut', 'doit', 'faut', 'faire', 'voir', 'aller', 'dire',
])

export function normalizeFrench(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-FR')
}

function lightFrenchStem(token: string): string {
  if (token.length <= 4) return token
  if (token.endsWith('ements') && token.length > 8) return token.slice(0, -6)
  if (token.endsWith('ement') && token.length > 7) return token.slice(0, -5)
  if (token.endsWith('ations') && token.length > 8) return token.slice(0, -6)
  if (token.endsWith('ation') && token.length > 7) return token.slice(0, -5)
  if (token.endsWith('eurs') && token.length > 6) return token.slice(0, -4)
  if (token.endsWith('eur') && token.length > 5) return token.slice(0, -3)
  if (token.endsWith('aux') && token.length > 5) return `${token.slice(0, -3)}al`
  if (token.endsWith('eaux') && token.length > 6) return token.slice(0, -1)
  if (token.endsWith('es') && token.length > 5) return token.slice(0, -2)
  if (token.endsWith('s') && token.length > 4) return token.slice(0, -1)
  if (token.endsWith('er') && token.length > 5) return token.slice(0, -2)
  return token
}

export function tokenizeFrench(text: string): string[] {
  const rawTokens = normalizeFrench(text).match(/[a-z0-9]{2,}/g) ?? []
  const result: string[] = []
  for (const token of rawTokens) {
    if (FRENCH_STOP_WORDS.has(token)) continue
    result.push(lightFrenchStem(token))
  }
  return result
}

function trigrams(text: string): Set<string> {
  const clean = normalizeFrench(text).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
  const out = new Set<string>()
  if (clean.length < 3) return out
  for (let i = 0; i <= clean.length - 3; i += 1) {
    out.add(clean.slice(i, i + 3))
  }
  return out
}

export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a)
  const tb = trigrams(b)
  if (!ta.size || !tb.size) return 0
  let intersection = 0
  for (const gram of ta) {
    if (tb.has(gram)) intersection += 1
  }
  return (2 * intersection) / (ta.size + tb.size)
}

export type DocumentChunk = {
  id: string
  documentName: string
  documentPath: string
  section: string
  chunkIndex: number
  text: string
  tokens: string[]
  uploadedAt: string
}

export function chunkDocument(doc: ReferenceDocument, maxChunkChars = 850, overlapChars = 140): DocumentChunk[] {
  const raw = (doc.inlineText ?? '').trim()
  if (!raw) return []

  const paragraphs = raw
    .split(/\n\s*\n+/)
    .map(p => p.trim())
    .filter(Boolean)

  const chunks: DocumentChunk[] = []
  let currentSection = 'Contenu général'
  let buffer = ''
  let chunkIndex = 0

  const flush = () => {
    const trimmed = buffer.trim()
    if (!trimmed) return
    chunks.push({
      id: `${doc.path}#${chunkIndex}`,
      documentName: doc.name,
      documentPath: doc.path,
      section: currentSection,
      chunkIndex,
      text: trimmed,
      tokens: tokenizeFrench(`${doc.name} ${currentSection} ${trimmed}`),
      uploadedAt: doc.uploadedAt,
    })
    chunkIndex += 1
    buffer = trimmed.length > overlapChars ? trimmed.slice(trimmed.length - overlapChars) : ''
  }

  for (const para of paragraphs) {
    const headingMatch = para.match(/^(?:#{1,4}\s+(.+)|\[Feuille:\s*([^\]]+)\]|(\d+(?:\.\d+)*[.)]\s+.{3,80}))$/)
    if (headingMatch && para.length <= 120) {
      if (buffer.trim().length > 160) flush()
      currentSection = (headingMatch[1] || headingMatch[2] || headingMatch[3] || currentSection).trim()
    }

    if (para.length > maxChunkChars) {
      if (buffer.trim()) flush()
      let start = 0
      while (start < para.length) {
        const end = Math.min(start + maxChunkChars, para.length)
        const slice = para.slice(start, end).trim()
        if (slice) {
          chunks.push({
            id: `${doc.path}#${chunkIndex}`,
            documentName: doc.name,
            documentPath: doc.path,
            section: currentSection,
            chunkIndex,
            text: slice,
            tokens: tokenizeFrench(`${doc.name} ${currentSection} ${slice}`),
            uploadedAt: doc.uploadedAt,
          })
          chunkIndex += 1
        }
        if (end >= para.length) break
        start = Math.max(0, end - overlapChars)
      }
      buffer = ''
      continue
    }

    if (buffer.length + para.length + 2 > maxChunkChars && buffer.trim()) {
      flush()
    }
    buffer = buffer ? `${buffer}\n\n${para}` : para
  }

  if (buffer.trim()) flush()
  return chunks
}

// --- Optional Ollama Embedding Engine with LRU Cache ---

const embeddingCache = new Map<string, number[]>()
const MAX_EMBEDDING_CACHE = 800
let cachedEmbedModelStatus: { checkedAt: number; model: string | null } | null = null

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function detectAvailableEmbedModel(ollamaBaseUrl: string): Promise<string | null> {
  const configured = process.env.OLLAMA_EMBED_MODEL?.trim()
  if (configured === 'none' || configured === 'false') return null

  const now = Date.now()
  if (cachedEmbedModelStatus && now - cachedEmbedModelStatus.checkedAt < 120_000) {
    return cachedEmbedModelStatus.model
  }

  try {
    const response = await fetch(`${ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(2_500) })
    if (!response.ok) {
      cachedEmbedModelStatus = { checkedAt: now, model: null }
      return null
    }
    const data = (await response.json()) as { models?: Array<{ name: string }> }
    const installed = (data.models ?? []).map(m => m.name)

    const candidates = configured
      ? [configured]
      : ['nomic-embed-text', 'mxbai-embed-large', 'bge-m3', 'all-minilm']

    for (const candidate of candidates) {
      const match = installed.find(name => name === candidate || name.startsWith(`${candidate}:`))
      if (match) {
        cachedEmbedModelStatus = { checkedAt: now, model: match }
        return match
      }
    }
  } catch {
    // Ollama offline or unreachable: silently stick to BM25
  }

  cachedEmbedModelStatus = { checkedAt: now, model: null }
  return null
}

async function embedTextsWithOllama(
  ollamaBaseUrl: string,
  model: string,
  texts: string[],
): Promise<Array<number[] | null>> {
  const results: Array<number[] | null> = new Array(texts.length).fill(null)
  const missingIndices: number[] = []
  const missingInputs: string[] = []

  texts.forEach((text, index) => {
    const key = `${model}:${hashText(text)}`
    const cached = embeddingCache.get(key)
    if (cached) {
      results[index] = cached
    } else {
      missingIndices.push(index)
      missingInputs.push(text.slice(0, 2_000))
    }
  })

  if (!missingInputs.length) return results

  try {
    const response = await fetch(`${ollamaBaseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({ model, input: missingInputs }),
    })

    if (!response.ok) return results
    const data = (await response.json()) as { embeddings?: number[][] }
    if (!Array.isArray(data.embeddings)) return results

    data.embeddings.forEach((vector, idx) => {
      const originalIndex = missingIndices[idx]
      if (originalIndex !== undefined && Array.isArray(vector) && vector.length > 0) {
        results[originalIndex] = vector
        const cacheKey = `${model}:${hashText(texts[originalIndex])}`
        if (embeddingCache.size >= MAX_EMBEDDING_CACHE) {
          const oldest = embeddingCache.keys().next().value
          if (oldest) embeddingCache.delete(oldest)
        }
        embeddingCache.set(cacheKey, vector)
      }
    })
  } catch {
    // Embedding failure degrades gracefully to BM25
  }

  return results
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom > 0 ? dot / denom : 0
}

export type RagSearchHit = {
  documentName: string
  section: string
  chunkIndex: number
  score: number
  bm25Score: number
  semanticScore?: number
  excerpt: string
  uploadedAt: string
}

export type RagSearchResult = {
  mode: 'hybrid' | 'bm25'
  embedModel?: string
  totalDocuments: number
  indexedChunks: number
  hits: RagSearchHit[]
}

export async function searchKnowledgeBaseHybrid(options: {
  documents: ReferenceDocument[]
  query: string
  documentNameFilter?: string
  topK?: number
  ollamaBaseUrl?: string
}): Promise<RagSearchResult> {
  const {
    documents,
    query,
    documentNameFilter,
    topK = 6,
    ollamaBaseUrl = (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, ''),
  } = options

  const filterNorm = documentNameFilter ? normalizeFrench(documentNameFilter) : ''
  const scopedDocs = filterNorm
    ? documents.filter(doc => normalizeFrench(doc.name).includes(filterNorm))
    : documents

  const allChunks = scopedDocs.flatMap(doc => chunkDocument(doc))
  if (!allChunks.length) {
    return {
      mode: 'bm25',
      totalDocuments: scopedDocs.length,
      indexedChunks: 0,
      hits: [],
    }
  }

  const queryTokens = [...new Set(tokenizeFrench(query))]
  const queryNorm = normalizeFrench(query).trim()

  // Compute Okapi BM25 across chunks
  const N = allChunks.length
  const avgDocLen = allChunks.reduce((sum, c) => sum + c.tokens.length, 0) / Math.max(1, N)
  const docFreq = new Map<string, number>()
  for (const chunk of allChunks) {
    const unique = new Set(chunk.tokens)
    for (const token of unique) {
      docFreq.set(token, (docFreq.get(token) ?? 0) + 1)
    }
  }

  const k1 = 1.5
  const b = 0.75

  const bm25Scored = allChunks.map(chunk => {
    const tf = new Map<string, number>()
    for (const t of chunk.tokens) {
      tf.set(t, (tf.get(t) ?? 0) + 1)
    }

    let score = 0
    for (const term of queryTokens) {
      const freq = tf.get(term) ?? 0
      if (freq > 0) {
        const df = docFreq.get(term) ?? 0
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
        score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * chunk.tokens.length) / Math.max(1, avgDocLen))))
      } else {
        // Prefix match fallback for French morphological variants
        for (const [docToken, docTf] of tf.entries()) {
          if (term.length >= 4 && (docToken.startsWith(term) || term.startsWith(docToken))) {
            score += 0.35 * Math.min(docTf, 3)
            break
          }
        }
      }
    }

    // Exact phrase & section heading boost
    const normChunk = normalizeFrench(chunk.text)
    if (queryNorm.length >= 4 && normChunk.includes(queryNorm)) {
      score += 3.0
    }
    if (queryTokens.length && normalizeFrench(chunk.section).includes(queryTokens[0])) {
      score += 0.8
    }

    // Light trigram fallback when BM25 is zero
    if (score === 0 && queryNorm.length >= 4) {
      const tri = trigramSimilarity(queryNorm, chunk.text.slice(0, 400))
      if (tri >= 0.14) score = tri * 2
    }

    return { chunk, bm25Score: score }
  })

  const bm25Ranked = [...bm25Scored].sort((a, bItem) => bItem.bm25Score - a.bm25Score)

  // Try optional semantic embedding reranking via Ollama if an embedding model is installed
  const embedModel = await detectAvailableEmbedModel(ollamaBaseUrl)
  if (embedModel && allChunks.length <= 150) {
    const candidatePool = bm25Ranked.slice(0, Math.min(40, allChunks.length))
    const vectors = await embedTextsWithOllama(ollamaBaseUrl, embedModel, [
      query,
      ...candidatePool.map(item => `${item.chunk.documentName} - ${item.chunk.section}\n${item.chunk.text}`),
    ])

    const queryVec = vectors[0]
    if (queryVec) {
      const withSemantic = candidatePool.map((item, idx) => {
        const vec = vectors[idx + 1]
        const semanticScore = vec ? cosineSimilarity(queryVec, vec) : 0
        return { ...item, semanticScore }
      })

      const semanticOrder = [...withSemantic].sort((a, bItem) => bItem.semanticScore - a.semanticScore)
      const semanticRankMap = new Map(semanticOrder.map((item, idx) => [item.chunk.id, idx + 1]))

      const fused = withSemantic
        .map((item, bm25Idx) => {
          const bm25Rank = bm25Idx + 1
          const semRank = semanticRankMap.get(item.chunk.id) ?? withSemantic.length
          const rrf = (item.bm25Score > 0 ? 1 / (50 + bm25Rank) : 0) + (item.semanticScore > 0.25 ? 1.2 / (50 + semRank) : 0)
          return { ...item, rrf }
        })
        .filter(item => item.bm25Score > 0 || item.semanticScore >= 0.35)
        .sort((a, bItem) => bItem.rrf - a.rrf)
        .slice(0, topK)

      return {
        mode: 'hybrid',
        embedModel,
        totalDocuments: scopedDocs.length,
        indexedChunks: allChunks.length,
        hits: fused.map(item => ({
          documentName: item.chunk.documentName,
          section: item.chunk.section,
          chunkIndex: item.chunk.chunkIndex,
          score: Number(item.rrf.toFixed(4)),
          bm25Score: Number(item.bm25Score.toFixed(2)),
          semanticScore: Number(item.semanticScore.toFixed(3)),
          excerpt: item.chunk.text,
          uploadedAt: item.chunk.uploadedAt,
        })),
      }
    }
  }

  const topBm25 = bm25Ranked.filter(item => item.bm25Score > 0).slice(0, topK)
  return {
    mode: 'bm25',
    totalDocuments: scopedDocs.length,
    indexedChunks: allChunks.length,
    hits: topBm25.map(item => ({
      documentName: item.chunk.documentName,
      section: item.chunk.section,
      chunkIndex: item.chunk.chunkIndex,
      score: Number(item.bm25Score.toFixed(2)),
      bm25Score: Number(item.bm25Score.toFixed(2)),
      excerpt: item.chunk.text,
      uploadedAt: item.chunk.uploadedAt,
    })),
  }
}

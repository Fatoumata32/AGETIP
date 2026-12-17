export type WebSearchResult = {
  title: string
  url: string
  snippet: string
  source: 'tavily' | 'duckduckgo' | 'wikipedia' | 'superuser'
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

export async function searchWeb(rawQuery: string, maxResults = 5): Promise<WebSearchResult[]> {
  const query = rawQuery.replace(/\s+/g, ' ').trim().slice(0, 220)
  if (!query) return []

  const limit = Math.max(1, Math.min(maxResults, 8))
  const tavilyApiKey = process.env.TAVILY_API_KEY?.trim()

  if (tavilyApiKey) {
    try {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({
          api_key: tavilyApiKey,
          query,
          search_depth: 'basic',
          max_results: limit,
          include_answer: false,
        }),
      })
      if (response.ok) {
        const data = (await response.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>
        }
        const results: WebSearchResult[] = (data.results ?? [])
          .filter(item => item.title && item.url && item.content)
          .slice(0, limit)
          .map(item => ({
            title: String(item.title).trim(),
            url: String(item.url).trim(),
            snippet: String(item.content).replace(/\s+/g, ' ').trim().slice(0, 550),
            source: 'tavily' as const,
          }))
        if (results.length) return results
      }
    } catch (error) {
      console.warn('Échec de la recherche Tavily, bascule sur les API publiques.', error)
    }
  }

  const results: WebSearchResult[] = []
  const headers = { 'User-Agent': 'AGETIP-MCP-Assistant/1.0' }

  const [ddgRes, wikiRes, seRes] = await Promise.allSettled([
    fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    }).then(r =>
      r.ok
        ? (r.json() as Promise<{
            Heading?: string
            AbstractText?: string
            AbstractURL?: string
            RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>
          }>)
        : null,
    ),
    fetch(
      `https://fr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=1&format=json&srlimit=3`,
      {
        headers,
        signal: AbortSignal.timeout(5_000),
      },
    ).then(r =>
      r.ok
        ? (r.json() as Promise<{
            query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> }
          }>)
        : null,
    ),
    fetch(
      `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&pagesize=3&q=${encodeURIComponent(query)}&site=superuser&accepted=True`,
      {
        headers,
        signal: AbortSignal.timeout(5_000),
      },
    ).then(r =>
      r.ok
        ? (r.json() as Promise<{
            items?: Array<{ title?: string; link?: string; tags?: string[]; is_answered?: boolean }>
          }>)
        : null,
    ),
  ])

  if (ddgRes.status === 'fulfilled' && ddgRes.value) {
    const ddg = ddgRes.value
    if (ddg.AbstractText && ddg.AbstractURL) {
      results.push({
        title: ddg.Heading || 'DuckDuckGo',
        url: ddg.AbstractURL,
        snippet: stripHtml(ddg.AbstractText).slice(0, 450),
        source: 'duckduckgo',
      })
    }
    for (const topic of (ddg.RelatedTopics ?? []).slice(0, 2)) {
      if (topic.Text && topic.FirstURL) {
        results.push({
          title: stripHtml(topic.Text).slice(0, 80),
          url: topic.FirstURL,
          snippet: stripHtml(topic.Text).slice(0, 350),
          source: 'duckduckgo',
        })
      }
    }
  }

  if (wikiRes.status === 'fulfilled' && wikiRes.value?.query?.search) {
    for (const item of wikiRes.value.query.search.slice(0, 3)) {
      if (item.title && item.snippet) {
        results.push({
          title: `${item.title} — Wikipédia`,
          url: `https://fr.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
          snippet: stripHtml(item.snippet).slice(0, 400),
          source: 'wikipedia',
        })
      }
    }
  }

  if (seRes.status === 'fulfilled' && seRes.value?.items) {
    for (const item of seRes.value.items.slice(0, 2)) {
      if (item.title && item.link) {
        const tags = item.tags?.length ? ` (${item.tags.join(', ')})` : ''
        results.push({
          title: `${stripHtml(item.title)} — SuperUser`,
          url: item.link,
          snippet: `Discussion technique résolue sur SuperUser${tags}.`,
          source: 'superuser',
        })
      }
    }
  }

  const unique = [...new Map(results.map(item => [item.url, item])).values()]
  return unique.slice(0, limit)
}

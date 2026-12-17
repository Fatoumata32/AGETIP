import dotenv from 'dotenv'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createAgetipMcpServer, MCP_SERVER_NAME, MCP_SERVER_VERSION } from './createServer.js'
import { normalizeRole } from './rbac.js'

dotenv.config({ path: '.env.local', quiet: true })

async function main() {
  const role = normalizeRole(process.env.AGETIP_MCP_ROLE ?? 'admin')
  const webSearchEnabled = (process.env.AGETIP_MCP_WEB_SEARCH ?? 'true').toLowerCase() !== 'false'

  const server = createAgetipMcpServer({
    role,
    userDisplayName: 'Client MCP externe (stdio)',
    webSearchEnabled,
  })

  const transport = new StdioServerTransport()
  await server.connect(transport)

  // IMPORTANT: stdio MCP servers must NEVER write logs to stdout (reserved for JSON-RPC frames).
  console.error(`[${MCP_SERVER_NAME} v${MCP_SERVER_VERSION}] prêt sur stdio (rôle=${role}, webSearch=${webSearchEnabled})`)
}

main().catch(error => {
  console.error('[agetip-mcp-server] Erreur fatale:', error)
  process.exit(1)
})

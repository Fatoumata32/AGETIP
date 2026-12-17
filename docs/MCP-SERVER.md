# Serveur MCP AGETIP (`agetip-mcp-server`)

Le serveur MCP (Model Context Protocol) d’AGETIP remplace l’injection statique de contexte par une **couche structurée d’outils, de ressources et de prompts** conforme au SDK officiel `@modelcontextprotocol/sdk`.

Il fonctionne en **double usage** :
1. **Intégré à l’assistant Web AGETIP** : le backend Express (`server/index.ts`) se connecte au serveur MCP via un client MCP (`InMemoryTransport`) et exécute une boucle agentique d’appels d’outils avec Ollama (ou OpenAI-compatible / Gemini), avec repli déterministe garanti pour les petits modèles.
2. **Serveur MCP autonome** : connectable depuis **Antigravity, Claude Desktop, Cursor, VS Code** ou tout autre client MCP via **stdio** (`npm run mcp`) ou **Streamable HTTP** (`POST http://localhost:4000/mcp`).

---

## Architecture

```
Frontend React (src/App.tsx)
   │  POST /api/assistant/chat (idToken + workspaceSnapshot + webSearch)
   ▼
Backend Express (server/index.ts)
   ├── Auth & RBAC (server/mcp/rbac.ts) ──► Firebase Auth + user_profiles/{uid}.role
   ├── Endpoint Streamable HTTP (/mcp)   ──► Clients MCP externes HTTP
   └── Orchestrateur IA (server/ai/orchestrator.ts)
          ├── LLM Provider (Ollama par défaut | OpenAI-compatible | Gemini)
          └── MCP Client ◄── InMemoryTransport ──► AGETIP MCP Server (server/mcp/createServer.ts)
                                                      ├── 15 Outils MCP (filtrés par RBAC)
                                                      ├── 5 Ressources (agetip://...)
                                                      ├── 4 Prompts métier
                                                      └── RAG Hybride BM25 + Ollama Embeddings
```

---

## Outils MCP exposés (15 outils)

| Outil | Rôles autorisés | Rôle métier |
|---|---|---|
| `get_dashboard_overview` | Tous | Synthèse chiffrée globale (factures SONATEL masquées hors `admin`/`finance`). |
| `get_platform_alerts` | Tous | Alertes prioritaires (`Critique`, `Haute`, `Moyenne`) sur toute la plateforme. |
| `search_incidents` | Tous | Recherche multi-critères dans les fiches d’incidents avec délais calculés. |
| `analyze_incidents` | Tous | KPIs exacts, taux de clôture, MTTR moyen & médian, répartitions et causes fréquentes. |
| `diagnose_similar_incidents` | Tous | Trouve les incidents résolus similaires (causes, solutions, technicien) + procédures RAG corrélées. |
| `get_equipment_360` | Tous | Vue 360° Parc informatique & Climatisation (incidents liés, maintenances, niveau de risque). |
| `get_toner_stock_status` | Tous | État des stocks, alertes seuils bas / ruptures, mouvements récents et quantités à commander. |
| `list_maintenances` | Tous | Calendrier des maintenances avec détection des retards et échéances à venir. |
| `analyze_sonatel_invoices` | `admin`, `finance` | Cumul FCFA, répartition par catégorie/période/statut et détection d’anomalies/doublons. |
| `search_personnel` | Tous | Recherche collaborateurs + croisement avec équipements affectés et incidents ouverts. |
| `search_knowledge_base` | Tous | Recherche **RAG hybride** (BM25 + embeddings Ollama optionnels) dans les documents indexés. |
| `web_search` | Tous (si activé) | Recherche technique Web (Tavily si configuré, sinon DuckDuckGo + Wikipédia FR + SuperUser). |
| `propose_incident` | `admin`, `technician` | Prépare une fiche d’incident pré-remplie (`INC-YYYY-XXXX`) soumise à validation utilisateur. |
| `propose_maintenance` | `admin`, `technician` | Prépare une intervention de maintenance (`MAI-YYYY-XXX`) soumise à validation utilisateur. |
| `propose_toner_movement` | `admin`, `technician` | Prépare un mouvement de stock (`MVT-YYYY-XXX`) avec calcul du stock projeté. |

### Ressources MCP (`agetip://...`)
- `agetip://dashboard/summary`
- `agetip://alerts/active`
- `agetip://incidents/open`
- `agetip://documents/catalog`
- `agetip://schema/roles`

### Prompts MCP
- `diagnose_incident` — Diagnostic guidé d’un incident IT
- `executive_report` — Note de synthèse de direction IT & Technique
- `audit_sonatel` — Audit des factures SONATEL
- `maintenance_checkup` — Point préventif parc & maintenances

---

## Démarrer & optimiser l’IA locale (Ollama)

1. Télécharger le modèle de génération recommandé (supporte nativement le tool-calling MCP) et le modèle d’embeddings pour le RAG vectoriel :

```sh
ollama pull qwen2.5:3b
# ou pour encore plus de précision si votre machine dispose de 8+ Go de RAM/VRAM :
# ollama pull qwen2.5:7b

# Optionnel : active automatiquement la recherche RAG hybride vectorielle + BM25
ollama pull nomic-embed-text
```

2. Démarrer l’application complète (Frontend + Backend + MCP HTTP) :

```sh
npm run dev:all
```

3. Vérifier la découverte MCP :

```sh
curl http://localhost:4000/api/mcp/info
```

---

## Connecter un client MCP externe

### Mode `stdio` (Claude Desktop, Cursor, Antigravity, VS Code)

```json
{
  "mcpServers": {
    "agetip": {
      "command": "npx",
      "args": ["tsx", "server/mcp/stdio.ts"],
      "cwd": "/chemin/vers/agetip-org",
      "env": {
        "AGETIP_MCP_ROLE": "admin",
        "AGETIP_MCP_WEB_SEARCH": "true"
      }
    }
  }
}
```

### Mode Streamable HTTP (`/mcp`)

- Endpoint : `POST http://localhost:4000/mcp`
- En mode Firebase, transmettre l’en-tête `Authorization: Bearer <firebase-id-token>` : le serveur vérifie le jeton, charge le rôle exact depuis `user_profiles/{uid}` et interroge Firestore avec les droits de l’utilisateur (sans aucune clé `service_role`).

---

## Lancer les tests MCP

```sh
npm run test:mcp
```

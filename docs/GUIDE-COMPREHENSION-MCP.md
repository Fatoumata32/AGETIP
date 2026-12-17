# Guide simple : comprendre le serveur MCP et la nouvelle IA d’AGETIP

Ce document explique **simplement et concrètement** ce qui a été ajouté sur la branche `feat/mcp-server`, comment fonctionne le **serveur MCP**, pourquoi l’assistant IA d’AGETIP est beaucoup plus fiable grâce à lui, et comment l’utiliser au quotidien.

---

## 1. En 30 secondes : c’est quoi MCP et pourquoi on l’a ajouté ?

**MCP** (*Model Context Protocol*) est un standard ouvert qui permet de connecter une IA à des **outils précis** plutôt que de lui envoyer du texte brut en vrac.

### L’analogie simple
- **Avant (sans MCP)** : à chaque question, l’application copiait un gros bloc de texte (jusqu’à 38 000 caractères d’incidents, d’équipements, de factures et d’extraits de documents) et le donnait d’un coup au petit modèle local Ollama (`qwen2.5:3b`). Le modèle devait tout lire, faire lui-même les additions, deviner les moyennes… ce qui créait des oublis, des lenteurs ou des erreurs de calcul.
- **Maintenant (avec le serveur MCP AGETIP)** : l’IA dispose d’une **boîte à 15 outils spécialisés**. Quand on lui pose une question, elle appelle exactement les outils utiles (par exemple `analyze_incidents` ou `get_toner_stock_status`). C’est **le serveur MCP en TypeScript** qui fait les calculs exacts, vérifie les droits de l’utilisateur et cherche dans les documents. L’IA se concentre uniquement sur la compréhension et la rédaction d’une réponse claire en français.

---

## 2. Ce qui change concrètement (Avant / Après)

| Aspect | Avant (`agents/repertorier-personnel-email-agetip`) | Maintenant (`feat/mcp-server`) |
|---|---|---|
| **Précision des chiffres (MTTR, totaux FCFA, alertes)** | Estimés par le LLM dans un gros texte | **Calculés exactement** par les outils MCP avant rédaction |
| **Dépannage & diagnostic d’incidents** | Simple tri par mots-clés | Outil dédié `diagnose_similar_incidents` qui croise **incidents résolus passés + causes + traitements + procédures RAG** |
| **Recherche dans les documents (PDF, Word, Excel)** | Recherche basique par sous-chaîne | **RAG hybride** : découpage par sections + score **BM25 français** + **embeddings vectoriels Ollama** (`nomic-embed-text`) si installé |
| **Actions dans l’application** | Discussion uniquement (lecture) | **Actions guidées** : l’IA peut pré-remplir une fiche d’incident, une maintenance ou un mouvement de stock, puis l’utilisateur clique **Valider**, **Modifier** ou **Ignorer** |
| **Sécurité par rôle (RBAC)** | Filtre côté interface uniquement | **Vérifié côté serveur** via Firebase Auth + `user_profiles/{uid}` : un lecteur ou technicien ne peut jamais accéder aux factures SONATEL via l’IA |
| **Transparence dans le chat** | Sources génériques | **Traçabilité complète** : chaque réponse affiche les outils MCP exécutés, leur résumé, leur temps d’exécution (ms) et sépare les sources internes des liens Web externes |
| **Moteur IA** | Ollama seul (sans tool-calling) | **Ollama local prioritaire** (tool-calling natif + repli automatique pour petits modèles) + support optionnel **OpenAI / OpenRouter / Groq / Gemini** via `.env.local` |
| **Utilisation externe** | Réservé à la page Web | **Double usage** : fonctionne dans l’app Web **et** comme serveur MCP autonome (`stdio` ou HTTP `/mcp`) connectable depuis **Claude Desktop, Cursor, VS Code ou Antigravity** |

---

## 3. Comment ça fonctionne en coulisses (2 exemples concrets)

### Exemple A : Une question d’analyse ou de dépannage

> Utilisateur : *« Analyse les incidents 2026 et dis-moi comment régler une panne sur CLIM-05. »*

```
1. Interface React (src/App.tsx)
   └─► Envoie la question + jeton Firebase + données courantes à POST /api/assistant/chat

2. Backend Express (server/index.ts) + RBAC (server/mcp/rbac.ts)
   └─► Vérifie l'identité et le rôle réel de l'utilisateur (ex: technician)

3. Orchestrateur IA (server/ai/orchestrator.ts)
   └─► Ouvre une session Client MCP ◄──► Serveur MCP AGETIP (filtrée pour le rôle)
   └─► Demande au LLM (Ollama) quels outils appeler :
         • analyze_incidents({ year: "2026" })         → KPIs exacts + MTTR
         • get_equipment_360({ query: "CLIM-05" })     → état, incidents liés, maintenances
         • diagnose_similar_incidents(...)             → causes & solutions passées
         • search_knowledge_base(...)                  → passages exacts des procédures internes

4. Synthèse & affichage dans l’interface
   └─► Réponse claire en français + bloc dépliable "4 outil(s) MCP exécuté(s)" + sources citées
```

*Et si le modèle Ollama utilisé est très petit ou ne supporte pas le tool-calling natif ?*
L’orchestrateur détecte automatiquement le cas (`routed_mcp_tools`) et sélectionne lui-même les bons outils MCP pour injecter leurs résultats vérifiés au modèle. **L’IA reste donc fiable même avec un petit modèle local.**

---

### Exemple B : Création guidée d’une fiche d’incident (sans risque)

> Technicien : *« Prépare une fiche d’incident critique pour une coupure de la clim CLIM-05 en salle serveur. »*

1. L’IA appelle l’outil MCP `propose_incident`.
2. Le serveur MCP vérifie que le rôle est `admin` ou `technician`, génère automatiquement le prochain numéro (ex. `INC-2026-0030`), reconnaît l’équipement exact (`CLIM-05 — Salle serveur 5`) et suggère le technicien habituel.
3. **Rien n’est enregistré automatiquement en base.**
4. Dans le chat, une **carte de validation** apparaît avec 3 boutons :
   - **Valider et enregistrer** : enregistre directement dans Firebase (ou en local).
   - **Modifier avant création** : ouvre le formulaire officiel AGETIP déjà pré-rempli.
   - **Ignorer** : annule la proposition.

---

## 4. Les 15 outils, 5 ressources et 4 prompts du serveur MCP

### Outils de lecture, diagnostic et recherche (12 outils)
1. `get_dashboard_overview` — Chiffres clés de toute la plateforme.
2. `get_platform_alerts` — Alertes classées (`Critique`, `Haute`, `Moyenne`) : incidents critiques ouverts, équipements en panne, clim salle serveur, cartouches basses/en rupture, maintenances en retard, factures à valider.
3. `search_incidents` — Recherche multi-filtres dans les fiches d’incidents avec temps de prise en charge et de résolution.
4. `analyze_incidents` — Statistiques exactes (total, taux de clôture, MTTR moyen et médian, répartition par type/mois/technicien, causes fréquentes).
5. `diagnose_similar_incidents` — Trouve les incidents résolus les plus proches et les procédures documentaires associées.
6. `get_equipment_360` — Vue 360° Parc informatique & Climatisation (détenteur, statut, incidents liés, maintenances, niveau de risque).
7. `get_toner_stock_status` — Niveaux de stock, alertes sous seuil, historique des mouvements et quantités conseillées à commander.
8. `list_maintenances` — Suivi des maintenances à venir et détection automatique des retards.
9. `analyze_sonatel_invoices` — Cumul en FCFA, répartition par catégorie/période/statut, file de validation et détection d’anomalies/doublons *(réservé `admin` et `finance`)*.
10. `search_personnel` — Annuaire du personnel enrichi avec les équipements détenus et les incidents ouverts liés.
11. `search_knowledge_base` — Recherche RAG hybride (BM25 + embeddings Ollama) dans les PDF/Word/Excel/MD chargés.
12. `web_search` — Recherche technique Web externe (Tavily si configuré, sinon DuckDuckGo + Wikipédia FR + SuperUser) activable/désactivable dans l’interface.

### Outils d’action guidée avec confirmation humaine (3 outils)
13. `propose_incident` — Prépare un brouillon de fiche d’incident *(réservé `admin` et `technician`)*.
14. `propose_maintenance` — Prépare une intervention de maintenance *(réservé `admin` et `technician`)*.
15. `propose_toner_movement` — Prépare un mouvement d’entrée/sortie de cartouche avec calcul du stock projeté *(réservé `admin` et `technician`)*.

### Ressources & Prompts MCP (pour les clients externes)
- **5 ressources** : `agetip://dashboard/summary`, `agetip://alerts/active`, `agetip://incidents/open`, `agetip://documents/catalog`, `agetip://schema/roles`.
- **4 prompts prêts à l’emploi** : `diagnose_incident`, `executive_report`, `audit_sonatel`, `maintenance_checkup`.

---

## 5. Sécurité & matrice des rôles (RBAC)

Le serveur MCP applique la même logique de sécurité que `firestore.rules` :

| Rôle (`user_profiles/{uid}.role`) | Lecture incidents, parc, clim, stock, maintenances, personnel, RAG | Analyse factures SONATEL | Propositions de création (`propose_*`) |
|---|:---:|:---:|:---:|
| **`admin`** | Oui | **Oui** | **Oui** |
| **`technician`** | Oui | Non (outil masqué + bloqué) | **Oui** |
| **`finance`** | Oui | **Oui** | Non |
| **`reader`** | Oui | Non (données masquées) | Non |

**Points clés de sécurité :**
- En mode Firebase, le backend vérifie le jeton `Authorization: Bearer <idToken>` auprès de Firebase Auth puis lit le rôle réel dans `user_profiles/{uid}` — il ne fait jamais confiance à un rôle envoyé par le navigateur.
- Aucune clé privée `service_role` n’est requise : pour lire Firestore en mode MCP HTTP autonome, le serveur utilise le propre jeton de l’utilisateur connecté.

---

## 6. Carte des fichiers (pour se repérer rapidement dans le repo)

### Fichiers ajoutés
- `server/mcp/types.ts` — Types TypeScript partagés (incidents, modules, propositions, traces).
- `server/mcp/rbac.ts` — Matrice de permissions par rôle et vérification des jetons Firebase.
- `server/mcp/dataStore.ts` — Accès unifié aux données (snapshot frontend, Firestore REST avec jeton utilisateur, et stockage local persistant `.agetip-data.json`).
- `server/mcp/rag.ts` — Moteur RAG hybride (découpage par sections, BM25 français, embeddings Ollama optionnels + cache).
- `server/mcp/webSearch.ts` — Recherche Web externe (Tavily ou API publiques gratuites).
- `server/mcp/tools.ts` — Logique métier exacte des 15 outils MCP.
- `server/mcp/createServer.ts` — Assemblage du serveur MCP officiel (outils, ressources, prompts).
- `server/mcp/stdio.ts` — Point d’entrée du serveur MCP autonome en mode `stdio` (`npm run mcp`).
- `server/ai/llmProvider.ts` — Adaptateur multi-LLM (Ollama par défaut, OpenAI-compatible, Gemini) + health check.
- `server/ai/orchestrator.ts` — Boucle agentique Client MCP ↔ Serveur MCP + repli déterministe.
- `server/tests/mcp.test.ts` — Suite de tests automatisés (`npm run test:mcp`).
- `docs/MCP-SERVER.md` — Documentation technique détaillée et configuration clients MCP.
- `docs/GUIDE-COMPREHENSION-MCP.md` — Ce guide pédagogique.

### Fichiers mis à jour
- `server/index.ts` — Branché sur l’orchestrateur MCP (`/api/assistant/chat`), expose l’endpoint MCP HTTP (`/mcp`) et la découverte (`/api/mcp/info`), et utilise le stockage local persistant.
- `src/lib/persistence.ts` — Client API mis à jour pour recevoir `sources`, `webSources`, `toolTraces`, `proposals` et transmettre le `workspaceSnapshot`.
- `src/App.tsx` — Correction du bug sur la réponse de `askLocalAssistant`, ajout du bouton **Web actif/désactivé**, affichage des **outils MCP exécutés** et des **cartes d’action guidée**.
- `src/styles.css` — Styles des traces MCP, badges Web et cartes de validation d’action.
- `package.json` — Ajout de `@modelcontextprotocol/sdk` et des scripts `npm run mcp` et `npm run test:mcp`.
- `.env.example`, `.gitignore`, `README.md` — Variables d’environnement documentées et `.agetip-data.json` ignoré par Git.

---

## 7. Démarrage rapide (en 4 commandes)

### 1) Installer les dépendances
```sh
npm install
```

### 2) Télécharger le modèle Ollama local
```sh
ollama pull qwen2.5:3b
# Optionnel : active automatiquement la recherche RAG vectorielle (hybride)
ollama pull nomic-embed-text
```
*(Si la machine dispose de 8 Go+ de RAM/VRAM, `qwen2.5:7b` donne des réponses encore meilleures : il suffit de mettre `OLLAMA_MODEL=qwen2.5:7b` dans `.env.local`.)*

### 3) Lancer l’application complète (Frontend + Backend + MCP HTTP)
```sh
npm run dev:all
```
- Interface Web : `http://localhost:5173`
- API Backend : `http://localhost:4000/api`
- Endpoint MCP HTTP : `http://localhost:4000/mcp`
- Infos MCP : `http://localhost:4000/api/mcp/info`

### 4) Vérifier que tout fonctionne
```sh
npm run test:mcp
npm run build
```

---

## 8. Bonus : utiliser le serveur MCP depuis un client externe (Claude Desktop, Cursor, Antigravity)

Pour connecter directement votre éditeur ou assistant externe aux données AGETIP via `stdio`, ajoutez ce bloc dans sa configuration MCP :

```json
{
  "mcpServers": {
    "agetip": {
      "command": "npx",
      "args": ["tsx", "server/mcp/stdio.ts"],
      "cwd": "/chemin/absolu/vers/AGETIP",
      "env": {
        "AGETIP_MCP_ROLE": "admin",
        "AGETIP_MCP_WEB_SEARCH": "true"
      }
    }
  }
}
```

### Basculer vers un modèle cloud (optionnel)
Par défaut, **tout tourne 100 % localement sur Ollama**. Si besoin, il suffit de renseigner dans `.env.local` :
- **OpenAI / OpenRouter / Groq / Mistral** : `LLM_PROVIDER=openai`, `OPENAI_API_KEY=...`, `OPENAI_MODEL=...` (et `OPENAI_BASE_URL` si hors OpenAI).
- **Google Gemini** : `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...`, `GEMINI_MODEL=gemini-2.5-flash`.

---

## 9. Questions fréquentes (FAQ)

- **L’IA peut-elle modifier ou supprimer des données toute seule ?**
  Non. Aucun outil MCP ne modifie ou ne supprime la base en silence. Les outils `propose_*` génèrent uniquement un brouillon qui demande un clic explicite de l’utilisateur dans l’interface.
- **Ça fonctionne même sans configurer Firebase ?**
  Oui. Sans variables `VITE_FIREBASE_*` dans `.env.local`, l’application et le serveur MCP fonctionnent immédiatement en mode local (avec persistance dans `.agetip-data.json`).
- **L’interface indique « le modèle qwen2.5:3b n’est pas téléchargé » : que faire ?**
  Exécutez simplement `ollama pull qwen2.5:3b` dans un terminal puis rechargez la page.
- **Pourquoi activer ou désactiver le bouton « Web » dans l’assistant ?**
  Désactivé par défaut pour garantir que l’IA reste concentrée sur vos données internes AGETIP. Activez-le ponctuellement quand vous voulez que l’outil `web_search` cherche une documentation constructeur ou un code d’erreur sur Internet.

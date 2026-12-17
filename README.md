# AGETIP — Informatique & technique

Interface React/TypeScript responsive réunissant un tableau de bord, les modules opérationnels, le répertoire du personnel, les rapports, un espace documentaire et l’assistant AGETIP.

## Démarrer

```sh
npm install
npm run dev:all
```

`npm run build` vérifie les types TypeScript puis génère le site dans `dist/`.

### Configuration locale

Renseigner les valeurs réelles dans `.env.local` avant de démarrer l’application avec Firebase :

```dotenv
PORT=4000
VITE_API_URL=http://localhost:4000/api
VITE_FIREBASE_API_KEY=<firebase-api-key>
VITE_FIREBASE_AUTH_DOMAIN=<project-id>.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=<project-id>
VITE_FIREBASE_STORAGE_BUCKET=<project-id>.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=<messaging-sender-id>
VITE_FIREBASE_APP_ID=<firebase-app-id>
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:3b
```

Les variables `VITE_*` sont exposées au navigateur et servent uniquement à identifier l’application Web Firebase. La protection des données est assurée par Firebase Authentication et par les règles de sécurité dans `firestore.rules` et `storage.rules`. Ne jamais placer de clé privée de compte de service dans `.env.local` ou côté frontend.

### Activer Firebase

1. Activer **Authentication (E-mail / Mot de passe)**, **Cloud Firestore** et **Firebase Storage** dans la console Firebase.
2. Déployer les règles de sécurité incluses à la racine du dépôt :
   ```sh
   firebase deploy --only firestore:rules,firestore:indexes,storage
   ```
3. Les nouveaux comptes reçoivent le rôle `reader` par défaut dans `user_profiles/{uid}`. Le compte `fatoumata@agetip.sn` reçoit automatiquement le rôle `admin`. L’administratrice reçoit le lien de récupération directement ; les autres adresses `@agetip.sn` soumettent une demande dans `password_reset_requests` qui doit être approuvée depuis **Paramètres** avant l’envoi du lien.

Dans **Paramètres**, le bouton **Transférer les données locales** importe les enregistrements présents dans le `localStorage` de ce navigateur, sans écraser ceux déjà présents dans Firestore et sans effacer la copie locale. Les documents binaires ne sont pas inclus dans ce transfert.

### Documents et assistant local

1. Installer Ollama sur la machine qui exécute le backend et télécharger le modèle configuré :

```sh
ollama pull qwen2.5:3b
```

2. Vérifier `OLLAMA_BASE_URL` et `OLLAMA_MODEL` dans `.env.local`, puis démarrer le backend avec `npm run dev:all`. Pour un déploiement, le backend doit pouvoir joindre Ollama sur son réseau.
3. Les administrateurs et techniciens peuvent charger des documents Markdown, PDF, Word ou texte dans Firebase Storage (`agetip-documents/`). Le texte extrait est conservé dans Storage. L’assistant recherche les passages pertinents et les envoie au serveur Ollama local ; les réponses affichent les noms des documents utilisés. Cette base documentaire complète le modèle (RAG) sans réentraîner ses poids.

Les utilisateurs authentifiés peuvent lire les documents. Le chargement et la suppression sont réservés aux administrateurs et techniciens par `storage.rules` et `firestore.rules`. Les données métier et métadonnées sont stockées dans `app_records`, les préférences et historiques personnels dans `user_records/{uid}/data/{type}`, et les profils/rôles dans `user_profiles/{uid}`.

## Fonctionnalités

- Navigation responsive et tableau de bord avec accès direct aux incidents, équipements et maintenances.
- Répertoire recherchable du personnel avec e-mail AGETIP, fonction et service ; gestion réservée aux administrateurs sur Firebase.
- Ajout et modification des factures SONATEL, articles et mouvements de cartouches, équipements informatiques, climatiseurs et maintenances ; sauvegarde dans Firestore avec compte connecté, sinon dans le mode local/API de développement.
- Import de factures SONATEL depuis Excel (`.xls`, `.xlsx`, `.csv`) et Word (`.doc`, `.docx`) avec aperçu, correction des catégories/périodes/montants, détection des doublons et confirmation avant enregistrement.
- Liste d’incidents recherchable et filtrable, fiche de saisie reprenant les rubriques du document officiel fourni et enregistrement dans Firestore lorsqu’un compte est connecté.
- Export Word d’une fiche d’incident en renseignant le modèle officiel `public/templates/FICHE-D-INCIDENT.docx`.
- Prévisualisation de rapports avec indicateurs, répartitions détaillées, points de vigilance, tableaux de données et périodes journalier/hebdomadaire/mensuel/trimestriel/semestriel/annuel/personnalisée ; export PDF, DOCX, XLSX, PPTX, PNG ou JPG.
- Données d’exemple pour visualiser les modules et rapports en mode local.

Les semaines sont calculées du lundi au dimanche (ISO), les trimestres suivent l’année civile et les semestres sont janvier–juin et juillet–décembre.

## Firebase, serveur MCP et assistant IA

- Guide pédagogique pour comprendre simplement le serveur MCP et la nouvelle IA : [docs/GUIDE-COMPREHENSION-MCP.md](./docs/GUIDE-COMPREHENSION-MCP.md).
- Documentation technique du serveur MCP (15 outils, 5 ressources, 4 prompts, RAG hybride, RBAC, transports `stdio` et HTTP `/mcp`, fournisseurs Ollama / OpenAI / Gemini) : [docs/MCP-SERVER.md](./docs/MCP-SERVER.md).
- Guide de raccordement Firebase et détail des collections / règles de sécurité : [docs/FIREBASE-ET-IA-LOCALE.md](./docs/FIREBASE-ET-IA-LOCALE.md), ainsi que `firestore.rules`, `storage.rules` et `firebase.json`.

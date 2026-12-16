# Raccordement de Firebase et activation de l’IA locale

L’application utilise Firebase Authentication, Cloud Firestore (`app_records`, `user_profiles`, `user_records`, `password_reset_requests`) et Firebase Storage (`agetip-documents/`) pour les données métier, les préférences de notifications, l’historique des rapports, les conversations et les documents de référence. L’assistant appelle Ollama via le backend local et recherche dans le texte extrait des documents indexés.

## 1. Préparer le projet Firebase

1. Créer un projet Firebase dans la console Google Firebase (ou sélectionner le projet AGETIP existant).
2. Enregistrer une **application Web** dans **Paramètres du projet → Vos applications** et récupérer les valeurs de configuration (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`).
3. Dans **Authentication → Méthode de connexion**, activer **Adresse e-mail / Mot de passe**.
4. Dans **Authentication → Paramètres → Domaines autorisés**, ajouter les domaines utilisés en développement (`localhost`) et en production.
5. Dans **Firestore Database**, créer la base de données dans la région souhaitée (ex. `eur3` / `europe-west1`).
6. Dans **Storage**, activer Firebase Storage dans la même région.

## 2. Configurer `.env.local`

Renseigner les variables suivantes dans `.env.local` (les variables `VITE_*` sont publiques pour le client Web ; la sécurité repose sur les règles Firestore et Storage) :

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

Sans ces variables `VITE_FIREBASE_*`, l’application démarre automatiquement en mode local / démonstration (stockage navigateur et API locale).

## 3. Déployer les règles de sécurité

Les fichiers `firebase.json`, `firestore.rules`, `firestore.indexes.json` et `storage.rules` sont prêts à la racine du projet.

Avec Firebase CLI :

```sh
npm install -g firebase-tools
firebase login
firebase use <project-id>
firebase deploy --only firestore:rules,firestore:indexes,storage
```

### Matrice des rôles (`user_profiles/{uid}.role`)

- **`admin`** : accès complet à tous les modules, au répertoire du personnel, aux documents, au transfert des données locales et à la file d’approbation des réinitialisations de mot de passe.
  - Le compte `fatoumata@agetip.sn` reçoit automatiquement le rôle `admin` à la création de son profil.
- **`technician`** : gestion des incidents, mouvements de cartouches, parc informatique, climatisation, maintenances et documents de référence (hors factures SONATEL et répertoire du personnel).
- **`finance`** : gestion du module **Factures SONATEL**.
- **`reader`** : rôle attribué par défaut aux nouveaux comptes (lecture seule des données partagées et gestion de ses préférences/historiques personnels).

Pour changer le rôle d’un utilisateur, modifier le champ `role` dans son document `user_profiles/{uid}` depuis la console Firestore.

### Réinitialisation de mot de passe

- L’administratrice (`fatoumata@agetip.sn`) déclenche directement `sendPasswordResetEmail`.
- Les autres adresses `@agetip.sn` enregistrent une demande dans `password_reset_requests`. Une administratrice valide ou refuse la demande depuis **Paramètres → Réinitialisations en attente**, ce qui envoie l’e-mail de réinitialisation Firebase uniquement après approbation.

## 4. Assistant IA local (Ollama)

1. Installer Ollama et télécharger le modèle configuré :

```sh
ollama pull qwen2.5:3b
```

2. Démarrer le frontend et le backend :

```sh
npm run dev:all
```

Lorsque `VITE_FIREBASE_API_KEY` est défini, le backend (`server/index.ts`) vérifie le jeton d’identité Firebase (`Authorization: Bearer <idToken>`) sur `/api/assistant/chat` avant d’interroger Ollama.

# TradeStore

Cette démo illustre comment MongoDB peut centraliser le cycle de vie des trades pour faciliter les recherches et les audits, alimenter les tableaux de bord et aider les équipes opérationnelles à investiguer les exceptions grâce à l’IA.

> **CONFIDENTIALITÉ — Les données de la démo d'origine sont internes à BNP Paribas.**
> **Cette copie ne contient ni les extractions BNP, ni les identifiants métier d'exemple du client. Pour réutiliser la démo, il faut changer les données : utiliser le générateur fictif fourni ou un jeu de données dont l'utilisation est autorisée.**

## Ce que contient cette demo

- **Query Lab** : filtres sur les événements, périodes, sources et statuts, détail d'un événement, audit du cycle de vie et requêtes MongoDB visibles.
- **Trade 360** : état du trade et événements associés, recherchés par identifiant.
- **BI Dashboard** : agrégations, filtres et comparaison des règlements automatiques/manuels.
- **Report Studio** : sélection et téléchargement d'un rapport JSON contenant des enregistrements.
- **Exception Workbench / AI Evidence** : investigation d'une exception sélectionnée, pièces justificatives et proposition d'action.
- **Virtual Assistant** : questions sur les trades, événements, exceptions et détenteurs de positions.
- **Architecture** : présentation des composants de la démo.

Toutes les lectures et écritures métier de cette distribution utilisent MongoDB en mode `atlas`. Le démarrage échoue si la connexion n'est pas configurée : il n'y a pas de bascule silencieuse vers des données en mémoire.

## Prérequis

- Node.js **20 ou supérieur**, npm et un navigateur récent.
- Un cluster MongoDB Atlas. MongoDB Vector Search doit être disponible sur le cluster pour utiliser les index vectoriels.
- Une KEY OpenAI et un modèle accessible via l'API Responses. 
- UNE KEY VoyageAI et un endpoint compatible. 

## Démarrage

```bash
npm ci
cp .env.example .env
```

Renseignez les informations nécessaires dans le .env. 

```bash
# Crée 120 trades et 1 200 événements fictifs.
npm run generate:sample

# Vérifie le code puis l'import et la cohérence du petit jeu CSV.
npm run check
npm run seed:validate

# Insère le jeu dans la base MongoDB indiquée dans votre .env.
npm run seed:atlas

# Lance l'interface et son API.
npm start
```

Ouvrez **http://127.0.0.1:4173/**. 

L'identifiant **`DEMO-000001`** possède une exception dans le jeu fictif. **`DEMO-000006`** montre un règlement avec une réparation antérieure. Les dates sont générées sur les 35 derniers jours. Query Lab et Trade 360 attendent une recherche ou une sélection.

## Configuration

| Variable | Utilisation |
|---|---|
| `MONGODB_URI` | URI de votre cluster, avec les credentials de votre utilisateur |
| `MONGODB_DB` | Base dédiée à cette réutilisation |
| `DEMO_MODE` | `atlas` : les données métier sont lues dans MongoDB |
| `PORT`, `HOST` | `4173`, `127.0.0.1` par défaut |
| `LLM_PROVIDER` | `openai` par défaut pour l'assistant et les investigations |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Clé personnelle et modèle autorisé |
| `OPENAI_BASE_URL` | Base de l'API, incluant `/v1` |
| `VOYAGE_API_KEY`, `VOYAGE_EMBED_MODEL` | Clé et modèle d'embedding |
| `VOYAGE_ENDPOINT` | Endpoint VoyageAI, terminé par `/embeddings` |
| `SEED_DATA_DIR` | Dossier CSV, par défaut `./data/sample` |
| `SEED_INSTRUCTIONS_FILE`, `SEED_AUDIT_FILE` | Par défaut `instructions.csv`, `audit-trail.csv` |
| `SEED_TRADE_LIMIT`, `SEED_EVENT_LIMIT` | Budgets de sélection pour l'import de démonstration |
| `SEED_REPLACE_DATA` | `false` par défaut ; `true` autorise explicitement le remplacement |


Un adaptateur Bedrock historique reste disponible si `LLM_PROVIDER=bedrock` est explicitement choisi. Il utilise vos propres `BEDROCK_MODEL_ID`, `AWS_REGION` et éventuellement `AWS_PROFILE` ; aucun profil nominatif n'est fourni. L'utilisation standard de cette copie est OpenAI et ne nécessite pas AWS.


## Adapter les données

Le générateur fournit un **exemple fictif compatible avec l'importeur**. Vous pouvez modifier ses scénarios ou utiliser d'autres CSV. Les statuts, codes et règles d'attention restent des conventions de démonstration à adapter avec les équipes métier.

### Instructions : un enregistrement par trade

Colonnes utiles dans `instructions.csv` :

```text
OUR REFERENCE,CLIENT ID,WAY,PAYMENT METHOD,SC,SUB SC,BRANCH,SETT PLAT,PSET,SFK ACC,STATUS,REASON CODE,MATCHING RESULT,AGENT LOCATION,MOVEMENT TYPE,ESD,TD,MEDIA IN,ASD,SUBTYPE,BO_SECTOR_CODE,TYPE
```

`OUR REFERENCE` doit identifier un trade de manière unique et correspondre aux événements. `CLIENT ID` est utilisé pour la question sur le détenteur d'une position. `STATUS`, `REASON CODE` et `MATCHING RESULT` décrivent l'état courant. `TD`, `ESD`, `ASD` sont des dates `JJ/MM/AAAA`, ou vides lorsque non applicables.

### Événements : plusieurs lignes par trade

```text
OUR REFERENCE,DATE,TIME,USER ID,PROCESS NAME,STATUS AFTER,REASON CODE AFTER,MATCHING RESULT AFTER,PENDING CALL AND CANCEL AFTER,FLAG
```

Le séparateur est la virgule. Les champs entre guillemets peuvent contenir des virgules, mais l'importeur ne gère pas les sauts de ligne à l'intérieur d'un champ. Les en-têtes sont sensibles à la casse. Les heures suivent `HH:mm:ss`. L'importeur interprète les dates/heures comme **UTC** : adaptez `parseDate` si votre source utilise un autre fuseau.

`PROCESS NAME`, par exemple `Matching.Validation`, sert à construire la source et le type d'événement. `buildTrade`, `classifyException`, `eventOperationalStatus`, `buildKnowledgeChunks` et `buildResolvedCases` dans `scripts/seed-atlas.mjs` sont les points d'adaptation principaux. Les cas résolus et procédures fournis sont des scénarios pédagogiques, pas des procédures BNP.

Les montants, quantités, prix, scores de risque, temps manuels et estimations de gains sont calculés à des fins de démonstration ; ils ne constituent pas des mesures métier réelles. Le critère manuel/automatique et les catégories de réparation sont aussi à adapter à la source.

L'extraction d'identifiants des questions reconnaît `DEMO-000001` et le format alphanumérique historique. Pour un autre format, ajustez les expressions régulières dans `public/app.js`, `server/index.mjs` et `server/ai-service.mjs`, ainsi que les questions suggérées dans `public/index.html`.

## Modèle et navigation de démonstration

| Collection | Rôle |
|---|---|
| `trades` | État courant et attributs du trade, instruction sous `sourceInstruction` |
| `trade_events` | Événements du cycle de vie ; `timestamp` est une chaîne ISO UTC dans cet importeur |
| `trade_event_timeseries` | Copie alternative des événements pour comparer les modèles ; `timestamp` est un BSON Date, métadonnées limitées à `tradeId` et `sourceSystem` |
| `exceptions` | Vue métier dérivée des trades nécessitant une investigation |
| `knowledge_chunks` | Procédures fictives et textes de contexte, avec embeddings si VoyageAI est disponible |
| `resolved_cases` | Exemples pédagogiques de cas similaires, avec embeddings si disponibles |
| `agent_actions` | Trace des approbations de démonstration |

Le seed principal crée déjà la collection time series. `npm run seed:event-timeseries` permet de la reconstruire depuis `trade_events`, avec le même opt-in au remplacement si elle contient déjà des données. L'interface utilise `trade_events` pour le cycle de vie.

Parcours proposé : Query Lab → rechercher `DEMO-000001` → sélectionner un événement → auditer le trade → Trade 360 → BI avec filtres → Report Studio → Exception Workbench → sélectionner une exception puis investiguer → AI Evidence → Virtual Assistant.

Questions d'exemple, formulées en anglais pour les intentions implémentées :

- `What happened to DEMO-000001?`
- `Who owns the position for DEMO-000001?`
- `What are the non-OK events for DEMO-000001?`
- `Show SWIFT rejection exceptions`
- `Which trades are automation candidates?`

Pour une recherche Compass : collection `trade_events`, filtre `{ "tradeId": "DEMO-000001" }`, tri `{ "timestamp": 1 }`.


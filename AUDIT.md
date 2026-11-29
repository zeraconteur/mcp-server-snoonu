# Audit de sécurité — fork `zeraconteur/mcp-server-snoonu`

- **Date :** 29 novembre 2026
- **Base auditée :** upstream `Bewinxed/mcp-server-snoonu`, commit `662993a` (v0.3.0), et le paquet npm `mcp-server-snoonu@0.2.5`
- **Résultat :** version 0.4.0 de ce fork (branche `audit-comparaison-sans-paiement`)

## Périmètre et méthode

J'ai lu en entier le code qui est réellement exécuté :

- les deux points d'entrée, stdio et HTTP ;
- l'authentification OAuth ;
- les sessions et le stockage ;
- les outils MCP ;
- l'automatisation Playwright.

J'ai inventorié tous les domaines contactés et cherché les appels à risque (`eval`, `child_process`, écritures de fichiers, variables d'environnement). J'ai vérifié que l'historique git ne contient plus de secret. Le paquet npm publié a été téléchargé et inspecté séparément, parce qu'il diffère du dépôt.

**Limites.** Il s'agit d'une revue de code. Je n'ai pas fait de test d'intrusion, et l'API Snoonu n'a pas pu être appelée depuis l'environnement d'audit : le classement des produits n'a donc été testé que sur des données simulées. Je n'ai pas audité les dépendances npm elles-mêmes (Playwright, SDK MCP, zod, plugin « stealth »).

## Constats

| # | Gravité | Constat | Statut |
|---|---------|---------|--------|
| 1 | **Élevée** (mode HTTP) | En OAuth, un `client_id` inconnu acceptait **n'importe quel `redirect_uri`**. Un attaquant pouvait faire se connecter une victime par SMS sur la vraie page, récupérer le code, puis l'échanger contre un jeton de 30 jours sur son compte. | **Corrigé** |
| 2 | **Élevée** | `place_order` débitait de l'argent réel. Seule une consigne textuelle demandait à l'IA de confirmer : aucun plafond, aucune confirmation côté serveur. Un texte piégé (nom de produit, description) pouvait suffire. | **Supprimé**, plus blocage réseau |
| 3 | **Élevée** (npm) | Le paquet npm 0.2.5, celui qu'installe `npx`, a un mode HTTP **sans authentification**, avec CORS `*`, et un fichier de session aux permissions par défaut. Avec ce mode lancé, n'importe quelle page web ouverte pouvait le piloter. | Documenté : utiliser ce fork depuis les sources |
| 4 | Moyenne | Du code mort non compilé (`src/index.ts`, `src/lib/snoonu.ts`, `src/agent/`) se connectait à **votre vrai Chrome** via le port de débogage 9111 et contenait des chemins de paiement. | **Supprimé** |
| 5 | Moyenne | Les métadonnées OAuth annonçaient `refresh_token`, qui n'est pas implémenté. Les adresses de retour dangereuses (`javascript:`, `data:`, `http` non local) étaient acceptées à l'enregistrement. | **Corrigé** |
| 6 | Faible | Les champs cachés des pages OAuth n'échappaient que les `"`. | **Corrigé** (`escapeHtml`) |
| 7 | Faible | La comparaison du jeton statique `MCP_AUTH_TOKEN` révélait sa longueur par le temps de réponse. | **Corrigé** (empreintes SHA-256 + `timingSafeEqual`) |
| 8 | Faible | L'échange de code ne vérifiait pas que le `client_id` correspondait à celui du code. | **Corrigé** |
| 9 | Info | Un jeton de session Snoonu réel avait été commité upstream. | Vérifié : purgé de l'historique, aucune trace dans ce fork |
| 10 | Info | Le plugin `puppeteer-extra-plugin-stealth` (non maintenu depuis 2023) sert à contourner la détection de robots. Ce n'est pas un risque pour votre machine, mais c'est contraire aux CGU de Snoonu : risque de bannissement du compte. | Conservé (nécessaire au login) — à vos risques |
| 11 | Info | Le README affirme que les identifiants ne quittent jamais votre machine. C'est vrai en stdio, faux si vous hébergez le mode HTTP : la session est alors stockée sur le serveur. | Documenté |
| 12 | Info | Les jetons d'accès durent 30 jours et ne sont pas révocables individuellement. Changer `MCP_OAUTH_SIGNING_KEY` les révoque tous. | Inchangé |

**Points rassurants.**

- Le seul domaine extérieur contacté est snoonu.com (`admin.`, `snoomarket-web.`).
- Il n'y a ni `eval`, ni exécution de commandes système, ni script d'installation.
- Le jeton de session n'est jamais renvoyé à l'IA, et le code SMS n'apparaît pas dans les journaux.
- En v0.3.0, les sessions sont stockées en `0600` dans des dossiers `0700`, et les identifiants d'utilisateur sont assainis contre la traversée de chemin.

## Corrections apportées

### 1. OAuth (`src/mcp/lib/oauth.ts`)

- Les `client_id` sont désormais **signés en HMAC** et contiennent leurs `redirect_uri`. Ils survivent donc à un redémarrage tant que `MCP_OAUTH_SIGNING_KEY` reste le même.
- Un `client_id` inconnu ou falsifié est **refusé**.
- Un `redirect_uri` n'est accepté que s'il est en `https`, en `http` sur la boucle locale, ou sous un schéma d'application native. `javascript:`, `data:`, `file:` et les fragments `#` sont interdits.
- L'échange de code vérifie que le `client_id` correspond.
- `refresh_token` n'est plus annoncé.
- Le texte de la page de connexion indique que le paiement est désactivé.
- Tests de non-régression ajoutés dans `test/oauth.test.ts`, bloc « client binding (fork fix) ».

### 2. Jeton statique (`src/mcp/server-http.ts`)

La comparaison se fait maintenant en temps constant, sur des empreintes de longueur fixe.

## Paiement : supprimé et neutralisé

Le paiement est désactivé à deux niveaux. Aucun interrupteur ne permet de le réactiver.

1. **Les outils et le code ont été retirés.**
   - Outils MCP supprimés : `go_to_checkout`, `get_payment_methods`, `select_payment_method`, `set_delivery_details`, `place_order`.
   - Fonctions Playwright correspondantes supprimées : `goToCheckout`, `fillDeliveryDetails`, `getPaymentMethods`, `selectPaymentMethod`, `clickPlaceOrder`.
   - Scripts `live-payment-probe` et `checkout-dom-probe` supprimés.
2. **Un garde-fou réseau est en place (`src/lib/payment-guard.ts`).**
   - Toute requête `fetch()` ou navigateur vers une URL de checkout, de paiement, de création de commande, de cartes ou de recharge de portefeuille est **refusée avant de sortir du processus**.
   - La lecture des commandes en cours (`/orders/open`), la recherche, le panier, les adresses et le login passent normalement.
   - Tests dans `test/payment-guard.test.ts`.

Les tests de `test/server.test.ts` vérifient aussi qu'aucun outil contenant « checkout », « payment » ou « order » n'est exposé, et que les seuls outils destructifs restants (`logout`, `clear_cart`, `remove_from_cart`) ne touchent pas à l'argent.

## Nouveaux outils : comparaison specs / prix

- **`find_best_value`** : recherche chez les marchands et sur Snoonu Market. Il filtre selon des exigences (`min_specs`, `max_specs`, `max_price`, termes obligatoires ou exclus, stock), puis classe les produits par rapport qualité-prix.
- **`compare_products`** : tableau côte à côte de 2 à 20 produits, avec le meilleur produit pour chaque critère.

Le moteur pur se trouve dans `src/lib/compare.ts`, avec 16 tests dans `test/compare.test.ts`. Il extrait les specs du texte des annonces (quantité totale d'un pack, Go de RAM et de stockage, taille d'écran, résolution, Hz, mAh, W, MP, garantie) et classe selon trois modes :

- **score de valeur** quand des priorités sont données ;
- **prix au kg, au litre ou à la pièce** quand les quantités sont comparables ;
- **prix affiché** sinon.

**Limite assumée.** Snoonu n'expose aucune donnée de spec structurée. Les specs sont donc lues dans le texte des annonces et peuvent être absentes ou fausses. Chaque réponse le signale, et un filtre sur une spec illisible **exclut** le produit au lieu de le laisser passer.

## Vérification

- `bun run typecheck` : OK
- `SNOONU_OFFLINE=1 bun test` : 59 réussis, 3 ignorés, 0 échec
- `bun test` en ligne : 2 tests « live search » échouent dans l'environnement d'audit, faute d'accès réseau à snoonu.com (`ENOTFOUND`). Ils échouaient de la même façon avant les modifications.
- `bun run build` : OK. Le `dist/` produit ne contient plus aucune trace de `place_order` ni de `clickPlaceOrder`.

## Recommandations d'usage

1. Lancez le serveur **depuis ce dépôt**, pas via `npx mcp-server-snoonu`.
2. Restez en **mode stdio local**. N'exposez le mode HTTP que si c'est nécessaire, toujours avec `MCP_OAUTH_SIGNING_KEY` défini, et jamais avec `ALLOW_ANONYMOUS=1`.
3. Avant toute fusion avec l'upstream, relisez le diff : un merge pourrait réintroduire des outils de paiement. Le garde-fou réseau les bloquerait quand même, mais les tests le signaleront aussi.

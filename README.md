# mcp-server-snoonu

[![npm version](https://img.shields.io/npm/v/mcp-server-snoonu.svg)](https://www.npmjs.com/package/mcp-server-snoonu)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](https://github.com/Bewinxed/mcp-server-snoonu/blob/main/LICENSE)

> [!IMPORTANT]
> **Your credentials never leave your machine.** All authentication (OTP login, session cookies) is handled locally via a browser on your device. Session data is stored at `~/.mcp-server-snoonu/session.json` on your filesystem only — no tokens or passwords are ever sent to or stored on any remote server.

A Model Context Protocol (MCP) server for product research on [Snoonu](https://snoonu.com) — Qatar's delivery platform. Search products, **compare specs against prices**, and keep a shortlist in your cart — from any MCP-compatible agent.

> [!WARNING]
> **This is the `zeraconteur` fork. Payment and ordering are disabled.** There is
> no checkout, payment-method or place-order tool, and checkout/payment/order URLs
> are blocked at the network level (`src/lib/payment-guard.ts`), with no switch to
> turn them back on. You buy in the Snoonu app yourself. See [`AUDIT.md`](AUDIT.md)
> for the security review and every change made.
>
> `npx mcp-server-snoonu` installs the **upstream** npm package (0.2.5), which still
> has payment tools and an unauthenticated HTTP mode. Run this fork from source instead.

## Quick Start (from source)

```bash
git clone https://github.com/zeraconteur/mcp-server-snoonu.git
cd mcp-server-snoonu
bun install
npx playwright install chromium   # only needed for login / cart sync
```

### Claude Code

```bash
claude mcp add snoonu -- bun run /absolute/path/to/mcp-server-snoonu/src/mcp/server.ts
```

### Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "snoonu": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/mcp-server-snoonu/src/mcp/server.ts"]
    }
  }
}
```

Stay on the local stdio server. Do not expose the HTTP server unless you need
remote access and have read the HTTP section and `AUDIT.md`.

## Tools

| Tool                   | Description                                                    |
| ---------------------- | -------------------------------------------------------------- |
| `init_session`         | Initialize or restore a saved auth session                     |
| `login`                | Start OTP login flow with phone number                         |
| `verify_otp`           | Complete login with the 6-digit OTP code                       |
| `logout`               | Clear the current session                                      |
| `search_products`      | Search across merchants (supports `deep_search` for full catalogs) |
| `bulk_search`          | Search multiple products at once in parallel (great for grocery lists) |
| `search_in_merchant`   | Search within a specific merchant by menu ID                   |
| `get_product_details`  | Get images, descriptions, and stock info for a product         |
| `browse_categories`    | List top-level categories (Groceries, Restaurants, etc.)       |
| `get_saved_addresses`  | List saved delivery addresses                                  |
| `set_delivery_location`| Switch delivery location by address ID                         |
| `add_to_cart`          | Add items to cart (requires login)                             |
| `get_cart`             | View current cart contents                                     |
| `remove_from_cart`     | Remove items from cart                                         |
| `clear_cart`           | Empty the entire cart                                          |
| `find_best_value`      | **Fork.** Search, filter on specs/budget, rank by value for money |
| `compare_products`     | **Fork.** Side-by-side specs, price, unit price, value score   |

### Comparing specs against price (fork)

Snoonu has no structured spec fields, so specs are parsed from each listing's
name and description (`src/lib/compare.ts`, unit-tested in `test/compare.test.ts`):
total quantity (`6 x 330ml` → 1980 ml), pack count, storage / RAM (`8/256GB`),
screen size, resolution, refresh rate, battery, wattage, camera MP, warranty.

Ranking, in order of preference:

1. **`priorities` given** (e.g. `["storage_gb", "ram_gb"]`) → `value_score`:
   each chosen spec relative to the best in the set, divided by relative price.
   1.0 = best specs at the lowest price.
2. **Comparable quantities** → price per kg / per litre / per piece. A 5 kg bag
   at 30 QAR beats a 1 kg bag at 7 QAR.
3. Otherwise → sticker price. Mixed units (litres vs kilos) are never ranked
   against each other by unit price.

Out-of-stock listings rank last. A `min_specs` / `max_specs` filter **excludes** a
listing whose spec cannot be read, rather than letting it through. Every result
carries a note that specs come from listing text and should be checked.

Example: *"Find the best value phone with at least 256 GB under 1,500 QAR,
excluding cases"* →
`find_best_value({ query: "phone", category: "Market", min_specs: { storage_gb: 256 }, max_price: 1500, exclude_terms: ["case", "cover"], priorities: ["storage_gb", "ram_gb", "battery_mah"] })`.

Every tool carries MCP [tool annotations](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
so clients can gate them. All search/browse/compare tools are
`readOnlyHint: true`; the only destructive tools left are `logout`,
`clear_cart` and `remove_from_cart`, which touch local state, never money. Tools also declare an
`outputSchema` and return `structuredContent`, so clients get typed results
rather than JSON embedded in a text block.

You do **not** need to call `init_session` first — authentication resolves
lazily from the saved session on any tool that needs it. `init_session` remains
available as a diagnostic.

## Requirements

- Node.js **20+** (or Bun 1.x)
- Chromium via Playwright for the login and cart-sync flows: `npx playwright install chromium`

## Protocol support

Speaks MCP **2026-07-28** (via `@modelcontextprotocol/server` v2) and falls back
automatically to the 2025-era `initialize` handshake for older clients, so both
generations of client work against the same binary.

Because 2026-07-28 removes protocol sessions, this server keeps no per-connection
state. Product metadata and cart contents live in a persistent store:

| Backend | When | Location |
| ------- | ---- | -------- |
| Disk (default) | `npx` / stdio / local | `~/.mcp-server-snoonu/store.json` (mode 0600) |
| Redis (opt-in) | Docker / multi-replica HTTP | set `REDIS_URL` (requires Bun) |

This is what makes a product id from one session still resolvable in the next —
Snoonu has no fetch-product-by-id endpoint, so results must be remembered.

## Remote / HTTP deployment

The HTTP entry point can place real orders using the host's Snoonu session, so it
refuses to start unencrypted-and-open:

| Variable | Purpose |
| -------- | ------- |
| `MCP_OAUTH_SIGNING_KEY` | **Set this.** Signs tokens and seeds per-user ids; without it a restart logs everyone out |
| `MCP_PUBLIC_URL` | Public https URL, if it can't be auto-detected |
| `MCP_AUTH_TOKEN` | Static bearer token instead of OAuth (needs `MCP_OAUTH=off`) |
| `ALLOW_ANONYMOUS=1` | No auth at all. Only for a genuinely private port |
| `HOST` | Bind address. **Must be `0.0.0.0` for containers/remote** (default `127.0.0.1`) |
| `PORT` | Port (default `3000`) |
| `MCP_ALLOWED_HOSTS` | Comma-separated hostnames accepted in `Host`. **Usually unnecessary** — auto-detected, see below |
| `MCP_ALLOWED_ORIGINS` | Comma-separated origin hostnames for CORS (default: localhost only) |
| `REDIS_URL` | Share cart/product state across replicas |

```bash
docker run -p 3000:3000 \
  -e HOST=0.0.0.0 \
  -e MCP_OAUTH_SIGNING_KEY=$(openssl rand -hex 32) \
  mcp-server-snoonu
```

Then add `https://your-domain/mcp` in Claude Code's connectors page and click
Connect.

#### OAuth and multi-user isolation

The server is an OAuth 2.1 Resource Server **and** ships a small Authorization
Server, so no third-party identity provider is needed. It implements the pieces
MCP clients actually use:

- RFC 9728 Protected Resource Metadata at
  `/.well-known/oauth-protected-resource/mcp`
- RFC 8414 AS metadata at `/.well-known/oauth-authorization-server`
- Authorization code + **PKCE (S256 required)**, RFC 8707 resource binding,
  RFC 9207 `iss`, and open client registration
- `401` with `WWW-Authenticate: Bearer …, resource_metadata="…"` so clients can
  discover all of the above

Tokens are audience-bound: one minted for a different resource is rejected.

**Authentication is your own Snoonu login.** The consent page asks for a phone
number, sends the normal Snoonu SMS code, and verifies it. There is no separate
server password to invent or share — the account you're granting access to *is*
the credential.

Each person who connects gets their own isolated world, keyed off the token's
`sub`:

| State | Scope |
| ----- | ----- |
| Snoonu session / cookies | per user — `~/.mcp-server-snoonu/users/<id>/session.json` (0600) |
| Cart | per user — `users/<id>/cart.json` |
| Playwright browser context | per user (cookies, storage), sharing one Chromium process |
| Device id sent to Snoonu | per user |
| Product catalogue cache | **shared** — public data, same for everyone |

Isolation is enforced with `AsyncLocalStorage`, so a code path that forgets to
pass a user id is a compile error rather than a silent cross-account leak.
Idle browser contexts are evicted after 30 minutes.

The stdio server is unaffected: with no OAuth in play everything runs as the
single local user, and an existing `~/.mcp-server-snoonu/session.json` is
migrated into `users/local/` automatically on first run.

To use an external AS (Auth0, Clerk, WorkOS…) instead, set `MCP_OAUTH=off` and
put a reverse proxy in front.

#### Host validation, and why you probably don't need to configure it

`Host` checking exists for one narrow attack: DNS rebinding, where a malicious
page repoints its own hostname at `127.0.0.1` so the victim's browser can reach
a server it couldn't otherwise route to. The rebound request still carries
`Host: evil.com`, so an allowlist rejects it.

That threat is specific to servers reachable only from the victim's machine.
On a public domain it buys little — an attacker can hit the host directly, so
**the bearer token is what actually gates access**.

So the allowlist is derived automatically, in this order:

1. `MCP_ALLOWED_HOSTS`, if set — always wins
2. The platform's own hostname variable, whichever exists:
   `MCP_PUBLIC_URL`, `PUBLIC_URL`, `COOLIFY_FQDN`, `COOLIFY_URL`, `SERVICE_FQDN`,
   `RAILWAY_PUBLIC_DOMAIN`, `RENDER_EXTERNAL_URL`, `VERCEL_URL`, `FLY_APP_NAME`
3. Loopback bind → localhost only
4. Otherwise → validation off, with a startup note

Values may be full URLs or bare hostnames; `localhost` is always kept alongside
so health checks keep working. The startup banner prints the result and where it
came from, e.g.

```
Hosts:   snoonu.example.com, localhost, 127.0.0.1, [::1]  [auto-detected from COOLIFY_FQDN]
```

The startup banner prints the effective auth, host, origin and store settings —
check it first when a deployment misbehaves.

### Troubleshooting

| Symptom | Cause |
| ------- | ----- |
| `{"error":{"code":-32000,"message":"Bad Request: No valid session"}}` | You are running a **pre-0.3.0 build**. That code path no longer exists — redeploy. |
| Container exits immediately | `MCP_AUTH_TOKEN` is unset. Set it, or `ALLOW_ANONYMOUS=1`. |
| Connection refused from outside | `HOST` is still `127.0.0.1`. Set `HOST=0.0.0.0`. |
| `403` mentioning `MCP_ALLOWED_HOSTS` | Add your domain to `MCP_ALLOWED_HOSTS`. |
| `401` | Missing or wrong `Authorization: Bearer <token>`. |

## Architecture

```text
src/
├── mcp/
│   ├── server.ts          # Stdio entry point (local use via npx/bunx)
│   ├── server-http.ts     # HTTP entry point (remote/Docker deployment)
│   ├── create-server.ts   # Shared server factory (per-connection, stateless)
│   ├── lib/
│   │   ├── result.ts      # ok()/fail() helpers — fail() sets isError at the protocol level
│   │   ├── store.ts       # Persistent product/cart store (disk or Redis)
│   │   ├── cart-state.ts  # Bridges api-client's in-memory cart with the store
│   │   └── auth.ts        # Lazy session loading
│   └── tools/             # Tool definitions (Zod schemas + handlers)
│       ├── session.ts     # init_session, login, verify_otp, logout
│       ├── search.ts      # search_products, bulk_search, search_in_merchant, get_product_details
│       ├── cart.ts        # add_to_cart, get_cart, remove_from_cart, clear_cart
│       ├── compare.ts     # find_best_value, compare_products (fork)
│       ├── browse.ts      # browse_categories
│       └── location.ts    # get_saved_addresses, set_delivery_location
├── lib/
│   ├── api-client.ts      # Direct fetch() client for Snoonu APIs
│   ├── session-manager.ts # Cookie/token persistence (~/.mcp-server-snoonu/)
│   ├── compare.ts         # Spec extraction + value-for-money ranking (fork, pure)
│   ├── payment-guard.ts   # Blocks checkout/payment/order URLs (fork, no off switch)
│   └── browser.ts         # Playwright browser for login and cart sync
└── types/
    └── snoonu/            # TypeScript types for Snoonu API responses
```

## Development

```bash
# Clone
git clone https://github.com/Bewinxed/mcp-server-snoonu.git
cd mcp-server-snoonu

# Install
bun install

# Run directly with Bun (no build step)
bun run dev

# Typecheck and test (tests drive the real server over stdio)
bun run typecheck
bun test

# Skip tests that hit the live Snoonu API
SNOONU_OFFLINE=1 bun test

# Build for npm
bun run build
```

## License

[AGPL-3.0](LICENSE) — Copyright (c) 2025 Omar Al Matar

> [!NOTE]
> **Disclaimer:** This project is not affiliated with, endorsed by, or sponsored by Snoonu or any of its subsidiaries. "Snoonu" is a trademark of Snoonu W.L.L. This is an independent, open-source tool that interacts with publicly available Snoonu web APIs. Use at your own risk and in accordance with Snoonu's terms of service.

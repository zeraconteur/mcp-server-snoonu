// Copyright (C) 2025 Omar Al Matar — SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Shared MCP server factory.
 *
 * Under SDK v2 this is a *factory*: `serveStdio()` and `createMcpHandler()`
 * both build a fresh McpServer per connection/request, because MCP 2026-07-28
 * removed protocol sessions. All durable state lives in ./lib/store.ts, not in
 * the server instance.
 */

import { McpServer } from "@modelcontextprotocol/server";
import {
	registerSessionTools,
	registerSearchTools,
	registerCartTools,
	registerBrowseTools,
	registerLocationTools,
	registerCompareTools,
} from "./tools/index";
import { version } from "../version";
// Imported for its side effect: blocks checkout/payment URLs process-wide.
import "../lib/payment-guard";

const INSTRUCTIONS = `Shopping research assistant for Snoonu, Qatar's delivery platform.

PAYMENT AND ORDERING ARE DISABLED on this server. There is no checkout, payment
or place-order tool, and checkout/payment URLs are blocked at the network level.
Never tell the user an order was placed; they buy in the Snoonu app themselves.

Typical flow:
  1. find_best_value to search, filter on specs (e.g. min 256 GB, max 1 kg) and
     rank by value for money — unit price (per kg, per litre, per piece) for
     groceries, spec-per-QAR for electronics.
  2. compare_products to put 2-20 product ids side by side: specs, price,
     unit price, discount, stock, and the best pick per criterion.
  3. search_products / bulk_search / search_in_merchant / get_product_details
     for plain lookups.
  4. Optionally add_to_cart / get_cart to keep a shortlist in the user's cart.

Specs are parsed from product names and descriptions, not from a structured
Snoonu field: always say so, and tell the user to check the listing before
relying on a spec that matters to them.

Search, browse and compare work anonymously. Cart and address tools require login:
call login with the user's phone number, then verify_otp with the SMS code.`;

export function createSnoonuServer(): McpServer {
	const server = new McpServer(
		{
			name: "mcp-server-snoonu",
			version,
			description: "Search, compare specs vs price, and shortlist on Snoonu (Qatar delivery). Payment disabled.",
		},
		{
			instructions: INSTRUCTIONS,
			capabilities: { tools: {} },
		},
	);

	registerSessionTools(server);
	registerSearchTools(server);
	registerCartTools(server);
	registerBrowseTools(server);
	registerLocationTools(server);
	registerCompareTools(server);

	return server;
}

// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Comparison MCP tools (fork: zeraconteur/mcp-server-snoonu)
 *   find_best_value  — search + spec filters + value-for-money ranking
 *   compare_products — side-by-side table for products already found
 *
 * Both are read-only. Specs are parsed from listing text (see src/lib/compare).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
	searchProducts,
	searchInMerchant,
	searchMarket,
	fetchProductById,
	type CategoryName,
	type ProductResult,
} from "../../lib/api-client";
import {
	compareProducts,
	extractSpecs,
	passesFilters,
	NUMERIC_SPEC_KEYS,
	type CompareInput,
	type CompareRow,
	type Filters,
} from "../../lib/compare";
import { putProducts, getProduct, type ProductRecord } from "../lib/store";
import { ok, fail } from "../lib/result";

const CATEGORIES = [
	"Restaurants",
	"Groceries",
	"Pharmacy",
	"Flowers & Gifts",
	"Charity",
	"Tamwin",
	"Services",
	"Market",
] as const;

const SOURCE_NOTE =
	"Specs are parsed from the product name/description text, not a structured Snoonu field. Verify any spec that matters on the listing.";

const specKey = z.enum(NUMERIC_SPEC_KEYS);
const specBounds = z
	.partialRecord(specKey, z.number())
	.optional();

const rowSchema = z.record(z.string(), z.unknown());
const bestSchema = z.record(z.string(), z.unknown());

const findBestValueOutput = z.object({
	query: z.string(),
	searched: z.number(),
	matched: z.number(),
	ranked_by: z.enum(["value_score", "unit_price", "price"]).optional(),
	results: z.array(rowSchema),
	best: bestSchema.optional(),
	warnings: z.array(z.string()).optional(),
	note: z.string().optional(),
	hint: z.string().optional(),
});

const compareProductsOutput = z.object({
	ranked_by: z.enum(["value_score", "unit_price", "price"]),
	rows: z.array(rowSchema),
	best: bestSchema,
	warnings: z.array(z.string()),
	note: z.string(),
});

const SPEC_HELP = `Spec keys: net_quantity (total grams / millilitres / pieces), pack_count, storage_gb, ram_gb, screen_inch, resolution (HD=1, FHD=2, QHD=3, 4K=4, 8K=5), refresh_hz, battery_mah, power_w, megapixels, warranty_months.`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toRecord(p: ProductResult, merchantName: string, branchId?: string): ProductRecord {
	return {
		productId: p.productId,
		name: p.name,
		price: p.price,
		merchantId: p.merchantId,
		merchantName,
		branchId,
		imageUrl: p.imageUrl ?? undefined,
		description: p.description ?? undefined,
		isInStock: p.isInStock,
		isAvailable: p.isAvailable,
		stockCount: p.stockCount,
		originalPrice: p.originalPrice ?? undefined,
		discountPercentage: p.discountPercentage ?? undefined,
	};
}

function toInput(r: ProductRecord): CompareInput {
	const it: CompareInput = { id: r.productId, name: r.name, price: r.price, merchant: r.merchantName };
	if (r.branchId) it.branch_id = r.branchId;
	if (r.description) it.description = r.description;
	if (r.originalPrice) it.original_price = r.originalPrice;
	if (r.discountPercentage) it.discount_pct = r.discountPercentage;
	if (r.isInStock !== undefined) it.in_stock = r.isInStock && r.isAvailable !== false;
	return it;
}

/** Drop empty spec objects and noise so results stay token-cheap. */
function compactRow(r: CompareRow): Record<string, unknown> {
	const out: Record<string, unknown> = {
		rank: r.rank,
		id: r.id,
		name: r.name,
		price: r.price,
	};
	if (r.merchant) out.merchant = r.merchant;
	if (r.branch_id) out.branch_id = r.branch_id;
	if (r.original_price) out.original_price = r.original_price;
	if (r.discount_pct) out.discount_pct = r.discount_pct;
	if (r.in_stock === false) out.in_stock = false;
	const specs: Record<string, unknown> = { ...r.specs };
	if (r.specs.net_quantity) specs.net_quantity = r.specs.net_quantity.label;
	if (Object.keys(specs).length) out.specs = specs;
	if (r.unit_price) out.unit_price = `${r.unit_price.value} QAR/${r.unit_price.per}`;
	if (r.value_score !== undefined) out.value_score = r.value_score;
	if (r.missing_specs) out.missing_specs = r.missing_specs;
	return out;
}

async function chunkParallel<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += size) {
		out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
	}
	return out;
}

/** Gather candidate products for a query across merchants (and Snoonu Market). */
async function gatherCandidates(
	query: string,
	opts: { category?: (typeof CATEGORIES)[number]; deep: boolean; includeMarket: boolean },
): Promise<{ records: ProductRecord[]; errors: string[] }> {
	const records: ProductRecord[] = [];
	const errors: string[] = [];

	const wantMerchants = opts.category !== "Market";
	const wantMarket = opts.category === "Market" || opts.includeMarket;

	const tasks: Promise<void>[] = [];
	if (wantMerchants) {
		tasks.push(
			(async () => {
				const res = await searchProducts(query, {
					category: opts.category as CategoryName | undefined,
					productSize: 20,
				});
				const open = res.merchants.filter((m) => m.isOpen || m.acceptsScheduledOrders);
				await chunkParallel(open.slice(0, 15), 5, async (m) => {
					let products = m.products;
					if (opts.deep) {
						try {
							const deep = await searchInMerchant(m.branchId, query);
							if (deep.length) products = deep;
						} catch {
							/* keep the global-search products */
						}
					}
					for (const p of products) records.push(toRecord(p, m.name, m.branchId));
				});
			})().catch((e) => {
				errors.push(`merchant search: ${e instanceof Error ? e.message : String(e)}`);
			}),
		);
	}
	if (wantMarket) {
		tasks.push(
			searchMarket(query, { pageSize: 40 })
				.then((ps) => {
					for (const p of ps) records.push(toRecord(p, "Snoonu Market", ""));
				})
				.catch((e) => {
					errors.push(`Snoonu Market search: ${e instanceof Error ? e.message : String(e)}`);
				}),
		);
	}
	await Promise.all(tasks);

	// De-duplicate by product id, keeping the cheapest offer.
	const byId = new Map<string, ProductRecord>();
	for (const r of records) {
		const prev = byId.get(r.productId);
		if (!prev || r.price < prev.price) byId.set(r.productId, r);
	}
	const unique = [...byId.values()];
	await putProducts(unique);
	return { records: unique, errors };
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerCompareTools(server: McpServer) {
	// ── find_best_value ────────────────────────────────────────────────
	server.registerTool(
		"find_best_value",
		{
			title: "Find Best Value (specs vs price)",
			description: `Search Snoonu for a product, keep only listings that meet the user's spec and budget requirements, and rank them by value for money.

Ranking:
  - With "priorities" (e.g. ["storage_gb","ram_gb"]): value_score = how good the chosen specs are relative to the best in the set, divided by relative price. 1.0 = best specs at the lowest price.
  - Without priorities, when listings carry comparable quantities: price per kg / per litre / per piece (the right way to compare groceries and packs).
  - Otherwise: sticker price.
Out-of-stock items always rank last.

${SPEC_HELP}

Use min_specs / max_specs for hard requirements (a listing whose spec cannot be read is EXCLUDED by that filter, never assumed to pass). Use must_include / exclude_terms to drop accessories (e.g. exclude "case", "cover"). Read-only; no login needed. ${SOURCE_NOTE}

Follow up with compare_products on the shortlisted ids, or get_product_details for images and full descriptions.`,
			inputSchema: z.object({
				query: z.string().min(1).describe("What to look for, e.g. 'basmati rice', 'iphone 15', 'olive oil'"),
				category: z.enum(CATEGORIES).optional().describe("Restrict to one vertical. 'Market' = Snoonu Market (electronics, home, etc.)."),
				include_market: z
					.boolean()
					.optional()
					.describe("Also search Snoonu Market alongside merchants (default: true)."),
				deep_search: z
					.boolean()
					.optional()
					.describe("Search each merchant's full catalogue (slower, finds more). Default false."),
				priorities: z
					.array(specKey)
					.max(5)
					.optional()
					.describe("Specs that matter, most important first. Enables value_score ranking."),
				weights: z
					.array(z.number().positive())
					.max(5)
					.optional()
					.describe("Optional weights for priorities, same order (default equal)."),
				min_specs: specBounds.describe("Hard minimums, e.g. {\"storage_gb\":256,\"ram_gb\":8}"),
				max_specs: specBounds.describe("Hard maximums, e.g. {\"screen_inch\":6.5}"),
				max_price: z.number().positive().optional().describe("Budget ceiling in QAR"),
				must_include: z.array(z.string()).max(10).optional().describe("Every term must appear in name/description"),
				exclude_terms: z.array(z.string()).max(20).optional().describe("Drop listings mentioning any of these"),
				include_out_of_stock: z.boolean().optional().describe("Keep out-of-stock listings (default false)"),
				limit: z.number().int().positive().max(25).optional().describe("How many ranked results to return (default 10)"),
			}),
			outputSchema: findBestValueOutput,
			annotations: { readOnlyHint: true, openWorldHint: true },
		},
		async (args) => {
			const limit = args.limit ?? 10;
			const { records, errors } = await gatherCandidates(args.query, {
				category: args.category,
				deep: args.deep_search ?? false,
				includeMarket: args.include_market ?? true,
			});

			if (records.length === 0) {
				return fail(
					`Nothing found for "${args.query}". Try broader words, another category, or deep_search=true.`,
					errors.length ? { errors } : undefined,
				);
			}

			const filters: Filters = {
				max_price: args.max_price,
				min_specs: args.min_specs,
				max_specs: args.max_specs,
				must_include: args.must_include,
				exclude_terms: args.exclude_terms,
				in_stock_only: !args.include_out_of_stock,
			};
			const candidates = records.map(toInput).filter((it) =>
				passesFilters({ ...it, specs: extractSpecs(it.name, it.description) }, filters),
			);

			if (candidates.length === 0) {
				return ok({
					query: args.query,
					searched: records.length,
					matched: 0,
					results: [],
					hint: "Listings were found but none met every filter. A spec that is not written in the listing fails min/max filters — loosen them or drop one, then retry.",
				});
			}

			const result = compareProducts(candidates, { priorities: args.priorities, weights: args.weights });
			return ok({
				query: args.query,
				searched: records.length,
				matched: candidates.length,
				ranked_by: result.basis,
				results: result.rows.slice(0, limit).map(compactRow),
				best: result.best,
				warnings: [...result.warnings, ...errors],
				note: SOURCE_NOTE,
				hint: "Payment is disabled on this server: the user buys in the Snoonu app. Use compare_products(ids) to go deeper on a shortlist.",
			});
		},
	);

	// ── compare_products ───────────────────────────────────────────────
	server.registerTool(
		"compare_products",
		{
			title: "Compare Products (specs vs price)",
			description: `Put 2–20 products side by side: price, discount, stock, parsed specs, unit price (QAR per kg / L / piece) and, with "priorities", a value_score (chosen specs per QAR, 1.0 = best). Also returns the best id per criterion (cheapest, lowest unit price, biggest discount, highest of each spec).

Ids come from search_products, bulk_search, search_in_merchant or find_best_value. A product not seen in an earlier search needs its branch_id to be fetched live.

${SPEC_HELP}

Read-only; no login needed. ${SOURCE_NOTE}`,
			inputSchema: z.object({
				products: z
					.array(
						z.object({
							product_id: z.string().min(1),
							branch_id: z.string().optional(),
						}),
					)
					.min(2)
					.max(20)
					.describe("Products to compare"),
				priorities: z.array(specKey).max(5).optional().describe("Specs that matter, most important first"),
				weights: z.array(z.number().positive()).max(5).optional().describe("Weights for priorities"),
			}),
			outputSchema: compareProductsOutput,
			annotations: { readOnlyHint: true, openWorldHint: true },
		},
		async ({ products, priorities, weights }) => {
			const found: ProductRecord[] = [];
			const missing: string[] = [];
			await chunkParallel(products, 5, async ({ product_id, branch_id }) => {
				let rec = await getProduct(product_id);
				if (!rec && branch_id !== undefined) {
					try {
						const live = await fetchProductById(product_id, branch_id);
						rec = toRecord(live, `branch_${branch_id}`, branch_id);
						await putProducts([rec]);
					} catch {
						/* reported below */
					}
				}
				if (rec) found.push(rec);
				else missing.push(product_id);
			});

			if (found.length < 2) {
				return fail(
					`Need at least 2 known products to compare; could not resolve: ${missing.join(", ")}. Search for them first, or pass their branch_id.`,
					{ missing },
				);
			}

			const result = compareProducts(found.map(toInput), { priorities, weights });
			const warnings = [...result.warnings];
			if (missing.length) warnings.push(`Not found and skipped: ${missing.join(", ")}`);

			return ok({
				ranked_by: result.basis,
				rows: result.rows.map(compactRow),
				best: result.best,
				warnings,
				note: SOURCE_NOTE,
			});
		},
	);
}

// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Specs-vs-price comparison engine (fork: zeraconteur/mcp-server-snoonu).
 *
 * Snoonu exposes no structured spec fields — only a name, a free-text
 * description and prices. So specs are parsed from that text with conservative
 * patterns, and every result says where it came from. Pure functions only: no
 * network, no state, fully unit-tested in test/compare.test.ts.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Dimension = "mass" | "volume" | "count";

export interface NetQuantity {
	/** Total quantity in the base unit: grams, millilitres or pieces. */
	value: number;
	unit: "g" | "ml" | "pcs";
	dimension: Dimension;
	/** How it read in the listing, normalised, e.g. "6 x 330 ml". */
	label: string;
}

export interface Specs {
	net_quantity?: NetQuantity;
	pack_count?: number;
	storage_gb?: number;
	ram_gb?: number;
	screen_inch?: number;
	resolution?: "8K" | "4K" | "QHD" | "FHD" | "HD";
	refresh_hz?: number;
	battery_mah?: number;
	power_w?: number;
	megapixels?: number;
	warranty_months?: number;
}

/** Numeric specs a user can filter or rank on. */
export const NUMERIC_SPEC_KEYS = [
	"net_quantity",
	"pack_count",
	"storage_gb",
	"ram_gb",
	"screen_inch",
	"resolution",
	"refresh_hz",
	"battery_mah",
	"power_w",
	"megapixels",
	"warranty_months",
] as const;
export type NumericSpecKey = (typeof NUMERIC_SPEC_KEYS)[number];

const RESOLUTION_RANK: Record<NonNullable<Specs["resolution"]>, number> = {
	"8K": 5,
	"4K": 4,
	QHD: 3,
	FHD: 2,
	HD: 1,
};

/** Read a spec as a number (resolution → rank, net_quantity → base units). */
export function specValue(specs: Specs, key: NumericSpecKey): number | undefined {
	if (key === "net_quantity") return specs.net_quantity?.value;
	if (key === "resolution") return specs.resolution ? RESOLUTION_RANK[specs.resolution] : undefined;
	return specs[key];
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

const MASS_VOLUME_UNITS: Record<string, { factor: number; unit: "g" | "ml"; dimension: Dimension }> = {
	kg: { factor: 1000, unit: "g", dimension: "mass" },
	kgs: { factor: 1000, unit: "g", dimension: "mass" },
	g: { factor: 1, unit: "g", dimension: "mass" },
	gm: { factor: 1, unit: "g", dimension: "mass" },
	gms: { factor: 1, unit: "g", dimension: "mass" },
	gr: { factor: 1, unit: "g", dimension: "mass" },
	gram: { factor: 1, unit: "g", dimension: "mass" },
	grams: { factor: 1, unit: "g", dimension: "mass" },
	mg: { factor: 0.001, unit: "g", dimension: "mass" },
	lb: { factor: 453.592, unit: "g", dimension: "mass" },
	lbs: { factor: 453.592, unit: "g", dimension: "mass" },
	oz: { factor: 28.3495, unit: "g", dimension: "mass" },
	l: { factor: 1000, unit: "ml", dimension: "volume" },
	ltr: { factor: 1000, unit: "ml", dimension: "volume" },
	litre: { factor: 1000, unit: "ml", dimension: "volume" },
	litres: { factor: 1000, unit: "ml", dimension: "volume" },
	liter: { factor: 1000, unit: "ml", dimension: "volume" },
	liters: { factor: 1000, unit: "ml", dimension: "volume" },
	ml: { factor: 1, unit: "ml", dimension: "volume" },
	cl: { factor: 10, unit: "ml", dimension: "volume" },
};
const UNIT_ALT =
	"kgs|kg|mg|gms|gm|grams|gram|gr|g|lbs|lb|oz|ltr|litres|liters|litre|liter|ml|cl|l";
const NUM = "(\\d+(?:\\.\\d+)?)";

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** "1,5 kg" → "1.5 kg", "1,000 ml" → "1000 ml". */
function normaliseNumbers(text: string): string {
	return text.replace(/(\d),(\d{3})(?!\d)/g, "$1$2").replace(/(\d),(\d)/g, "$1.$2");
}

/** A bare uppercase "G" after a digit is a network generation (4G/5G), not grams. */
function isNetworkG(rawUnit: string): boolean {
	return rawUnit === "G";
}

function extractQuantity(text: string): { net?: NetQuantity; pack?: number } {
	// "6 x 330ml" / "6x330 ml" / "6 × 1.5L"
	const packFirst = new RegExp(`\\b(\\d{1,3})\\s*[x×*]\\s*${NUM}\\s*(${UNIT_ALT})\\b`, "i");
	// "330ml x 6"
	const packLast = new RegExp(`${NUM}\\s*(${UNIT_ALT})\\s*[x×*]\\s*(\\d{1,3})\\b`, "i");

	let m = packFirst.exec(text);
	if (m && !isNetworkG(m[3]!)) {
		const count = Number(m[1]);
		const each = Number(m[2]);
		const u = MASS_VOLUME_UNITS[m[3]!.toLowerCase()]!;
		return {
			pack: count,
			net: {
				value: round(count * each * u.factor),
				unit: u.unit,
				dimension: u.dimension,
				label: `${count} x ${each} ${m[3]!.toLowerCase()}`,
			},
		};
	}
	m = packLast.exec(text);
	if (m && !isNetworkG(m[2]!)) {
		const each = Number(m[1]);
		const count = Number(m[3]);
		const u = MASS_VOLUME_UNITS[m[2]!.toLowerCase()]!;
		return {
			pack: count,
			net: {
				value: round(count * each * u.factor),
				unit: u.unit,
				dimension: u.dimension,
				label: `${count} x ${each} ${m[2]!.toLowerCase()}`,
			},
		};
	}

	// Single quantity: "5kg", "1.5 L", "750 ML"
	const single = new RegExp(`(?<![\\w.])${NUM}\\s*(${UNIT_ALT})\\b`, "gi");
	for (const s of text.matchAll(single)) {
		if (isNetworkG(s[2]!)) continue;
		const u = MASS_VOLUME_UNITS[s[2]!.toLowerCase()]!;
		const value = Number(s[1]);
		if (value <= 0) continue;
		const pack = /\bpack of (\d{1,3})\b/i.exec(text);
		return {
			pack: pack ? Number(pack[1]) : undefined,
			net: {
				value: round(value * u.factor),
				unit: u.unit,
				dimension: u.dimension,
				label: `${value} ${s[2]!.toLowerCase()}`,
			},
		};
	}

	// Counts: "30 pcs", "pack of 12", "12-pack", "24's"
	const count =
		/\b(\d{1,4})\s*(?:pcs|pc|pieces|piece|count|ct|rolls|roll|sachets|capsules|caps|tablets|tabs|bags|eggs|pods|units|wipes)\b/i.exec(
			text,
		) ??
		/\bpack of (\d{1,4})\b/i.exec(text) ??
		/\b(\d{1,4})\s*-?\s*pack\b/i.exec(text) ??
		/\b(\d{1,4})'s\b/i.exec(text);
	if (count) {
		const n = Number(count[1]);
		if (n > 0) {
			return {
				pack: /pack/i.test(count[0]) ? n : undefined,
				net: { value: n, unit: "pcs", dimension: "count", label: `${n} pcs` },
			};
		}
	}
	return {};
}

function extractMemory(text: string): { ram?: number; storage?: number } {
	const toGb = (v: string, unit: string) => Number(v) * (unit.toUpperCase() === "TB" ? 1024 : 1);

	// "8/256GB", "8GB+256GB", "8 + 256 GB"
	const slash = /\b(\d{1,2})\s*(?:GB)?\s*[/+]\s*(\d{2,4}(?:\.\d+)?)\s*(GB|TB)\b/i.exec(text);
	if (slash) return { ram: Number(slash[1]), storage: toGb(slash[2]!, slash[3]!) };

	let ram: number | undefined;
	let rest = text;
	const ramLabel =
		/\b(\d{1,3})\s*GB\s*(?:(?:LP)?DDR\d\w*\s*)?(?:RAM|memory)\b/i.exec(text) ??
		/\bRAM\s*:?\s*(\d{1,3})\s*GB\b/i.exec(text);
	if (ramLabel) {
		ram = Number(ramLabel[1]);
		rest = text.replace(ramLabel[0], " ");
	}

	const values = [...rest.matchAll(/(?<![\w.])(\d{1,4}(?:\.\d+)?)\s*(GB|TB)\b/gi)].map((m) =>
		toGb(m[1]!, m[2]!),
	);
	if (values.length === 0) return { ram };
	const storage = Math.max(...values);
	if (ram === undefined && values.length >= 2) {
		const smaller = Math.min(...values);
		if (smaller !== storage && smaller <= 64) ram = smaller;
	}
	return { ram, storage };
}

/** Parse specs from a product's name and description. */
export function extractSpecs(name: string, description?: string | null): Specs {
	const text = normaliseNumbers(`${name} ${description ?? ""}`.replace(/\s+/g, " "));
	const specs: Specs = {};

	const { net, pack } = extractQuantity(text);
	if (net) specs.net_quantity = net;
	if (pack) specs.pack_count = pack;

	const { ram, storage } = extractMemory(text);
	if (ram !== undefined) specs.ram_gb = ram;
	if (storage !== undefined) specs.storage_gb = storage;

	const screen = /(?<![\w.])(\d{1,3}(?:\.\d{1,2})?)\s*(?:"|”|''|-?\s*inch(?:es)?\b)/i.exec(text);
	if (screen) {
		const v = Number(screen[1]);
		if (v >= 1 && v <= 120) specs.screen_inch = v;
	}

	if (/\b8K\b/i.test(text)) specs.resolution = "8K";
	else if (/\b(4K|UHD|2160p)\b/i.test(text)) specs.resolution = "4K";
	else if (/\b(QHD|2K|1440p)\b/i.test(text)) specs.resolution = "QHD";
	else if (/\b(FHD|Full\s*HD|1080p)\b/i.test(text)) specs.resolution = "FHD";
	else if (/\b(HD|720p)\b/.test(text)) specs.resolution = "HD";

	const hz = /\b(\d{2,3})\s*Hz\b/i.exec(text);
	if (hz) specs.refresh_hz = Number(hz[1]);

	const mah = /\b(\d{3,6})\s*mAh\b/i.exec(text);
	if (mah) specs.battery_mah = Number(mah[1]);

	const watt = /(?<![\w.])(\d{1,5}(?:\.\d+)?)\s*(?:W|watts?)\b/.exec(text) ?? /\b(\d{1,5})\s*watts?\b/i.exec(text);
	if (watt) specs.power_w = Number(watt[1]);

	const mp = /\b(\d{1,3}(?:\.\d)?)\s*MP\b/i.exec(text);
	if (mp) specs.megapixels = Number(mp[1]);

	const warranty = /\b(\d{1,2})\s*-?\s*(years?|yrs?|months?)\s*(?:of\s*)?(?:warranty|guarantee)\b/i.exec(text);
	if (warranty) {
		const n = Number(warranty[1]);
		specs.warranty_months = /^m/i.test(warranty[2]!) ? n : n * 12;
	}

	return specs;
}

// ---------------------------------------------------------------------------
// Unit price
// ---------------------------------------------------------------------------

export interface UnitPrice {
	value: number;
	per: "kg" | "L" | "piece";
}

/** Price per kg, per litre or per piece — undefined when no quantity is known. */
export function unitPrice(price: number, specs: Specs): UnitPrice | undefined {
	const q = specs.net_quantity;
	if (!q || q.value <= 0 || !(price > 0)) return undefined;
	if (q.dimension === "mass") return { value: round((price / q.value) * 1000), per: "kg" };
	if (q.dimension === "volume") return { value: round((price / q.value) * 1000), per: "L" };
	return { value: round(price / q.value, 3), per: "piece" };
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export interface Filters {
	max_price?: number;
	min_specs?: Partial<Record<NumericSpecKey, number>>;
	max_specs?: Partial<Record<NumericSpecKey, number>>;
	must_include?: string[];
	exclude_terms?: string[];
	in_stock_only?: boolean;
}

/**
 * True if a product meets every filter. A product whose spec could not be read
 * FAILS a min/max filter on that spec — it is never silently assumed to pass.
 */
export function passesFilters(
	item: { price: number; specs: Specs; name: string; description?: string; in_stock?: boolean },
	f: Filters,
): boolean {
	if (f.max_price !== undefined && item.price > f.max_price) return false;
	if (f.in_stock_only && item.in_stock === false) return false;
	const hay = `${item.name} ${item.description ?? ""}`.toLowerCase();
	if (f.must_include?.some((t) => !hay.includes(t.toLowerCase()))) return false;
	if (f.exclude_terms?.some((t) => hay.includes(t.toLowerCase()))) return false;
	for (const [k, min] of Object.entries(f.min_specs ?? {})) {
		const v = specValue(item.specs, k as NumericSpecKey);
		if (v === undefined || v < (min as number)) return false;
	}
	for (const [k, max] of Object.entries(f.max_specs ?? {})) {
		const v = specValue(item.specs, k as NumericSpecKey);
		if (v === undefined || v > (max as number)) return false;
	}
	return true;
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface CompareInput {
	id: string;
	name: string;
	price: number;
	merchant?: string;
	branch_id?: string;
	description?: string;
	original_price?: number;
	discount_pct?: number;
	in_stock?: boolean;
}

export interface CompareRow {
	rank: number;
	id: string;
	name: string;
	merchant?: string;
	branch_id?: string;
	price: number;
	original_price?: number;
	discount_pct?: number;
	in_stock?: boolean;
	specs: Specs;
	unit_price?: UnitPrice;
	/** 0–1, higher is better: chosen specs per QAR, relative to this set. */
	value_score?: number;
	missing_specs?: NumericSpecKey[];
}

export interface CompareResult {
	basis: "value_score" | "unit_price" | "price";
	rows: CompareRow[];
	best: {
		cheapest?: string;
		lowest_unit_price?: string;
		best_value?: string;
		biggest_discount?: string;
		highest: Partial<Record<NumericSpecKey, string>>;
	};
	warnings: string[];
}

export interface CompareOptions {
	/** Specs that matter, most important first. Enables value_score ranking. */
	priorities?: NumericSpecKey[];
	/** Optional weights, same order as priorities (default: equal). */
	weights?: number[];
}

/**
 * Rank products by value for money.
 *  - priorities given → value_score (weighted normalised specs ÷ relative price)
 *  - else, comparable quantities → unit price (QAR per kg / L / piece)
 *  - else → sticker price
 * Out-of-stock items always sink below in-stock ones.
 */
export function compareProducts(items: CompareInput[], opts: CompareOptions = {}): CompareResult {
	const warnings: string[] = [];
	const priorities = opts.priorities ?? [];

	const rows: CompareRow[] = items.map((it) => {
		const specs = extractSpecs(it.name, it.description);
		let discount = it.discount_pct;
		if (it.original_price && it.original_price > it.price) {
			discount = Math.round((1 - it.price / it.original_price) * 100);
		}
		const row: CompareRow = {
			rank: 0,
			id: it.id,
			name: it.name,
			price: it.price,
			specs,
		};
		if (it.merchant) row.merchant = it.merchant;
		if (it.branch_id) row.branch_id = it.branch_id;
		if (it.original_price && it.original_price > it.price) row.original_price = it.original_price;
		if (discount) row.discount_pct = discount;
		if (it.in_stock !== undefined) row.in_stock = it.in_stock;
		const up = unitPrice(it.price, specs);
		if (up) row.unit_price = up;
		const missing = priorities.filter((k) => specValue(specs, k) === undefined);
		if (missing.length) row.missing_specs = missing;
		return row;
	});

	// Decide the ranking basis.
	const withQty = rows.filter((r) => r.unit_price);
	const dims = new Set(withQty.map((r) => r.specs.net_quantity!.dimension));
	let basis: CompareResult["basis"] = "price";
	if (priorities.length > 0) {
		basis = "value_score";
	} else if (withQty.length >= 2 && dims.size === 1 && withQty.length * 2 >= rows.length) {
		basis = "unit_price";
		if (withQty.length < rows.length) {
			warnings.push(
				`No quantity found in the listing for: ${rows.filter((r) => !r.unit_price).map((r) => r.id).join(", ")} — ranked after the others.`,
			);
		}
	} else if (dims.size > 1) {
		warnings.push(
			`Products are sold in different units (${[...dims].join(", ")}) — ranked by sticker price; unit prices are only comparable within the same unit.`,
		);
	}

	// value_score
	if (basis === "value_score") {
		const weights = priorities.map((_, i) => opts.weights?.[i] ?? 1);
		const wSum = weights.reduce((a, b) => a + b, 0) || 1;
		const maxes = priorities.map((k) =>
			Math.max(0, ...rows.map((r) => specValue(r.specs, k) ?? 0)),
		);
		const minPrice = Math.min(...rows.map((r) => r.price).filter((p) => p > 0));
		for (const r of rows) {
			if (!(r.price > 0)) continue;
			let s = 0;
			priorities.forEach((k, i) => {
				const v = specValue(r.specs, k) ?? 0;
				s += maxes[i]! > 0 ? (weights[i]! * v) / maxes[i]! : 0;
			});
			r.value_score = round(s / wSum / (r.price / minPrice), 3);
		}
		const incomplete = rows.filter((r) => r.missing_specs?.length);
		if (incomplete.length) {
			warnings.push(
				`Some specs could not be read from the listing (counted as 0): ${incomplete
					.map((r) => `${r.id} [${r.missing_specs!.join(", ")}]`)
					.join("; ")}. Check those listings before deciding.`,
			);
		}
	}

	const key = (r: CompareRow): number => {
		if (basis === "value_score") return -(r.value_score ?? -1);
		if (basis === "unit_price") return r.unit_price ? r.unit_price.value : Number.POSITIVE_INFINITY;
		return r.price;
	};
	rows.sort((a, b) => {
		const stockA = a.in_stock === false ? 1 : 0;
		const stockB = b.in_stock === false ? 1 : 0;
		if (stockA !== stockB) return stockA - stockB;
		return key(a) - key(b) || a.price - b.price;
	});
	rows.forEach((r, i) => (r.rank = i + 1));

	// Best per criterion
	const argBest = (fn: (r: CompareRow) => number | undefined, dir: 1 | -1): string | undefined => {
		let best: CompareRow | undefined;
		let bestV = 0;
		for (const r of rows) {
			const v = fn(r);
			if (v === undefined) continue;
			if (!best || dir * v < dir * bestV) {
				best = r;
				bestV = v;
			}
		}
		return best?.id;
	};
	const best: CompareResult["best"] = { highest: {} };
	best.cheapest = argBest((r) => r.price, 1);
	if (basis === "unit_price") best.lowest_unit_price = argBest((r) => r.unit_price?.value, 1);
	if (basis === "value_score") best.best_value = rows.find((r) => r.in_stock !== false)?.id ?? rows[0]?.id;
	best.biggest_discount = argBest((r) => r.discount_pct, -1);
	if (!best.biggest_discount) delete best.biggest_discount;
	for (const k of NUMERIC_SPEC_KEYS) {
		const id = argBest((r) => specValue(r.specs, k), -1);
		if (id && rows.filter((r) => specValue(r.specs, k) !== undefined).length >= 2) best.highest[k] = id;
	}

	if (rows.some((r) => r.in_stock === false)) {
		warnings.push("Out-of-stock items are listed last.");
	}

	return { basis, rows, best, warnings };
}

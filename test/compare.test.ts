import { test, expect, describe } from "bun:test";
import {
	extractSpecs,
	unitPrice,
	compareProducts,
	passesFilters,
	type CompareInput,
} from "../src/lib/compare";

describe("extractSpecs — quantities", () => {
	test("multipack of volumes is totalled", () => {
		const s = extractSpecs("Coca-Cola Can 6 x 330ml");
		expect(s.pack_count).toBe(6);
		expect(s.net_quantity).toEqual({ value: 1980, unit: "ml", dimension: "volume", label: "6 x 330 ml" });
	});

	test("kg and litres are normalised to g and ml", () => {
		expect(extractSpecs("Basmati Rice 5kg").net_quantity?.value).toBe(5000);
		expect(extractSpecs("Almarai Fresh Milk 1.5 L").net_quantity?.value).toBe(1500);
		expect(extractSpecs("Olive oil 750 ML").net_quantity?.value).toBe(750);
		expect(extractSpecs("Sugar 1,5 kg").net_quantity?.value).toBe(1500);
	});

	test("piece counts", () => {
		expect(extractSpecs("Eggs Large 30 pcs").net_quantity).toMatchObject({ value: 30, unit: "pcs" });
		expect(extractSpecs("Tissue rolls, pack of 12").net_quantity).toMatchObject({ value: 12, unit: "pcs" });
	});

	test("5G is a network, not 5 grams", () => {
		const s = extractSpecs("Samsung Galaxy A55 5G 8GB 256GB");
		expect(s.net_quantity).toBeUndefined();
	});
});

describe("extractSpecs — electronics", () => {
	test("RAM/storage slash notation", () => {
		const s = extractSpecs("Xiaomi Redmi Note 13 8/256GB 6.67 inch 5000mAh 120Hz");
		expect(s.ram_gb).toBe(8);
		expect(s.storage_gb).toBe(256);
		expect(s.screen_inch).toBe(6.67);
		expect(s.battery_mah).toBe(5000);
		expect(s.refresh_hz).toBe(120);
	});

	test("explicit RAM label and TB storage", () => {
		const s = extractSpecs("Laptop 16GB RAM 1TB SSD 15.6\" FHD 65W");
		expect(s.ram_gb).toBe(16);
		expect(s.storage_gb).toBe(1024);
		expect(s.screen_inch).toBe(15.6);
		expect(s.resolution).toBe("FHD");
		expect(s.power_w).toBe(65);
	});

	test("two GB values without label: smaller is RAM", () => {
		const s = extractSpecs("Galaxy A15 4GB 128GB Black");
		expect(s.ram_gb).toBe(4);
		expect(s.storage_gb).toBe(128);
	});

	test("camera, warranty and 4K", () => {
		const s = extractSpecs("Smart TV 55 inch 4K UHD, 2 years warranty, 50MP");
		expect(s.screen_inch).toBe(55);
		expect(s.resolution).toBe("4K");
		expect(s.warranty_months).toBe(24);
		expect(s.megapixels).toBe(50);
	});
});

describe("unitPrice", () => {
	test("per kg, per litre, per piece", () => {
		expect(unitPrice(25, extractSpecs("Rice 5kg"))).toEqual({ value: 5, per: "kg" });
		expect(unitPrice(6, extractSpecs("Milk 1.5L"))).toEqual({ value: 4, per: "L" });
		expect(unitPrice(15, extractSpecs("Eggs 30 pcs"))).toEqual({ value: 0.5, per: "piece" });
		expect(unitPrice(10, extractSpecs("Bag"))).toBeUndefined();
	});
});

const p = (id: string, name: string, price: number, extra: Partial<CompareInput> = {}): CompareInput => ({
	id,
	name,
	price,
	merchant: "M",
	...extra,
});

describe("compareProducts", () => {
	test("groceries rank by unit price, not sticker price", () => {
		const r = compareProducts([
			p("a", "Rice 1kg", 7),
			p("b", "Rice 5kg", 30),
			p("c", "Rice 2kg", 13),
		]);
		expect(r.basis).toBe("unit_price");
		expect(r.rows.map((x) => x.id)).toEqual(["b", "c", "a"]);
		expect(r.best.cheapest).toBe("a");
		expect(r.best.lowest_unit_price).toBe("b");
	});

	test("electronics rank by spec-per-price on chosen priorities", () => {
		const r = compareProducts(
			[
				p("x", "Phone 8/128GB", 1000),
				p("y", "Phone 8/256GB", 1100),
				p("z", "Phone 12/512GB", 2500),
			],
			{ priorities: ["storage_gb", "ram_gb"] },
		);
		expect(r.basis).toBe("value_score");
		expect(r.rows[0]!.id).toBe("y");
		expect(r.best.highest.storage_gb).toBe("z");
		expect(r.rows.find((x) => x.id === "z")!.value_score).toBeLessThan(r.rows[0]!.value_score!);
	});

	test("mixed dimensions do not get a misleading unit-price ranking", () => {
		const r = compareProducts([p("a", "Milk 1L", 6), p("b", "Cheese 500g", 12)]);
		expect(r.basis).toBe("price");
		expect(r.warnings.join(" ")).toContain("different units");
	});

	test("discount and stock are surfaced", () => {
		const r = compareProducts([
			p("a", "Rice 5kg", 30, { original_price: 40, in_stock: false }),
			p("b", "Rice 5kg", 32),
		]);
		expect(r.rows.find((x) => x.id === "a")!.discount_pct).toBe(25);
		expect(r.best.biggest_discount).toBe("a");
		// Out of stock sinks below in-stock items
		expect(r.rows[0]!.id).toBe("b");
	});
});

describe("passesFilters", () => {
	const s = extractSpecs("Phone 8/256GB 6.7 inch");
	test("min/max spec and price", () => {
		expect(passesFilters({ price: 900, specs: s, name: "Phone" }, { min_specs: { storage_gb: 256 } })).toBe(true);
		expect(passesFilters({ price: 900, specs: s, name: "Phone" }, { min_specs: { storage_gb: 512 } })).toBe(false);
		expect(passesFilters({ price: 900, specs: s, name: "Phone" }, { max_price: 800 })).toBe(false);
		expect(passesFilters({ price: 900, specs: s, name: "Phone" }, { max_specs: { screen_inch: 6.5 } })).toBe(false);
	});
	test("unknown spec fails a min filter rather than passing silently", () => {
		expect(passesFilters({ price: 1, specs: {}, name: "x" }, { min_specs: { ram_gb: 8 } })).toBe(false);
	});
	test("include/exclude terms", () => {
		expect(passesFilters({ price: 1, specs: {}, name: "iPhone 15 case" }, { exclude_terms: ["case"] })).toBe(false);
		expect(passesFilters({ price: 1, specs: {}, name: "iPhone 15" }, { must_include: ["iphone"] })).toBe(true);
	});
});

import { test, expect, describe } from "bun:test";
import { isPaymentUrl, PaymentDisabledError } from "../src/lib/payment-guard";

describe("payment guard (fork)", () => {
	test("blocks checkout, payment and order placement URLs", () => {
		for (const url of [
			"https://snoonu.com/checkout",
			"https://snoonu.com/checkout?step=2",
			"https://admin.snoonu.com/api/v5/orders/place",
			"https://admin.snoonu.com/api/v5/orders",
			"https://admin.snoonu.com/api/v3/payment_methods",
			"https://admin.snoonu.com/api/v1/payments/intent",
			"https://admin.snoonu.com/api/v2/cards",
			"https://admin.snoonu.com/api/v1/wallet/top_up",
		]) {
			expect(isPaymentUrl(url), url).toBe(true);
		}
	});

	test("lets search, cart, address, login and order history through", () => {
		for (const url of [
			"https://admin.snoonu.com/api/v5/search/global",
			"https://admin.snoonu.com/api/v5/search/multi_search_in_merchant",
			"https://admin.snoonu.com/api/v7/products/123?branch_id=9",
			"https://snoomarket-web.snoonu.com/api/v1/multicart/sync",
			"https://admin.snoonu.com/api/v6/address",
			"https://admin.snoonu.com/api/v3/otp_verify",
			"https://admin.snoonu.com/api/v5/orders/open",
			"https://snoonu.com/",
			"https://snoonu.com/_next/static/chunks/pages/checkout-abc123.js",
		]) {
			expect(isPaymentUrl(url), url).toBe(false);
		}
	});

	test("fetch() to a payment URL is refused before it leaves the process", async () => {
		await expect(fetch("https://admin.snoonu.com/api/v5/orders/place", { method: "POST" })).rejects.toBeInstanceOf(
			PaymentDisabledError,
		);
	});
});

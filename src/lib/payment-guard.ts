// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Payment kill switch (fork: zeraconteur/mcp-server-snoonu).
 *
 * This fork is read-and-compare only: it can search, compare specs against
 * prices and manage a cart, but it can never reach checkout, pick a payment
 * method or place an order.
 *
 * The checkout/payment MCP tools and their browser automation were removed.
 * This module is the second layer: even if checkout code came back (an upstream
 * merge, a new tool, a prompt-injected model calling something unexpected), any
 * request to a checkout, payment or order-placement URL is refused before it
 * leaves the process — both for Node's fetch() and for the Playwright browser.
 *
 * There is deliberately no environment variable to turn this off.
 */

export const PAYMENT_DISABLED_MESSAGE =
	"Payment and ordering are disabled in this build (zeraconteur fork). " +
	"Use the comparison tools, then complete any purchase yourself in the Snoonu app.";

/**
 * URL patterns that lead to checkout, payment or order creation.
 * Reading past orders (GET /orders/open etc.) is not matched.
 */
const BLOCKED_PATTERNS: RegExp[] = [
	/\/checkout(\/|\?|#|$)/i,
	/\/orders\/place/i,
	/\/orders\/create/i,
	/\/orders\/?(\?|$)/i, // POST /orders (create)
	/\/payments?(\/|\?|#|$)/i,
	/\/payment[-_]methods?/i,
	/\/place[-_]?order/i,
	/\/pay(\/|\?|#|$)/i,
	/\/wallet\/(top[-_]?up|charge)/i,
	/\/cards?(\/|\?|#|$)/i,
];

/** True if `url` points at checkout, payment or order placement. */
export function isPaymentUrl(url: string): boolean {
	let path: string;
	try {
		const u = new URL(url);
		path = u.pathname + u.search;
	} catch {
		path = url;
	}
	return BLOCKED_PATTERNS.some((re) => re.test(path));
}

export class PaymentDisabledError extends Error {
	constructor(url: string) {
		super(`${PAYMENT_DISABLED_MESSAGE} (blocked: ${url})`);
		this.name = "PaymentDisabledError";
	}
}

let fetchGuardInstalled = false;

/**
 * Wrap globalThis.fetch so a checkout/payment/order URL throws instead of
 * being sent. Idempotent.
 */
export function installFetchGuard(): void {
	if (fetchGuardInstalled) return;
	fetchGuardInstalled = true;
	const original = globalThis.fetch;
	const guarded = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: (input as Request).url;
		if (isPaymentUrl(url)) {
			return Promise.reject(new PaymentDisabledError(url));
		}
		return original(input, init);
	}) as typeof fetch;
	Object.assign(guarded, original);
	globalThis.fetch = guarded;
}

/** Minimal shape of a Playwright BrowserContext we need, to avoid a hard type import. */
interface RoutableContext {
	route(
		matcher: (url: URL) => boolean,
		handler: (route: { abort(code?: string): Promise<void>; request(): { url(): string } }) => unknown,
	): Promise<unknown>;
}

/** Abort every browser request (navigation, XHR, fetch) to a payment URL. */
export async function blockPaymentInBrowser(ctx: RoutableContext): Promise<void> {
	await ctx.route(
		(url) => isPaymentUrl(url.href),
		async (route) => {
			console.error(`[payment-guard] blocked browser request: ${route.request().url()}`);
			await route.abort("blockedbyclient");
		},
	);
}

// Install as soon as this module is imported anywhere in the process.
installFetchGuard();

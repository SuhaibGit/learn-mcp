/**
 * Worker-safe CIMD metadata fetcher.
 *
 * The CIMD plugin requires a transport that:
 * - allows only HTTPS (except loopback is rejected anyway for CIMD client IDs; we keep HTTPS-only)
 * - resolves hostname once / rejects RFC 6890 special-use addresses / pins the approved address
 * - refuses redirects (returns the redirect response unfollowed)
 * - preserves method, headers and abort signal
 *
 * Workers cannot do custom DNS resolution or socket pinning. This transport enforces the
 * HTTPS/public-host checks that can be done in a Worker (IP-literal classification and obvious
 * special-use hostnames) and relies on Cloudflare's fetch egress for name resolution. It still
 * refuses redirects and rejects non-public/special-use IP literals, which blocks the common SSRF
 * cases. The remaining DNS-rebinding gap is a Workers runtime limitation to document in NOTES.
 */
import { classifyHost, isPublicRoutableHost } from "@better-auth/core/utils/host";

const BODY_FORBIDDEN_RESPONSE_STATUSES = new Set([204, 205, 304]);

function isRedirectStatus(status: number): boolean {
	return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function normalizeHostname(hostname: string): string {
	return hostname.replace(/^\[|\]$/g, "");
}

function rejectSpecialUseHost(url: URL): void {
	const host = normalizeHostname(url.hostname);
	// classifyHost treats FQDNs as "fqdn" (not an IP literal). We can still reject localhost.
	if (host.toLowerCase() === "localhost" || host.toLowerCase().endsWith(".localhost")) {
		throw new TypeError("metadata hostname must not be localhost");
	}

	const classified = classifyHost(host);
	if (classified.literal !== "fqdn") {
		// IP literal (or bracketed form normalized above). Reject anything not public-routable.
		if (classified.kind !== "public" || !isPublicRoutableHost(classified.canonical)) {
			throw new TypeError("metadata hostname must resolve only to public-routable addresses");
		}
	}
	// For FQDNs we cannot resolve DNS in Workers; we only reject obvious special-use names.
}

export async function fetchClientMetadataResource(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const request = new Request(input, init);
	const url = new URL(request.url);

	if (url.protocol !== "https:") {
		throw new TypeError("CIMD transport requires an HTTPS URL");
	}
	if (request.method !== "GET" && request.method !== "HEAD") {
		throw new TypeError("CIMD transport supports only GET and HEAD");
	}

	init?.signal?.throwIfAborted();
	rejectSpecialUseHost(url);

	const headers = new Headers(request.headers);
	// Preserve caller-provided headers; Request() already normalized them.

	const response = await fetch(url.toString(), {
		method: request.method,
		headers,
		redirect: "manual",
		signal: init?.signal ?? request.signal,
	});

	// Return redirect responses unfollowed; the CIMD plugin rejects redirected responses.
	// (We also explicitly reject the common redirect statuses in tests/defense-in-depth.)
	if (isRedirectStatus(response.status) || response.redirected) {
		// Return the response as-is (unfollowed). The plugin will reject it.
		return stripBodyForStatus(response, request.method);
	}

	if (response.status === 304) {
		// 304 is allowed by the plugin only when conditional validators were sent.
		// Return it unfollowed with no body.
		return stripBodyForStatus(response, request.method);
	}

	return stripBodyForStatus(response, request.method);
}

function stripBodyForStatus(response: Response, method: string): Response {
	const status = response.status;
	const bodyless = method === "HEAD" || BODY_FORBIDDEN_RESPONSE_STATUSES.has(status);
	if (!bodyless) {
		return new Response(response.body, {
			status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}
	// Ensure no body for HEAD/204/205/304.
	return new Response(null, {
		status,
		statusText: response.statusText,
		headers: response.headers,
	});
}

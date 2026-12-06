import { getRequest } from "@tanstack/react-start/server";

/**
 * Fetch-Metadata sibling isolation — **server-only** (`.server.ts` suffix).
 *
 * MUST keep the `.server` suffix: this file imports `@tanstack/react-start/server`
 * (`getRequest` → Node `AsyncLocalStorage`). If it is imported from a dual
 * client/server module under a non-`.server` name, Vite ships it to the browser
 * and the app dies with: `AsyncLocalStorage is not a constructor`.
 *
 * Apps deployed on `*.grok.me` are "same-site" to each other but MUTUALLY
 * UNTRUSTED, and a `SameSite=Lax` session cookie IS sent on same-site
 * subrequests — so without this, a malicious sibling could make a SCRIPTED
 * (fetch/XHR/form-POST) request to this app's server functions and ride this
 * app's session cookie.
 *
 * We allow only: same-origin requests (this app's own client), non-browser
 * requests (SSR / server-to-server, which send no `Sec-Fetch-Site`), and
 * top-level GET navigations (how the OAuth callback and normal page loads
 * arrive). Every cross-site / same-site *scripted* request is rejected.
 * Together with `__Host-` cookies and Better Auth's `trustedOrigins`, this
 * closes the sibling-tenant attack surface. Enforced at the `authMiddleware`
 * chokepoint (see `middleware.ts`).
 */
export class CrossSiteRequestError extends Error {
  readonly status = 403;
  constructor() {
    super("Forbidden: cross-site request blocked");
    this.name = "CrossSiteRequestError";
  }
}

export type SameSiteOptions = {
  /**
   * Vault reads set this. A missing `Sec-Fetch-Site` is normal for curl and
   * for server-side calls, and that is fine for public download routes. It is
   * not proof that the caller is this app's own page, so the cookie vault
   * refuses it. `same-origin` and `none` still pass.
   */
  requireFetchMetadata?: boolean;
};

/** Throw `CrossSiteRequestError` for a scripted cross-site/sibling request. */
export function assertSameSite(request: Request | undefined, options?: SameSiteOptions): void {
  if (!request) {
    if (options?.requireFetchMetadata) throw new CrossSiteRequestError();
    return;
  }
  const site = request.headers.get("sec-fetch-site");
  // Non-browser client (no header), the app's own origin, or a direct
  // (address-bar/bookmark) load are all fine — unless the caller asked for
  // fetch metadata, in which case a missing header is rejected.
  if (!site) {
    if (options?.requireFetchMetadata) throw new CrossSiteRequestError();
    return;
  }
  if (site === "same-origin" || site === "none") return;
  // A top-level GET navigation (e.g. the broker's OAuth callback redirect) is
  // fine even when it's cross-site; scripted requests never set navigate mode.
  const dest = request.headers.get("sec-fetch-dest");
  const isTopLevelGet =
    request.headers.get("sec-fetch-mode") === "navigate" &&
    request.method === "GET" &&
    dest !== "object" &&
    dest !== "embed";
  if (isTopLevelGet) return;
  throw new CrossSiteRequestError();
}

export function assertSameSiteRequest(options?: SameSiteOptions): void {
  let request: Request | undefined;
  try {
    request = getRequest();
  } catch (error) {
    // No HTTP request (a direct handler call, or a render outside the server).
    // Fetch Metadata only exists on a real request. A LAN client still has one,
    // and a missing Sec-Fetch-Site on that request is rejected below.
    if (options?.requireFetchMetadata) return;
    throw error;
  }
  assertSameSite(request, options);
}

/** 403 for a scripted sibling request; null when the request may proceed. */
export function crossSiteResponse(request: Request): Response | null {
  try {
    assertSameSite(request);
    return null;
  } catch (error) {
    if (error instanceof CrossSiteRequestError) {
      return Response.json({ error: "Forbidden." }, { status: 403 });
    }
    throw error;
  }
}

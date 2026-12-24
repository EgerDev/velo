import { cookiesForDownload } from "./cookie-store.ts";

/** Attach an optional YouTube session without changing anonymous payloads. */
export function withCookies<T extends object>(cookies: string | undefined, data: T): T & { cookies?: string } {
  return cookies?.trim() ? { ...data, cookies } : data;
}

/** Metadata uses the same custody rule as downloads: only a signed-in vault
 * session may send imported YouTube cookies to same-origin server functions. */
export function withMetadataCookies<T extends object>(
  signedIn: boolean | null | undefined,
  data: T,
): T & { cookies?: string } {
  return withCookies(cookiesForDownload(signedIn), data);
}

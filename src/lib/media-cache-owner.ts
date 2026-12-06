export type MediaCacheScope = Readonly<{ owner: string; signal: AbortSignal }>;

let controller = new AbortController();
let scope: MediaCacheScope = { owner: "guest", signal: controller.signal };

export function setMediaCacheOwner(ownerId: string) {
  const owner = ownerId || "guest";
  if (scope.owner === owner) return;
  const previous = controller;
  controller = new AbortController();
  scope = { owner, signal: controller.signal };
  previous.abort(new DOMException("aborted", "AbortError"));
}

export function mediaCacheOwner(): string {
  return scope.owner;
}

export function mediaCacheScope(): MediaCacheScope {
  return scope;
}

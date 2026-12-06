let mediaOwner = "guest";

export function setMediaCacheOwner(ownerId: string) {
  mediaOwner = ownerId || "guest";
}

export function mediaCacheOwner(): string {
  return mediaOwner;
}

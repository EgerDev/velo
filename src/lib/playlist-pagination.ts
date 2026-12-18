/** Shared limits for playlist/channel extraction. The cap keeps serverless
 * continuation fan-out bounded while still covering normal archival batches. */
export const PLAYLIST_DEFAULT_LIMIT = 100;
export const PLAYLIST_MAX_LIMIT = 500;
export const COLLECTION_MAX_PAGES = 20;

export function normalizeCollectionLimit(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return PLAYLIST_DEFAULT_LIMIT;
  return Math.max(1, Math.min(PLAYLIST_MAX_LIMIT, Math.floor(value)));
}

/** Metadata budget units for a collection lookup: one per hundred requested
 * items, so a 500-item expansion cannot masquerade as a single cheap lookup. */
export function collectionMetadataCost(limit: number | undefined): number {
  return Math.max(1, Math.ceil(normalizeCollectionLimit(limit) / 100));
}

export function parseTotalItems(text: string | null | undefined): number | null {
  if (!text) return null;
  // Abbreviated labels such as "1.2K" are not exact collection totals; turning
  // them into 12 would be worse than reporting the total as unknown.
  if (/\d(?:[.,]\d+)?\s*[kmb]\b/i.test(text) || /\d\s*\+/.test(text)) return null;
  const digits = text.replace(/[^\d]/g, "");
  if (!digits) return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

export type ContinuationCollection<TItem> = {
  items: TItem[];
  truncated: boolean;
  pages: number;
};

/**
 * Walk a youtubei.js-style continuation feed to an explicit limit. Deduplication
 * happens before the limit check: YouTube sometimes repeats an item across a
 * continuation boundary, and counting that repeat would drop the next new item.
 */
export async function collectContinuationItems<TPage, TItem>(opts: {
  firstPage: TPage;
  limit: number;
  maxPages?: number;
  readItems: (page: TPage) => readonly TItem[];
  keyOf: (item: TItem) => string;
  hasContinuation: (page: TPage) => boolean;
  getContinuation: (page: TPage) => Promise<TPage>;
  /** Return what was already collected when a later continuation fails. */
  stopOnContinuationError?: boolean;
}): Promise<ContinuationCollection<TItem>> {
  const limit = normalizeCollectionLimit(opts.limit);
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? COLLECTION_MAX_PAGES));
  const items: TItem[] = [];
  const seen = new Set<string>();
  let page = opts.firstPage;
  let pages = 0;
  let truncated = false;

  while (pages < maxPages) {
    pages += 1;
    let unusedUniqueItem = false;
    for (const item of opts.readItems(page)) {
      const key = opts.keyOf(item);
      if (seen.has(key)) continue;
      if (items.length >= limit) {
        unusedUniqueItem = true;
        break;
      }
      seen.add(key);
      items.push(item);
    }

    const more = opts.hasContinuation(page);
    if (unusedUniqueItem || (items.length >= limit && more)) {
      truncated = true;
      break;
    }
    if (items.length >= limit || !more) break;
    if (pages >= maxPages) {
      truncated = true;
      break;
    }
    try {
      page = await opts.getContinuation(page);
    } catch (error) {
      if (!opts.stopOnContinuationError) throw error;
      truncated = true;
      break;
    }
  }

  return { items, truncated, pages };
}

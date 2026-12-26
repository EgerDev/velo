import type { BulkItem } from "./bulk-download.ts";

/** Decide which visible rows a checkbox click affects. Shift-clicks reuse the
 * browser/file-manager convention: the clicked row's new state is applied to
 * the inclusive range from the previous anchor row. */
export function planBulkSelectionToggle(
  visible: BulkItem[],
  id: string,
  shiftKey: boolean,
  anchorId: string | null,
): { ids: Set<string>; selected: boolean } | null {
  const actualIndex = visible.findIndex((item) => item.id === id);
  const current = visible[actualIndex];
  if (!current) return null;
  const anchorIndex = shiftKey && anchorId ? visible.findIndex((item) => item.id === anchorId) : -1;
  const selected = current.selected === false;
  if (anchorIndex < 0) {
    return { ids: new Set([id]), selected };
  }
  const start = Math.min(anchorIndex, actualIndex);
  const end = Math.max(anchorIndex, actualIndex);
  return {
    ids: new Set(visible.slice(start, end + 1).map((item) => item.id)),
    selected,
  };
}

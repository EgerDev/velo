import type { BulkItem } from "./bulk-download.ts";

/** Decide which visible rows a checkbox click affects. Shift-clicks reuse the
 * browser/file-manager convention: the clicked row's new state is applied to
 * the inclusive range from the previous anchor row. */
export function planBulkSelectionToggle(
  items: BulkItem[],
  id: string,
  index: number,
  shiftKey: boolean,
  anchorIndex: number | null,
): { indexes: number[]; selected: boolean } | null {
  const actualIndex = items[index]?.id === id ? index : items.findIndex((item) => item.id === id);
  const current = actualIndex >= 0 ? items[actualIndex] : null;
  if (!current) return null;
  const selected = current.selected === false;
  if (!shiftKey || anchorIndex === null || anchorIndex < 0 || anchorIndex >= items.length) {
    return { indexes: [actualIndex], selected };
  }
  const start = Math.min(anchorIndex, actualIndex);
  const end = Math.max(anchorIndex, actualIndex);
  return {
    indexes: Array.from({ length: end - start + 1 }, (_, offset) => start + offset),
    selected,
  };
}

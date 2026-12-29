import { lazy, Suspense, useEffect, useState } from "react";
import type { CommandPaletteProps } from "@/components/command-palette";
import { claimPaletteShortcut } from "@/lib/use-keyboard-shortcuts";

const CommandPalette = lazy(() =>
  import("@/components/command-palette").then((module) => ({ default: module.CommandPalette })),
);

type Props = Omit<CommandPaletteProps, "open" | "onOpenChange">;

/**
 * Keeps the global shortcut tiny and the palette package out of startup. The
 * full command menu is imported on first use, then remains mounted so repeat
 * opens are instant.
 */
export function LazyCommandPalette(props: Props) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!claimPaletteShortcut(event)) return;
      setMounted(true);
      setOpen((value) => !value);
    };
    // When open, claim Ctrl+K before cmdk handles it as an Up arrow.
    document.addEventListener("keydown", onKey, open);
    return () => document.removeEventListener("keydown", onKey, open);
  }, [open]);

  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <CommandPalette {...props} open={open} onOpenChange={setOpen} />
    </Suspense>
  );
}

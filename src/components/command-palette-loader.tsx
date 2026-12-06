import { lazy, Suspense, useEffect, useState } from "react";
import type { CommandPaletteProps } from "@/components/command-palette";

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
      if (event.key.toLowerCase() !== "k" || (!event.metaKey && !event.ctrlKey)) return;
      event.preventDefault();
      setMounted(true);
      setOpen((value) => !value);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <CommandPalette {...props} open={open} onOpenChange={setOpen} />
    </Suspense>
  );
}

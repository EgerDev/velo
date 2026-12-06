import { lazy, Suspense, useSyncExternalStore } from "react";
import { getToasterRequested, subscribeToaster } from "@/lib/lazy-toast";

const SonnerToaster = lazy(async () => {
  const { Toaster } = await import("sonner");
  return { default: Toaster };
});

function getServerSnapshot() {
  return false;
}

export function LazyToaster() {
  const requested = useSyncExternalStore(subscribeToaster, getToasterRequested, getServerSnapshot);
  if (!requested) return null;

  return (
    <Suspense fallback={null}>
      <SonnerToaster
        theme="dark"
        position="bottom-center"
        toastOptions={{
          className:
            "!bg-elevated !text-fg !border-0 !shadow-[var(--shadow-border)] !font-sans",
        }}
      />
    </Suspense>
  );
}

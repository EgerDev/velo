import { useEffect, useRef, useState } from "react";
import { writeClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/lazy-toast";

export function useTextCopy(source: unknown) {
  const [result, setResult] = useState<{ source: unknown; key?: string; text?: string }>();
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    generation.current++;
    window.clearTimeout(timer.current);
  }, [source]);

  async function copy(key: string, value: string, message: string) {
    const attempt = ++generation.current;
    window.clearTimeout(timer.current);
    setResult(undefined);
    const ok = await writeClipboard(value);
    if (generation.current !== attempt) return;
    if (!ok) {
      setResult({ source, text: value });
      return;
    }
    setResult({ source, key });
    toast.success(message);
    timer.current = window.setTimeout(() => setResult(undefined), 2000);
  }

  const current = result?.source === source ? result : undefined;
  const fallback = current?.text !== undefined && (
    <div className="space-y-1">
      <p role="alert">Clipboard unavailable. Select and copy the text below.</p>
      <textarea
        aria-label="Text to copy"
        readOnly
        rows={3}
        className="w-full rounded border border-border bg-bg p-2 font-mono text-fg"
        value={current.text}
        onFocus={(event) => event.currentTarget.select()}
      />
    </div>
  );
  return { copy, copiedKey: current?.key, fallback };
}

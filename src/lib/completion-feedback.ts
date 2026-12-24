/** Format live browser tab title for active download / bulk queue progress. */
export function formatTabProgressTitle(opts: {
  baseTitle: string;
  active: boolean;
  percent: number;
  completed?: number;
  total?: number;
}): string {
  if (!opts.active) return opts.baseTitle;
  const pct = Math.max(0, Math.min(100, Math.round(opts.percent)));
  if (typeof opts.completed === "number" && typeof opts.total === "number" && opts.total > 0) {
    return `[${pct}% · ${opts.completed}/${opts.total}] ${opts.baseTitle}`;
  }
  return `[${pct}%] ${opts.baseTitle}`;
}

/** Play a subtle zero-dependency Web Audio 2-note chime when a download/batch completes. */
export function playCompletionChime(kind: "success" | "error" = "success"): boolean {
  if (typeof window === "undefined") return false;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return false;
  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = kind === "success" ? [523.25, 783.99] : [330, 246.94];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.3);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 650);
    return true;
  } catch {
    return false;
  }
}

/** Measure rough browser download bandwidth in Mbps using a tiny same-origin fetch + Connection API fallback. */
export async function runQuickBandwidthSelfTest(): Promise<{ mbps: number; source: "probe" | "connection" }> {
  if (typeof window !== "undefined") {
    try {
      const t0 = performance.now();
      const res = await fetch(`${window.location.origin}/?_bw=${Date.now()}`, { cache: "no-store" });
      const buf = await res.arrayBuffer();
      const elapsedSec = Math.max(0.005, (performance.now() - t0) / 1000);
      if (buf.byteLength >= 1024) {
        const bits = buf.byteLength * 8;
        const measured = Math.round((bits / elapsedSec) / 1_000_000);
        const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
        const hint = typeof conn?.downlink === "number" && conn.downlink > 0 ? conn.downlink : null;
        // Local tiny HTML probes can over-estimate on fast localhost; blend sensibly with Network Information API when present.
        const mbps = Math.max(5, Math.min(1000, hint ? Math.round((measured + hint * 2) / 3) : measured));
        return { mbps, source: "probe" };
      }
    } catch {
      // Fall through to navigator.connection
    }
    const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
    if (typeof conn?.downlink === "number" && conn.downlink > 0) {
      return { mbps: Math.max(5, Math.round(conn.downlink)), source: "connection" };
    }
  }
  return { mbps: 50, source: "connection" };
}

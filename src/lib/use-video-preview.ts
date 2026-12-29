import { useEffect, useRef, useState } from "react";

const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";

/** Keep the same embed for every seek. Only the first play sets the URL start time. */
export function useVideoPreview(videoId: string, duration: number | null) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [start, setStart] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [rate, setRate] = useState(1);
  const [ready, setReady] = useState(false);
  const position = useRef(0);
  const pendingSeek = useRef<number | null>(null);

  function send(func: string, args: unknown[]) {
    frame.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func, args }), PLAYER_ORIGIN,
    );
  }

  useEffect(() => {
    const player = frame.current?.contentWindow;
    if (!loaded || !player) return;
    // The iframe may still be booting when its load event fires. Subscribe
    // until it reports a clock value, without re-rendering on playback ticks.
    const subscribe = () => player.postMessage(JSON.stringify({ event: "listening", id: videoId }), PLAYER_ORIGIN);
    let attempts = 0;
    const timer = window.setInterval(() => {
      subscribe();
      if (++attempts >= 40) window.clearInterval(timer);
    }, 250);

    function receive(event: MessageEvent) {
      if (event.source !== player || event.origin !== PLAYER_ORIGIN) return;
      let data;
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.event !== "infoDelivery" && data?.event !== "initialDelivery") return;
      const { currentTime, playbackRate } = data.info ?? {};
      if (Number.isFinite(playbackRate) && playbackRate > 0) setRate(playbackRate);
      if (!Number.isFinite(currentTime)) return;
      window.clearInterval(timer);
      setReady(true);
      position.current = pendingSeek.current ?? currentTime;
      if (pendingSeek.current !== null) {
        send("seekTo", [pendingSeek.current, true]);
        pendingSeek.current = null;
      }
    }

    window.addEventListener("message", receive);
    subscribe();
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("message", receive);
    };
  }, [loaded, videoId]);

  function seek(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    const target = Math.max(0, Math.min(duration || Infinity, seconds));
    position.current = target;
    if (start === null) setStart(Math.floor(target));
    else if (ready) send("seekTo", [target, true]);
    else pendingSeek.current = target;
  }

  return {
    frame,
    onLoad: () => setLoaded(true),
    ready,
    rate,
    src: start === null ? null :
      `${PLAYER_ORIGIN}/embed/${videoId}?autoplay=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}&start=${start}`,
    seek,
    skip: (delta: number) => seek(position.current + delta),
    changeRate(next: number) {
      setRate(next);
      send("setPlaybackRate", [next]);
    },
  };
}

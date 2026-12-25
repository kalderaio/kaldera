import { useEffect, useState } from "react";
import { getToken } from "./api";
import { LIVE_HLS } from "./cameraLive";
import type { WhepState } from "./livePool";

export const hlsUrl = (path: string) => `${LIVE_HLS}/${path}/index.m3u8`;

/**
 * Low-latency HLS from the relay into `video` while `on`, through hls.js (loaded on first use). The relay asks the
 * live service about the same bearer token as for WebRTC; a feed must allow HLS.
 */
export function useHls(video: HTMLVideoElement | null, path: string, on: boolean): { state: WhepState; retry: () => void } {
  const [state, setState] = useState<WhepState>("idle");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!on || !video || !path) {
      setState("idle");
      return;
    }
    let closed = false;
    let destroy: (() => void) | null = null;
    setState("connecting");
    import("hls.js")
      .then(({ default: Hls }) => {
        if (closed) return;
        if (!Hls.isSupported()) return setState("failed");
        const hls = new Hls({
          lowLatencyMode: true,
          backBufferLength: 10,
          xhrSetup: (xhr) => {
            const token = getToken();
            if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
          },
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => !closed && setState("playing"));
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (closed || !data.fatal) return;
          const code = data.response?.code;
          setState(code === 401 || code === 403 ? "denied" : "failed");
        });
        hls.loadSource(hlsUrl(path));
        hls.attachMedia(video);
        destroy = () => hls.destroy();
      })
      .catch(() => !closed && setState("failed"));
    return () => {
      closed = true;
      destroy?.();
      video.removeAttribute("src");
    };
  }, [video, path, on, attempt]);
  return { state, retry: () => setAttempt((n) => n + 1) };
}

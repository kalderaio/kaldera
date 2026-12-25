/**
 * Server-Sent Events over fetch. EventSource cannot send an Authorization header, so streams that need the
 * session token (the live waveform feed) are read with fetch and parsed here, following the WHATWG
 * "event stream interpretation" rules:
 *
 *  - lines end with CRLF, LF or CR, and a line ending may be split across chunks;
 *  - a blank line dispatches the event built so far;
 *  - "field: value" (one optional space after the colon); "data" lines are joined with "\n";
 *  - a line starting with ":" is a comment (servers send them as heartbeats);
 *  - an event with no data is not dispatched; the type defaults to "message".
 */

export type SseEvent = { event: string; data: string; id: string | null };

export type SseHandlers = {
  onEvent: (e: SseEvent) => void;
  /** Comment lines, without the leading colon. Heartbeats arrive here. */
  onComment?: (text: string) => void;
};

export type SseParser = {
  /** Feeds decoded text. Chunks may split lines or events anywhere. */
  push(chunk: string): void;
  /** Ends the stream: an event without its closing blank line is discarded, as the spec requires. */
  end(): void;
};

export function createSseParser(h: SseHandlers): SseParser {
  let buffer = "";
  let pendingCR = false;
  let event = "";
  let data: string[] = [];
  let id: string | null = null;

  const line = (l: string) => {
    if (l === "") {
      if (data.length > 0) h.onEvent({ event: event || "message", data: data.join("\n"), id });
      event = "";
      data = [];
      return;
    }
    if (l.startsWith(":")) {
      h.onComment?.(l.slice(1).replace(/^ /, ""));
      return;
    }
    const colon = l.indexOf(":");
    const field = colon < 0 ? l : l.slice(0, colon);
    let value = colon < 0 ? "" : l.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    else if (field === "id" && !value.includes("\0")) id = value;
    // "retry" and unknown fields are ignored: reconnection is the caller's policy.
  };

  return {
    push(chunk) {
      let text = chunk;
      // A CR at the end of the previous chunk may be the first half of a CRLF.
      if (pendingCR && text.startsWith("\n")) text = text.slice(1);
      pendingCR = false;
      buffer += text;
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        const c = buffer.charCodeAt(i);
        if (c !== 10 && c !== 13) continue;
        line(buffer.slice(start, i));
        if (c === 13) {
          if (i + 1 === buffer.length) pendingCR = true;
          else if (buffer.charCodeAt(i + 1) === 10) i++;
        }
        start = i + 1;
      }
      buffer = buffer.slice(start);
    },
    end() {
      buffer = "";
      event = "";
      data = [];
    },
  };
}

/**
 * Reads a fetch body as an event stream until it ends or the signal aborts. Every chunk counts as activity
 * (onActivity), so a caller can detect a silent connection from missing heartbeats.
 */
export async function readSse(body: ReadableStream<Uint8Array>, h: SseHandlers & { onActivity?: () => void }, signal?: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(h);
  const cancel = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      h.onActivity?.();
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

import { useEffect, useState } from "react";
import { fetchBlobUrl } from "../api";

/**
 * An object URL for an attachment's bytes, fetched with the token (an <img> or <video> cannot send it), and
 * revoked when the component goes away or the id changes. Nothing is fetched while `enabled` is false.
 */
export function useBlobUrl(id: string, enabled: boolean, fetchUrl: (id: string) => Promise<string> = fetchBlobUrl): { url: string | null; failed: boolean } {
  const [state, setState] = useState<{ id: string; url: string | null; failed: boolean }>({ id, url: null, failed: false });
  useEffect(() => {
    if (!enabled) return;
    let objectUrl: string | null = null;
    let live = true;
    setState({ id, url: null, failed: false });
    fetchUrl(id)
      .then((u) => {
        objectUrl = u;
        if (live) setState({ id, url: u, failed: false });
        else URL.revokeObjectURL(u);
      })
      .catch(() => live && setState({ id, url: null, failed: true }));
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, enabled, fetchUrl]);
  return state.id === id ? { url: state.url, failed: state.failed } : { url: null, failed: false };
}

export async function downloadAttachment(id: string, filename: string, fetchUrl: (id: string) => Promise<string> = fetchBlobUrl) {
  const url = await fetchUrl(id);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

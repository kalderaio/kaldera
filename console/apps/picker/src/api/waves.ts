/** The shared chart data client. */
import { getToken } from "@openkaldera/sdk";
import { cacheNamespace, WaveClient } from "@openkaldera/wavecharts";

let client: WaveClient | null = null;

/** One chart data worker for the whole app: data loaded on the picker is reused by the catalogue's views. */
export function waveClient(): WaveClient {
  const token = getToken();
  const ns = token ? cacheNamespace(token) : null;
  if (client && clientNs !== ns) {
    client.dispose();
    client = null;
  }
  // Chart data persists per person, so a reload draws from the browser's cache at once.
  client ??= new WaveClient({ token: getToken, cacheNamespace: ns });
  clientNs = ns;
  return client;
}

let clientNs: string | null = null;

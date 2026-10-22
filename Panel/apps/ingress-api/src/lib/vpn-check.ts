/**
 * Display-only VPN/proxy lookup for the Globe page. It asks the same keyless service the resource's
 * Anti-VPN switch uses (blackbox.ipinfo.app answers `Y` or `N`), so the warning on the Globe means
 * exactly what the Anti-VPN would have decided, whether or not the server turned that switch on.
 *
 * Nothing here ever blocks a player. The answer only decorates a dot, so every failure (timeout,
 * non-200, an answer that is neither `Y` nor `N`, a full queue) is simply "unknown".
 */

const VPN_ENDPOINT = "https://blackbox.ipinfo.app/lookup/";
export const VPN_LOOKUP_TIMEOUT_MS = 4_000;
const MAX_CONCURRENT_LOOKUPS = 6;
const MAX_QUEUED_LOOKUPS = 64;

let inFlight = 0;
const waiting: Array<() => void> = [];
const pendingByIp = new Map<string, Promise<boolean | null>>();

type FetchLike = (input: string, init: { signal: AbortSignal }) => Promise<{
  status: number;
  text: () => Promise<string>;
}>;

async function acquire(): Promise<boolean> {
  if (inFlight < MAX_CONCURRENT_LOOKUPS) {
    inFlight += 1;
    return true;
  }
  if (waiting.length >= MAX_QUEUED_LOOKUPS) return false;
  await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight += 1;
  return true;
}

function release(): void {
  inFlight -= 1;
  waiting.shift()?.();
}

async function lookup(ip: string, fetchImpl: FetchLike): Promise<boolean | null> {
  if (!(await acquire())) return null;
  try {
    const response = await fetchImpl(`${VPN_ENDPOINT}${encodeURIComponent(ip)}`, {
      signal: AbortSignal.timeout(VPN_LOOKUP_TIMEOUT_MS),
    });
    if (response.status !== 200) return null;
    const verdict = (await response.text()).trim();
    if (verdict === "Y") return true;
    if (verdict === "N") return false;
    return null;
  } catch {
    return null;
  } finally {
    release();
  }
}

/** True when the service says the address is a VPN/proxy, false when it says it is not, null when it
 * could not be determined. Concurrent calls for the same address share one request. */
export function lookupVpn(ip: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<boolean | null> {
  const running = pendingByIp.get(ip);
  if (running) return running;
  const started = lookup(ip, fetchImpl).finally(() => pendingByIp.delete(ip));
  pendingByIp.set(ip, started);
  return started;
}

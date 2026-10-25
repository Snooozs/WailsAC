// The three ~2 s gameplay workers (legacyMain, noClipV1V15, noClipLegacy) wake on a fixed grid
// (Trusted.GAMEPLAY_SLOTS in client.lua): one slot each, jitter only inside the slot. Tests that used to
// read the poll range out of `Trusted.math.random(a, b)` derive it from the slot table instead:
// consecutive samples of one worker are `periodMs` apart plus the jitter of both ends, so a single
// interval lies in [periodMs - 2 * jitterMs, periodMs + 2 * jitterMs] and N intervals never exceed
// N * periodMs + 2 * jitterMs (jitter does not accumulate). Tests stay conservative and multiply the
// single-interval maximum.
export function slotPoll(client) {
  const table = /Trusted\.GAMEPLAY_SLOTS = \{([\s\S]*?)\n\}/.exec(client);
  if (!table) throw new Error("Trusted.GAMEPLAY_SLOTS must stay greppable in client.lua");
  const read = (name) => {
    const match = new RegExp(`${name} = (\\d+)`).exec(table[1]);
    if (!match) throw new Error(`Trusted.GAMEPLAY_SLOTS.${name} missing`);
    return Number(match[1]);
  };
  const periodMs = read("periodMs");
  const jitterMs = read("jitterMs");
  return {
    periodMs,
    jitterMs,
    minMs: periodMs - 2 * jitterMs,
    maxMs: periodMs + 2 * jitterMs,
  };
}

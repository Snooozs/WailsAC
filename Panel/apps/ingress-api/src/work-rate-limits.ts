export const MESSAGE_WORK_RATE_LIMITS = {
  // Normal cadence is one heartbeat per 15 seconds. Six per minute leaves reconnect/jitter
  // headroom while preventing a tiny payload from becoming an unlimited ServerInfo write.
  heartbeat: { capacity: 6, windowMs: 60_000 },
  healthReport: { capacity: 4, windowMs: 60_000 },
  // Console moderation is human-driven. A separate cap prevents a compromised licensed server
  // from turning authenticated unban lookups into an unbounded database-write path.
  unban: { capacity: 20, windowMs: 60_000 },
  // Ban cache refresh runs every 10 seconds. Eight per minute covers that cadence and one
  // immediate recovery refresh without allowing repeated full relational reads.
  getBans: { capacity: 8, windowMs: 60_000 },
  // Proposals are batched by the resource and only sent for routes it has not already
  // proposed this boot, so a healthy server sends a handful right after startup.
  proposeEventRoutes: { capacity: 12, windowMs: 60_000 },
  getEventRoutes: { capacity: 8, windowMs: 60_000 },
  getPolicy: { capacity: 6, windowMs: 60_000 },
  // Bundle selection/load and integrity reference hashing are boot/recovery operations.
  getUpdate: { capacity: 2, windowMs: 60_000 },
  reportIntegrity: { capacity: 2, windowMs: 60_000 },
  // A complete upload decodes and hashes up to 4 MiB and performs multiple filesystem writes.
  // The local FXServer spool holds 205 captures, so 240/min drains a full outage backlog plus
  // retries without forcing a reconnect while remaining far below the generic evidence burst.
  evidenceUpload: { capacity: 240, windowMs: 60_000 },
} as const;

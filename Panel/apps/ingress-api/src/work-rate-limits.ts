export const MESSAGE_WORK_RATE_LIMITS = {
  // Normal cadence is one heartbeat per 15 seconds. Six per minute leaves reconnect/jitter
  // headroom while preventing a tiny payload from becoming an unlimited ServerInfo write.
  heartbeat: { capacity: 6, windowMs: 60_000 },
  healthReport: { capacity: 4, windowMs: 60_000 },
  // Ban cache refresh runs every 10 seconds. Eight per minute covers that cadence and one
  // immediate recovery refresh without allowing repeated full relational reads.
  getBans: { capacity: 8, windowMs: 60_000 },
  getPolicy: { capacity: 6, windowMs: 60_000 },
  // Bundle selection/load and integrity reference hashing are boot/recovery operations.
  getUpdate: { capacity: 2, windowMs: 60_000 },
  reportIntegrity: { capacity: 2, windowMs: 60_000 },
} as const;

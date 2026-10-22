// The aggregation as SQL. POSTGRES is what a route would run; SQLITE is the same logic in SQLite's
// dialect and is what the tests execute against the TypeScript implementation (no PostgreSQL server
// is available in this workspace, so the PostgreSQL text itself has NOT been executed).
// Window and exclusions mirror detectionHealth(): bans in [now - windowDays, now], not 'Manuell'.

export const POSTGRES = `
SELECT "detectionType",
       count(*)                                                              AS total,
       count("revokedAt")                                                    AS revoked,
       count(*) FILTER (WHERE "revokedAt" IS NULL AND "expiresAt" IS NOT NULL AND "expiresAt" <= $3) AS expired,
       count(*) FILTER (WHERE "revokedAt" IS NOT NULL
                          AND "revokedAt" >= "bannedAt"
                          AND "revokedAt" - "bannedAt" < interval '24 hours')   AS quick_revoked,
       count(DISTINCT "playerId")                                            AS distinct_players,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("revokedAt" - "bannedAt")) / 3600.0)
         FILTER (WHERE "revokedAt" IS NOT NULL AND "revokedAt" >= "bannedAt") AS median_hours_to_revoke,
       count(*) FILTER (WHERE "evidenceUrl" IS NULL)                         AS without_evidence
FROM bans
WHERE "licenseId" = $1 AND "bannedAt" >= $2 AND "bannedAt" <= $3 AND "detectionType" <> 'Manuell'
GROUP BY "detectionType"`

export const SQLITE = `
SELECT detectionType,
       count(*)                                                                                  AS total,
       count(revokedAt)                                                                          AS revoked,
       count(*) FILTER (WHERE revokedAt IS NULL AND expiresAt IS NOT NULL AND expiresAt <= :now) AS expired,
       count(*) FILTER (WHERE revokedAt IS NOT NULL AND revokedAt >= bannedAt
                          AND CAST(strftime('%s', revokedAt) AS INTEGER) - CAST(strftime('%s', bannedAt) AS INTEGER) < 86400) AS quick_revoked,
       count(DISTINCT playerId)                                                                  AS distinct_players,
       count(*) FILTER (WHERE evidenceUrl IS NULL)                                               AS without_evidence
FROM bans
WHERE licenseId = :licenseId AND bannedAt >= :from AND bannedAt <= :now AND detectionType <> 'Manuell'
GROUP BY detectionType`

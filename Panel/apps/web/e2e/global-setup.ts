import { createHmac } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { generateRedemptionCode, generateSessionToken } from "@wails/crypto";
import { db } from "@wails/database";

const AUTH_DIR = path.join(__dirname, ".auth");
const STORAGE_STATE_PATH = path.join(AUTH_DIR, "user.json");
const FIXTURES_PATH = path.join(AUTH_DIR, "fixtures.json");

const E2E_PLAYER_MARKER = "E2E-Fixture-Player";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Reproduces better-auth's own signed-cookie format (verified byte-for-byte against
 * better-call's real signCookieValue in a throwaway script - see the AGENTS.md-adjacent commit
 * message for this file). The app's only real sign-in path is Discord OAuth, which can't be
 * driven from a headless CI browser, so instead of clicking through a login UI we write a valid
 * Session row directly and hand Playwright an already-authenticated cookie jar.
 */
function signSessionCookie(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return encodeURIComponent(`${token}.${signature}`);
}

export default async function globalSetup(): Promise<void> {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "BETTER_AUTH_SECRET must be set to the same value apps/server uses - the e2e session " +
        "cookie is signed with it and won't validate otherwise."
    );
  }

  const user = await db.user.findUniqueOrThrow({ where: { email: "dev@wailsac.eu" } });
  const license = await db.license.findFirstOrThrow({
    where: { ownerId: user.id },
    orderBy: { createdAt: "asc" },
  });

  const token = generateSessionToken();
  await db.session.create({
    data: {
      token,
      userId: user.id,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    },
  });

  // Deterministic ban fixture - the seeded dev data bans players with a 15% random chance each,
  // which would make a bans-page assertion flaky. This one is guaranteed to exist every run.
  const fixturePlayer = await db.player.create({
    data: {
      licenseId: license.id,
      playerName: E2E_PLAYER_MARKER,
      playerLicense: `license:e2e-fixture-${Date.now()}`,
      firstJoin: new Date(),
      lastJoin: new Date(),
      playTimeSeconds: 0,
    },
  });
  await db.ban.create({
    data: {
      licenseId: license.id,
      playerId: fixturePlayer.id,
      reason: "E2E fixture ban",
      detectionType: "SpeedHack",
      bannedBy: "e2e-global-setup",
    },
  });

  const redemptionCode = generateRedemptionCode();
  await db.redemptionKey.create({
    data: { code: redemptionCode, licenseType: "BASIC", durationDays: 30 },
  });

  // A second, separately-consumed code so the "already redeemed" test is isolated from the
  // "redeems successfully" test - neither depends on the other's execution order.
  const usedRedemptionCode = generateRedemptionCode();
  await db.redemptionKey.create({
    data: {
      code: usedRedemptionCode,
      licenseType: "BASIC",
      durationDays: 30,
      redeemedAt: new Date(),
      redeemedByUserId: user.id,
    },
  });

  mkdirSync(AUTH_DIR, { recursive: true });

  writeFileSync(
    STORAGE_STATE_PATH,
    JSON.stringify({
      cookies: [
        {
          name: "better-auth.session_token",
          value: signSessionCookie(token, secret),
          domain: "localhost",
          path: "/",
          httpOnly: true,
          secure: false,
          sameSite: "Lax" as const,
          expires: Math.floor((Date.now() + SESSION_TTL_MS) / 1000),
        },
      ],
      origins: [],
    })
  );

  writeFileSync(
    FIXTURES_PATH,
    JSON.stringify({
      licenseId: license.id,
      redemptionCode,
      usedRedemptionCode,
      fixturePlayerName: E2E_PLAYER_MARKER,
    })
  );

  await db.$disconnect();
}

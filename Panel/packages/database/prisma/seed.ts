import { PrismaClient } from "@prisma/client";
import { hashPassword } from "@wails/crypto";

const db = new PrismaClient();

const DETECTION_TYPES = [
  "Teleport", "NoClip", "SpeedHack", "Invisible", "GiveWeapon", "InfiniteAmmo", "AimBot",
  "SpawnVehicle", "SpawnExplosion", "SilentAim", "Magneto",
];

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 86_400_000 - Math.random() * 86_400_000);
}

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 86_400_000);
}

async function main() {
  console.log("Seeding dev user...");
  const passwordHash = await hashPassword("wailsdev123");
  const devUser = await db.user.upsert({
    where: { email: "dev@wailsac.eu" },
    update: {},
    create: {
      username: "wails_dev",
      email: "dev@wailsac.eu",
      emailVerified: true,
      isAdmin: true,
      accounts: {
        create: {
          accountId: "dev@wailsac.eu",
          providerId: "credential",
          password: passwordHash,
        },
      },
    },
  });

  console.log("Seeding licenses...");
  const serverNames = ["Redline Roleplay", "Sunset City RP", "Nordstadt Gaming"];
  // serverIp is the ingress-api's IP-pinning field (no port) — demonstrates all three states:
  // correctly bound to localhost (so `npm run simulate` works out of the box), not configured
  // yet, and bound to the wrong IP.
  const serverIps: (string | null)[] = ["::1", null, "203.0.113.99"];
  const licenses = [];
  for (const [i, serverName] of serverNames.entries()) {
    const license = await db.license.create({
      data: {
        licenseKey: `WAILS-DEV-${(1000 + i).toString(16).toUpperCase()}`,
        serverName,
        serverIp: serverIps[i],
        licenseType: pick(["BASIC", "PRO", "BUSINESS"] as const),
        expiresAt: daysFromNow(180),
        ownerId: devUser.id,
        serverInfo: {
          create: {
            isOnline: i !== 2,
            playerCount: i === 2 ? 0 : Math.floor(Math.random() * 60),
            maxSlots: 64,
            version: "1.9.2",
            lastActiveAt: daysAgo(0),
          },
        },
      },
    });
    console.log(
      `  ${serverName}: license=${license.licenseKey} serverIp=${license.serverIp ?? "(not set)"}`
    );
    licenses.push(license);
  }

  console.log("Seeding players + bans...");
  for (const license of licenses) {
    for (let i = 0; i < 20; i++) {
      const isBanned = Math.random() < 0.15;
      const playerIdentifiers = [
        { type: "STEAM" as const, value: `steam:${Math.random().toString(16).slice(2)}` },
        { type: "DISCORD" as const, value: `discord:${Math.floor(Math.random() * 1e18)}` },
      ];
      const player = await db.player.create({
        data: {
          licenseId: license.id,
          playerName: `Player${i}_${license.serverName.slice(0, 3)}`,
          playerLicense: `license:${Math.random().toString(16).slice(2)}`,
          firstJoin: daysAgo(90),
          lastJoin: daysAgo(5),
          playTimeSeconds: Math.floor(Math.random() * 5000) * 60,
          identifiers: {
            create: playerIdentifiers,
          },
        },
      });

      if (isBanned) {
        const detectionType = pick(DETECTION_TYPES);
        await db.ban.create({
          data: {
            licenseId: license.id,
            playerId: player.id,
            reason: `${detectionType} erkannt`,
            detectionType,
            bannedBy: "Wails Anticheat",
            bannedAt: daysAgo(30),
            identifiers: { create: playerIdentifiers },
          },
        });
      }
    }
  }

  console.log("Seeding logs...");
  for (const license of licenses) {
    for (let i = 0; i < 40; i++) {
      await db.serverLog.create({
        data: {
          licenseId: license.id,
          severity: pick(["info", "warning", "detection", "critical"] as const),
          category: pick(["Detection", "Auth", "Connection", "System"]),
          message: `${pick(DETECTION_TYPES)} check executed`,
          createdAt: daysAgo(14),
        },
      });
    }
  }

  console.log("Seeding versions...");
  await db.version.createMany({
    data: [
      { version: "1.9.2", changelog: "Fix: Anti-Invincible V2 False-Positives reduziert." },
      { version: "1.9.1", changelog: "Neue Detection: Magneto-Aim." },
      { version: "1.9.0", changelog: "Anti-Invincible V2 (Beta)." },
    ],
    skipDuplicates: true,
  });

  console.log("Done.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());

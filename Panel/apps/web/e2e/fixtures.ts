import { readFileSync } from "node:fs";
import path from "node:path";

interface E2eFixtures {
  licenseId: string;
  redemptionCode: string;
  usedRedemptionCode: string;
  fixturePlayerName: string;
}

export function readFixtures(): E2eFixtures {
  const fixturesPath = path.join(__dirname, ".auth", "fixtures.json");
  return JSON.parse(readFileSync(fixturesPath, "utf-8")) as E2eFixtures;
}

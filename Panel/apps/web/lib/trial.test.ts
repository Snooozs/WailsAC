import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { LANDING_COPY, landingFaq } from "@/components/landing/copy";
import { TRIAL_ENDS_AT, trialActive } from "@/lib/trial";

const root = path.join(__dirname, "..", "..", "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("free trial", () => {
  it("ends at the same moment as the panel's trial keys and the Discord bot", () => {
    const panel = read("Panel/apps/server/src/routes/trial-keys.ts").match(/DEFAULT_CAMPAIGN_ENDS_AT = "([^"]+)"/);
    const bot = read("discord-bot/src/support-knowledge.js").match(/TRIAL_ENDS_AT = Date\.parse\("([^"]+)"\)/);
    expect(panel?.[1]).toBeDefined();
    expect(bot?.[1]).toBeDefined();
    expect(Date.parse(panel![1]!)).toBe(TRIAL_ENDS_AT);
    expect(Date.parse(bot![1]!)).toBe(TRIAL_ENDS_AT);
  });

  it("names the end day in every text that mentions it", () => {
    const day = { en: "31 December", de: "31. Dezember" } as const;
    for (const lang of ["en", "de"] as const) {
      const expected = new Date(TRIAL_ENDS_AT).toLocaleDateString(lang === "en" ? "en-GB" : "de-DE", {
        timeZone: "Europe/Berlin",
        day: "numeric",
        month: "long",
      });
      expect(expected).toBe(day[lang]);
      const { trial, pricing } = LANDING_COPY[lang];
      for (const text of [trial.pill, trial.title, trial.text, pricing.text]) expect(text, lang).toContain(day[lang]);
    }
  });

  it("switches the FAQ back once the trial is over", () => {
    expect(trialActive(TRIAL_ENDS_AT)).toBe(true);
    expect(trialActive(TRIAL_ENDS_AT + 1)).toBe(false);
    for (const lang of ["en", "de"] as const) {
      const copy = LANDING_COPY[lang].faq;
      const during = landingFaq(lang, true);
      const after = landingFaq(lang, false);
      expect(during).toHaveLength(copy.length);
      expect(after.map((entry) => entry.paragraphs)).toEqual(copy.map((entry) => entry.paragraphs));
      expect(during.some((entry, index) => entry.paragraphs !== copy[index]!.paragraphs)).toBe(true);
      expect([...during, ...after].some((entry) => "trialParagraphs" in entry)).toBe(false);
    }
  });
});

describe("beta prices", () => {
  it("quote the license prices from plans.ts in both languages", () => {
    const plans = read("Panel/apps/server/src/lib/plans.ts");
    const price = (id: string) => Number(plans.match(new RegExp(`${id}: \\{[^}]*priceEur: (\\d+)`))?.[1]);
    const expected = ["monthly", "quarterly", "lifetime"].map(price);
    expect(expected.every(Number.isFinite)).toBe(true);
    for (const lang of ["en", "de"] as const) {
      const quoted = LANDING_COPY[lang].pricing.plans.map((plan) => Number(plan.now.replace(/\D/g, "")));
      expect(quoted, lang).toEqual(expected);
    }
  });

  it("show the same plans and later prices in both languages", () => {
    const shape = (lang: "en" | "de") =>
      LANDING_COPY[lang].pricing.plans.map((plan) => [plan.later.replace(/[^\d–]/g, ""), Boolean(plan.best)]);
    expect(shape("de")).toEqual(shape("en"));
  });
});

import { describe, expect, it } from "vitest";
import {
  PLAYER_NOTE_MAX_LENGTH,
  checkPlayerNote,
  containsProfanity,
  normalizePlayerNote,
} from "@wails/types";

describe("player note filter", () => {
  it.each([
    "fuck",
    "FUCK you",
    "f u c k",
    "f.u.c.k",
    "fuuuuck",
    "fvck".replace("v", "u"),
    "sh1t",
    "$hit",
    "bullshit",
    "motherfucking cheater",
    "Scheiße",
    "scheisskerl",
    "sch3iss3",
    "arschloch",
    "Hurensohn",
    "d1ckhead",
    "nigga",
    "putain",
    "блять",
    "СУКА",
  ])("blocks %j", (text) => {
    expect(containsProfanity(text)).toBe(true);
  });

  it.each([
    "Scunthorpe United fan",
    "Niger is a country",
    "Don't snigger at him",
    "dia suka cheat",
    "He is called Dick and cheats",
    "assume he used a menu",
    "classic glass bass",
    "Hancock and Cockburn",
    "mongo database",
    "Banned for noclip on two servers",
    "Spieler benutzt ein Mod-Menü",
    "Ist mit Aimbot aufgefallen",
  ])("lets %j through", (text) => {
    expect(containsProfanity(text)).toBe(false);
  });

  it("normalises whitespace before judging length", () => {
    expect(normalizePlayerNote("  a \n\t b  ")).toBe("a b");
    expect(checkPlayerNote("a".repeat(PLAYER_NOTE_MAX_LENGTH))).toEqual({
      ok: true,
      text: "a".repeat(PLAYER_NOTE_MAX_LENGTH),
    });
    expect(checkPlayerNote("a".repeat(PLAYER_NOTE_MAX_LENGTH + 1))).toEqual({ ok: false, problem: "too_long" });
  });

  it("counts characters, not UTF-16 units", () => {
    expect(checkPlayerNote("😀".repeat(PLAYER_NOTE_MAX_LENGTH)).ok).toBe(true);
    expect(checkPlayerNote("😀".repeat(PLAYER_NOTE_MAX_LENGTH + 1))).toEqual({ ok: false, problem: "too_long" });
  });

  it.each([
    ["   ", "empty"],
    ["see https://example.test/x", "link"],
    ["www.example.test", "link"],
    ["discord.gg/abc", "link"],
    ["discord.com/invite/abc", "link"],
    ["cheats at shop.xyz", "link"],
    ["bidi ‮evil", "control_characters"],
    ["zero​width", "control_characters"],
    ["null\u0000byte", "control_characters"],
  ])("rejects %j", (text, problem) => {
    expect(checkPlayerNote(text)).toEqual({ ok: false, problem });
  });

  it("accepts a plain note and returns it normalised", () => {
    expect(checkPlayerNote("  Uses a menu,\nbanned on two servers ")).toEqual({
      ok: true,
      text: "Uses a menu, banned on two servers",
    });
  });
});

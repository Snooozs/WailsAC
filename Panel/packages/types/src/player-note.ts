/** A short staff note about a player. It is written on one server and shown on every server that sees
 * the same player, so it is held to a stricter standard than a ban reason: short, one line, no links
 * and no insults. The server enforces all of it; the dashboard runs the same check to answer before
 * the request. Nothing here reaches the game resource. */

export const PLAYER_NOTE_MAX_LENGTH = 200;
/** What the API accepts before normalising, so an oversized body is rejected without being processed. */
export const PLAYER_NOTE_MAX_RAW_LENGTH = 2_000;
/** Newest notes from other servers shown next to this server's own note. */
export const LIVE_PLAYER_NOTES_FOREIGN_LIMIT = 5;
/** Ban entries shown per player. The count above it still covers every ban; older entries stay in
 * the database and are simply not listed. */
export const LIVE_PLAYER_BAN_LIST_LIMIT = 10;

export type PlayerNoteProblem = "empty" | "too_long" | "control_characters" | "link" | "profanity";

export type PlayerNoteCheck =
  | { ok: true; text: string }
  | { ok: false; problem: PlayerNoteProblem };

export const PLAYER_NOTE_PROBLEM_TEXT: Record<PlayerNoteProblem, string> = {
  empty: "Write a note first.",
  too_long: `Keep the note under ${PLAYER_NOTE_MAX_LENGTH} characters.`,
  control_characters: "The note contains characters that are not allowed.",
  link: "Links and invites are not allowed in notes.",
  profanity: "Please keep the note free of insults and profanity.",
};

/** One line, Unicode-normalised, single spaces. */
export function normalizePlayerNote(input: string): string {
  return input.normalize("NFC").replace(/\s+/gu, " ").trim();
}

const HIDDEN_CHARACTERS = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁯﻿]/u;

const LINK_PATTERN = new RegExp(
  [
    String.raw`https?:\/\/`,
    String.raw`\bwww\.`,
    String.raw`\b(?:discord|discordapp)\.(?:gg|com|io)\b`,
    String.raw`\b[a-z0-9-]{2,}\.(?:com|net|org|info|biz|io|gg|me|tv|co|cc|xyz|app|dev|ly|gl|eu|de|uk|us|ru|fr|nl|pl|tk|top|site|online|shop|link|click)\b`,
  ].join("|"),
  "iu",
);

const LEET: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b",
  "@": "a", "$": "s", "!": "i", "+": "t", "€": "e", "£": "l",
};

/** Lower-case, accents and marks removed, German sharp s spelled out, look-alike digits and symbols
 * turned back into letters. */
function fold(value: string): string {
  return [...value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ß", "ss")]
    .map((character) => LEET[character] ?? character)
    .join("");
}

// Whole words, compared after fold(). Short or ambiguous words (dick, prick, ass, nazi) are left out
// on purpose: a filter that blocks a player named Dick is worse than one that misses a mild insult.
const BLOCKED_WORDS = [
  // English
  "fuck", "fucks", "fucked", "fucker", "fuckers", "fucking", "fuckin", "motherfucker", "motherfuckers",
  "shit", "shits", "shitty", "bullshit", "shithead", "shitheads", "asshole", "assholes", "arsehole",
  "dumbass", "jackass", "bitch", "bitches", "bitchy", "bastard", "bastards", "cunt", "cunts",
  "dickhead", "dickheads", "cocksucker", "pussy", "whore", "whores", "slut", "sluts", "twat",
  "wanker", "wankers", "douchebag", "retard", "retards", "retarded", "faggot", "faggots", "tranny",
  "nigger", "niggers", "nigga", "niggas",
  // German
  "scheisse", "scheiss", "scheisskerl", "arschloch", "arschlocher", "arsch", "fotze", "fotzen",
  "hurensohn", "hurensohne", "hure", "huren", "wichser", "wixer", "schlampe", "schlampen",
  "missgeburt", "ficken", "ficker", "fick", "fickt", "verpiss", "spast", "spasti", "schwuchtel",
  "drecksau", "neger", "kanake", "kanaken",
  // Spanish, French, Turkish, Polish, Russian (Latin spelling)
  "puta", "putas", "puto", "mierda", "pendejo", "pendeja", "cabron", "joder",
  "putain", "merde", "connard", "connasse", "salope", "encule", "orospu", "siktir", "amk",
  "kurwa", "kurwy", "pierdol", "pierdolic", "chuj", "jebac", "skurwysyn",
  "blyat", "blyad", "cyka", "pidor", "pidoras", "pizda", "nahui",
  // Russian (Cyrillic)
  "блять", "блядь", "сука", "суки", "хуй", "хуя", "пизда", "пиздец", "ебать", "ебаный", "пидор",
  "пидорас", "мразь", "гондон",
];

// Words that also hide inside a longer one (fuckwit, scheissdreck, motherfucking).
const BLOCKED_STEMS = ["fuck", "scheiss", "arschloch", "hurensohn", "wichser", "kurwa", "blyat"];

const blockedWords = new Set(BLOCKED_WORDS.map(fold));
const blockedStems = BLOCKED_STEMS.map(fold);

/** "fuuuuck" -> "fuck", "asssss" -> "ass": a run of three or more is read as one letter or two. */
function runVariants(token: string): string[] {
  return [token, token.replace(/(.)\1{2,}/gu, "$1"), token.replace(/(.)\1{2,}/gu, "$1$1")];
}

/** Tokens of the folded text. "f u c k" and "f.u.c.k" are joined back into one word. */
function tokens(value: string): string[] {
  const words = fold(value).split(/[^\p{L}]+/u).filter(Boolean);
  const joined: string[] = [];
  let singles = "";
  for (const word of words) {
    if ([...word].length === 1) {
      singles += word;
      continue;
    }
    if (singles) joined.push(singles);
    singles = "";
    joined.push(word);
  }
  if (singles) joined.push(singles);
  return joined;
}

/** Best-effort filter for common English, German and a few other languages' insults, including
 * spelling tricks (leetspeak, repeated letters, spaced letters). It cannot catch everything; staff
 * can delete a note, and a platform admin can remove one on request. */
export function containsProfanity(value: string): boolean {
  return tokens(value).some((token) =>
    runVariants(token).some(
      (variant) => blockedWords.has(variant) || blockedStems.some((stem) => variant.includes(stem)),
    ),
  );
}

export function checkPlayerNote(input: string): PlayerNoteCheck {
  const text = normalizePlayerNote(input);
  if (!text) return { ok: false, problem: "empty" };
  if (HIDDEN_CHARACTERS.test(text)) return { ok: false, problem: "control_characters" };
  if ([...text].length > PLAYER_NOTE_MAX_LENGTH) return { ok: false, problem: "too_long" };
  if (LINK_PATTERN.test(text)) return { ok: false, problem: "link" };
  if (containsProfanity(text)) return { ok: false, problem: "profanity" };
  return { ok: true, text };
}

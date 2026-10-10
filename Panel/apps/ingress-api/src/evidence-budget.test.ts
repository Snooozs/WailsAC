import { beforeEach, describe, expect, it } from "vitest";
import {
  EVIDENCE_UPLOAD_BUDGET_WINDOW_MS,
  reserveEvidenceUploadBudget,
  resetEvidenceUploadBudgets,
} from "./evidence-budget.js";

const MIB = 1024 * 1024;
const BUDGET = 10 * MIB;
const START = 1_000_000;

describe("per-license evidence upload budget", () => {
  beforeEach(() => resetEvidenceUploadBudgets());

  it("admits clips until the hourly budget is used up", () => {
    expect(reserveEvidenceUploadBudget("license-a", 4 * MIB, START, BUDGET)).toBe(true);
    expect(reserveEvidenceUploadBudget("license-a", 4 * MIB, START, BUDGET)).toBe(true);
    expect(reserveEvidenceUploadBudget("license-a", 4 * MIB, START, BUDGET)).toBe(false);
  });

  it("refuses a clip that alone exceeds the whole budget", () => {
    expect(reserveEvidenceUploadBudget("license-a", 11 * MIB, START, BUDGET)).toBe(false);
  });

  it("gives every license its own budget", () => {
    reserveEvidenceUploadBudget("license-a", 10 * MIB, START, BUDGET);
    expect(reserveEvidenceUploadBudget("license-a", 1, START, BUDGET)).toBe(false);
    expect(reserveEvidenceUploadBudget("license-b", 4 * MIB, START, BUDGET)).toBe(true);
  });

  it("opens a fresh window after an hour", () => {
    reserveEvidenceUploadBudget("license-a", 10 * MIB, START, BUDGET);
    expect(reserveEvidenceUploadBudget("license-a", 4 * MIB, START + 1, BUDGET)).toBe(false);
    expect(
      reserveEvidenceUploadBudget("license-a", 4 * MIB, START + EVIDENCE_UPLOAD_BUDGET_WINDOW_MS, BUDGET),
    ).toBe(true);
  });

  it("refused clips do not consume the budget", () => {
    reserveEvidenceUploadBudget("license-a", 8 * MIB, START, BUDGET);
    expect(reserveEvidenceUploadBudget("license-a", 4 * MIB, START, BUDGET)).toBe(false);
    expect(reserveEvidenceUploadBudget("license-a", 2 * MIB, START, BUDGET)).toBe(true);
  });
});

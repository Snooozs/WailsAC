import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: { devLogBatch: { findMany: vi.fn() } },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import { computeHealthStatus, computeHealthStatuses } from "./health-status.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("computeHealthStatuses", () => {
  it("fetches every license's recent devlog batches in a single query", async () => {
    dbMock.devLogBatch.findMany.mockResolvedValue([
      { licenseId: "license-1", severityCounts: { warn: 2 } },
      { licenseId: "license-2", severityCounts: { warn: 0 } },
    ]);

    const statuses = await computeHealthStatuses([
      { licenseId: "license-1", checks: { a: true } },
      { licenseId: "license-2", checks: { a: false } },
      { licenseId: "license-3", checks: {} },
    ]);

    expect(dbMock.devLogBatch.findMany).toHaveBeenCalledTimes(1);
    expect(dbMock.devLogBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ licenseId: { in: ["license-1", "license-2", "license-3"] } }),
      })
    );
    expect(statuses.get("license-1")).toBe("partial");
    expect(statuses.get("license-2")).toBe("unhealthy");
    expect(statuses.get("license-3")).toBe("healthy");
  });

  it("matches the single-license computeHealthStatus result for the same input", async () => {
    dbMock.devLogBatch.findMany.mockResolvedValue([
      { licenseId: "license-1", severityCounts: { warn: 6 } },
    ]);

    const single = await computeHealthStatus("license-1", { a: true });
    expect(single).toBe("unhealthy");
  });
});

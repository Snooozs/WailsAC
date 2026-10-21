import { describe, expect, it } from "vitest";

import { groupPlayers } from "@/lib/map3d/groups";

const at = (id: number, x: number, z: number) => ({ id, x, z });

describe("groupPlayers", () => {
  it("groups players who stand close together and leaves loners out", () => {
    const groups = groupPlayers([at(1, 0, 0), at(2, 30, 0), at(3, 900, 900)], 70);
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toEqual([1, 2]);
    expect(groups[0].x).toBeCloseTo(15, 6);
    expect(groups[0].z).toBeCloseTo(0, 6);
    expect(groups[0].extent).toBeCloseTo(15, 6);
  });

  it("chains neighbours into one group even when the ends are far apart", () => {
    const groups = groupPlayers([at(1, 0, 0), at(2, 60, 0), at(3, 120, 0), at(4, 180, 0)], 70);
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toEqual([1, 2, 3, 4]);
  });

  it("keeps two separate spots apart and lists the busier one first", () => {
    const groups = groupPlayers([at(1, 0, 0), at(2, 10, 0), at(3, 5000, 5000), at(4, 5010, 5000), at(5, 5020, 5010)], 70);
    expect(groups.map((group) => group.ids)).toEqual([[3, 4, 5], [1, 2]]);
  });

  it("finds neighbours across a grid-cell border and uses the radius inclusively", () => {
    expect(groupPlayers([at(1, 69, 0), at(2, 71, 0)], 70)).toHaveLength(1);
    expect(groupPlayers([at(1, 0, 0), at(2, 70, 0)], 70)).toHaveLength(1);
    expect(groupPlayers([at(1, 0, 0), at(2, 70.5, 0)], 70)).toHaveLength(0);
    expect(groupPlayers([at(1, -1, -1), at(2, 1, 1)], 70)).toHaveLength(1);
  });

  it("returns nothing when grouping is off or too few players are online", () => {
    expect(groupPlayers([at(1, 0, 0), at(2, 1, 1)], 0)).toEqual([]);
    expect(groupPlayers([at(1, 0, 0)], 70)).toEqual([]);
    expect(groupPlayers([], 70)).toEqual([]);
  });

  it("can ask for bigger groups only", () => {
    const points = [at(1, 0, 0), at(2, 10, 0), at(3, 3000, 0), at(4, 3010, 0), at(5, 3020, 0)];
    expect(groupPlayers(points, 70, 3).map((group) => group.ids)).toEqual([[3, 4, 5]]);
  });

  it("stays fast for a full server", () => {
    const points = Array.from({ length: 2048 }, (_, index) => at(index, (index % 64) * 55, Math.floor(index / 64) * 55));
    const started = performance.now();
    const groups = groupPlayers(points, 70);
    expect(performance.now() - started).toBeLessThan(500);
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toHaveLength(2048);
  });
});

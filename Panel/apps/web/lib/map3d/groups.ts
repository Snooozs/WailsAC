export type GroupPoint = { id: number; x: number; z: number };

export type PlayerGroup = {
  ids: number[];
  /** Centre of the group, in the same plane as the points. */
  x: number;
  z: number;
  /** Distance from the centre to the farthest member. */
  extent: number;
};

/** How far apart two players may stand and still count as one spot. */
export const DEFAULT_GROUP_RADIUS = 70;

/**
 * Players who stand within `radius` metres of each other, chained: A near B and B near C is one group
 * of three even when A and C are farther apart. Only groups of at least `minSize` are returned.
 * A grid of `radius`-sized cells keeps this near-linear for a full server.
 */
export function groupPlayers(points: GroupPoint[], radius: number, minSize = 2): PlayerGroup[] {
  if (!(radius > 0) || points.length < minSize) return [];

  const parent = points.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    while (parent[index] !== root) {
      const next = parent[index];
      parent[index] = root;
      index = next;
    }
    return root;
  };

  const cells = new Map<string, number[]>();
  const cellOf = (value: number) => Math.floor(value / radius);
  points.forEach((point, index) => {
    const key = `${cellOf(point.x)}:${cellOf(point.z)}`;
    const bucket = cells.get(key);
    if (bucket) bucket.push(index);
    else cells.set(key, [index]);
  });

  const limit = radius * radius;
  points.forEach((point, index) => {
    const cx = cellOf(point.x);
    const cz = cellOf(point.z);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = cells.get(`${cx + dx}:${cz + dz}`);
        if (!bucket) continue;
        for (const other of bucket) {
          if (other <= index) continue;
          const ox = points[other].x - point.x;
          const oz = points[other].z - point.z;
          if (ox * ox + oz * oz <= limit) parent[find(other)] = find(index);
        }
      }
    }
  });

  const members = new Map<number, number[]>();
  points.forEach((_, index) => {
    const root = find(index);
    const list = members.get(root);
    if (list) list.push(index);
    else members.set(root, [index]);
  });

  const groups: PlayerGroup[] = [];
  for (const indexes of members.values()) {
    if (indexes.length < minSize) continue;
    let sx = 0;
    let sz = 0;
    for (const index of indexes) {
      sx += points[index].x;
      sz += points[index].z;
    }
    const x = sx / indexes.length;
    const z = sz / indexes.length;
    let extent = 0;
    for (const index of indexes) extent = Math.max(extent, Math.hypot(points[index].x - x, points[index].z - z));
    groups.push({ ids: indexes.map((index) => points[index].id).sort((a, b) => a - b), x, z, extent });
  }
  return groups.sort((a, b) => b.ids.length - a.ids.length || a.ids[0] - b.ids[0]);
}

// A walking path through the loaded world, for automation (the agent's walk-to): a breadth-first
// search over a grid of points, each step allowed where the ground continues (a step up of at most
// the mover's 1.0 yards, down at most 3) and the walls let a body through just above step height
// and at chest height, the same tests the mover makes. Not the client's (it has no path finding for the player); only the agent
// uses it.

export interface PathWorld {
  /** The ground at a point, the highest floor at most a step above `z`. */
  groundAt(x: number, y: number, z: number): number | undefined;
  /** Where along the way from one point to the other a wall stands (0–1), or undefined for none. */
  blocked(from: readonly number[], to: readonly number[]): number | undefined;
}

export interface PathOptions {
  /** Grid spacing in yards. */
  step?: number;
  /** How far around the start and goal the search may go, in yards. */
  margin?: number;
  /** Stop searching after this many milliseconds. */
  budgetMs?: number;
}

/** Waypoints from `from` to near `to` (within a grid step), or undefined when there is no way. */
export function findPath(world: PathWorld, from: { x: number; y: number; z: number }, to: { x: number; y: number }, options: PathOptions = {}): [number, number, number][] | undefined {
  const step = options.step ?? 1.5;
  const margin = options.margin ?? 30;
  const budget = options.budgetMs ?? 5000;
  // The grid is anchored at the character: its first steps start where it stands (a snapped start
  // could lie inside a wall in a narrow alley). The search stays within the margin around the
  // straight line's box.
  const cx = from.x, cy = from.y;
  const at = (i: number, j: number): [number, number] => [cx + i * step, cy + j * step];
  const key = (i: number, j: number) => `${i},${j}`;
  const start: [number, number] = [0, 0];
  const end: [number, number] = [Math.round((to.x - cx) / step), Math.round((to.y - cy) / step)];
  const [loI, hiI] = [Math.min(0, end[0]) - margin / step, Math.max(0, end[0]) + margin / step];
  const [loJ, hiJ] = [Math.min(0, end[1]) - margin / step, Math.max(0, end[1]) + margin / step];
  const height = new Map<string, number>([[key(...start), from.z]]);
  const previous = new Map<string, [number, number] | undefined>([[key(...start), undefined]]);
  const queue: [number, number][] = [start];
  const began = performance.now();
  let reached: [number, number] | undefined;
  for (let head = 0; head < queue.length && performance.now() - began < budget; head++) {
    const [i, j] = queue[head]!;
    const z = height.get(key(i, j))!;
    if (Math.abs(i - end[0]) <= 1 && Math.abs(j - end[1]) <= 1) { reached = [i, j]; break; }
    const [px, py] = at(i, j);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const ni = i + di, nj = j + dj;
      const k = key(ni, nj);
      if (previous.has(k) || ni < loI || ni > hiI || nj < loJ || nj > hiJ) continue;
      const [x, y] = at(ni, nj);
      const ground = world.groundAt(x, y, z + 1);
      if (ground === undefined || ground > z + 1.03 || ground < z - 3) continue;
      // Halfway too: a rise the body cannot step between two points 1.5 yards apart.
      const middle = world.groundAt((px + x) / 2, (py + y) / 2, z + 1);
      if (middle === undefined || middle > z + 1.03 || ground > middle + 1.03) continue;
      if (world.blocked([px, py, z + 1.03], [x, y, z + 1.03]) !== undefined || world.blocked([px, py, z + 1.5], [x, y, z + 1.5]) !== undefined) continue;
      previous.set(k, [i, j]);
      height.set(k, ground);
      queue.push([ni, nj]);
    }
  }
  if (!reached) return undefined;
  const path: [number, number, number][] = [];
  for (let node: [number, number] | undefined = reached; node; node = previous.get(key(...node))) {
    path.unshift([...at(...node), height.get(key(...node))!]);
  }
  return simplify(world, path);
}

/**
 * Whether a body can walk straight from `a` to `b`: sampled every half yard, the ground may rise at
 * most a step between samples (and drop at most 3), and no wall stands between them just above the
 * step height or at chest height.
 */
function walkable(world: PathWorld, a: [number, number, number], b: [number, number, number]): boolean {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(length / 0.5));
  let [px, py, pz] = a;
  for (let i = 1; i <= steps; i++) {
    const x = a[0] + (b[0] - a[0]) * i / steps, y = a[1] + (b[1] - a[1]) * i / steps;
    const z = world.groundAt(x, y, pz + 1);
    if (z === undefined || z > pz + 1.03 || z < pz - 3) return false;
    if (world.blocked([px, py, pz + 1.03], [x, y, pz + 1.03]) !== undefined || world.blocked([px, py, pz + 1.5], [x, y, pz + 1.5]) !== undefined) return false;
    [px, py, pz] = [x, y, z];
  }
  return true;
}

/** Drops waypoints a straight walk can skip. */
function simplify(world: PathWorld, path: [number, number, number][]): [number, number, number][] {
  if (path.length <= 2) return path;
  const out: [number, number, number][] = [path[0]!];
  let anchor = 0;
  for (let index = 2; index < path.length; index++) {
    if (!walkable(world, path[anchor]!, path[index]!)) { out.push(path[index - 1]!); anchor = index - 1; }
  }
  out.push(path.at(-1)!);
  return out;
}

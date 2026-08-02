// Norinori engine. The grid is cut into regions. Shade cells so that every
// region holds exactly two shaded cells, and every shaded cell has exactly one
// shaded orthogonal neighbour — that is, the shaded cells fall apart into
// dominoes, which are free to straddle a region border.
//
// The thing that makes Norinori different from every other puzzle in this
// series: it has **no clue numbers**. Nothing is written on the board. The
// whole of the information is the partition, so there is nothing for a
// generator to carve away, and the natural variable is not the cell — it is the
// region, whose domain is its at-most-C(|R|,2) choices of shaded pair.
//
// Also here: three rule sets over that lifting (cell-local, region-variable AC,
// probing), an independent validator, two independent brute-force counters that
// share no code with the propagators, the region-graph projection (every
// solution is a 2-regular multigraph on regions — a disjoint union of cycles),
// and a generator that can only choose partitions.

export interface Region {
  cells: number[];
}

export interface Puzzle {
  size: number;
  regions: Region[];
  /** cell index -> region index */
  regionOf: number[];
}

export type Cell = 0 | 1 | 2; // unknown | shaded | white (known unshaded)
export type State = Cell[];
export const UNKNOWN: Cell = 0;
export const SHADED: Cell = 1;
export const WHITE: Cell = 2;

export type Difficulty = 'pairs' | 'probe';
export type RuleSet = 'local' | 'pairs' | 'probe';
export type Rule = 'count' | 'domino' | 'unary' | 'ac' | 'chain' | 'probe';

export interface Move {
  cell: number;
  value: Cell;
  rule: Rule;
  /** the region whose domain decided it, for unary/ac moves */
  region?: number;
  /** the neighbouring region that pruned it, for ac moves */
  other?: number;
}

export interface Generated {
  puzzle: Puzzle;
  solution: State;
  difficulty: Difficulty;
  /** dominoes of the solution that straddle a region border */
  crossings: number;
  /** partitions rejected before this board */
  rerolls: number;
}

// ---------- geometry ----------

export const neighbours4 = (k: number, n: number): number[] => {
  const r = Math.floor(k / n);
  const c = k % n;
  const out: number[] = [];
  if (r > 0) out.push(k - n);
  if (r < n - 1) out.push(k + n);
  if (c > 0) out.push(k - 1);
  if (c < n - 1) out.push(k + 1);
  return out;
};

export function buildPuzzle(size: number, regions: Region[]): Puzzle {
  const regionOf = new Array<number>(size * size).fill(-1);
  regions.forEach((region, i) => {
    for (const k of region.cells) regionOf[k] = i;
  });
  return { size, regions, regionOf };
}

/** every cell belongs to exactly one region, and every region is connected */
export function isWellFormed(puzzle: Puzzle): boolean {
  const n = puzzle.size;
  if (puzzle.regionOf.length !== n * n) return false;
  if (puzzle.regionOf.some((r) => r < 0 || r >= puzzle.regions.length)) return false;
  let total = 0;
  for (let i = 0; i < puzzle.regions.length; i++) {
    const cells = puzzle.regions[i].cells;
    if (cells.length < 2) return false;
    total += cells.length;
    if (cells.some((k) => puzzle.regionOf[k] !== i)) return false;
    // connectivity inside the region
    const inRegion = new Set(cells);
    const seen = new Set<number>([cells[0]]);
    const stack = [cells[0]];
    while (stack.length) {
      const k = stack.pop()!;
      for (const nb of neighbours4(k, n)) {
        if (inRegion.has(nb) && !seen.has(nb)) {
          seen.add(nb);
          stack.push(nb);
        }
      }
    }
    if (seen.size !== cells.length) return false;
  }
  return total === n * n;
}

// ---------- the region variables ----------

export interface RegionMeta {
  /** every 2-subset of the region's cells, in a stable order */
  pairs: [number, number][];
  /** region indices sharing a border with this one */
  neighbours: number[];
  /** the region's cells plus every cell touching them — the scope of a check */
  closure: number[];
}

function buildMeta(puzzle: Puzzle): RegionMeta[] {
  const n = puzzle.size;
  return puzzle.regions.map((region, i) => {
    const pairs: [number, number][] = [];
    for (let a = 0; a < region.cells.length; a++) {
      for (let b = a + 1; b < region.cells.length; b++) {
        pairs.push([region.cells[a], region.cells[b]]);
      }
    }
    const neighbours = new Set<number>();
    const closure = new Set<number>(region.cells);
    for (const k of region.cells) {
      for (const nb of neighbours4(k, n)) {
        closure.add(nb);
        const r = puzzle.regionOf[nb];
        if (r !== i) neighbours.add(r);
      }
    }
    return {
      pairs,
      neighbours: [...neighbours].sort((a, b) => a - b),
      closure: [...closure].sort((a, b) => a - b),
    };
  });
}

const META_CACHE = new WeakMap<Puzzle, RegionMeta[]>();

/** the per-region pair domains and constraint graph, built once per puzzle */
export function metaOf(puzzle: Puzzle): RegionMeta[] {
  const hit = META_CACHE.get(puzzle);
  if (hit) return hit;
  const made = buildMeta(puzzle);
  META_CACHE.set(puzzle, made);
  return made;
}

// ---------- state helpers ----------

export const makeState = (puzzle: Puzzle): State =>
  new Array<Cell>(puzzle.size * puzzle.size).fill(UNKNOWN);

export const countDecided = (state: State): number =>
  state.reduce<number>((acc, s) => acc + (s === UNKNOWN ? 0 : 1), 0);

// ---------- the independent validator ----------

/**
 * Full-assignment check. Shares no code with the propagators: it re-counts each
 * region from scratch and re-checks the domino condition cell by cell, with no
 * notion of a pair domain anywhere.
 */
export function isValid(state: State, puzzle: Puzzle): boolean {
  const n = puzzle.size;
  for (const region of puzzle.regions) {
    if (region.cells.filter((k) => state[k] === SHADED).length !== 2) return false;
  }
  for (let k = 0; k < n * n; k++) {
    if (state[k] !== SHADED) continue;
    if (neighbours4(k, n).filter((nb) => state[nb] === SHADED).length !== 1) return false;
  }
  return true;
}

export const isSolved = (state: State, puzzle: Puzzle): boolean =>
  !state.includes(UNKNOWN) && isValid(state, puzzle);

// ---------- rule 1: exactly two shaded cells per region ----------

export function propagateCounts(state: State, puzzle: Puzzle): boolean {
  let changed = true;
  while (changed) {
    changed = false;
    for (const region of puzzle.regions) {
      let have = 0;
      const open: number[] = [];
      for (const k of region.cells) {
        if (state[k] === SHADED) have++;
        else if (state[k] === UNKNOWN) open.push(k);
      }
      if (have > 2 || have + open.length < 2) return false;
      if (open.length === 0) continue;
      if (have === 2) {
        for (const k of open) state[k] = WHITE;
        changed = true;
      } else if (have + open.length === 2) {
        for (const k of open) state[k] = SHADED;
        changed = true;
      }
    }
  }
  return true;
}

// ---------- rule 2: the shaded cells fall apart into dominoes ----------

/**
 * The cell-local half of the domino rule: a shaded cell has exactly one shaded
 * neighbour, so two shaded cells that touch are each other's partner and nothing
 * else beside them may be shaded; a shaded cell with a single surviving
 * candidate has found its partner; and a cell with no possible partner left can
 * never be shaded.
 */
export function propagateDomino(state: State, n: number): boolean {
  let changed = true;
  while (changed) {
    changed = false;
    for (let k = 0; k < n * n; k++) {
      if (state[k] === WHITE) continue;
      const nbs = neighbours4(k, n);
      const shaded: number[] = [];
      const unknown: number[] = [];
      for (const nb of nbs) {
        if (state[nb] === SHADED) shaded.push(nb);
        else if (state[nb] === UNKNOWN) unknown.push(nb);
      }
      if (state[k] === SHADED) {
        if (shaded.length > 1) return false;
        if (shaded.length === 1) {
          // partner found: everything else beside k is white
          for (const nb of unknown) {
            state[nb] = WHITE;
            changed = true;
          }
        } else {
          if (unknown.length === 0) return false;
          if (unknown.length === 1) {
            state[unknown[0]] = SHADED;
            changed = true;
          }
        }
      } else if (shaded.length === 0 && unknown.length === 0) {
        // an unknown cell with no possible partner can only be white
        state[k] = WHITE;
        changed = true;
      }
    }
  }
  return true;
}

// ---------- lifting the board to region variables ----------

/**
 * Is this choice of shaded pair for region `i` consistent with the board on its
 * own? Cells of the region are read off the pair, everything else off `state`.
 * Then every cell in the region's closure that comes out shaded must still be
 * able to have exactly one shaded neighbour.
 */
export function unaryOk(state: State, puzzle: Puzzle, i: number, pair: [number, number]): boolean {
  const n = puzzle.size;
  const meta = metaOf(puzzle)[i];
  for (const k of puzzle.regions[i].cells) {
    const want = k === pair[0] || k === pair[1] ? SHADED : WHITE;
    if (state[k] !== UNKNOWN && state[k] !== want) return false;
  }
  const read = (k: number): Cell => {
    if (puzzle.regionOf[k] !== i) return state[k];
    return k === pair[0] || k === pair[1] ? SHADED : WHITE;
  };
  for (const k of meta.closure) {
    if (read(k) !== SHADED) continue;
    let shaded = 0;
    let unknown = 0;
    for (const nb of neighbours4(k, n)) {
      const v = read(nb);
      if (v === SHADED) shaded++;
      else if (v === UNKNOWN) unknown++;
    }
    if (shaded > 1) return false;
    if (shaded === 0 && unknown === 0) return false;
  }
  return true;
}

const SCOPE_CACHE = new WeakMap<Puzzle, Map<number, number[]>>();

/** the union of two regions' closures — the cells an arc revision has to look at */
function arcScope(puzzle: Puzzle, i: number, j: number): number[] {
  let table = SCOPE_CACHE.get(puzzle);
  if (!table) {
    table = new Map();
    SCOPE_CACHE.set(puzzle, table);
  }
  const key = i * puzzle.regions.length + j;
  const hit = table.get(key);
  if (hit) return hit;
  const meta = metaOf(puzzle);
  const made = [...new Set([...meta[i].closure, ...meta[j].closure])].sort((a, b) => a - b);
  table.set(key, made);
  return made;
}

/**
 * The binary constraint between two regions that share a border: read both
 * regions off their pairs, everything else off `state`, and ask the same
 * question over the union of the two closures. Sound but deliberately not
 * complete — a cell can touch three regions, and this looks at two.
 */
export function binaryOk(
  state: State,
  puzzle: Puzzle,
  i: number,
  pi: [number, number],
  j: number,
  pj: [number, number],
  cachedScope?: number[],
): boolean {
  const n = puzzle.size;
  const read = (k: number): Cell => {
    const r = puzzle.regionOf[k];
    if (r === i) return k === pi[0] || k === pi[1] ? SHADED : WHITE;
    if (r === j) return k === pj[0] || k === pj[1] ? SHADED : WHITE;
    return state[k];
  };
  const scope = cachedScope ?? arcScope(puzzle, i, j);
  for (const k of scope) {
    if (read(k) !== SHADED) continue;
    let shaded = 0;
    let unknown = 0;
    for (const nb of neighbours4(k, n)) {
      const v = read(nb);
      if (v === SHADED) shaded++;
      else if (v === UNKNOWN) unknown++;
    }
    if (shaded > 1) return false;
    if (shaded === 0 && unknown === 0) return false;
  }
  return true;
}

export interface Domains {
  /** per region, the surviving indices into metaOf(puzzle)[i].pairs */
  live: number[][];
  /** for each region, the neighbour whose arc last pruned it (null = unary only) */
  culprit: (number | null)[];
}

/**
 * Build the region-variable domains and, when `binary` is set, run AC-3 over the
 * region adjacency graph. This is the whole lifting: a global condition about
 * dominoes wandering across the board becomes ordinary arc consistency on
 * variables with domains of size at most C(|R|,2).
 */
export function regionDomains(state: State, puzzle: Puzzle, binary: boolean): Domains | null {
  const meta = metaOf(puzzle);
  const live: number[][] = [];
  const culprit: (number | null)[] = [];
  for (let i = 0; i < puzzle.regions.length; i++) {
    const keep: number[] = [];
    for (let p = 0; p < meta[i].pairs.length; p++) {
      if (unaryOk(state, puzzle, i, meta[i].pairs[p])) keep.push(p);
    }
    if (keep.length === 0) return null;
    live.push(keep);
    culprit.push(null);
  }
  if (!binary) return { live, culprit };

  const queue: [number, number][] = [];
  const queued = new Set<string>();
  const push = (a: number, b: number): void => {
    const key = `${a},${b}`;
    if (queued.has(key)) return;
    queued.add(key);
    queue.push([a, b]);
  };
  for (let i = 0; i < puzzle.regions.length; i++) for (const j of meta[i].neighbours) push(i, j);

  while (queue.length) {
    const [i, j] = queue.shift()!;
    queued.delete(`${i},${j}`);
    const scope = arcScope(puzzle, i, j);
    const kept = live[i].filter((p) =>
      live[j].some((q) =>
        binaryOk(state, puzzle, i, meta[i].pairs[p], j, meta[j].pairs[q], scope),
      ),
    );
    if (kept.length === live[i].length) continue;
    if (kept.length === 0) return null;
    live[i] = kept;
    culprit[i] = j;
    for (const k of meta[i].neighbours) if (k !== j) push(k, i);
  }
  return { live, culprit };
}

/** cells every surviving pair agrees on, written back into the board */
function writeBack(state: State, puzzle: Puzzle, domains: Domains): boolean {
  const meta = metaOf(puzzle);
  let changed = false;
  for (let i = 0; i < puzzle.regions.length; i++) {
    const counts = new Map<number, number>();
    for (const p of domains.live[i]) {
      const [a, b] = meta[i].pairs[p];
      counts.set(a, (counts.get(a) ?? 0) + 1);
      counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    const total = domains.live[i].length;
    for (const k of puzzle.regions[i].cells) {
      const seen = counts.get(k) ?? 0;
      const want: Cell = seen === total ? SHADED : seen === 0 ? WHITE : UNKNOWN;
      if (want === UNKNOWN) continue;
      if (state[k] === UNKNOWN) {
        state[k] = want;
        changed = true;
      }
    }
  }
  return changed;
}

// ---------- rule sets ----------

/**
 * `local` is the puzzle as a solver that never leaves the cell sees it: count
 * the region, look at the four neighbours, repeat. Sound, and kept as the
 * falsified rival for the region lifting.
 */
export function propagateLocalSet(state: State, puzzle: Puzzle): boolean {
  const n = puzzle.size;
  for (;;) {
    // cells only ever move from unknown to decided, so the decided count is a
    // sound fixpoint test and much cheaper than hashing the board
    const before = countDecided(state);
    if (!propagateCounts(state, puzzle)) return false;
    if (!propagateDomino(state, n)) return false;
    if (countDecided(state) === before) return true;
  }
}

/** `pairs`: the local rules plus arc consistency on the region variables */
export function propagatePairSet(state: State, puzzle: Puzzle): boolean {
  for (;;) {
    const before = countDecided(state);
    if (!propagateLocalSet(state, puzzle)) return false;
    const domains = regionDomains(state, puzzle, true);
    if (!domains) return false;
    writeBack(state, puzzle, domains);
    if (countDecided(state) === before) return true;
  }
}

/** singleton consistency on top of the region rule set */
export function propagateProbe(state: State, puzzle: Puzzle): boolean {
  if (!propagatePairSet(state, puzzle)) return false;
  let changed = true;
  while (changed) {
    changed = false;
    for (let k = 0; k < state.length; k++) {
      if (state[k] !== UNKNOWN) continue;
      const shadeOk = trial(state, puzzle, k, SHADED);
      const whiteOk = trial(state, puzzle, k, WHITE);
      if (!shadeOk && !whiteOk) return false;
      if (shadeOk !== whiteOk) {
        state[k] = shadeOk ? SHADED : WHITE;
        if (!propagatePairSet(state, puzzle)) return false;
        changed = true;
      }
    }
  }
  return true;
}

function trial(state: State, puzzle: Puzzle, k: number, value: Cell): boolean {
  const copy = state.slice();
  copy[k] = value;
  return propagatePairSet(copy, puzzle);
}

const propagators: Record<RuleSet, (state: State, puzzle: Puzzle) => boolean> = {
  local: propagateLocalSet,
  pairs: propagatePairSet,
  probe: propagateProbe,
};

export const propagatorFor = (ruleset: RuleSet): ((s: State, p: Puzzle) => boolean) =>
  propagators[ruleset];

// ---------- counting: counters that must agree ----------

/**
 * Brute force over the cells in row-major order. The only pruning is
 * incremental and shares nothing with the propagators: a region may not exceed
 * two shaded cells nor finish with fewer, and once a cell's four neighbours are
 * all decided its domino condition is checked on the spot. Every surviving leaf
 * is handed to `isValid`.
 */
export function countBrute(puzzle: Puzzle, cap = 2, limit = 36): number {
  const n = puzzle.size;
  const total = n * n;
  if (total > limit) throw new Error(`countBrute: ${total} cells > ${limit}`);
  const state = makeState(puzzle);
  const shaded = new Array<number>(puzzle.regions.length).fill(0);
  const decided = new Array<number>(puzzle.regions.length).fill(0);
  let count = 0;

  // cell j has all four neighbours decided once cell j + n is set
  const settled = (j: number): boolean => {
    if (j < 0 || state[j] !== SHADED) return true;
    return neighbours4(j, n).filter((nb) => state[nb] === SHADED).length === 1;
  };

  const rec = (k: number): void => {
    if (count >= cap) return;
    if (k === total) {
      if (isValid(state, puzzle)) count++;
      return;
    }
    const region = puzzle.regionOf[k];
    for (const value of [SHADED, WHITE] as Cell[]) {
      state[k] = value;
      if (value === SHADED) shaded[region]++;
      decided[region]++;
      const regionOk =
        shaded[region] <= 2 &&
        (decided[region] < puzzle.regions[region].cells.length || shaded[region] === 2);
      if (regionOk && settled(k - n)) rec(k + 1);
      decided[region]--;
      if (value === SHADED) shaded[region]--;
      state[k] = UNKNOWN;
      if (count >= cap) break;
    }
    state[k] = UNKNOWN;
  };
  rec(0);
  return count;
}

/**
 * A second brute force that walks the *regions* rather than the cells, picking
 * one 2-subset per region. Same answer by a different route — the two counters
 * disagree only if the cell/region translation itself is wrong.
 */
export function countByRegions(puzzle: Puzzle, cap = 2): number {
  const n = puzzle.size;
  const meta = metaOf(puzzle);
  const order = puzzle.regions
    .map((_, i) => i)
    .sort((a, b) => Math.min(...puzzle.regions[a].cells) - Math.min(...puzzle.regions[b].cells));
  const state = makeState(puzzle);
  let count = 0;

  const localOk = (k: number): boolean => {
    if (state[k] !== SHADED) return true;
    let shaded = 0;
    let open = 0;
    for (const nb of neighbours4(k, n)) {
      if (state[nb] === SHADED) shaded++;
      else if (state[nb] === UNKNOWN) open++;
    }
    return shaded <= 1 && (shaded === 1 || open > 0);
  };

  const rec = (d: number): void => {
    if (count >= cap) return;
    if (d === order.length) {
      if (isValid(state, puzzle)) count++;
      return;
    }
    const i = order[d];
    for (const [a, b] of meta[i].pairs) {
      for (const k of puzzle.regions[i].cells) state[k] = k === a || k === b ? SHADED : WHITE;
      // check every cell this assignment could have broken
      if (meta[i].closure.every(localOk)) rec(d + 1);
      for (const k of puzzle.regions[i].cells) state[k] = UNKNOWN;
      if (count >= cap) return;
    }
  };
  rec(0);
  return count;
}

/** propagation-backed search, parameterised by rule set */
export function countWithRules(puzzle: Puzzle, ruleset: RuleSet, cap = 2): number {
  const propagate = propagators[ruleset];
  let count = 0;
  const rec = (state: State): void => {
    if (count >= cap) return;
    if (!propagate(state, puzzle)) return;
    const k = state.indexOf(UNKNOWN);
    if (k === -1) {
      if (isValid(state, puzzle)) count++;
      return;
    }
    for (const value of [SHADED, WHITE] as Cell[]) {
      const next = state.slice();
      next[k] = value;
      rec(next);
      if (count >= cap) return;
    }
  };
  rec(makeState(puzzle));
  return count;
}

/**
 * The load-bearing experiment. Norinori has no numbers to remove, so the way to
 * ask what is holding a board down is to drop one of its two rules and count
 * again: `counts` keeps "two shaded per region" and forgets the dominoes,
 * `domino` keeps the dominoes and forgets the regions.
 */
export function countWithoutRule(puzzle: Puzzle, drop: 'counts' | 'domino', cap = 100000): number {
  const n = puzzle.size;
  const total = n * n;
  const state = makeState(puzzle);
  let count = 0;
  const leafOk = (): boolean => {
    if (drop !== 'counts') {
      for (const region of puzzle.regions) {
        if (region.cells.filter((k) => state[k] === SHADED).length !== 2) return false;
      }
    }
    if (drop !== 'domino') {
      for (let k = 0; k < total; k++) {
        if (state[k] !== SHADED) continue;
        if (neighbours4(k, n).filter((nb) => state[nb] === SHADED).length !== 1) return false;
      }
    }
    return true;
  };
  const rec = (k: number): void => {
    if (count >= cap) return;
    if (k === total) {
      if (leafOk()) count++;
      return;
    }
    for (const value of [SHADED, WHITE] as Cell[]) {
      state[k] = value;
      rec(k + 1);
      state[k] = UNKNOWN;
      if (count >= cap) return;
    }
  };
  rec(0);
  return count;
}

/** first solution via the region rule set; null if unsatisfiable */
export function solve(puzzle: Puzzle, rng?: () => number): State | null {
  let found: State | null = null;
  const rec = (state: State): void => {
    if (found) return;
    if (!propagatePairSet(state, puzzle)) return;
    const k = state.indexOf(UNKNOWN);
    if (k === -1) {
      if (isValid(state, puzzle)) found = state;
      return;
    }
    const order: Cell[] = rng && rng() < 0.5 ? [WHITE, SHADED] : [SHADED, WHITE];
    for (const value of order) {
      const next = state.slice();
      next[k] = value;
      rec(next);
      if (found) return;
    }
  };
  rec(makeState(puzzle));
  return found;
}

// ---------- the region graph: every solution is a union of cycles ----------

export interface Domino {
  a: number;
  b: number;
}

/** the dominoes of a full shading, each shaded cell paired with its neighbour */
export function dominoesOf(state: State, n: number): Domino[] {
  const out: Domino[] = [];
  for (let k = 0; k < n * n; k++) {
    if (state[k] !== SHADED) continue;
    for (const nb of neighbours4(k, n)) {
      if (nb > k && state[nb] === SHADED) out.push({ a: k, b: nb });
    }
  }
  return out;
}

/**
 * Project a solution onto the regions: every domino becomes an edge between the
 * regions of its two cells, a domino inside one region becoming a self-loop.
 * Because every region holds exactly two shaded cells and every shaded cell sits
 * in exactly one domino, **every region has degree exactly two** — the
 * projection is a 2-regular multigraph, which is to say a disjoint union of
 * cycles covering every region. `cycleLengths` is that decomposition, with a
 * self-loop counting as a cycle of length 1.
 */
export function regionCycles(
  state: State,
  puzzle: Puzzle,
): { degrees: number[]; cycleLengths: number[] } {
  const n = puzzle.size;
  const dominoes = dominoesOf(state, n);
  const degrees = new Array<number>(puzzle.regions.length).fill(0);
  const inc: number[][] = puzzle.regions.map(() => []);
  dominoes.forEach((d, e) => {
    const ra = puzzle.regionOf[d.a];
    const rb = puzzle.regionOf[d.b];
    degrees[ra]++;
    degrees[rb]++;
    inc[ra].push(e);
    if (rb !== ra) inc[rb].push(e);
    else inc[ra].push(e);
  });
  const usedEdge = new Array<boolean>(dominoes.length).fill(false);
  const seenRegion = new Array<boolean>(puzzle.regions.length).fill(false);
  const cycleLengths: number[] = [];
  for (let start = 0; start < puzzle.regions.length; start++) {
    if (seenRegion[start]) continue;
    let cur = start;
    let len = 0;
    for (;;) {
      seenRegion[cur] = true;
      const e = inc[cur].find((x) => !usedEdge[x]);
      if (e === undefined) break;
      usedEdge[e] = true;
      len++;
      const ra = puzzle.regionOf[dominoes[e].a];
      const rb = puzzle.regionOf[dominoes[e].b];
      cur = ra === cur ? rb : ra;
      if (cur === start) break;
    }
    if (len > 0) cycleLengths.push(len);
  }
  return { degrees, cycleLengths };
}

// ---------- player-facing checks ----------

/** cells that already break a rule, for live marking */
export function conflicts(state: State, puzzle: Puzzle): number[] {
  const n = puzzle.size;
  const bad = new Set<number>();
  for (const region of puzzle.regions) {
    const have = region.cells.filter((k) => state[k] === SHADED).length;
    const open = region.cells.filter((k) => state[k] === UNKNOWN).length;
    if (have > 2 || have + open < 2) {
      for (const k of region.cells) if (state[k] !== UNKNOWN) bad.add(k);
    }
  }
  for (let k = 0; k < n * n; k++) {
    if (state[k] !== SHADED) continue;
    const nbs = neighbours4(k, n);
    const shaded = nbs.filter((nb) => state[nb] === SHADED);
    if (shaded.length > 1) {
      bad.add(k);
      for (const nb of shaded) bad.add(nb);
    }
    if (shaded.length === 0 && nbs.every((nb) => state[nb] === WHITE)) bad.add(k);
  }
  return [...bad].sort((a, b) => a - b);
}

export type RegionStatus = 'open' | 'done' | 'bad';

export function regionStatuses(state: State, puzzle: Puzzle): RegionStatus[] {
  return puzzle.regions.map((region) => {
    const have = region.cells.filter((k) => state[k] === SHADED).length;
    const open = region.cells.filter((k) => state[k] === UNKNOWN).length;
    if (have > 2 || have + open < 2) return 'bad';
    return have === 2 && open === 0 ? 'done' : 'open';
  });
}

// ---------- hint ----------

/** the first forced move, tagged with the weakest rule that finds it */
export function hint(state: State, puzzle: Puzzle): Move | null {
  const n = puzzle.size;
  if (!propagatePairSet(state.slice(), puzzle)) return null;

  {
    const trialState = state.slice();
    if (propagateCounts(trialState, puzzle)) {
      for (let k = 0; k < state.length; k++) {
        if (state[k] === UNKNOWN && trialState[k] !== UNKNOWN) {
          return {
            cell: k,
            value: trialState[k],
            rule: 'count',
            region: puzzle.regionOf[k],
          };
        }
      }
    }
  }
  {
    const trialState = state.slice();
    if (propagateDomino(trialState, n)) {
      for (let k = 0; k < state.length; k++) {
        if (state[k] === UNKNOWN && trialState[k] !== UNKNOWN) {
          return { cell: k, value: trialState[k], rule: 'domino' };
        }
      }
    }
  }
  for (const binary of [false, true]) {
    const domains = regionDomains(state, puzzle, binary);
    if (!domains) continue;
    const trialState = state.slice();
    writeBack(trialState, puzzle, domains);
    for (let k = 0; k < state.length; k++) {
      if (state[k] === UNKNOWN && trialState[k] !== UNKNOWN) {
        const region = puzzle.regionOf[k];
        const other = domains.culprit[region];
        if (binary && other === null) continue;
        return {
          cell: k,
          value: trialState[k],
          rule: binary ? 'ac' : 'unary',
          region,
          ...(binary ? { other: other as number } : {}),
        };
      }
    }
  }
  {
    const trialState = state.slice();
    if (propagatePairSet(trialState, puzzle)) {
      for (let k = 0; k < state.length; k++) {
        if (state[k] === UNKNOWN && trialState[k] !== UNKNOWN) {
          return { cell: k, value: trialState[k], rule: 'chain' };
        }
      }
    }
  }
  {
    const trialState = state.slice();
    if (propagateProbe(trialState, puzzle)) {
      for (let k = 0; k < state.length; k++) {
        if (state[k] === UNKNOWN && trialState[k] !== UNKNOWN) {
          return { cell: k, value: trialState[k], rule: 'probe' };
        }
      }
    }
  }
  return null;
}

// ---------- generator ----------

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rng: () => number): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface CarveOptions {
  min?: number;
  max?: number;
}

/**
 * Grow regions from random seeds, then fold any leftover singleton into its
 * smallest neighbour — a region of one cell could never hold two shaded cells.
 * This partition is the entire puzzle; there is nothing else to generate.
 */
export function carveRegions(n: number, rng: () => number, opts: CarveOptions = {}): Region[] {
  const { min = 3, max = 5 } = opts;
  const total = n * n;
  const owner = new Array<number>(total).fill(-1);
  const grown: number[][] = [];

  const freeCells = (): number[] => {
    const out: number[] = [];
    for (let k = 0; k < total; k++) if (owner[k] === -1) out.push(k);
    return out;
  };

  for (;;) {
    const free = freeCells();
    if (free.length === 0) break;
    const seed = free[Math.floor(rng() * free.length)];
    const id = grown.length;
    const cells = [seed];
    owner[seed] = id;
    const target = min + Math.floor(rng() * (max - min + 1));
    while (cells.length < target) {
      const frontier: number[] = [];
      for (const k of cells) {
        for (const nb of neighbours4(k, n)) if (owner[nb] === -1) frontier.push(nb);
      }
      if (frontier.length === 0) break;
      const pick = frontier[Math.floor(rng() * frontier.length)];
      owner[pick] = id;
      cells.push(pick);
    }
    grown.push(cells);
  }

  // fold singletons away — smallest neighbour first, so the board stays even
  for (let id = 0; id < grown.length; id++) {
    while (grown[id].length === 1) {
      const k = grown[id][0];
      const hosts = neighbours4(k, n)
        .map((nb) => owner[nb])
        .filter((o) => o !== id);
      if (hosts.length === 0) break;
      const host = hosts.reduce((a, b) => (grown[a].length <= grown[b].length ? a : b));
      grown[host].push(k);
      owner[k] = host;
      grown[id] = [];
    }
  }

  return grown
    .filter((cells) => cells.length > 0)
    .map((cells) => ({ cells: cells.slice().sort((a, b) => a - b) }))
    .sort((a, b) => a.cells[0] - b.cells[0]);
}

// ---------- building a partition around a solution ----------

export interface Construction {
  puzzle: Puzzle;
  /** the shading the partition was built around — valid, but not proven unique */
  solution: State;
  /** dominoes whose two cells ended up in different regions */
  crossings: number;
}

export interface BuildOptions {
  /** how hard to try to break dominoes across a region border, 0..1 */
  crossRate?: number;
  /** the furthest apart a region's two shaded cells may be, in Manhattan steps */
  maxSpan?: number;
}

/**
 * A random *induced* matching: a set of dominoes no two of which touch. That is
 * exactly the shape a Norinori shading has to have, so any induced matching is
 * the shaded half of some solution — what it is not yet is a partition.
 *
 * Density matters more than it looks. Every region holds exactly two shaded
 * cells, so the mean region size is pinned at `2 / shaded fraction`: a matching
 * covering 36% of the board forces regions of 5.5 cells, one covering 50%
 * forces regions of 4. Bigger regions mean bigger pair domains and vastly looser
 * boards, so a plain greedy matching — which stalls around 36% — produces
 * partitions with hundreds of solutions. The remove-one-and-refill pass below
 * takes it to ~50%, which is the packing limit for a grid.
 */
export function inducedMatching(n: number, rng: () => number, rounds = 1500): [number, number][] {
  const total = n * n;
  const edges: [number, number][] = [];
  for (let k = 0; k < total; k++) {
    if (k % n < n - 1) edges.push([k, k + 1]);
    if (k + n < total) edges.push([k, k + n]);
  }
  const refill = (start: [number, number][]): [number, number][] => {
    const out = start.slice();
    const blocked = new Array<boolean>(total).fill(false);
    const block = (a: number, b: number): void => {
      for (const k of [a, b]) {
        blocked[k] = true;
        for (const nb of neighbours4(k, n)) blocked[nb] = true;
      }
    };
    for (const [a, b] of out) block(a, b);
    for (const [a, b] of shuffle(edges, rng)) {
      if (blocked[a] || blocked[b]) continue;
      out.push([a, b]);
      block(a, b);
    }
    return out;
  };
  let best = refill([]);
  for (let t = 0; t < rounds; t++) {
    const trimmed = best.slice();
    trimmed.splice(Math.floor(rng() * trimmed.length), 1);
    const grown = refill(trimmed);
    if (grown.length >= best.length) best = grown;
  }
  return best;
}

/**
 * Draw the solution first, then draw a partition around it.
 *
 * A random partition is almost never a Norinori puzzle — see `carveRegions` and
 * the numbers in tools/stats.mts — because it is overwhelmingly likely to admit
 * either no shading or many. So the generator works backwards: take an induced
 * matching (already a legal shaded set), decide which *pairs* of shaded cells
 * will share a region, grow one connected region around each pair, and flood the
 * leftovers into their smallest neighbour.
 *
 * The pairing step is where the interesting boards come from. Pair each domino
 * with itself and every domino sits inside a single region; rewire pairs across
 * dominoes and the dominoes start straddling borders instead. Because the
 * matching is induced, two shaded cells from different dominoes are never
 * adjacent, so rewiring can never turn a legal shading into an illegal one.
 */
export function carveAroundSolution(
  n: number,
  rng: () => number,
  opts: BuildOptions = {},
): Construction | null {
  const { crossRate = 0.4, maxSpan = 3 } = opts;
  const total = n * n;
  const matching = inducedMatching(n, rng);
  if (matching.length < 3) return null;

  const isShaded = new Array<boolean>(total).fill(false);
  for (const [a, b] of matching) isShaded[a] = isShaded[b] = true;

  const dist = (a: number, b: number): number =>
    Math.abs(Math.floor(a / n) - Math.floor(b / n)) + Math.abs((a % n) - (b % n));

  // which two shaded cells share a region — dominoes to begin with, then rewired
  const pairs: [number, number][] = matching.map(([a, b]) => [a, b]);
  const attempts = Math.round(pairs.length * crossRate * 3);
  for (let t = 0; t < attempts; t++) {
    const i = Math.floor(rng() * pairs.length);
    const j = Math.floor(rng() * pairs.length);
    if (i === j) continue;
    const [a, b] = pairs[i];
    const [c, d] = pairs[j];
    const swap: [[number, number], [number, number]] =
      rng() < 0.5
        ? [
            [a, c],
            [b, d],
          ]
        : [
            [a, d],
            [b, c],
          ];
    if (dist(swap[0][0], swap[0][1]) <= maxSpan && dist(swap[1][0], swap[1][1]) <= maxSpan) {
      pairs[i] = swap[0];
      pairs[j] = swap[1];
    }
  }

  // grow one connected region around each pair, through cells nobody else wants
  const owner = new Array<number>(total).fill(-1);
  const cellsOf: number[][] = pairs.map(() => []);
  const order = shuffle(
    pairs.map((_, i) => i),
    rng,
  );
  for (const i of order) {
    const [from, to] = pairs[i];
    if (owner[from] !== -1 || owner[to] !== -1) return null;
    // BFS from `from` to `to`, stepping only on free unshaded cells
    const prev = new Map<number, number>([[from, -1]]);
    const queue = [from];
    let hit = false;
    while (queue.length && !hit) {
      const k = queue.shift()!;
      for (const nb of shuffle(neighbours4(k, n), rng)) {
        if (prev.has(nb)) continue;
        if (nb === to) {
          prev.set(nb, k);
          hit = true;
          break;
        }
        if (owner[nb] !== -1 || isShaded[nb]) continue;
        prev.set(nb, k);
        queue.push(nb);
      }
    }
    if (!hit) return null;
    for (let k: number = to; k !== -1; k = prev.get(k)!) {
      owner[k] = i;
      cellsOf[i].push(k);
    }
  }

  // flood everything else into its smallest neighbouring region
  for (let guard = 0; guard < total + 5; guard++) {
    const free: number[] = [];
    for (let k = 0; k < total; k++) if (owner[k] === -1) free.push(k);
    if (free.length === 0) break;
    let placed = false;
    for (const k of shuffle(free, rng)) {
      if (owner[k] !== -1) continue;
      const hosts = [...new Set(neighbours4(k, n).map((nb) => owner[nb]).filter((o) => o !== -1))];
      if (hosts.length === 0) continue;
      const host = hosts.reduce((a, b) => (cellsOf[a].length <= cellsOf[b].length ? a : b));
      owner[k] = host;
      cellsOf[host].push(k);
      placed = true;
    }
    if (!placed) return null;
  }
  if (owner.includes(-1)) return null;

  const puzzle = buildPuzzle(
    n,
    cellsOf.map((cells) => ({ cells: cells.slice().sort((a, b) => a - b) })),
  );
  const solution = makeState(puzzle).map((_, k) => (isShaded[k] ? SHADED : WHITE)) as State;
  if (!isWellFormed(puzzle) || !isValid(solution, puzzle)) return null;
  const crossings = matching.filter(
    ([a, b]) => puzzle.regionOf[a] !== puzzle.regionOf[b],
  ).length;
  return { puzzle, solution, crossings };
}

/** a solution other than `avoid`, or null if `avoid` is the only one */
export function solveExcept(puzzle: Puzzle, avoid: State): State | null {
  let found: State | null = null;
  const rec = (state: State): void => {
    if (found) return;
    if (!propagatePairSet(state, puzzle)) return;
    const k = state.indexOf(UNKNOWN);
    if (k === -1) {
      if (isValid(state, puzzle) && state.some((v, i) => v !== avoid[i])) found = state;
      return;
    }
    for (const value of [SHADED, WHITE] as Cell[]) {
      const next = state.slice();
      next[k] = value;
      rec(next);
      if (found) return;
    }
  };
  rec(makeState(puzzle));
  return found;
}

/** would this region survive as a connected shape without cell `drop`? */
function stillConnected(cells: number[], drop: number, n: number): boolean {
  const rest = cells.filter((k) => k !== drop);
  if (rest.length < 2) return false;
  const inRegion = new Set(rest);
  const seen = new Set<number>([rest[0]]);
  const stack = [rest[0]];
  while (stack.length) {
    const k = stack.pop()!;
    for (const nb of neighbours4(k, n)) {
      if (inRegion.has(nb) && !seen.has(nb)) {
        seen.add(nb);
        stack.push(nb);
      }
    }
  }
  return seen.size === rest.length;
}

/**
 * Tighten a partition until it admits exactly one shading.
 *
 * A partition drawn around a shading still leaves hundreds of rival shadings
 * standing, and hill-climbing on the solution count is slow because most edits
 * to the partition change nothing. So this walks counterexamples instead: find
 * one rival shading `S'`, pick a cell that `S'` shades and the intended solution
 * does not, and move that cell into a neighbouring region.
 *
 * That single move always kills `S'` — the cell's old region is left with one
 * shaded cell under `S'` and its new region with three — while the intended
 * solution survives untouched, because the cell it moved is unshaded there and
 * the count of shaded cells in both regions is unchanged. Every step therefore
 * makes strict progress against the rival it was aimed at, even though it may
 * open up new ones.
 */
export function tighten(
  start: Construction,
  rng: () => number,
  maxSteps = 120,
  minRegion = 2,
  maxRegion = 7,
): Construction | null {
  const n = start.puzzle.size;
  const { solution } = start;
  let regions = start.puzzle.regions.map((r) => r.cells.slice());

  for (let step = 0; step < maxSteps; step++) {
    const puzzle = buildPuzzle(
      n,
      regions.map((cells) => ({ cells: cells.slice().sort((a, b) => a - b) })),
    );
    const other = solveExcept(puzzle, solution);
    if (!other) {
      const crossings = dominoesOf(solution, n).filter(
        (d) => puzzle.regionOf[d.a] !== puzzle.regionOf[d.b],
      ).length;
      return { puzzle, solution, crossings };
    }
    const candidates = shuffle(
      solution.map((_, k) => k).filter((k) => other[k] === SHADED && solution[k] === WHITE),
      rng,
    );
    let moved = false;
    for (const k of candidates) {
      const from = puzzle.regionOf[k];
      if (regions[from].length <= minRegion) continue;
      if (!stillConnected(regions[from], k, n)) continue;
      const hosts = shuffle(
        [...new Set(neighbours4(k, n).map((nb) => puzzle.regionOf[nb]))].filter(
          (r) => r !== from && regions[r].length < maxRegion,
        ),
        rng,
      );
      if (hosts.length === 0) continue;
      regions[from] = regions[from].filter((c) => c !== k);
      regions[hosts[0]].push(k);
      moved = true;
      break;
    }
    if (!moved) return null;
  }
  return null;
}

/**
 * Does this rule set finish the board on its own, with no search at all?
 *
 * A `true` here is also a uniqueness certificate: every propagator in this file
 * is sound — each cell it fixes has that value in *every* solution — so if one
 * decides the whole board and the result survives the independent validator,
 * there cannot be a second solution.
 */
export function finishes(puzzle: Puzzle, ruleset: RuleSet): boolean {
  const state = makeState(puzzle);
  return propagators[ruleset](state, puzzle) && !state.includes(UNKNOWN) && isValid(state, puzzle);
}

export interface GenerateOptions {
  /** the weakest rule set that must still finish the board */
  level?: Difficulty;
  /** `any` skips the no-guessing filter, for measuring rule-set reach */
  mode?: 'solvable' | 'any';
  build?: BuildOptions;
}

/**
 * Generation, Norinori style: there are no clues, so there is nothing to remove.
 * Every other puzzle in this series generates by carving numbers away from a
 * full board until it is about to stop being unique; here the board carries no
 * numbers at all, so the only thing the generator can vary is the partition —
 * and a partition drawn at random is essentially never a puzzle.
 *
 * So it draws the shading first (`carveAroundSolution`), which guarantees at
 * least one solution, and then keeps only the partitions that admit exactly one
 * and that the requested rule set can finish without guessing.
 */
export function generate(
  size: number,
  rng: () => number = Math.random,
  opts: GenerateOptions = {},
): Generated {
  const { level = 'probe', mode = 'solvable', build } = opts;
  let rerolls = 0;
  for (;;) {
    const seed = carveAroundSolution(size, rng, build);
    if (!seed) {
      rerolls++;
      continue;
    }
    const made = tighten(seed, rng);
    if (!made) {
      rerolls++;
      continue;
    }
    const { puzzle, solution, crossings } = made;
    if (mode === 'solvable' && !finishes(puzzle, level)) {
      rerolls++;
      continue;
    }
    return {
      puzzle,
      solution,
      crossings,
      difficulty: finishes(puzzle, 'pairs') ? 'pairs' : 'probe',
      rerolls,
    };
  }
}

/** a random full shading of a puzzle, used by the tests */
export function randomSolution(puzzle: Puzzle, rng: () => number): State | null {
  let found: State | null = null;
  let steps = 0;
  const rec = (state: State): void => {
    if (found || steps++ > 40000) return;
    if (!propagatePairSet(state, puzzle)) return;
    const unknowns: number[] = [];
    for (let k = 0; k < state.length; k++) if (state[k] === UNKNOWN) unknowns.push(k);
    if (unknowns.length === 0) {
      if (isValid(state, puzzle)) found = state;
      return;
    }
    const k = shuffle(unknowns, rng)[0];
    const order: Cell[] = rng() < 0.4 ? [SHADED, WHITE] : [WHITE, SHADED];
    for (const value of order) {
      const next = state.slice();
      next[k] = value;
      rec(next);
      if (found) return;
    }
  };
  rec(makeState(puzzle));
  return found;
}

/**
 * A greedy colouring of the region adjacency graph. Norinori boards carry no
 * numbers, so the partition is all the player has to read — tinting adjacent
 * regions differently is not decoration, it is the board.
 */
export function regionColours(puzzle: Puzzle, palette = 4): number[] {
  const meta = metaOf(puzzle);
  const colours = new Array<number>(puzzle.regions.length).fill(-1);
  for (let i = 0; i < puzzle.regions.length; i++) {
    const taken = new Set(meta[i].neighbours.map((j) => colours[j]));
    let c = 0;
    while (taken.has(c) && c < palette - 1) c++;
    colours[i] = c;
  }
  return colours;
}

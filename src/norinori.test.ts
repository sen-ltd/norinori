import { describe, expect, it } from 'vitest';
import {
  Cell,
  Construction,
  Puzzle,
  SHADED,
  State,
  UNKNOWN,
  WHITE,
  binaryOk,
  buildPuzzle,
  carveAroundSolution,
  carveRegions,
  conflicts,
  countBrute,
  countByRegions,
  countDecided,
  countWithRules,
  countWithoutRule,
  dominoesOf,
  finishes,
  generate,
  hint,
  inducedMatching,
  isSolved,
  isValid,
  isWellFormed,
  makeState,
  metaOf,
  mulberry32,
  neighbours4,
  propagateCounts,
  propagateDomino,
  propagateLocalSet,
  propagatePairSet,
  propagateProbe,
  propagatorFor,
  regionColours,
  regionCycles,
  regionDomains,
  regionStatuses,
  solve,
  solveExcept,
  tighten,
  unaryOk,
} from './norinori';

// A hand-built 4x4 board: four 2x2 regions, one legal shading worked out by
// hand. Everything deterministic in this file hangs off it.
//
//   0  1 | 2  3        A A | B B
//   4  5 | 6  7        A A | B B
//   ------------       -----------
//   8  9 |10 11        C C | D D
//  12 13 |14 15        C C | D D
const FOUR = buildPuzzle(4, [
  { cells: [0, 1, 4, 5] },
  { cells: [2, 3, 6, 7] },
  { cells: [8, 9, 12, 13] },
  { cells: [10, 11, 14, 15] },
]);

const shadeAt = (puzzle: Puzzle, cells: number[]): State =>
  makeState(puzzle).map((_, k) => (cells.includes(k) ? SHADED : WHITE)) as State;

/** shaded = {0,1} {6,7} {8,9} {14,15} — every region two, every shaded cell one partner */
const FOUR_SOLUTION = shadeAt(FOUR, [0, 1, 6, 7, 8, 9, 14, 15]);

const partial = (puzzle: Puzzle, set: Record<number, Cell>): State => {
  const state = makeState(puzzle);
  for (const [k, v] of Object.entries(set)) state[Number(k)] = v;
  return state;
};

describe('geometry', () => {
  it('gives a corner two neighbours', () => {
    expect(neighbours4(0, 4).sort((a, b) => a - b)).toEqual([1, 4]);
  });

  it('gives an edge cell three neighbours', () => {
    expect(neighbours4(1, 4).sort((a, b) => a - b)).toEqual([0, 2, 5]);
  });

  it('gives an interior cell four neighbours', () => {
    expect(neighbours4(5, 4).sort((a, b) => a - b)).toEqual([1, 4, 6, 9]);
  });

  it('never wraps around a row edge', () => {
    expect(neighbours4(3, 4)).not.toContain(4);
    expect(neighbours4(4, 4)).not.toContain(3);
  });

  it('is symmetric', () => {
    for (let k = 0; k < 25; k++) {
      for (const nb of neighbours4(k, 5)) expect(neighbours4(nb, 5)).toContain(k);
    }
  });
});

describe('buildPuzzle / isWellFormed', () => {
  it('maps every cell to its region', () => {
    expect(FOUR.regionOf[0]).toBe(0);
    expect(FOUR.regionOf[7]).toBe(1);
    expect(FOUR.regionOf[13]).toBe(2);
    expect(FOUR.regionOf[15]).toBe(3);
  });

  it('accepts a well-formed partition', () => {
    expect(isWellFormed(FOUR)).toBe(true);
  });

  it('rejects a partition that leaves a cell out', () => {
    const broken = buildPuzzle(4, [{ cells: [0, 1, 4, 5] }, { cells: [2, 3, 6, 7] }]);
    expect(isWellFormed(broken)).toBe(false);
  });

  it('rejects a region of one cell — it could never hold two shaded cells', () => {
    const broken = buildPuzzle(2, [{ cells: [0, 1, 2] }, { cells: [3] }]);
    expect(isWellFormed(broken)).toBe(false);
  });

  it('rejects a disconnected region', () => {
    const broken = buildPuzzle(2, [
      { cells: [0, 3] },
      { cells: [1, 2] },
    ]);
    expect(isWellFormed(broken)).toBe(false);
  });

  it('accepts every partition the carver produces', () => {
    const rng = mulberry32(4);
    for (let t = 0; t < 60; t++) {
      const n = 5 + (t % 4);
      expect(isWellFormed(buildPuzzle(n, carveRegions(n, rng)))).toBe(true);
    }
  });
});

describe('region metadata', () => {
  it('enumerates every 2-subset of a region', () => {
    const meta = metaOf(FOUR);
    expect(meta[0].pairs.length).toBe(6); // C(4,2)
    expect(meta[0].pairs).toContainEqual([0, 1]);
    expect(meta[0].pairs).toContainEqual([1, 5]);
  });

  it('never pairs a cell with itself', () => {
    for (const m of metaOf(FOUR)) for (const [a, b] of m.pairs) expect(a).not.toBe(b);
  });

  it('has a symmetric region adjacency graph', () => {
    const rng = mulberry32(11);
    const puzzle = buildPuzzle(7, carveRegions(7, rng));
    const meta = metaOf(puzzle);
    meta.forEach((m, i) => {
      for (const j of m.neighbours) expect(meta[j].neighbours).toContain(i);
    });
  });

  it('never lists a region as its own neighbour', () => {
    metaOf(FOUR).forEach((m, i) => expect(m.neighbours).not.toContain(i));
  });

  it("puts the region's own cells inside its closure", () => {
    const meta = metaOf(FOUR);
    for (const k of FOUR.regions[0].cells) expect(meta[0].closure).toContain(k);
  });

  it('extends the closure to every touching cell', () => {
    expect(metaOf(FOUR)[0].closure).toContain(2); // right of cell 1
    expect(metaOf(FOUR)[0].closure).toContain(8); // below cell 4
  });

  it('caches metadata per puzzle object', () => {
    expect(metaOf(FOUR)).toBe(metaOf(FOUR));
  });
});

describe('the independent validator', () => {
  it('accepts the hand-built solution', () => {
    expect(isValid(FOUR_SOLUTION, FOUR)).toBe(true);
  });

  it('rejects a region with three shaded cells', () => {
    const bad = shadeAt(FOUR, [0, 1, 4, 6, 7, 8, 9, 14, 15]);
    expect(isValid(bad, FOUR)).toBe(false);
  });

  it('rejects a region with one shaded cell', () => {
    const bad = shadeAt(FOUR, [0, 6, 7, 8, 9, 14, 15]);
    expect(isValid(bad, FOUR)).toBe(false);
  });

  it('rejects a shaded cell with two shaded neighbours', () => {
    // 1-2 adjacency makes cell 1 touch both 0 and 2
    const bad = shadeAt(FOUR, [0, 1, 2, 3, 8, 9, 14, 15]);
    expect(isValid(bad, FOUR)).toBe(false);
  });

  it('rejects a shaded cell standing alone', () => {
    const bad = shadeAt(FOUR, [0, 5, 6, 7, 8, 9, 14, 15]);
    expect(isValid(bad, FOUR)).toBe(false);
  });

  it('is not fooled by the right count in the wrong shape', () => {
    const bad = shadeAt(FOUR, [0, 5, 2, 7, 8, 13, 10, 15]);
    expect(bad.filter((s) => s === SHADED).length).toBe(8);
    expect(isValid(bad, FOUR)).toBe(false);
  });

  it('needs a complete board for isSolved', () => {
    const half = FOUR_SOLUTION.slice();
    half[3] = UNKNOWN;
    expect(isSolved(half, FOUR)).toBe(false);
    expect(isSolved(FOUR_SOLUTION, FOUR)).toBe(true);
  });
});

describe('rule 1 — two shaded cells per region', () => {
  it('whitens the rest once two are shaded', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED });
    expect(propagateCounts(state, FOUR)).toBe(true);
    expect(state[4]).toBe(WHITE);
    expect(state[5]).toBe(WHITE);
  });

  it('shades the rest once only two are left', () => {
    const state = partial(FOUR, { 0: WHITE, 1: WHITE });
    expect(propagateCounts(state, FOUR)).toBe(true);
    expect(state[4]).toBe(SHADED);
    expect(state[5]).toBe(SHADED);
  });

  it('fails on three shaded cells in a region', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 4: SHADED });
    expect(propagateCounts(state, FOUR)).toBe(false);
  });

  it('fails when a region can no longer reach two', () => {
    const state = partial(FOUR, { 0: WHITE, 1: WHITE, 4: WHITE });
    expect(propagateCounts(state, FOUR)).toBe(false);
  });

  it('leaves an untouched region alone', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED });
    propagateCounts(state, FOUR);
    expect(state[2]).toBe(UNKNOWN);
  });

  it('cascades between regions through nothing — counts are per region', () => {
    const state = makeState(FOUR);
    expect(propagateCounts(state, FOUR)).toBe(true);
    expect(countDecided(state)).toBe(0);
  });

  it('accepts the finished solution', () => {
    const state = FOUR_SOLUTION.slice();
    expect(propagateCounts(state, FOUR)).toBe(true);
  });
});

describe('rule 2 — the dominoes', () => {
  it('pairs two touching shaded cells and whitens the rest', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED });
    expect(propagateDomino(state, 4)).toBe(true);
    expect(state[4]).toBe(WHITE);
    expect(state[2]).toBe(WHITE);
    expect(state[5]).toBe(WHITE);
  });

  it('forces the partner when only one candidate is left', () => {
    const state = partial(FOUR, { 5: SHADED, 1: WHITE, 4: WHITE, 6: WHITE });
    expect(propagateDomino(state, 4)).toBe(true);
    expect(state[9]).toBe(SHADED);
  });

  it('fails on a shaded cell with two shaded neighbours', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 2: SHADED });
    expect(propagateDomino(state, 4)).toBe(false);
  });

  it('fails on a shaded cell walled in by white', () => {
    const state = partial(FOUR, { 5: SHADED, 1: WHITE, 4: WHITE, 6: WHITE, 9: WHITE });
    expect(propagateDomino(state, 4)).toBe(false);
  });

  it('whitens an unknown cell that could never find a partner', () => {
    const state = partial(FOUR, { 1: WHITE, 4: WHITE, 6: WHITE, 9: WHITE });
    expect(propagateDomino(state, 4)).toBe(true);
    expect(state[5]).toBe(WHITE);
  });

  it('leaves a shaded cell with two candidates undecided', () => {
    const state = partial(FOUR, { 5: SHADED, 1: WHITE, 4: WHITE });
    expect(propagateDomino(state, 4)).toBe(true);
    expect(state[6]).toBe(UNKNOWN);
    expect(state[9]).toBe(UNKNOWN);
  });

  it('accepts the finished solution', () => {
    const state = FOUR_SOLUTION.slice();
    expect(propagateDomino(state, 4)).toBe(true);
    expect(state).toEqual(FOUR_SOLUTION);
  });

  it('runs to a fixpoint rather than one pass', () => {
    // 12 shaded, its only partner is 8, whose own neighbours must then go white
    const state = partial(FOUR, { 12: SHADED, 13: WHITE });
    expect(propagateDomino(state, 4)).toBe(true);
    expect(state[8]).toBe(SHADED);
    expect(state[4]).toBe(WHITE);
    expect(state[9]).toBe(WHITE);
  });
});

describe('the region variables', () => {
  it('accepts a pair that agrees with the board', () => {
    expect(unaryOk(makeState(FOUR), FOUR, 0, [0, 1])).toBe(true);
  });

  it('rejects a pair that shades an already-white cell', () => {
    const state = partial(FOUR, { 0: WHITE });
    expect(unaryOk(state, FOUR, 0, [0, 1])).toBe(false);
  });

  it('rejects a pair that whitens an already-shaded cell', () => {
    const state = partial(FOUR, { 4: SHADED });
    expect(unaryOk(state, FOUR, 0, [0, 1])).toBe(false);
  });

  it('rejects a pair whose two cells are diagonal and partnerless', () => {
    // 0 and 5 shaded means 1 and 4 are white, so neither has a partner
    const state = partial(FOUR, { 2: WHITE, 8: WHITE });
    expect(unaryOk(state, FOUR, 0, [0, 5])).toBe(false);
  });

  it('lets a pair reach outside its own region for a partner', () => {
    expect(unaryOk(makeState(FOUR), FOUR, 0, [1, 4])).toBe(true);
  });

  it('rejects a pair that puts three shaded cells in a row', () => {
    const state = partial(FOUR, { 2: SHADED, 3: SHADED });
    expect(unaryOk(state, FOUR, 0, [1, 5])).toBe(false);
  });

  it('agrees with the validator on complete boards', () => {
    const rng = mulberry32(21);
    const g = generate(6, rng, { mode: 'any' });
    const meta = metaOf(g.puzzle);
    g.puzzle.regions.forEach((region, i) => {
      const shaded = region.cells.filter((k) => g.solution[k] === SHADED);
      const index = meta[i].pairs.findIndex((p) => p[0] === shaded[0] && p[1] === shaded[1]);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(unaryOk(makeState(g.puzzle), g.puzzle, i, meta[i].pairs[index])).toBe(true);
    });
  });

  it('accepts the true pair of two neighbouring regions', () => {
    expect(binaryOk(makeState(FOUR), FOUR, 0, [0, 1], 1, [6, 7])).toBe(true);
  });

  it('rejects two pairs that make a shaded cell touch twice', () => {
    expect(binaryOk(makeState(FOUR), FOUR, 0, [0, 1], 1, [2, 3])).toBe(false);
  });

  it('is symmetric in its two regions', () => {
    const rng = mulberry32(31);
    const puzzle = buildPuzzle(6, carveRegions(6, rng));
    const meta = metaOf(puzzle);
    const state = makeState(puzzle);
    for (let i = 0; i < puzzle.regions.length; i++) {
      for (const j of meta[i].neighbours) {
        for (const p of meta[i].pairs.slice(0, 3)) {
          for (const q of meta[j].pairs.slice(0, 3)) {
            expect(binaryOk(state, puzzle, i, p, j, q)).toBe(
              binaryOk(state, puzzle, j, q, i, p),
            );
          }
        }
      }
    }
  });

  it('is at least as strict as the unary check on each side', () => {
    const rng = mulberry32(41);
    const puzzle = buildPuzzle(6, carveRegions(6, rng));
    const meta = metaOf(puzzle);
    const state = makeState(puzzle);
    for (let i = 0; i < puzzle.regions.length; i++) {
      for (const j of meta[i].neighbours) {
        for (const p of meta[i].pairs) {
          if (unaryOk(state, puzzle, i, p)) continue;
          for (const q of meta[j].pairs) {
            expect(binaryOk(state, puzzle, i, p, j, q)).toBe(false);
          }
        }
      }
    }
  });
});

describe('arc consistency over the regions', () => {
  it('keeps the pair the solution uses', () => {
    const domains = regionDomains(makeState(FOUR), FOUR, true);
    expect(domains).not.toBeNull();
    const meta = metaOf(FOUR);
    FOUR.regions.forEach((region, i) => {
      const shaded = region.cells.filter((k) => FOUR_SOLUTION[k] === SHADED);
      const kept = domains!.live[i].map((p) => meta[i].pairs[p]);
      expect(kept).toContainEqual([shaded[0], shaded[1]]);
    });
  });

  it('prunes at least as much with the binary pass as without', () => {
    const rng = mulberry32(51);
    for (let t = 0; t < 20; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const state = makeState(g.puzzle);
      const unary = regionDomains(state, g.puzzle, false)!;
      const arc = regionDomains(state, g.puzzle, true);
      if (!arc) continue;
      arc.live.forEach((live, i) => {
        expect(live.length).toBeLessThanOrEqual(unary.live[i].length);
        for (const p of live) expect(unary.live[i]).toContain(p);
      });
    }
  });

  it('never drops the pair belonging to a real solution', () => {
    const rng = mulberry32(61);
    for (let t = 0; t < 25; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const meta = metaOf(g.puzzle);
      // start from a random partial view of the true solution
      const state = g.solution.map((s) => (rng() < 0.3 ? s : UNKNOWN)) as State;
      const domains = regionDomains(state, g.puzzle, true);
      expect(domains).not.toBeNull();
      g.puzzle.regions.forEach((region, i) => {
        const shaded = region.cells.filter((k) => g.solution[k] === SHADED);
        const kept = domains!.live[i].map((p) => meta[i].pairs[p]);
        expect(kept).toContainEqual([shaded[0], shaded[1]]);
      });
    }
  });

  it('reports an empty domain as an impossible board', () => {
    const state = partial(FOUR, { 0: WHITE, 1: WHITE, 4: WHITE, 5: WHITE });
    expect(regionDomains(state, FOUR, false)).toBeNull();
  });

  it('names the neighbour that pruned a region', () => {
    const rng = mulberry32(71);
    let named = 0;
    for (let t = 0; t < 20; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const domains = regionDomains(makeState(g.puzzle), g.puzzle, true);
      if (!domains) continue;
      domains.culprit.forEach((c, i) => {
        if (c === null) return;
        named++;
        expect(metaOf(g.puzzle)[i].neighbours).toContain(c);
      });
    }
    expect(named).toBeGreaterThan(0);
  });
});

describe('rule sets', () => {
  const RULESETS = ['local', 'pairs', 'probe'] as const;

  it('exposes a propagator for each name', () => {
    for (const r of RULESETS) expect(typeof propagatorFor(r)).toBe('function');
  });

  it('every rule set only ever decides cells the way the solution does', () => {
    const rng = mulberry32(81);
    for (let t = 0; t < 24; t++) {
      const g = generate(6, rng, { mode: 'any' });
      for (const ruleset of RULESETS) {
        const state = g.solution.map((s) => (rng() < 0.2 ? s : UNKNOWN)) as State;
        expect(propagatorFor(ruleset)(state, g.puzzle)).toBe(true);
        state.forEach((s, k) => {
          if (s !== UNKNOWN) expect(s).toBe(g.solution[k]);
        });
      }
    }
  });

  it('the region rule set subsumes the local one', () => {
    const rng = mulberry32(91);
    let ahead = 0;
    for (let t = 0; t < 30; t++) {
      const g = generate(6, rng, { mode: 'any' });
      for (let s = 0; s < 6; s++) {
        const seed = g.solution.map((v) => (rng() < 0.25 ? v : UNKNOWN)) as State;
        const a = seed.slice();
        const b = seed.slice();
        propagateLocalSet(a, g.puzzle);
        propagatePairSet(b, g.puzzle);
        a.forEach((v, k) => {
          if (v !== UNKNOWN) expect(b[k]).toBe(v);
        });
        if (countDecided(b) > countDecided(a)) ahead++;
      }
    }
    expect(ahead).toBeGreaterThan(0);
  });

  it('probing subsumes the region rule set', () => {
    const rng = mulberry32(101);
    for (let t = 0; t < 16; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const seed = g.solution.map((v) => (rng() < 0.2 ? v : UNKNOWN)) as State;
      const a = seed.slice();
      const b = seed.slice();
      propagatePairSet(a, g.puzzle);
      propagateProbe(b, g.puzzle);
      a.forEach((v, k) => {
        if (v !== UNKNOWN) expect(b[k]).toBe(v);
      });
      expect(countDecided(b)).toBeGreaterThanOrEqual(countDecided(a));
    }
  });

  it('detects an impossible board rather than inventing a solution', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 4: SHADED });
    expect(propagatePairSet(state, FOUR)).toBe(false);
  });

  it('is idempotent — a second run changes nothing', () => {
    const rng = mulberry32(111);
    for (let t = 0; t < 12; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const state = g.solution.map((v) => (rng() < 0.2 ? v : UNKNOWN)) as State;
      propagatePairSet(state, g.puzzle);
      const once = state.slice();
      propagatePairSet(state, g.puzzle);
      expect(state).toEqual(once);
    }
  });

  it('accepts a completed board', () => {
    const state = FOUR_SOLUTION.slice();
    expect(propagateProbe(state, FOUR)).toBe(true);
    expect(state).toEqual(FOUR_SOLUTION);
  });
});

describe('the counters agree', () => {
  it('two brute forces and three rule sets return the same count', () => {
    const rng = mulberry32(121);
    for (let t = 0; t < 20; t++) {
      const built = carveAroundSolution(5, rng);
      if (!built) continue;
      const p = built.puzzle;
      const counts = [
        countBrute(p, 4),
        countByRegions(p, 4),
        countWithRules(p, 'local', 4),
        countWithRules(p, 'pairs', 4),
        countWithRules(p, 'probe', 4),
      ];
      expect(new Set(counts).size).toBe(1);
    }
  });

  it('agrees on the hand-built board', () => {
    expect(countByRegions(FOUR, 50)).toBe(countBrute(FOUR, 50));
    expect(countWithRules(FOUR, 'pairs', 50)).toBe(countBrute(FOUR, 50));
  });

  it('finds the hand-built solution among the enumerated ones', () => {
    expect(countBrute(FOUR, 50)).toBeGreaterThanOrEqual(1);
    expect(solve(FOUR)).not.toBeNull();
  });

  it('agrees on partitions that have no solution at all', () => {
    // a 2x2 board as one region: two shaded cells always touch a third… but with
    // only two of four cells shaded and adjacent, the pair is a legal domino
    const oneRegion = buildPuzzle(2, [{ cells: [0, 1, 2, 3] }]);
    expect(countBrute(oneRegion, 10)).toBe(countByRegions(oneRegion, 10));
    expect(countBrute(oneRegion, 10)).toBe(countWithRules(oneRegion, 'pairs', 10));
  });

  it('refuses to brute force a board that is too large', () => {
    const rng = mulberry32(131);
    const big = buildPuzzle(8, carveRegions(8, rng));
    expect(() => countBrute(big, 2)).toThrow(/cells/);
  });

  it('respects the cap', () => {
    expect(countBrute(FOUR, 1)).toBeLessThanOrEqual(1);
    expect(countByRegions(FOUR, 1)).toBeLessThanOrEqual(1);
  });
});

describe('dropping a rule', () => {
  it('counts more boards without the region rule', () => {
    const without = countWithoutRule(FOUR, 'counts', 5000);
    expect(without).toBeGreaterThan(countBrute(FOUR, 5000));
  });

  it('counts more boards without the domino rule', () => {
    const without = countWithoutRule(FOUR, 'domino', 5000);
    expect(without).toBeGreaterThan(countBrute(FOUR, 5000));
  });

  it('keeps every real solution when a rule is dropped', () => {
    const both = countBrute(FOUR, 5000);
    expect(countWithoutRule(FOUR, 'counts', 5000)).toBeGreaterThanOrEqual(both);
    expect(countWithoutRule(FOUR, 'domino', 5000)).toBeGreaterThanOrEqual(both);
  });

  it('respects its cap', () => {
    expect(countWithoutRule(FOUR, 'counts', 7)).toBe(7);
  });
});

describe('the region graph is 2-regular', () => {
  it('gives every region degree two on the hand-built board', () => {
    const { degrees } = regionCycles(FOUR_SOLUTION, FOUR);
    expect(degrees).toEqual([2, 2, 2, 2]);
  });

  it('gives every region degree two on every generated board', () => {
    const rng = mulberry32(141);
    for (let t = 0; t < 20; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const { degrees } = regionCycles(g.solution, g.puzzle);
      expect(degrees.every((d) => d === 2)).toBe(true);
    }
  });

  it('decomposes into cycles covering every region', () => {
    const rng = mulberry32(151);
    for (let t = 0; t < 20; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const { cycleLengths } = regionCycles(g.solution, g.puzzle);
      const total = cycleLengths.reduce((a, b) => a + b, 0);
      expect(total).toBe(g.puzzle.regions.length);
    }
  });

  it('counts a domino inside one region as a cycle of length one', () => {
    const { cycleLengths } = regionCycles(FOUR_SOLUTION, FOUR);
    expect(cycleLengths).toEqual([1, 1, 1, 1]);
  });

  it('finds exactly one domino per two shaded cells', () => {
    const rng = mulberry32(161);
    for (let t = 0; t < 15; t++) {
      const g = generate(6, rng, { mode: 'any' });
      const dominoes = dominoesOf(g.solution, 6);
      expect(dominoes.length * 2).toBe(g.solution.filter((s) => s === SHADED).length);
      expect(dominoes.length).toBe(g.puzzle.regions.length);
    }
  });

  it('always reports the dominoes as adjacent cell pairs', () => {
    for (const d of dominoesOf(FOUR_SOLUTION, 4)) expect(neighbours4(d.a, 4)).toContain(d.b);
  });
});

describe('building a partition around a solution', () => {
  it('produces an induced matching — no two dominoes touch', () => {
    const rng = mulberry32(171);
    for (let t = 0; t < 12; t++) {
      const n = 6;
      const matching = inducedMatching(n, rng, 200);
      const owner = new Map<number, number>();
      matching.forEach(([a, b], i) => {
        owner.set(a, i);
        owner.set(b, i);
      });
      for (const [cell, id] of owner) {
        for (const nb of neighbours4(cell, n)) {
          if (owner.has(nb)) expect(owner.get(nb)).toBe(id);
        }
      }
    }
  });

  it('packs the matching well past what plain greedy reaches', () => {
    const rng = mulberry32(181);
    const loose = inducedMatching(7, rng, 0).length;
    const tight = inducedMatching(7, rng, 1500).length;
    expect(tight).toBeGreaterThan(loose);
    expect((2 * tight) / 49).toBeGreaterThan(0.44);
  });

  it('hands back a well-formed partition whose shading is legal', () => {
    const rng = mulberry32(191);
    let built = 0;
    for (let t = 0; t < 40; t++) {
      const made = carveAroundSolution(6, rng);
      if (!made) continue;
      built++;
      expect(isWellFormed(made.puzzle)).toBe(true);
      expect(isValid(made.solution, made.puzzle)).toBe(true);
    }
    expect(built).toBeGreaterThan(0);
  });

  it('reports how many dominoes straddle a border', () => {
    const rng = mulberry32(201);
    for (let t = 0; t < 30; t++) {
      const made = carveAroundSolution(6, rng);
      if (!made) continue;
      const actual = dominoesOf(made.solution, 6).filter(
        (d) => made.puzzle.regionOf[d.a] !== made.puzzle.regionOf[d.b],
      ).length;
      expect(made.crossings).toBe(actual);
    }
  });

  it('gives every region exactly two shaded cells by construction', () => {
    const rng = mulberry32(211);
    for (let t = 0; t < 20; t++) {
      const made = carveAroundSolution(7, rng);
      if (!made) continue;
      for (const region of made.puzzle.regions) {
        expect(region.cells.filter((k) => made.solution[k] === SHADED).length).toBe(2);
      }
    }
  });
});

describe('tightening the partition', () => {
  it('never disturbs the shading it was built around', () => {
    const rng = mulberry32(221);
    let ran = 0;
    for (let t = 0; t < 30 && ran < 5; t++) {
      const seed = carveAroundSolution(6, rng);
      if (!seed) continue;
      const out = tighten(seed, rng);
      if (!out) continue;
      ran++;
      expect(out.solution).toEqual(seed.solution);
      expect(isValid(out.solution, out.puzzle)).toBe(true);
    }
    expect(ran).toBeGreaterThan(0);
  });

  it('returns a partition admitting exactly one shading', () => {
    const rng = mulberry32(231);
    let ran = 0;
    for (let t = 0; t < 30 && ran < 5; t++) {
      const seed = carveAroundSolution(6, rng);
      if (!seed) continue;
      const out = tighten(seed, rng);
      if (!out) continue;
      ran++;
      expect(countWithRules(out.puzzle, 'pairs', 3)).toBe(1);
    }
    expect(ran).toBeGreaterThan(0);
  });

  it('keeps the partition well formed throughout', () => {
    const rng = mulberry32(241);
    let ran = 0;
    for (let t = 0; t < 30 && ran < 5; t++) {
      const seed = carveAroundSolution(6, rng);
      if (!seed) continue;
      const out = tighten(seed, rng);
      if (!out) continue;
      ran++;
      expect(isWellFormed(out.puzzle)).toBe(true);
    }
    expect(ran).toBeGreaterThan(0);
  });

  it('respects its region size bounds', () => {
    const rng = mulberry32(251);
    let ran = 0;
    for (let t = 0; t < 40 && ran < 4; t++) {
      const seed = carveAroundSolution(6, rng);
      if (!seed) continue;
      const out = tighten(seed, rng, 120, 3, 6);
      if (!out) continue;
      ran++;
      for (const region of out.puzzle.regions) {
        expect(region.cells.length).toBeGreaterThanOrEqual(2);
        expect(region.cells.length).toBeLessThanOrEqual(7);
      }
    }
    expect(ran).toBeGreaterThan(0);
  });

  it('gives up rather than looping forever', () => {
    const rng = mulberry32(261);
    const seed = carveAroundSolution(6, rng);
    const out: Construction | null = seed ? tighten(seed, rng, 0) : null;
    expect(out).toBeNull();
  });
});

describe('solveExcept', () => {
  it('finds a different solution when one exists', () => {
    const other = solveExcept(FOUR, FOUR_SOLUTION);
    if (countBrute(FOUR, 3) > 1) {
      expect(other).not.toBeNull();
      expect(other).not.toEqual(FOUR_SOLUTION);
      expect(isValid(other!, FOUR)).toBe(true);
    }
  });

  it('returns null on a board with a unique solution', () => {
    const rng = mulberry32(271);
    const g = generate(6, rng, { mode: 'any' });
    expect(solveExcept(g.puzzle, g.solution)).toBeNull();
  });

  it('returns null when nothing solves the board', () => {
    const impossible = buildPuzzle(2, [{ cells: [0, 1] }, { cells: [2, 3] }]);
    // both regions forced fully shaded — cell 0 would touch shaded 1 and 2
    expect(solveExcept(impossible, makeState(impossible))).toBeNull();
  });
});

describe('the generator', () => {
  it('returns a well-formed, unique, honestly solved board', () => {
    const rng = mulberry32(281);
    for (let t = 0; t < 6; t++) {
      const g = generate(6, rng);
      expect(isWellFormed(g.puzzle)).toBe(true);
      expect(isValid(g.solution, g.puzzle)).toBe(true);
      expect(countWithRules(g.puzzle, 'pairs', 2)).toBe(1);
      expect(solve(g.puzzle)).toEqual(g.solution);
    }
  });

  it('labels difficulty by which rule set actually finishes', () => {
    const rng = mulberry32(291);
    for (let t = 0; t < 8; t++) {
      const g = generate(6, rng);
      expect(g.difficulty).toBe(finishes(g.puzzle, 'pairs') ? 'pairs' : 'probe');
    }
  });

  it('honours the level knob', () => {
    const rng = mulberry32(301);
    for (let t = 0; t < 5; t++) {
      expect(finishes(generate(6, rng, { level: 'pairs' }).puzzle, 'pairs')).toBe(true);
    }
  });

  it('finishing a board is a uniqueness certificate', () => {
    const rng = mulberry32(311);
    for (let t = 0; t < 10; t++) {
      const g = generate(5, rng, { mode: 'any' });
      if (!finishes(g.puzzle, 'probe')) continue;
      expect(countBrute(g.puzzle, 3)).toBe(1);
    }
  });

  it('is deterministic for a fixed seed', () => {
    const a = generate(6, mulberry32(999));
    const b = generate(6, mulberry32(999));
    expect(a.puzzle.regions).toEqual(b.puzzle.regions);
    expect(a.solution).toEqual(b.solution);
  });

  it('reports the rerolls it needed', () => {
    const g = generate(6, mulberry32(321));
    expect(g.rerolls).toBeGreaterThanOrEqual(0);
  });

  it('produces boards with no clue numbers to speak of — only a partition', () => {
    const g = generate(6, mulberry32(331));
    expect(Object.keys(g.puzzle.regions[0])).toEqual(['cells']);
  });

  it('scales to a larger board', () => {
    const g = generate(8, mulberry32(341));
    expect(isWellFormed(g.puzzle)).toBe(true);
    expect(finishes(g.puzzle, 'probe')).toBe(true);
  });
});

describe('hints', () => {
  it('only ever suggests the true value', () => {
    const rng = mulberry32(351);
    for (let t = 0; t < 6; t++) {
      const g = generate(6, rng);
      const state = makeState(g.puzzle);
      for (let step = 0; step < 40; step++) {
        const move = hint(state, g.puzzle);
        if (!move) break;
        expect(move.value).toBe(g.solution[move.cell]);
        state[move.cell] = move.value;
      }
    }
  });

  it('walks a board all the way to the solution', () => {
    const g = generate(6, mulberry32(361));
    const state = makeState(g.puzzle);
    for (let step = 0; step < 200 && state.includes(UNKNOWN); step++) {
      const move = hint(state, g.puzzle);
      if (!move) break;
      state[move.cell] = move.value;
    }
    expect(isSolved(state, g.puzzle)).toBe(true);
  });

  it('names a real region for region-flavoured rules', () => {
    const rng = mulberry32(371);
    const g = generate(6, rng);
    const state = makeState(g.puzzle);
    for (let step = 0; step < 40; step++) {
      const move = hint(state, g.puzzle);
      if (!move) break;
      if (move.region !== undefined) {
        expect(move.region).toBeGreaterThanOrEqual(0);
        expect(move.region).toBeLessThan(g.puzzle.regions.length);
        expect(g.puzzle.regionOf[move.cell]).toBe(move.region);
      }
      if (move.other !== undefined) {
        expect(metaOf(g.puzzle)[move.region!].neighbours).toContain(move.other);
      }
      state[move.cell] = move.value;
    }
  });

  it('returns null on a finished board', () => {
    expect(hint(FOUR_SOLUTION.slice(), FOUR)).toBeNull();
  });

  it('returns null when the board has already been broken', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 4: SHADED });
    expect(hint(state, FOUR)).toBeNull();
  });

  it('prefers the cheapest rule that works', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED });
    const move = hint(state, FOUR);
    expect(move).not.toBeNull();
    expect(['count', 'domino']).toContain(move!.rule);
  });
});

describe('player-facing checks', () => {
  it('finds nothing wrong with the solution', () => {
    expect(conflicts(FOUR_SOLUTION, FOUR)).toEqual([]);
  });

  it('marks a region holding three shaded cells', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 4: SHADED });
    expect(conflicts(state, FOUR)).toEqual(expect.arrayContaining([0, 1, 4]));
  });

  it('marks three shaded cells in a row', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 2: SHADED });
    expect(conflicts(state, FOUR)).toEqual(expect.arrayContaining([0, 1, 2]));
  });

  it('marks a shaded cell that can no longer find a partner', () => {
    const state = partial(FOUR, { 5: SHADED, 1: WHITE, 4: WHITE, 6: WHITE, 9: WHITE });
    expect(conflicts(state, FOUR)).toContain(5);
  });

  it('marks a region that can no longer reach two shaded cells', () => {
    const state = partial(FOUR, { 0: WHITE, 1: WHITE, 4: WHITE });
    expect(conflicts(state, FOUR).length).toBeGreaterThan(0);
  });

  it('says nothing about an empty board', () => {
    expect(conflicts(makeState(FOUR), FOUR)).toEqual([]);
  });

  it('reports every region done on a solved board', () => {
    expect(regionStatuses(FOUR_SOLUTION, FOUR)).toEqual(['done', 'done', 'done', 'done']);
  });

  it('reports an over-filled region as bad', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED, 4: SHADED });
    expect(regionStatuses(state, FOUR)[0]).toBe('bad');
  });

  it('reports an untouched region as open', () => {
    expect(regionStatuses(makeState(FOUR), FOUR)[0]).toBe('open');
  });

  it('does not call a region done while cells are undecided', () => {
    const state = partial(FOUR, { 0: SHADED, 1: SHADED });
    expect(regionStatuses(state, FOUR)[0]).toBe('open');
  });
});

describe('region colouring', () => {
  it('never gives two touching regions the same colour', () => {
    const rng = mulberry32(381);
    for (let t = 0; t < 12; t++) {
      const puzzle = buildPuzzle(7, carveRegions(7, rng));
      const colours = regionColours(puzzle, 5);
      metaOf(puzzle).forEach((m, i) => {
        for (const j of m.neighbours) expect(colours[j]).not.toBe(colours[i]);
      });
    }
  });

  it('stays inside the palette', () => {
    const colours = regionColours(FOUR, 4);
    for (const c of colours) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThan(4);
    }
  });

  it('colours every region', () => {
    expect(regionColours(FOUR).length).toBe(FOUR.regions.length);
  });
});

describe('utilities', () => {
  it('mulberry32 is deterministic and in range', () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    for (let i = 0; i < 50; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('makeState starts blank', () => {
    expect(makeState(FOUR).every((s) => s === UNKNOWN)).toBe(true);
    expect(countDecided(makeState(FOUR))).toBe(0);
  });

  it('countDecided counts both colours', () => {
    expect(countDecided(partial(FOUR, { 0: SHADED, 1: WHITE }))).toBe(2);
    expect(countDecided(FOUR_SOLUTION)).toBe(16);
  });

  it('carveRegions covers the board with regions of at least two cells', () => {
    const rng = mulberry32(391);
    for (let t = 0; t < 20; t++) {
      const regions = carveRegions(6, rng);
      expect(regions.reduce((a, r) => a + r.cells.length, 0)).toBe(36);
      for (const r of regions) expect(r.cells.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('carveRegions honours its size hints', () => {
    const rng = mulberry32(401);
    const regions = carveRegions(8, rng, { min: 4, max: 4 });
    const oversize = regions.filter((r) => r.cells.length > 8).length;
    expect(oversize).toBe(0);
  });
});

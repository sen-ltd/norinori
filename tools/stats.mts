// Reproduces every number quoted in the README and the app's footer.
//   npx vite-node tools/stats.mts

import {
  SHADED,
  State,
  UNKNOWN,
  buildPuzzle,
  carveAroundSolution,
  carveRegions,
  countBrute,
  countDecided,
  countWithRules,
  countWithoutRule,
  dominoesOf,
  finishes,
  generate,
  inducedMatching,
  metaOf,
  mulberry32,
  propagateLocalSet,
  propagatePairSet,
  regionCycles,
  tighten,
} from '../src/norinori';

const pct = (a: number, b: number): string => `${((100 * a) / b).toFixed(0)}%`;
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: number[]): number => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

console.log('=== 1. a random partition is almost never a puzzle ===');
console.log('(partitions drawn by growing regions from random seeds, then solved;');
console.log(' most of them cannot be shaded at all, and hardly any are unique)');
console.log('size | no shading at all | exactly one | two or more');
for (const n of [5, 6, 7]) {
  const rng = mulberry32(20260802 + n);
  const counts: number[] = [];
  const T = 120;
  for (let t = 0; t < T; t++) {
    const p = buildPuzzle(n, carveRegions(n, rng));
    counts.push(countWithRules(p, 'pairs', 200));
  }
  console.log(
    ` ${n}x${n} | ${pct(counts.filter((c) => c === 0).length, T).padStart(17)} | ${pct(
      counts.filter((c) => c === 1).length,
      T,
    ).padStart(11)} | ${pct(counts.filter((c) => c >= 2).length, T).padStart(11)}`,
  );
}

console.log('\n=== 2. why density is the whole game ===');
console.log('(mean region size is pinned at 2 / shaded fraction, so a loose matching');
console.log(' forces big regions, big pair domains and hundreds of solutions)');
console.log('size | greedy matching | + refill pass | forced mean region size');
for (const n of [6, 7, 8, 10]) {
  const rng = mulberry32(31337 + n);
  const loose: number[] = [];
  const tight: number[] = [];
  for (let t = 0; t < 10; t++) {
    loose.push(inducedMatching(n, rng, 0).length);
    tight.push(inducedMatching(n, rng, 1500).length);
  }
  const l = mean(loose);
  const g = mean(tight);
  console.log(
    ` ${n}x${n} | ${`${pct(2 * l, n * n)} shaded`.padStart(15)} | ${`${pct(
      2 * g,
      n * n,
    )} shaded`.padStart(13)} | ${(n * n / l).toFixed(2)} -> ${(n * n / g).toFixed(2)}`,
  );
}

console.log('\n=== 3. what the construction plus tightening actually costs ===');
console.log('size | partitions built | of those, tightened to unique | ms per finished board');
for (const n of [6, 7, 8, 10]) {
  const rng = mulberry32(4242 + n);
  const T = 40;
  let built = 0;
  let unique = 0;
  const t0 = Date.now();
  for (let t = 0; t < T; t++) {
    const seed = carveAroundSolution(n, rng);
    if (!seed) continue;
    built++;
    if (tighten(seed, rng)) unique++;
  }
  const ms = Date.now() - t0;
  console.log(
    ` ${n}x${n} | ${`${built}/${T}`.padStart(16)} | ${`${unique}/${built}`.padStart(29)} | ${(
      ms / Math.max(unique, 1)
    ).toFixed(0)}`,
  );
}

console.log('\n=== 4. how far each rule set reaches ===');
console.log("(mode 'any': every unique board is measured, including ones the shipped");
console.log(' generator would reject, so the last column is not circular)');
console.log('size | local | pairs | probe | regions | mean region size');
for (const n of [5, 6, 7, 8]) {
  const rng = mulberry32(20260803 + n);
  const N = 60;
  let local = 0;
  let pairs = 0;
  let probe = 0;
  const regions: number[] = [];
  const sizes: number[] = [];
  for (let t = 0; t < N; t++) {
    const g = generate(n, rng, { mode: 'any' });
    if (finishes(g.puzzle, 'local')) local++;
    if (finishes(g.puzzle, 'pairs')) pairs++;
    if (finishes(g.puzzle, 'probe')) probe++;
    regions.push(g.puzzle.regions.length);
    for (const r of g.puzzle.regions) sizes.push(r.cells.length);
  }
  console.log(
    ` ${n}x${n} | ${pct(local, N).padStart(5)} | ${pct(pairs, N).padStart(5)} | ${pct(
      probe,
      N,
    ).padStart(5)} | ${mean(regions).toFixed(1).padStart(7)} | ${mean(sizes).toFixed(2)}`,
  );
}

console.log('\n=== 5. the region lifting against the cell-local rules, 900 positions ===');
{
  const rng = mulberry32(90210);
  const gen = mulberry32(606);
  let positions = 0;
  let localAhead = 0;
  let pairsAhead = 0;
  let advantage = 0;
  for (let b = 0; b < 30; b++) {
    const g = generate(6, gen);
    for (let t = 0; t < 30; t++) {
      const seed: State = g.solution.map((s) => (rng() < 0.25 ? s : UNKNOWN)) as State;
      const a = seed.slice();
      const c = seed.slice();
      propagateLocalSet(a, g.puzzle);
      propagatePairSet(c, g.puzzle);
      a.forEach((s, k) => {
        if (s !== UNKNOWN && c[k] === UNKNOWN) localAhead++;
      });
      const diff = countDecided(c) - countDecided(a);
      if (diff > 0) pairsAhead++;
      advantage += diff;
      positions++;
    }
  }
  console.log(`positions ................................ ${positions}`);
  console.log(`local saw a cell the lifting missed ...... ${localAhead}  (subsumed)`);
  console.log(
    `the lifting saw a cell local missed ...... ${pairsAhead} / ${positions}  (${pct(
      pairsAhead,
      positions,
    )})`,
  );
  console.log(
    `average advantage ........................ +${(advantage / positions).toFixed(1)} cells`,
  );
}

console.log('\n=== 6. which of the two rules is load-bearing? ===');
console.log('(the same boards, counted with one rule switched off in the validator)');
{
  const rng = mulberry32(4004);
  const T = 40;
  const noCounts: number[] = [];
  const noDomino: number[] = [];
  for (let t = 0; t < T; t++) {
    const g = generate(5, rng);
    if (countBrute(g.puzzle, 2) !== 1) throw new Error('generated board is not unique');
    noCounts.push(countWithoutRule(g.puzzle, 'counts', 200000));
    noDomino.push(countWithoutRule(g.puzzle, 'domino', 200000));
  }
  console.log(`boards ................................... ${T} (5x5, all unique)`);
  console.log(
    `drop the region counts ................... ${median(noCounts)} shadings, identical on all ${
      new Set(noCounts).size === 1 ? T : '?'
    } boards`,
  );
  console.log('  (with only the domino rule left, the partition is not read at all, so this');
  console.log('   is just the number of induced matchings on a 5x5 grid — a property of the');
  console.log('   grid, not of the puzzle)');
  console.log(
    `drop the domino rule ..................... median ${median(noDomino)} shadings (mean ${mean(
      noDomino,
    ).toFixed(0)}, worst ${Math.max(...noDomino)})`,
  );
  console.log('  (with only the counts left, every region picks a pair independently, so this');
  console.log('   is the product of C(|R|,2) over the regions)');
  console.log(
    `still unique with either rule dropped .... ${
      noCounts.filter((c) => c === 1).length + noDomino.filter((c) => c === 1).length
    } / ${2 * T}`,
  );
}

console.log('\n=== 7. the region graph of a solution is a union of cycles ===');
console.log('(every region has exactly two shaded cells and every shaded cell one partner,');
console.log(' so projecting the dominoes onto the regions gives a 2-regular multigraph)');
{
  const rng = mulberry32(777);
  const histogram = new Map<number, number>();
  let regions = 0;
  let crossing = 0;
  let dominoes = 0;
  let longest = 0;
  for (const n of [6, 7, 8]) {
    for (let t = 0; t < 25; t++) {
      const g = generate(n, rng);
      const { degrees, cycleLengths } = regionCycles(g.solution, g.puzzle);
      if (degrees.some((d) => d !== 2)) throw new Error('a region did not have degree 2');
      for (const len of cycleLengths) {
        histogram.set(len, (histogram.get(len) ?? 0) + 1);
        longest = Math.max(longest, len);
      }
      regions += g.puzzle.regions.length;
      crossing += g.crossings;
      dominoes += dominoesOf(g.solution, n).length;
    }
  }
  const cycles = [...histogram.entries()].sort((a, b) => a[0] - b[0]);
  const totalCycles = cycles.reduce((a, [, c]) => a + c, 0);
  console.log(`regions covered .......................... ${regions}`);
  console.log(`dominoes ................................. ${dominoes}`);
  console.log(
    `crossing a region border ................. ${crossing} (${pct(crossing, dominoes)})`,
  );
  console.log(`longest cycle ............................ ${longest} regions`);
  for (const [len, count] of cycles) {
    console.log(
      `cycles of length ${String(len).padEnd(3)} ..................... ${String(count).padStart(
        4,
      )}  (${pct(count, totalCycles)})`,
    );
  }
}

console.log('\n=== 8. shape of the shipped boards ===');
for (const level of ['pairs', 'probe'] as const) {
  for (const n of [6, 7, 8, 10]) {
    const rng = mulberry32(1717 + n);
    const T = 8;
    const regions: number[] = [];
    const domains: number[] = [];
    const rerolls: number[] = [];
    let ms = 0;
    for (let t = 0; t < T; t++) {
      const t0 = Date.now();
      const g = generate(n, rng, { level });
      ms += Date.now() - t0;
      regions.push(g.puzzle.regions.length);
      rerolls.push(g.rerolls);
      for (const m of metaOf(g.puzzle)) domains.push(m.pairs.length);
    }
    console.log(
      ` level=${level.padEnd(5)} ${n}x${n}: regions ${mean(regions).toFixed(1)}, mean pair domain ${mean(
        domains,
      ).toFixed(1)}, shaded ${(2 * mean(regions)).toFixed(0)} cells, ${mean(rerolls).toFixed(
        1,
      )} rerolls, ${(ms / T).toFixed(0)} ms/board`,
    );
  }
}

console.log('\n=== 9. sanity: the counters agree ===');
{
  const rng = mulberry32(5150);
  let boards = 0;
  for (let t = 0; t < 40; t++) {
    const built = carveAroundSolution(5, rng);
    if (!built) continue;
    const p = built.puzzle;
    const counts = [
      countBrute(p, 4),
      countWithRules(p, 'local', 4),
      countWithRules(p, 'pairs', 4),
      countWithRules(p, 'probe', 4),
    ];
    if (new Set(counts).size !== 1) throw new Error(`counters disagree: ${counts.join(' ')}`);
    boards++;
  }
  console.log(`${boards} 5x5 partitions, four counters, zero disagreements`);
  const g = generate(6, mulberry32(2718));
  console.log(
    `shipped 6x6 board: ${g.puzzle.regions.length} regions, ${
      g.solution.filter((s) => s === SHADED).length
    } shaded, difficulty ${g.difficulty}`,
  );
}

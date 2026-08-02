// Print one generated board as an ASCII sketch plus its region pair domains.
//   npx vite-node tools/generate.mts [size] [level] [seed]

import { Difficulty, SHADED, generate, metaOf, mulberry32, regionCycles } from '../src/norinori';

const size = Number(process.argv[2] ?? 8);
const level = (process.argv[3] ?? 'probe') as Difficulty;
const seed = process.argv[4] ? Number(process.argv[4]) : undefined;
const g = generate(size, seed === undefined ? Math.random : mulberry32(seed), { level });

const n = g.puzzle.size;
const region = (k: number): number => g.puzzle.regionOf[k];
const at = (k: number): string => `r${Math.floor(k / n) + 1}c${(k % n) + 1}`;

for (let r = 0; r < n; r++) {
  // the wall above this row
  console.log(
    Array.from({ length: n }, (_, c) =>
      r === 0 || region(r * n + c) !== region((r - 1) * n + c) ? '+---' : '+   ',
    ).join('') + '+',
  );
  console.log(
    Array.from({ length: n }, (_, c) => {
      const k = r * n + c;
      const left = c === 0 || region(k) !== region(k - 1) ? '|' : ' ';
      return `${left} ${g.solution[k] === SHADED ? '#' : '.'} `;
    }).join('') + '|',
  );
}
console.log(Array.from({ length: n }, () => '+---').join('') + '+');

const { cycleLengths } = regionCycles(g.solution, g.puzzle);
console.log(
  `\nregions: ${g.puzzle.regions.length}   shaded: ${
    g.solution.filter((s) => s === SHADED).length
  }   dominoes crossing a border: ${g.crossings}   difficulty: ${g.difficulty}   rerolls: ${
    g.rerolls
  }`,
);
console.log(`region-graph cycles: ${cycleLengths.sort((a, b) => b - a).join(' + ')}`);

console.log('\nregion pair domains (the variables the solver actually branches on):');
metaOf(g.puzzle).forEach((meta, i) => {
  const cells = g.puzzle.regions[i].cells;
  const truth = cells.filter((k) => g.solution[k] === SHADED);
  console.log(
    `  region ${String(i + 1).padStart(2)}: ${cells.length} cells, ${
      meta.pairs.length
    } pairs, solution ${at(truth[0])}+${at(truth[1])}`,
  );
});

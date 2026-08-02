# norinori

**Norinori** with **three rule sets** inside — the one puzzle in this series with
**nothing written on the board**.

The grid is cut into **regions**. Shade cells so that every region holds exactly
two shaded cells, and every shaded cell has exactly one shaded orthogonal
neighbour — the shaded cells fall apart into **dominoes**, which are free to
straddle a region border.

![Norinori](assets/screenshot.png)

**Live demo:** https://sen.ltd/portfolio/norinori/

## There are no clues

Every other puzzle in this series hands the solver numbers, and the generator's
job is to carve those numbers away until the board is one removal short of
ambiguous. Norinori has none. Nothing is printed on a Norinori board at all — the
partition *is* the puzzle.

That changes both halves of the problem:

| | clued puzzle | Norinori |
|---|---|---|
| what the generator varies | which clues survive | the partition itself |
| difficulty knob | how many numbers are left | which partitions you accept |
| natural variable | the cell | **the region** |

## Lift the board to the regions

A region of *k* cells has exactly one decision to make — which two of its cells
are shaded — so its domain is the `C(k,2)` pairs, and that domain is small: the
mean region on a shipped board is 4 cells, which is **6 pairs**.

Under that lifting, the rule about dominoes wandering across the board turns into
an ordinary binary constraint between neighbouring regions: read both regions off
their candidate pairs, everything else off the board, and check that no cell that
comes out shaded has two shaded neighbours or none left. Enforcing it is textbook
AC-3.

```ts
const kept = live[i].filter((p) =>
  live[j].some((q) => binaryOk(state, puzzle, i, meta[i].pairs[p], j, meta[j].pairs[q])),
);
if (kept.length === 0) return null;
if (kept.length < live[i].length) {
  live[i] = kept;
  for (const k of meta[i].neighbours) if (k !== j) push(k, i);
}
```

Writing the result back down to cells is the obvious thing: a cell is shaded if
every surviving pair of its region contains it, white if none does.

The binary check is deliberately **sound but not complete** — a cell can touch
three regions and this looks at two — which is exactly why a third rule set
exists.

## It is not a small win

Three rule sets ship, all cross-checked:

**`local`** (`propagateLocalSet`) — count the region, look at the four
neighbours, repeat. The puzzle as a solver that never leaves the cell sees it.
Kept as the falsified rival.

**`pairs`** (`propagatePairSet`) — the same, plus arc consistency on the region
variables, driven to a joint fixpoint.

**`probe`** (`propagateProbe`) — singleton consistency: assume a cell shaded, run
the region rule set, erase it if the board dies, and the other way round.

Measured over unique boards generated with **no** solvability filter, so the last
column is not circular:

| size | local | pairs | probe | regions | mean region size |
|---|---|---|---|---|---|
| 5×5 | **0%** | 55% | 100% | 6.0 | 4.17 |
| 6×6 | **3%** | 53% | 100% | 9.0 | 4.00 |
| 7×7 | **0%** | 33% | 100% | 11.9 | 4.10 |
| 8×8 | **0%** | 62% | 100% | 15.8 | 4.05 |

A 900-position property test says it from the other side:

```
the local rules saw a cell the lifting missed ....   0 / 900   (subsumed)
the lifting saw a cell the local rules missed .... 509 / 900   (57%)
average advantage over all 900 positions ......... +11.4 cells
```

The `0` is not luck: `pairs` runs every rule `local` runs, so the containment is
by construction, and the test pins it.

## Generation is the strange part

With no clues to remove, the only thing a generator can vary is the partition —
and a partition drawn at random is essentially never a puzzle. It is usually not
even solvable:

| size | no shading at all | exactly one | two or more |
|---|---|---|---|
| 5×5 | 62% | **5%** | 33% |
| 6×6 | 77% | **2%** | 22% |
| 7×7 | 93% | **0%** | 7% |

So the generator works backwards. Draw the **shading** first: an *induced*
matching — a set of dominoes no two of which touch — which is already exactly the
shape a legal Norinori shading has to have. Then grow one connected region around
each pair of shaded cells and flood the leftovers into their smallest neighbour.

One number decides whether that produces a puzzle or mush. Every region holds
exactly two shaded cells, so the **mean region size is pinned at
`2 / shaded fraction`**:

| size | plain greedy matching | + remove-one-and-refill | forced mean region size |
|---|---|---|---|
| 6×6 | 37% shaded | 50% shaded | 5.37 → **4.00** |
| 7×7 | 38% shaded | 49% shaded | 5.21 → **4.12** |
| 8×8 | 35% shaded | 48% shaded | 5.66 → **4.21** |
| 10×10 | 36% shaded | 48% shaded | 5.59 → **4.15** |

Greedy matching stalls around 36%, which forces regions of 5.4 cells, domains of
`C(5,2)` and up, and partitions with hundreds of solutions. The refill pass —
drop a random domino, greedily re-add everywhere — reaches 48–50%, the packing
limit for a grid, and the boards tighten by an order of magnitude.

The gap that is left gets closed by **walking counterexamples** rather than by
hill-climbing on the solution count. Hill-climbing barely moves: most edits to a
partition change nothing. Instead, find one rival shading `S'`, pick a cell that
`S'` shades and the intended solution does not, and move that cell into a
neighbouring region. That single move always kills `S'` — its old region is left
holding one shaded cell under `S'` and its new region three — while the intended
solution survives untouched, because the cell that moved is unshaded there and
neither region's shaded count changed.

## A free theorem

Every region holds exactly two shaded cells. Every shaded cell sits in exactly
one domino. So project a solution onto the regions — each domino becomes an edge
between the regions of its two cells, a self-loop when both cells are in the same
region — and **every region has degree exactly 2**.

The projection is a 2-regular multigraph: a disjoint union of cycles covering
every region. `regionCycles` computes that decomposition, and a property test
asserts the degrees on every generated board. Over 919 regions of shipped boards:

```
dominoes ................................. 919
crossing a region border ................. 233  (25%)
cycles of length 1 (a region's own domino)  686  (87%)
cycles of length 2 (two regions swapping)    88  (11%)
cycles of length 3 .......................   15   (2%)
cycles of length 4 .......................    3   (0%)
```

## Both rules are load-bearing

Take the shipped 5×5 boards and switch one rule off in the validator:

```
drop the region counts ... 7358 shadings — the same number on all 40 boards
drop the domino rule ..... median 54000 shadings (worst 77760)
still unique either way ..    0 / 80
```

The first line is the interesting one. With only the domino rule left, the
partition is never read, so the count is a property of the 5×5 *grid* — the
number of induced matchings on it — rather than of the puzzle. With only the
counts left, every region picks its pair independently and the count is the
product of `C(|R|,2)`. Neither rule survives alone.

## Soundness

Nothing here is trusted because it looks right.

- `isValid` shares no code with the propagators: it re-counts every region from
  scratch and re-checks the domino condition cell by cell, with no notion of a
  pair domain anywhere.
- **Two** brute-force counters, deliberately taking different routes —
  `countBrute` walks the cells in row-major order, `countByRegions` walks the
  regions picking one 2-subset each. They disagree only if the cell/region
  translation itself is wrong.
- **Four counters must agree** on solution counts: the two brute forces plus the
  rule sets. A disagreement is how an unsound propagator gets caught.

**124 tests.**

## Play

Click a cell to cycle shaded → white → blank; right-click marks a cell white
directly. *Hint* names the weakest rule that decides the next cell: a region's
count, the domino rule, a region's own pair domain, one arc between two named
regions, the chained fixpoint, or a probe. Regions are tinted by a greedy
4-colouring of the region adjacency graph — with no numbers on the board, the
partition is the only thing to read.

## Run it

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # 124 tests
npm run build

npx vite-node tools/generate.mts 8 probe   # one board + its pair domains
npx vite-node tools/stats.mts              # every number quoted above
```

No runtime dependencies. TypeScript, Vite, Vitest.

## License

MIT — see [LICENSE](LICENSE).

<!-- sen-publish:links -->
## Links

- 🌐 Demo: https://sen.ltd/portfolio/norinori/
- 📝 記事: https://qiita.com/sen-ltd/items/2751d1a73eb3dda0f0ab
- 📝 dev.to: https://dev.to/sendotltd/solving-norinori-the-puzzle-with-nothing-written-on-it-3jl5
<!-- /sen-publish:links -->

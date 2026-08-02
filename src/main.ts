// UI shell for the Norinori engine in ./norinori. The engine is pure; this file
// owns the DOM grid, the region borders and tints, the shade → white → blank
// cycle, live conflict marking, and the Hint button, which names whichever rule
// fired: a region's count, the domino rule, a region's own pair domain, one arc
// between two regions, the chained fixpoint, or a probe.
//
// The board carries no numbers, so the region tints are not decoration — the
// partition is the whole of the puzzle, and it has to be readable at a glance.

import {
  Difficulty,
  Generated,
  Move,
  SHADED,
  State,
  UNKNOWN,
  WHITE,
  conflicts,
  generate,
  hint,
  isSolved,
  makeState,
  regionColours,
  regionStatuses,
  solve,
} from './norinori';

const boardEl = document.getElementById('board') as HTMLDivElement;
const statusEl = document.getElementById('status') as HTMLSpanElement;
const sizeEl = document.getElementById('size') as HTMLSelectElement;
const levelEl = document.getElementById('level') as HTMLSelectElement;
const newBtn = document.getElementById('new') as HTMLButtonElement;
const hintBtn = document.getElementById('hint') as HTMLButtonElement;
const checkBtn = document.getElementById('check') as HTMLButtonElement;
const solveBtn = document.getElementById('solve') as HTMLButtonElement;
const clearBtn = document.getElementById('clear') as HTMLButtonElement;

const START_MSG =
  'Click a cell to cycle shaded → white → blank. Every region holds exactly two shaded cells, and every shaded cell has exactly one shaded neighbour — the shaded cells are dominoes, free to cross a border.';

let game: Generated = generate(Number(sizeEl.value), Math.random, {
  level: levelEl.value as Difficulty,
});
let state: State = [];
let solved = false;
let cellEls: HTMLButtonElement[] = [];

function setStatus(msg: string, tone: '' | 'good' | 'bad' | 'hint' = ''): void {
  statusEl.textContent = msg;
  statusEl.className = tone;
}

function buildBoard(): void {
  const n = game.puzzle.size;
  boardEl.innerHTML = '';
  boardEl.style.gridTemplateColumns = `repeat(${n}, var(--cell))`;
  cellEls = [];

  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = game.difficulty === 'probe' ? 'needs probing' : 'arcs only';
  boardEl.appendChild(badge);

  const colours = regionColours(game.puzzle);

  for (let k = 0; k < n * n; k++) {
    const r = Math.floor(k / n);
    const c = k % n;
    const region = game.puzzle.regionOf[k];
    const btn = document.createElement('button');
    btn.className = `cell tint${colours[region]}`;
    btn.dataset.region = String(region);
    // regions are arbitrary polyominoes, so a wall goes wherever the cell on
    // the other side belongs to a different region
    if (r === 0 || game.puzzle.regionOf[k - n] !== region) btn.classList.add('wall-t');
    if (r === n - 1 || game.puzzle.regionOf[k + n] !== region) btn.classList.add('wall-b');
    if (c === 0 || game.puzzle.regionOf[k - 1] !== region) btn.classList.add('wall-l');
    if (c === n - 1 || game.puzzle.regionOf[k + 1] !== region) btn.classList.add('wall-r');
    btn.setAttribute('aria-label', `row ${r + 1} column ${c + 1}, region ${region + 1}`);
    btn.addEventListener('click', () => onCell(k, false));
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      onCell(k, true);
    });
    boardEl.appendChild(btn);
    cellEls.push(btn);
  }
}

function render(): void {
  const bad = new Set(conflicts(state, game.puzzle));
  const statuses = regionStatuses(state, game.puzzle);
  cellEls.forEach((el, k) => {
    el.classList.toggle('shaded', state[k] === SHADED);
    el.classList.toggle('white', state[k] === WHITE);
    el.classList.toggle('conflict', bad.has(k));
    el.classList.toggle('settled', statuses[game.puzzle.regionOf[k]] === 'done');
  });
  if (!solved && bad.size === 0 && isSolved(state, game.puzzle)) {
    solved = true;
    boardEl.classList.add('won');
    setStatus('Solved! Two per region, and every shaded cell in exactly one domino.', 'good');
  }
}

function clearHintMark(): void {
  cellEls.forEach((el) => el.classList.remove('hinted'));
}

function onCell(k: number, whiteDirect: boolean): void {
  if (solved) return;
  if (whiteDirect) state[k] = state[k] === WHITE ? UNKNOWN : WHITE;
  else state[k] = state[k] === UNKNOWN ? SHADED : state[k] === SHADED ? WHITE : UNKNOWN;
  clearHintMark();
  setStatus('');
  render();
}

function describe(move: Move): string {
  const n = game.puzzle.size;
  const at = `r${Math.floor(move.cell / n) + 1}c${(move.cell % n) + 1}`;
  const size = (i: number): number => game.puzzle.regions[i].cells.length;
  switch (move.rule) {
    case 'count':
      return `That region holds exactly two shaded cells, and counting what is already there settles ${at}.`;
    case 'domino':
      return `The domino rule alone decides ${at}: a shaded cell has exactly one shaded neighbour, no more and no fewer.`;
    case 'unary':
      return `Region ${move.region! + 1} has ${size(move.region!)} cells, so ${
        (size(move.region!) * (size(move.region!) - 1)) / 2
      } possible shaded pairs. Every one of them still standing agrees about ${at}.`;
    case 'ac':
      return `Arc between region ${move.region! + 1} and region ${
        move.other! + 1
      }: every pair region ${move.region! + 1} had left that disagreed about ${at} has no partner left next door, so it is gone — and the survivors agree.`;
    case 'chain':
      return `No single rule decides ${at}, but chaining the region counts, the dominoes and the arcs to a fixpoint does.`;
    default:
      return `Probe ${at}: assume it shaded, propagate, watch the board die — so it is white (or the other way round).`;
  }
}

newBtn.addEventListener('click', newGame);
sizeEl.addEventListener('change', newGame);
levelEl.addEventListener('change', newGame);

hintBtn.addEventListener('click', () => {
  if (solved) return;
  if (conflicts(state, game.puzzle).length > 0) {
    setStatus('Fix the red cells first — a rule fired on a broken board proves nothing.', 'bad');
    return;
  }
  const move = hint(state, game.puzzle);
  if (!move) {
    setStatus(
      'No forced move from here — something already placed must be wrong. Try Check.',
      'hint',
    );
    return;
  }
  state[move.cell] = move.value;
  clearHintMark();
  cellEls[move.cell].classList.add('hinted');
  setStatus(describe(move), 'hint');
  render();
});

checkBtn.addEventListener('click', () => {
  if (solved) return;
  const bad = conflicts(state, game.puzzle);
  if (bad.length > 0) {
    setStatus(
      'The red cells break a rule — a region with the wrong count, three shaded cells in a row, or a shaded cell with nobody left to pair with.',
      'bad',
    );
  } else {
    const wrong = state.some((s, k) => s !== UNKNOWN && s !== game.solution[k]);
    setStatus(
      wrong
        ? 'No rule is broken yet, but something placed does not match the unique solution.'
        : 'Everything placed so far is correct.',
      wrong ? 'bad' : 'good',
    );
  }
});

solveBtn.addEventListener('click', () => {
  if (solved) return;
  const solution = solve(game.puzzle);
  if (!solution) return;
  clearHintMark();
  setStatus('Solver: region counts, dominoes and arc consistency to a fixpoint, probing where they go quiet.');
  // schedule every reveal up front — chained timeouts get throttled when
  // the tab is not in the foreground
  solution.forEach((s, k) => {
    setTimeout(() => {
      state[k] = s;
      render();
    }, k * 8);
  });
});

clearBtn.addEventListener('click', reset);

function newGame(): void {
  setStatus('Generating…');
  // let the status paint before the generator blocks the thread
  setTimeout(() => {
    game = generate(Number(sizeEl.value), Math.random, { level: levelEl.value as Difficulty });
    reset();
  }, 20);
}

function reset(): void {
  state = makeState(game.puzzle);
  solved = false;
  boardEl.classList.remove('won');
  buildBoard();
  setStatus(START_MSG);
  render();
}

reset();

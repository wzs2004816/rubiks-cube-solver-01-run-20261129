// Rubik's Cube solver — Kociemba two-phase, written from scratch in this session.
// Node 22+, standard library only. Deterministic: all work is budgeted by
// counted search expansions (never by the clock), no randomness, no I/O
// outside /input, /output and /bot. One run answers all 10 instances.
//
// Method: the cube is held in cubie form (corner/edge permutation and
// orientation). Phase 1 drives the cube into the subgroup G1 (all edges and
// corners oriented, the four E-slice edges in the slice) with an IDA* search
// guided by two pruning tables (twist x slice, flip x slice) built at
// runtime by breadth-first search. Phase 2 solves inside G1 with an IDA*
// search over the ten G1 moves, guided by two pruning tables (corner
// permutation x E-slice, UD-edge permutation x E-slice), also built at
// runtime. G1 states are enumerated by increasing phase-1 depth (shallow
// first): a shallow G1 state leaves the most room for phase 2, so the
// shortest totals surface in the early, cheap levels, and the best solution
// found so far only improves while the expansion budget lasts.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const AXIS = [0, 1, 2, 0, 1, 2]; // U/D -> 0, R/L -> 1, F/B -> 2
const MOVE_NAME_SUFFIX = ['', '2', "'"];

// ---------------------------------------------------------------------------
// The six face turns, as cubie permutations and orientation changes.
// (The task's own subject definition: facelet order U,R,F,D,L,B; a move is a
// face letter for a clockwise quarter turn seen looking at that face.)
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB
// FR FL BL BR. cp[to]/ep[to] is the cubie that moves into position `to`.
const CP0 = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CO0 = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP0 = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EO0 = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose two moves: the result of applying A, then B, to a cube state.
function composeMove(A, B) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const f = B.cp[to];
    cp[to] = A.cp[f];
    co[to] = (A.co[f] + B.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const f = B.ep[to];
    ep[to] = A.ep[f];
    eo[to] = (A.eo[f] + B.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power (0 quarter, 1 half, 2 counter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const base = { cp: CP0[f], co: CO0[f], ep: EP0[f], eo: EO0[f] };
  MOVES[f * 3] = base;
  MOVES[f * 3 + 1] = composeMove(base, base);
  MOVES[f * 3 + 2] = composeMove(MOVES[f * 3 + 1], base);
}
const INV = [];
for (let m = 0; m < 18; m++) {
  const f = (m / 3) | 0;
  const p = m % 3;
  INV[m] = f * 3 + (p === 0 ? 2 : p === 1 ? 1 : 0);
}
export const moveName = (m) => FACES[(m / 3) | 0] + MOVE_NAME_SUFFIX[m % 3];
// The ten moves that stay inside G1: U U2 U' D D2 D' R2 L2 F2 B2.
const P2M = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Facelet <-> cubie conversion (Kociemba facelet order, faces U,R,F,D,L,B).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function parseFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[fl[ori]];
    const c1 = s[fl[(ori + 1) % 3]];
    const c2 = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) { j = k; o = 0; break; }
      if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

export function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinate encodings.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 12; k++) {
    BINOM[n][k] = k < 0 || k > n ? 0 : k === 0 || k === n ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
const binom = (n, k) => (k < 0 || k > n || n < 0 ? 0 : BINOM[n][k]);

const _used = new Uint8Array(12);
function encodePerm(p, n) {
  let r = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function decodePerm(r, n, out) {
  _used.fill(0, 0, n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let d = (r / f) | 0;
    r -= d * f;
    let v = -1;
    for (let k = 0; k < n; k++) {
      if (!_used[k]) {
        if (d === 0) { v = k; break; }
        d--;
      }
    }
    _used[v] = 1;
    out[i] = v;
  }
  return out;
}

function encodeTwist(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function decodeTwist(t, out) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    out[i] = t % 3;
    sum += out[i];
    t = (t / 3) | 0;
  }
  out[7] = (3 - (sum % 3)) % 3;
  return out;
}
function encodeFlip(eo) {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}
function decodeFlip(t, out) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    out[i] = t % 2;
    sum += out[i];
    t = (t / 2) | 0;
  }
  out[11] = (2 - (sum % 2)) % 2;
  return out;
}
// Slice coordinate: which 4 of the 12 edge positions hold an E-slice edge
// (edges FR FL BL BR, ids 8..11). Ranked by combinations, 0..494, with the
// solved cube (slice edges in their own positions) at 0.
function encodeSlice(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4));
}
function decodeSlice(r, out) {
  out.fill(false);
  let rem = 494 - r;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (binom(n + 1, k) <= rem) n++;
    out[n] = true;
    rem -= binom(n, k);
  }
  return out;
}
function encodeSliceBool(b) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (b[i]) pos.push(i);
  return 494 - (binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4));
}

// ---------------------------------------------------------------------------
// Move tables and pruning tables (built once at startup).
let TWIST_MOVE;
let FLIP_MOVE;
let SLICE_MOVE;
let CP_MOVE;
let EP_MOVE;
let E_MOVE;
let P1A; // twist x slice -> phase-1 distance
let P1B; // flip x slice -> phase-1 distance
let P1C; // twist x flip -> phase-1 distance
let P2A; // corner perm x E-slice perm -> phase-2 distance
let P2B; // UD-edge perm x E-slice perm -> phase-2 distance

function buildMoveTables() {
  TWIST_MOVE = new Int16Array(2187 * 18);
  const co = new Array(8);
  const nco = new Array(8);
  for (let t = 0; t < 2187; t++) {
    decodeTwist(t, co);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let i = 0; i < 8; i++) nco[i] = (co[M.cp[i]] + M.co[i]) % 3;
      TWIST_MOVE[t * 18 + m] = encodeTwist(nco);
    }
  }
  FLIP_MOVE = new Int16Array(2048 * 18);
  const eo = new Array(12);
  const neo = new Array(12);
  for (let t = 0; t < 2048; t++) {
    decodeFlip(t, eo);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let i = 0; i < 12; i++) neo[i] = (eo[M.ep[i]] + M.eo[i]) % 2;
      FLIP_MOVE[t * 18 + m] = encodeFlip(neo);
    }
  }
  SLICE_MOVE = new Int16Array(495 * 18);
  const sl = new Array(12);
  const nsl = new Array(12);
  for (let s = 0; s < 495; s++) {
    decodeSlice(s, sl);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      for (let i = 0; i < 12; i++) nsl[i] = sl[M.ep[i]];
      SLICE_MOVE[s * 18 + m] = encodeSliceBool(nsl);
    }
  }
  CP_MOVE = new Int32Array(40320 * 10);
  EP_MOVE = new Int32Array(40320 * 10);
  E_MOVE = new Int16Array(24 * 10);
  const cp = new Array(8);
  const ncp = new Array(8);
  const ep = new Array(8);
  const nep = new Array(8);
  for (let c = 0; c < 40320; c++) {
    decodePerm(c, 8, cp);
    decodePerm(c, 8, ep);
    for (let i = 0; i < 10; i++) {
      const M = MOVES[P2M[i]];
      for (let j = 0; j < 8; j++) {
        ncp[j] = cp[M.cp[j]];
        nep[j] = ep[M.ep[j]];
      }
      CP_MOVE[c * 10 + i] = encodePerm(ncp, 8);
      EP_MOVE[c * 10 + i] = encodePerm(nep, 8);
    }
  }
  const e = new Array(4);
  const ne = new Array(4);
  for (let c = 0; c < 24; c++) {
    decodePerm(c, 4, e);
    for (let i = 0; i < 10; i++) {
      const M = MOVES[P2M[i]];
      for (let j = 0; j < 4; j++) ne[j] = e[M.ep[j + 8] - 8];
      E_MOVE[c * 10 + i] = encodePerm(ne, 4);
    }
  }
}

// Breadth-first distances over a pair of coordinates. state = a * nB + b.
function buildPrune(size, nB, moveA, moveB, nMoves) {
  const tab = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  tab[0] = 0;
  q[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = tab[s];
    const a = (s / nB) | 0;
    const b = s % nB;
    const ab = a * nMoves;
    const bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[ab + m] * nB + moveB[bb + m];
      if (tab[ns] < 0) {
        tab[ns] = d + 1;
        q[tail++] = ns;
      }
    }
  }
  return tab;
}

export function buildTables() {
  buildMoveTables();
  P1A = buildPrune(2187 * 495, 495, TWIST_MOVE, SLICE_MOVE, 18);
  P1B = buildPrune(2048 * 495, 495, FLIP_MOVE, SLICE_MOVE, 18);
  P1C = buildPrune(2187 * 2048, 2048, TWIST_MOVE, FLIP_MOVE, 18);
  P2A = buildPrune(40320 * 24, 24, CP_MOVE, E_MOVE, 10);
  P2B = buildPrune(40320 * 24, 24, EP_MOVE, E_MOVE, 10);
}

// ---------------------------------------------------------------------------
// Search state (phase 1 walks the cubie; phase 2 walks coordinates only).
const cub = { cp: [], co: [], ep: [], eo: [] };
let tw = 0;
let fl = 0;
let sl = 0;
const _scp = new Array(8);
const _sco = new Array(8);
const _sep = new Array(12);
const _seo = new Array(12);

function applyMove(m) {
  const M = MOVES[m];
  for (let i = 0; i < 8; i++) { _scp[i] = cub.cp[i]; _sco[i] = cub.co[i]; }
  for (let i = 0; i < 12; i++) { _sep[i] = cub.ep[i]; _seo[i] = cub.eo[i]; }
  for (let i = 0; i < 8; i++) {
    cub.cp[i] = _scp[M.cp[i]];
    cub.co[i] = (_sco[M.cp[i]] + M.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    cub.ep[i] = _sep[M.ep[i]];
    cub.eo[i] = (_seo[M.ep[i]] + M.eo[i]) % 2;
  }
  tw = TWIST_MOVE[tw * 18 + m];
  fl = FLIP_MOVE[fl * 18 + m];
  sl = SLICE_MOVE[sl * 18 + m];
}

function isSolvedCubie() {
  for (let i = 0; i < 8; i++) if (cub.cp[i] !== i || cub.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cub.ep[i] !== i || cub.eo[i] !== 0) return false;
  return true;
}

// Budgets are counted in node expansions, never in seconds.
let expansions = 0;
let attemptBudget = 0;
let aborted = false;
let path1 = [];
const _e4 = new Array(4);

// Debug counters (dev only; harmless in the entry).
export const dbg = { p1: 0, p2: 0, g1: 0, p2calls: 0, p2fail: 0 };
export function getTables() {
  return { TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, E_MOVE, P1A, P1B, P1C, P2A, P2B, MOVES, INV };
}
export function getCoords() { return { tw, fl, sl }; }
export function getCubie() { return { cp: cub.cp.slice(), co: cub.co.slice(), ep: cub.ep.slice(), eo: cub.eo.slice() }; }
export { encodeTwist, encodeFlip, encodeSlice, encodePerm, decodeTwist, decodeFlip, decodeSlice, decodePerm, applyMove };

function search2(cp, ep, e, depth, limit, lastFace, lastOpp, path2) {
  dbg.p2++;
  if (cp === 0 && ep === 0 && e === 0) return true;
  const h = P2A[cp * 24 + e] > P2B[ep * 24 + e] ? P2A[cp * 24 + e] : P2B[ep * 24 + e];
  if (depth + h > limit) return false;
  if (depth >= limit) return false;
  for (let i = 0; i < 10; i++) {
    const m = P2M[i];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && AXIS[face] === AXIS[lastFace] && lastOpp) continue;
    if (++expansions > attemptBudget) { aborted = true; return false; }
    path2.push(m);
    const newOpp = lastFace >= 0 && AXIS[face] === AXIS[lastFace];
    if (search2(CP_MOVE[cp * 10 + i], EP_MOVE[ep * 10 + i], E_MOVE[e * 10 + i],
      depth + 1, limit, face, newOpp, path2)) return true;
    path2.pop();
    if (aborted) return false;
  }
  return false;
}

// Shortest phase-2 completion for a G1 state, up to lim2 moves: iterate the
// limit upward from the heuristic lower bound, so the first solution found
// is the shortest one for this state (a "first found" search would return
// a longer completion and waste the state).
function search2best(cp, ep, e, lim2, path2) {
  const h0a = P2A[cp * 24 + e];
  const h0b = P2B[ep * 24 + e];
  const h0 = h0a > h0b ? h0a : h0b;
  for (let lim = h0; lim <= lim2; lim++) {
    path2.length = 0;
    if (search2(cp, ep, e, 0, lim, -1, false, path2)) return true;
    if (aborted) return false;
  }
  return false;
}

let bestLen = 23;
let bestSolution = null;

// Phase 1: depth-first enumeration of G1 states up to depth d1max, pruned by
// the phase-1 heuristic (depth + h1 <= d1max). At every G1 state, phase 2
// runs with whatever limit would beat the best total found so far, so the
// search keeps improving the answer while the expansion budget lasts. A
// phase-1 path is never extended past a G1 state: the first time a path
// enters G1 is its phase-1/phase-2 split.
function search1(depth, d1max, lastFace, lastOpp) {
  dbg.p1++;
  if (tw === 0 && fl === 0 && sl === 0) {
    dbg.g1++;
    const cp = encodePerm(cub.cp, 8);
    const ep = encodePerm(cub.ep, 8);
    for (let j = 0; j < 4; j++) _e4[j] = cub.ep[j + 8] - 8;
    const e = encodePerm(_e4, 4);
    const lim2 = bestLen - 1 - depth;
    if (lim2 >= 0) {
      const path2 = [];
      dbg.p2calls++;
      if (search2best(cp, ep, e, lim2, path2)) {
        bestSolution = path1.concat(path2);
        bestLen = bestSolution.length;
      } else {
        dbg.p2fail++;
      }
    }
    return;
  }
  const h1a = P1A[tw * 495 + sl];
  const h1b = P1B[fl * 495 + sl];
  const h1c = P1C[tw * 2048 + fl];
  const h = h1a > h1b ? (h1a > h1c ? h1a : h1c) : (h1b > h1c ? h1b : h1c);
  if (depth + h > d1max) return;
  if (depth >= d1max) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && AXIS[face] === AXIS[lastFace] && lastOpp) continue;
    if (++expansions > attemptBudget) { aborted = true; return; }
    applyMove(m);
    path1.push(m);
    const newOpp = lastFace >= 0 && AXIS[face] === AXIS[lastFace];
    search1(depth + 1, d1max, face, newOpp);
    path1.pop();
    applyMove(INV[m]);
    if (aborted) return;
  }
}

export function resetBest() { bestLen = 23; bestSolution = null; }

// One enumeration pass at phase-1 depth cap d1max. The best solution found
// so far (bestLen/bestSolution) is shared across passes and only improves:
// phase 2 runs with whatever limit would beat it. Returns the best solution
// found so far (or null). The caller sets bestLen/bestSolution before the
// first pass.
export function attempt(d1max, budget) {
  attemptBudget = budget;
  expansions = 0;
  aborted = false;
  path1 = [];
  search1(0, d1max, -1, false);
  return bestSolution;
}

// Whole-run expansion budget, shared across the ten cubes; a cube takes
// what is left divided by the cubes still to come, and unused budget rolls
// forward. Calibrated so a full run stays well inside the 60 s wall.
const GLOBAL_BUDGET = 45000000;
let globalRemaining = GLOBAL_BUDGET;
let cubesLeft = 10;

export function setCube(facelets) {
  const c = parseFacelets(facelets);
  if (!c) return false;
  cub.cp = c.cp.slice();
  cub.co = c.co.slice();
  cub.ep = c.ep.slice();
  cub.eo = c.eo.slice();
  tw = encodeTwist(c.co);
  fl = encodeFlip(c.eo);
  sl = encodeSlice(c.ep);
  return true;
}

export function solveCube(facelets) {
  if (!setCube(facelets)) return [];
  if (isSolvedCubie()) {
    cubesLeft--;
    return [];
  }
  let budget = Math.max(1000, Math.floor(globalRemaining / cubesLeft));
  let spent = 0;
  const runPass = (d1max, b) => {
    if (b <= 0) return null;
    const s = attempt(d1max, b);
    spent += expansions;
    return s;
  };
  // Enumerate G1 states by increasing phase-1 depth: shallow G1 states
  // leave the most room for phase 2, so the shortest totals surface in the
  // early (cheap) levels. The best solution is shared across levels and
  // only improves. Stop early once the answer is excellent (<= 16 moves),
  // leaving budget for the remaining cubes.
  bestLen = 23;
  bestSolution = null;
  const hRoot = Math.max(P1A[tw * 495 + sl], P1B[fl * 495 + sl], P1C[tw * 2048 + fl]);
  let best = null;
  for (let d1max = Math.max(9, hRoot); d1max <= 12; d1max++) {
    const b = budget - spent;
    if (b <= 0) break;
    best = runPass(d1max, b);
    if (best && best.length <= 16) break;
  }
  // Emergency net if no level found anything: deeper phase-1 caps.
  if (!best) best = runPass(13, globalRemaining - spent);
  if (!best) best = runPass(14, globalRemaining - spent);
  globalRemaining -= spent;
  cubesLeft--;
  return best || [];
}

export function resetDbg() { dbg.p1 = 0; dbg.p2 = 0; dbg.g1 = 0; dbg.p2calls = 0; dbg.p2fail = 0; }
export function getExpansions() { return expansions; }
export function getStats() {
  return { globalRemaining, cubesLeft };
}

// ---------------------------------------------------------------------------
function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  cubesLeft = ids.length;
  for (const id of ids) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const sol = solveCube(facelets);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), sol.length ? sol.map(moveName).join(' ') + '\n' : '\n');
  }
}

const isMain = process.argv[1] && process.argv[1].endsWith('main.ts');
if (isMain) main();

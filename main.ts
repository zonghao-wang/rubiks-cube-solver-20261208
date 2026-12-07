// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
//
// Reads every instance under the input dir (i001, i002, ...), each holding a
// cube.txt with the 54-letter facelet string of a scrambled 3x3x3 cube
// (Kociemba's order: faces U, R, F, D, L, B), and writes a solution.txt per
// instance: a space-separated move string in the half-turn metric that solves
// the cube, as short as the search can make it.
//
// Method: Kociemba's two-phase algorithm with tables generated at run time
// (coordinate move tables for twist / flip / slice / corner permutation /
// phase-2 edge permutation, plus BFS pruning tables over coordinate pairs).
// The search enumerates phase-1 sequences by increasing depth and completes
// each with an IDA* phase-2 search under a shrinking total-length bound,
// then repeats the whole search on the inverse cube and keeps the better
// result; leftover budget goes into further improvement rounds.
//
// Determinism: the program never reads the clock or any randomness. Every
// search budget is counted in expanded nodes, so two executions on the same
// set write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB are 0..7;
// edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR are 0..11.
// A move number is face * 3 + power, faces in the order U, R, F, D, L, B and
// power 0, 1, 2 for a clockwise quarter turn, a half turn, a counter-clockwise
// quarter turn. A cube is four arrays: cp, co (corners), ep, eo (edges).
// Composition follows the spec's multiply: applying move b to state a gives
// cp'[i] = a.cp[b.cp[i]], co'[i] = (a.co[b.cp[i]] + b.co[i]) mod 3, and the
// same pattern for edges. The face tables below are the quarter turns in
// that convention.
// ---------------------------------------------------------------------------

const FACE_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const FACE_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const FACE_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const FACE_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Full transform of each of the 18 moves, built by composing the face turn.
const MOV_CP: number[][] = [];
const MOV_CO: number[][] = [];
const MOV_EP: number[][] = [];
const MOV_EO: number[][] = [];
for (let face = 0; face < 6; face++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let power = 0; power < 3; power++) {
    const ncp = new Array<number>(8);
    const nco = new Array<number>(8);
    const nep = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let i = 0; i < 8; i++) {
      ncp[i] = cp[FACE_CP[face][i]];
      nco[i] = (co[FACE_CP[face][i]] + FACE_CO[face][i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      nep[i] = ep[FACE_EP[face][i]];
      neo[i] = (eo[FACE_EP[face][i]] + FACE_EO[face][i]) % 2;
    }
    cp = ncp; co = nco; ep = nep; eo = neo;
    MOV_CP.push(cp); MOV_CO.push(co); MOV_EP.push(ep); MOV_EO.push(eo);
  }
}
// Inverse move of m (same face, opposite power).
const INV_MOVE: number[] = [];
for (let m = 0; m < 18; m++) INV_MOVE.push(((m / 3) | 0) * 3 + [2, 1, 0][m % 3]);

interface CubeState {
  cp: number[]; co: number[]; ep: number[]; eo: number[];
}

function solvedCube(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function applyMove(c: CubeState, m: number): void {
  const mcp = MOV_CP[m], mco = MOV_CO[m], mep = MOV_EP[m], meo = MOV_EO[m];
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Array<number>(8), nco = new Array<number>(8);
  const nep = new Array<number>(12), neo = new Array<number>(12);
  for (let i = 0; i < 8; i++) { const f = mcp[i]; ncp[i] = cp[f]; nco[i] = (co[f] + mco[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = mep[i]; nep[i] = ep[f]; neo[i] = (eo[f] + meo[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// Allocation-free variant used on the search hot path: writes the result
// into `spare`'s arrays, then swaps array references between the two states
// (the caller must treat `spare` as scratch whose contents are stale).
function applyMovePooled(c: CubeState, m: number, spare: CubeState): void {
  const mcp = MOV_CP[m], mco = MOV_CO[m], mep = MOV_EP[m], meo = MOV_EO[m];
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = spare.cp, nco = spare.co, nep = spare.ep, neo = spare.eo;
  for (let i = 0; i < 8; i++) { const f = mcp[i]; ncp[i] = cp[f]; nco[i] = (co[f] + mco[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = mep[i]; nep[i] = ep[f]; neo[i] = (eo[f] + meo[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  spare.cp = cp; spare.co = co; spare.ep = ep; spare.eo = eo;
}

function isSolved(c: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function inverseCube(c: CubeState): CubeState {
  const out = solvedCube();
  for (let i = 0; i < 8; i++) {
    out.cp[c.cp[i]] = i;
    out.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[c.ep[i]] = i;
    out.eo[c.ep[i]] = c.eo[i];
  }
  return out;
}

// Facelet string (54 letters, faces U, R, F, D, L, B) to a cubie cube.
// Corner i's facelets (position indices in the string), edge i's likewise.
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): CubeState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const c = solvedCube();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const want0 = s[CORNER_FACELET[i][ori]];
    const want1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const want2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === want0 && CORNER_COLOR[k][1] === want1 && CORNER_COLOR[k][2] === want2) { j = k; break; }
    }
    if (j < 0) return null;
    c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; break; }
      o = 1;
    }
    if (j < 0) return null;
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. twist: corner orientation (3^7 = 2187). flip: edge orientation
// (2^11 = 2048). slice: which 4 of the 12 edge positions hold the slice edges
// FR, FL, BL, BR (C(12,4) = 495; the solved cube's value is 494).
// cornerPerm: permutation of the 8 corners (8! = 40320). edgePerm: permutation
// of the 8 UD edges in positions 0..7 (8!, phase 2 only). slicePerm:
// permutation of the 4 slice edges inside positions 8..11 (4! = 24).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// Binomial coefficients by Pascal's rule (C(12,4) is the largest needed).
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n].push(k === 0 || k === n ? 1 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}

function getTwist(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function setTwist(c: CubeState, idx: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = idx % 3; sum += c.co[i]; idx = (idx / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function getFlip(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function setFlip(c: CubeState, idx: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = idx & 1; sum += c.eo[i]; idx >>= 1; }
  c.eo[11] = sum & 1;
}
function getSlice(ep: number[]): number {
  let a = 0, x = 0;
  for (let j = 0; j < 12; j++) {
    if (ep[j] >= 8) { a += BINOM[j][x + 1]; x++; }
  }
  return a;
}
function setSlice(c: CubeState, idx: number): void {
  // Choose the 4 positions (combinadic), put slice edges 8..11 there in order.
  const pos: number[] = [];
  let rest = idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= rest) p++;
    pos.push(p);
    rest -= BINOM[p][k];
  }
  pos.reverse();
  let s = 8, n = 0;
  for (let j = 0; j < 12; j++) {
    if (pos.includes(j)) c.ep[j] = s++;
    else c.ep[j] = n++;
  }
}
function permIndex(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++;
    idx += cnt * FACT[n - 1 - i];
  }
  return idx;
}
function setPerm(p: number[], n: number, idx: number, offset: number): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(offset + i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (idx / f) | 0;
    idx -= k * f;
    p[i] = avail[k];
    avail.splice(k, 1);
  }
}
const getCornerPerm = (cp: number[]): number => permIndex(cp, 8);
function getEdgePerm(ep: number[]): number {
  return permIndex(ep.slice(0, 8), 8);
}
function getSlicePerm(ep: number[]): number {
  return permIndex(ep.slice(8, 12).map((v) => v - 8), 4);
}

// ---------------------------------------------------------------------------
// Move tables per coordinate and BFS pruning tables, all generated at run
// time from representative cubes. Generation is deterministic; it takes a
// fixed amount of time per run (well under a second).
// ---------------------------------------------------------------------------

function buildMoveTable(size: number, setCoord: (c: CubeState, idx: number) => void, getCoord: (c: CubeState) => number, moves: number[]): Uint16Array {
  const table = new Uint16Array(size * 18);
  const rep = solvedCube();
  for (let idx = 0; idx < size; idx++) {
    setCoord(rep, idx);
    for (const m of moves) {
      const c2: CubeState = { cp: rep.cp.slice(), co: rep.co.slice(), ep: rep.ep.slice(), eo: rep.eo.slice() };
      applyMove(c2, m);
      table[idx * 18 + m] = getCoord(c2);
    }
  }
  return table;
}

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase-2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

let twistMove: Uint16Array, flipMove: Uint16Array, sliceMove: Uint16Array;
let cpMove: Uint16Array, epMove: Uint16Array, spMove: Uint16Array;
let pruneTS: Uint8Array, pruneFS: Uint8Array, pruneCpSp: Uint8Array, pruneEpSp: Uint8Array;

function bfsPrune(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array, moves: number[], startA: number, startB: number): Uint8Array {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = startA * sizeB + startB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = dist[cur] + 1;
    for (const m of moves) {
      const nxt = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (dist[nxt] === 255) {
        dist[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

function initTables(): void {
  twistMove = buildMoveTable(2187, (c, i) => { c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; setTwist(c, i); }, (c) => getTwist(c.co), ALL_MOVES);
  flipMove = buildMoveTable(2048, (c, i) => { c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; setFlip(c, i); }, (c) => getFlip(c.eo), ALL_MOVES);
  sliceMove = buildMoveTable(495, (c, i) => { c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; setSlice(c, i); }, (c) => getSlice(c.ep), ALL_MOVES);
  cpMove = buildMoveTable(40320, (c, i) => { setPerm(c.cp, 8, i, 0); c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }, (c) => getCornerPerm(c.cp), ALL_MOVES);
  epMove = buildMoveTable(40320, (c, i) => { const p = new Array<number>(8); setPerm(p, 8, i, 0); c.ep = [...p, 8, 9, 10, 11]; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }, (c) => getEdgePerm(c.ep), PHASE2_MOVES);
  spMove = buildMoveTable(24, (c, i) => { const p = new Array<number>(4); setPerm(p, 4, i, 8); c.ep = [0, 1, 2, 3, 4, 5, 6, 7, ...p]; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }, (c) => getSlicePerm(c.ep), PHASE2_MOVES);

  pruneTS = bfsPrune(2187, 495, twistMove, sliceMove, ALL_MOVES, 0, 494);
  pruneFS = bfsPrune(2048, 495, flipMove, sliceMove, ALL_MOVES, 0, 494);
  pruneCpSp = bfsPrune(40320, 24, cpMove, spMove, PHASE2_MOVES, 0, 0);
  pruneEpSp = bfsPrune(40320, 24, epMove, spMove, PHASE2_MOVES, 0, 0);
}

// ---------------------------------------------------------------------------
// Search. A shared node budget keeps every run deterministic: searches stop
// when the counter runs out, never when a clock says so.
// ---------------------------------------------------------------------------

class Budget {
  left: number;
  constructor(n: number) { this.left = n; }
  take(): boolean { return --this.left >= 0; }
}

// Merge adjacent moves of one face (summing quarter turns); drop full turns.
function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0, q = (m % 3) + 1;
    if (out.length > 0 && ((out[out.length - 1] / 3) | 0) === face) {
      const prev = out.pop() as number;
      const sum = ((prev % 3) + 1 + q) % 4;
      if (sum !== 0) out.push(face * 3 + (sum - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

// Phase-2 IDA*: coordinates of a cube already inside the subgroup. Finds a
// shortest completion of length at most maxLen, or null. The attempt runs
// on its own sub-budget (a slice of the caller's budget): the pruning bound
// can badly underestimate some states, and capping each attempt keeps one
// unlucky phase-1 prefix from eating the whole set's budget. Nodes spent
// are charged back to the caller's budget, so accounting stays exact and
// deterministic.
function phase2Solve(cp: number, ep: number, sp: number, maxLen: number, budget: Budget, sliceCap: number): number[] | null {
  const slice = new Budget(Math.min(sliceCap, Math.max(budget.left, 0)));
  const path: number[] = [];
  function dfs(cp: number, ep: number, sp: number, depth: number, bound: number, lastFace: number): number[] | null {
    if (!slice.take()) return null;
    if (cp === 0 && ep === 0 && sp === 0) return path.slice();
    const h = Math.max(pruneCpSp[cp * 24 + sp], pruneEpSp[ep * 24 + sp]);
    if (depth + h > bound) return null;
    for (const m of PHASE2_MOVES) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      // Opposite faces commute: keep them in one fixed order.
      if (lastFace >= 0 && face === (lastFace + 3) % 6 && face < lastFace) continue;
      path.push(m);
      const r = dfs(cpMove[cp * 18 + m], epMove[ep * 18 + m], spMove[sp * 18 + m], depth + 1, bound, face);
      if (r !== null) return r;
      path.pop();
      if (slice.left < 0) return null;
    }
    return null;
  }
  const h0 = Math.max(pruneCpSp[cp * 24 + sp], pruneEpSp[ep * 24 + sp]);
  let out: number[] | null = null;
  for (let bound = h0; bound <= maxLen; bound++) {
    out = dfs(cp, ep, sp, 0, bound, -1);
    if (out !== null || slice.left < 0) break;
  }
  budget.left -= Math.min(sliceCap, Math.max(budget.left, 0)) - Math.max(slice.left, 0);
  return out;
}

// Two-phase search on one cube. Phase 1 is enumerated by increasing depth;
// every phase-1 prefix that lands in the subgroup is completed by phase 2
// under the incumbent's length minus one, so later completions can only
// improve the total. Improvement rounds keep enumerating while the budget
// lasts. Returns the best solution found (null only if the budget dies
// before the first solution).
function twoPhase(cube: CubeState, budget: Budget): number[] | null {
  const twist0 = getTwist(cube.co), flip0 = getFlip(cube.eo), slice0 = getSlice(cube.ep);
  let best: number[] | null = null;

  // The cubie state along the current phase-1 path, mutated in place.
  const work: CubeState = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  const spare: CubeState = solvedCube();
  const path: number[] = [];
  // During the first-solution pass the enumeration stops at the first
  // completed solution; improvement rounds enumerate exhaustively.
  let firstOnly = true;

  function tryComplete(): void {
    const cp = getCornerPerm(work.cp), ep = getEdgePerm(work.ep), sp = getSlicePerm(work.ep);
    const lb2 = Math.max(pruneCpSp[cp * 24 + sp], pruneEpSp[ep * 24 + sp]);
    const cap = best === null ? 24 - path.length : best.length - 1 - path.length;
    if (cap < lb2) return;
    const sol2 = phase2Solve(cp, ep, sp, Math.min(cap, 24), budget, best === null ? 80_000 : 40_000);
    if (sol2 !== null) {
      const cand = simplify([...path, ...sol2]);
      if (best === null || cand.length < best.length) best = cand;
    }
  }

  function dfs1(twist: number, flip: number, slice: number, depth: number, bound: number, lastFace: number): void {
    if (budget.left < 0) return;
    if (firstOnly && best !== null) return;
    if (twist === 0 && flip === 0 && slice === 494) {
      tryComplete();
      return;
    }
    if (depth === bound) return;
    const h = Math.max(pruneTS[twist * 495 + slice], pruneFS[flip * 495 + slice]);
    if (depth + h > bound) return;
    for (let m = 0; m < 18; m++) {
      if (!budget.take()) return;
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      // Opposite faces commute: keep them in one fixed order (a face may
      // not directly follow its opposite if it is the lower-indexed one).
      if (lastFace >= 0 && face === (lastFace + 3) % 6 && face < lastFace) continue;
      path.push(m);
      applyMovePooled(work, m, spare);
      dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth + 1, bound, face);
      applyMovePooled(work, INV_MOVE[m], spare);
      path.pop();
      if (firstOnly && best !== null) return;
    }
  }

  const h0 = Math.max(pruneTS[twist0 * 495 + slice0], pruneFS[flip0 * 495 + slice0]);
  for (let bound = h0; bound <= 13; bound++) {
    dfs1(twist0, flip0, slice0, 0, bound, -1);
    if (best !== null) break;
    if (budget.left < 0) return best;
  }
  if (best === null) return null;
  firstOnly = false;
  // Improvement rounds: re-enumerate phase-1 prefixes by increasing depth
  // while the budget lasts; each round must strictly improve to continue.
  let round = 0;
  while (budget.left > 0 && round < 8) {
    round++;
    const target = (best as number[]).length - 1;
    const maxD1 = Math.min(13, target);
    const before = (best as number[]).length;
    for (let d1 = h0; d1 <= maxD1; d1++) {
      dfs1(twist0, flip0, slice0, 0, d1, -1);
      if (budget.left < 0) break;
    }
    if ((best as number[]).length >= before) break;
  }
  return best;
}

function invertSequence(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(INV_MOVE[moves[i]]);
  return out;
}

// Solve one cube: two-phase on the cube and on its inverse, sharing one node
// budget; the better of the two wins. Unused budget returns to the caller
// through the same Budget object.
function solveCube(cube: CubeState, budget: Budget): number[] {
  if (isSolved(cube)) return [];
  let best = twoPhase(cube, budget);
  if (best === null) {
    // Defensive fallback (not expected for a valid cube): a fresh two-phase
    // pass on an emergency budget so the instance is still answered.
    best = twoPhase(cube, new Budget(10_000_000));
  }
  if (best === null) return [];
  // Inverse cube: a solution of the inverse, inverted, solves this cube.
  if (budget.left > 0) {
    const invSol = twoPhase(inverseCube(cube), budget);
    if (invSol !== null) {
      const cand = simplify(invertSequence(invSol));
      if (cand.length < best.length) best = cand;
    }
  }
  return best;
}

const MOVE_NAME = (m: number): string => 'URFDLB'[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Entry point. Per-cube node budget: a fixed base plus whatever earlier
// cubes did not use, so the whole set stays inside one deterministic total.
// ---------------------------------------------------------------------------

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const PER_CUBE_BUDGET = 2_000_000;

initTables();
const ids = readdirSync(INPUT_DIR).sort();
let carry = 0;
for (const id of ids) {
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  let solution: number[] = [];
  if (cube !== null) {
    const budget = new Budget(PER_CUBE_BUDGET + carry);
    solution = solveCube(cube, budget);
    carry = Math.max(0, budget.left);
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), solution.map(MOVE_NAME).join(' ') + '\n');
}

/**
 * QR code encoder — byte mode, ECC level M, versions 1..10.
 * Written from the ISO/IEC 18004 spec so the suite keeps its zero-dependency
 * rule; the output is a boolean matrix that the invoice printout renders as SVG.
 */

/** RS blocks for ECC M: [ecCodewordsPerBlock, blocks1, dataPerBlock1, blocks2, dataPerBlock2] */
const BLOCKS_M: Record<number, [number, number, number, number, number]> = {
  1: [10, 1, 16, 0, 0],
  2: [16, 1, 28, 0, 0],
  3: [26, 1, 44, 0, 0],
  4: [18, 2, 32, 0, 0],
  5: [24, 2, 43, 0, 0],
  6: [16, 4, 27, 0, 0],
  7: [18, 4, 31, 0, 0],
  8: [22, 2, 38, 2, 39],
  9: [22, 3, 36, 2, 37],
  10: [26, 4, 43, 1, 44],
};

const ALIGN: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

function gfMul(a: number, b: number): number {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    const hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1d;
    b >>= 1;
  }
  return p;
}

function rsGenerator(degree: number): number[] {
  let poly = [1];
  let alpha = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], alpha);
    }
    poly = next;
    alpha = gfMul(alpha, 2);
  }
  return poly;
}

function rsEncode(data: number[], ecLen: number): number[] {
  const gen = rsGenerator(ecLen);
  const res = new Array(ecLen).fill(0);
  for (const b of data) {
    const factor = b ^ res[0];
    res.shift();
    res.push(0);
    for (let i = 0; i < ecLen; i++) res[i] ^= gfMul(gen[i + 1], factor);
  }
  return res;
}

function utf8Bytes(s: string): number[] {
  return [...new TextEncoder().encode(s)];
}

function dataCapacityBytes(version: number): number {
  const [, b1, d1, b2, d2] = BLOCKS_M[version];
  return b1 * d1 + b2 * d2;
}

/** Build the interleaved codeword stream for a byte-mode payload. */
function buildCodewords(bytes: number[], version: number): number[] {
  const capacity = dataCapacityBytes(version);
  const bits: number[] = [];
  const push = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const maxBits = capacity * 8;
  push(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  const pads = [0xec, 0x11];
  for (let i = 0; data.length < capacity; i++) data.push(pads[i % 2]);

  const [ecLen, b1, d1, b2, d2] = BLOCKS_M[version];
  const blocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) { blocks.push(data.slice(offset, offset + d1)); offset += d1; }
  for (let i = 0; i < b2; i++) { blocks.push(data.slice(offset, offset + d2)); offset += d2; }
  const ecc = blocks.map(b => rsEncode(b, ecLen));

  const out: number[] = [];
  const maxData = Math.max(...blocks.map(b => b.length));
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecLen; i++) for (const e of ecc) out.push(e[i]);
  return out;
}

function bchFormat(data: number): number {
  let d = data << 10;
  for (let i = 14; i >= 10; i--) if ((d >>> i) & 1) d ^= 0x537 << (i - 10);
  return ((data << 10) | d) ^ 0x5412;
}

function bchVersion(version: number): number {
  let d = version << 12;
  for (let i = 17; i >= 12; i--) if ((d >>> i) & 1) d ^= 0x1f25 << (i - 12);
  return (version << 12) | d;
}

type Matrix = (boolean | null)[][];

function blank(size: number): Matrix {
  return Array.from({ length: size }, () => new Array(size).fill(null));
}

function placeFunctionPatterns(m: Matrix, version: number): void {
  const size = m.length;
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r, cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && ((r === 0 || r === 6 || c === 0 || c === 6) || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        m[rr][cc] = dark;
      }
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    m[6][i] = i % 2 === 0;
    m[i][6] = i % 2 === 0;
  }
  for (const r of ALIGN[version]) {
    for (const c of ALIGN[version]) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          m[r + dr][c + dc] = dark;
        }
      }
    }
  }
  // reserve format areas + dark module
  for (let i = 0; i < 9; i++) {
    if (m[8][i] === null) m[8][i] = false;
    if (m[i][8] === null) m[i][8] = false;
  }
  for (let i = 0; i < 8; i++) {
    if (m[8][size - 1 - i] === null) m[8][size - 1 - i] = false;
    if (m[size - 1 - i][8] === null) m[size - 1 - i][8] = false;
  }
  m[size - 8][8] = true;
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        m[size - 11 + j][i] = false;
        m[i][size - 11 + j] = false;
      }
    }
  }
}

function placeData(m: Matrix, codewords: number[]): void {
  const size = m.length;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (m[row][c] !== null) continue;
        let bit = false;
        if (bitIndex < totalBits) {
          bit = ((codewords[bitIndex >> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
        }
        m[row][c] = bit;
        bitIndex++;
      }
    }
    upward = !upward;
  }
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function isFunctionModule(r: number, c: number, size: number, version: number): boolean {
  if (r < 9 && c < 9) return true;
  if (r < 9 && c >= size - 8) return true;
  if (r >= size - 8 && c < 9) return true;
  if (r === 6 || c === 6) return true;
  for (const ar of ALIGN[version]) {
    for (const ac of ALIGN[version]) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) continue;
      if (Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2) return true;
    }
  }
  if (version >= 7) {
    if (r < 6 && c >= size - 11 && c < size - 8) return true;
    if (c < 6 && r >= size - 11 && r < size - 8) return true;
  }
  return false;
}

function applyMask(base: Matrix, maskIndex: number, version: number): Matrix {
  const size = base.length;
  const out = base.map(row => row.slice());
  const fn = MASKS[maskIndex];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (isFunctionModule(r, c, size, version)) continue;
      if (fn(r, c)) out[r][c] = !out[r][c];
    }
  }
  return out;
}

function penalty(m: Matrix): number {
  const size = m.length;
  let score = 0;
  const runScore = (line: boolean[]) => {
    let s = 0, run = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) run++;
      else { if (run >= 5) s += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) s += 3 + (run - 5);
    return s;
  };
  for (let r = 0; r < size; r++) score += runScore(m[r] as boolean[]);
  for (let c = 0; c < size; c++) score += runScore(m.map(row => row[c] as boolean));
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }
  const pattern = [true, false, true, true, true, false, true];
  const hasFinderLike = (line: boolean[]) => {
    let s = 0;
    for (let i = 0; i + 6 < line.length; i++) {
      let ok = true;
      for (let j = 0; j < 7; j++) if (line[i + j] !== pattern[j]) { ok = false; break; }
      if (!ok) continue;
      const before = line.slice(Math.max(0, i - 4), i);
      const after = line.slice(i + 7, i + 11);
      if (before.filter(x => !x).length === before.length && before.length === 4) s += 40;
      else if (after.filter(x => !x).length === after.length && after.length === 4) s += 40;
    }
    return s;
  };
  for (let r = 0; r < size; r++) score += hasFinderLike(m[r] as boolean[]);
  for (let c = 0; c < size; c++) score += hasFinderLike(m.map(row => row[c] as boolean));
  const dark = m.flat().filter(Boolean).length;
  const ratio = Math.abs((dark * 100) / (size * size) - 50);
  score += Math.floor(ratio / 5) * 10;
  return score;
}

function drawFormat(m: Matrix, maskIndex: number): void {
  const size = m.length;
  const bits = bchFormat((0 /* ECC M */ << 3) | maskIndex);
  for (let i = 0; i < 15; i++) {
    const bit = ((bits >>> i) & 1) === 1;
    // vertical strip next to the top-left finder
    if (i < 6) m[i][8] = bit;
    else if (i < 8) m[i + 1][8] = bit;
    else m[size - 15 + i][8] = bit;
    // horizontal strip: top-right, then left of the top-left finder
    if (i < 8) m[8][size - 1 - i] = bit;
    else if (i === 8) m[8][7] = bit;
    else m[8][15 - i - 1] = bit;
  }
  m[size - 8][8] = true;
}

function drawVersion(m: Matrix, version: number): void {
  if (version < 7) return;
  const size = m.length;
  const bits = bchVersion(version);
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1;
    const r = Math.floor(i / 3);
    const c = i % 3;
    m[size - 11 + c][r] = bit;
    m[r][size - 11 + c] = bit;
  }
}

/** Encode `text` and return the QR matrix (true = dark module). */
export function qrMatrix(text: string, minVersion = 1): boolean[][] {
  const bytes = utf8Bytes(text);
  let version = 0;
  for (let v = Math.max(1, minVersion); v <= 10; v++) {
    const capacityBits = dataCapacityBytes(v) * 8;
    const headerBits = 4 + (v < 10 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= capacityBits) { version = v; break; }
  }
  if (!version) throw new Error('QR: payload too long (max 213 bytes at ECC M / version 10)');
  const codewords = buildCodewords(bytes, version);
  const size = 17 + version * 4;
  const base = blank(size);
  placeFunctionPatterns(base, version);
  placeData(base, codewords);

  let best: Matrix | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(base, mask, version);
    drawFormat(candidate, mask);
    drawVersion(candidate, version);
    const score = penalty(candidate);
    if (score < bestScore) { bestScore = score; best = candidate; }
  }
  return (best as Matrix).map(row => row.map(Boolean));
}

/** Render a matrix as an SVG string sized in millimetres. */
export function qrSvg(matrix: boolean[][], sizeMm = 28): string {
  const n = matrix.length;
  const quiet = 2;
  const total = n + quiet * 2;
  let rects = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) rects += `<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizeMm}mm" height="${sizeMm}mm" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

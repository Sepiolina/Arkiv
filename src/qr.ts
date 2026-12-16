/**
 * Pure offline ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1–10).
 * Zero network calls, zero external packages. Covers up to 213 UTF-8 bytes —
 * plenty for every `otpauth://totp/...` provisioning URI.
 */

export interface QrMatrix {
  size: number;
  modules: Uint8Array; // 1 = dark, 0 = light, row-major
}

// Per-version parameters for ECC Level M (Versions 1..10):
// [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCw, group2Blocks, group2DataCw]
const VERSION_M: [number, number, number, number, number, number][] = [
  [0, 0, 0, 0, 0, 0], // unused index 0
  [26, 10, 1, 16, 0, 0], // V1: 14 bytes max
  [44, 16, 1, 28, 0, 0], // V2: 26 bytes
  [70, 26, 1, 44, 0, 0], // V3: 42 bytes
  [100, 18, 2, 32, 0, 0], // V4: 62 bytes
  [134, 24, 2, 43, 0, 0], // V5: 84 bytes
  [172, 16, 4, 27, 0, 0], // V6: 106 bytes
  [196, 18, 4, 31, 0, 0], // V7: 122 bytes
  [242, 22, 2, 38, 2, 39], // V8: 152 bytes
  [292, 22, 3, 36, 2, 37], // V9: 180 bytes
  [346, 26, 4, 43, 1, 44], // V10: 213 bytes
];

const ALIGNMENT_CENTERS: number[][] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// Version info bit strings (18 bits) for versions 7..10
const VERSION_INFO: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

// Format info 15-bit strings for ECC Level M (00) and mask patterns 0..7
const FORMAT_INFO_M: number[] = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function chooseVersion(byteLen: number): number {
  for (let v = 1; v <= 10; v++) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_M[v];
    const dataCw = g1b * g1d + g2b * g2d;
    const countBits = v <= 9 ? 8 : 16;
    const capacityBytes = Math.floor((dataCw * 8 - 4 - countBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  throw new Error("QR code text is too long (maximum 213 bytes).");
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const [, ecPerBlock, g1b, g1d, g2b, g2d] = VERSION_M[version];
  const totalDataCw = g1b * g1d + g2b * g2d;

  // Bit buffer: mode indicator (0100 = Byte), length, payload, terminator, padding
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const capacityBits = totalDataCw * 8;
  const termLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  let cwIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    dataCw[cwIdx++] = b;
  }
  const padBytes = [0xec, 0x11];
  let padToggle = 0;
  while (cwIdx < totalDataCw) {
    dataCw[cwIdx++] = padBytes[padToggle];
    padToggle ^= 1;
  }

  // Split into blocks and compute Reed-Solomon EC codewords
  const blocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < g1b; i++) {
    const blk = dataCw.subarray(offset, offset + g1d);
    blocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
    offset += g1d;
  }
  for (let i = 0; i < g2b; i++) {
    const blk = dataCw.subarray(offset, offset + g2d);
    blocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
    offset += g2d;
  }

  // Interleave data codewords, then EC codewords
  const maxDataLen = Math.max(g1d, g2d);
  const out = new Uint8Array(VERSION_M[version][0]);
  let outIdx = 0;
  for (let col = 0; col < maxDataLen; col++) {
    for (const blk of blocks) {
      if (col < blk.length) out[outIdx++] = blk[col];
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (const ec of ecBlocks) {
      out[outIdx++] = ec[col];
    }
  }
  return out;
}

function drawFinder(modules: Uint8Array, isFunc: Uint8Array, size: number, top: number, left: number) {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = top + r;
      const cc = left + c;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const dark =
        r >= 0 &&
        r <= 6 &&
        c >= 0 &&
        c <= 6 &&
        (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      modules[rr * size + cc] = dark ? 1 : 0;
      isFunc[rr * size + cc] = 1;
    }
  }
}

function drawAlignment(modules: Uint8Array, isFunc: Uint8Array, size: number, centerR: number, centerC: number) {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const rr = centerR + r;
      const cc = centerC + c;
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      modules[rr * size + cc] = dark ? 1 : 0;
      isFunc[rr * size + cc] = 1;
    }
  }
}

function drawFormat(modules: Uint8Array, isFunc: Uint8Array, size: number, mask: number) {
  const bits = FORMAT_INFO_M[mask];
  const bit = (i: number) => (bits >>> i) & 1;

  // Around top-left finder
  const coords1: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = coords1[i];
    modules[r * size + c] = bit(14 - i);
    isFunc[r * size + c] = 1;
  }

  // Bottom-left and top-right
  for (let i = 0; i < 7; i++) {
    modules[(size - 1 - i) * size + 8] = bit(14 - i);
    isFunc[(size - 1 - i) * size + 8] = 1;
  }
  for (let i = 7; i < 15; i++) {
    modules[8 * size + (size - 15 + i)] = bit(14 - i);
    isFunc[8 * size + (size - 15 + i)] = 1;
  }
}

function drawVersionInfo(modules: Uint8Array, isFunc: Uint8Array, size: number, version: number) {
  const info = VERSION_INFO[version];
  if (info === undefined) return;
  for (let i = 0; i < 18; i++) {
    const bit = (info >>> i) & 1;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    modules[a * size + b] = bit;
    isFunc[a * size + b] = 1;
    modules[b * size + a] = bit;
    isFunc[b * size + a] = 1;
  }
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(modules: Uint8Array, size: number): number {
  let score = 0;
  // Rule 1: runs of 5+ same color in rows and columns
  for (let r = 0; r < size; r++) {
    let runColor = modules[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const cur = modules[r * size + c];
      if (cur === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = cur;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const cur = modules[r * size + c];
      if (cur === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = cur;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r * size + c];
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        score += 3;
      }
    }
  }
  // Rule 4: balance of dark modules
  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i];
  const pct = (dark * 100) / modules.length;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const size = 17 + version * 4;
  const codewords = buildCodewords(bytes, version);

  const base = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);

  // Finder patterns
  drawFinder(base, isFunc, size, 0, 0);
  drawFinder(base, isFunc, size, 0, size - 7);
  drawFinder(base, isFunc, size, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0 ? 1 : 0;
    base[6 * size + i] = dark;
    isFunc[6 * size + i] = 1;
    base[i * size + 6] = dark;
    isFunc[i * size + 6] = 1;
  }

  // Dark module
  base[(size - 8) * size + 8] = 1;
  isFunc[(size - 8) * size + 8] = 1;

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version];
  for (const r of centers) {
    for (const c of centers) {
      if ((r < 9 && c < 9) || (r < 9 && c > size - 9) || (r > size - 9 && c < 9)) continue;
      drawAlignment(base, isFunc, size, r, c);
    }
  }

  // Reserve format & version areas before placing data
  drawFormat(base, isFunc, size, 0);
  if (version >= 7) drawVersionInfo(base, isFunc, size, version);

  // Place data bits in upward/downward 2-column zigzag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r * size + c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[r * size + c] = bit;
      }
    }
    upward = !upward;
  }

  // Pick optimal mask 0..7
  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = base;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(base);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r * size + c] && maskCond(mask, r, c)) {
          candidate[r * size + c] ^= 1;
        }
      }
    }
    drawFormat(candidate, isFunc, size, mask);
    const s = penaltyScore(candidate, size);
    if (s < bestScore) {
      bestScore = s;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  void bestMask;
  return { size, modules: bestModules };
}

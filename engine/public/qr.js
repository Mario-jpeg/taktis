/**
 * Lightweight, zero-dependency QR Code (ISO/IEC 18004) SVG generator.
 * Byte mode, Error Correction Level L, Versions 1..10 (up to 271 UTF-8 bytes).
 */
(function (global) {
  'use strict';

  // GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const out = new Uint8Array(data.length + ecCount);
    out.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = out[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          out[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return out.slice(data.length);
  }

  // Version tables for ECL L: [totalCodewords, ecPerBlock, blocksG1, dataPerBlockG1, blocksG2, dataPerBlockG2]
  const VERSION_SPECS = [
    null,
    [26, 7, 1, 19, 0, 0],     // V1 (21x21) max 17 bytes
    [44, 10, 1, 34, 0, 0],    // V2 (25x25) max 32 bytes
    [70, 15, 1, 55, 0, 0],    // V3 (29x29) max 53 bytes
    [100, 20, 1, 80, 0, 0],   // V4 (33x33) max 78 bytes
    [134, 26, 1, 108, 0, 0],  // V5 (37x37) max 106 bytes
    [172, 18, 2, 68, 0, 0],   // V6 (41x41) max 134 bytes
    [196, 20, 2, 78, 0, 0],   // V7 (45x45) max 154 bytes
    [242, 24, 2, 97, 0, 0],   // V8 (49x49) max 192 bytes
    [292, 30, 2, 116, 0, 0],  // V9 (53x53) max 230 bytes
    [346, 18, 2, 68, 2, 69],  // V10 (57x57) max 271 bytes
  ];

  const ALIGNMENT_POS = [
    null,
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

  // Precomputed format info strings (15-bit) for ECL L (01) and masks 0..7
  const FORMAT_INFO_L = [
    0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
  ];

  // Precomputed version info strings (18-bit) for versions 7..10
  const VERSION_INFO = {
    7: 0x07c94,
    8: 0x085bc,
    9: 0x09a99,
    10: 0x0a4d3,
  };

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }

  function selectVersion(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const spec = VERSION_SPECS[v];
      const totalData = spec[2] * spec[3] + spec[4] * spec[5];
      const countBits = v <= 9 ? 8 : 16;
      const capacityBytes = Math.floor((totalData * 8 - 4 - countBits) / 8);
      if (byteLen <= capacityBytes) return v;
    }
    return -1;
  }

  function buildCodewords(bytes, version) {
    const spec = VERSION_SPECS[version];
    const ecPerBlock = spec[1];
    const g1Blocks = spec[2];
    const g1DataLen = spec[3];
    const g2Blocks = spec[4];
    const g2DataLen = spec[5];
    const totalDataCodewords = g1Blocks * g1DataLen + g2Blocks * g2DataLen;

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Mode indicator: Byte mode (0100)
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const maxBits = totalDataCodewords * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCodewords = new Uint8Array(totalDataCodewords);
    let idx = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataCodewords[idx++] = b;
    }
    const padBytes = [0xec, 0x11];
    let p = 0;
    while (idx < totalDataCodewords) {
      dataCodewords[idx++] = padBytes[p++ & 1];
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < g1Blocks; b++) {
      const slice = dataCodewords.slice(offset, offset + g1DataLen);
      offset += g1DataLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, ecPerBlock));
    }
    for (let b = 0; b < g2Blocks; b++) {
      const slice = dataCodewords.slice(offset, offset + g2DataLen);
      offset += g2DataLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, ecPerBlock));
    }

    const interleaved = [];
    const maxDataLen = Math.max(g1DataLen, g2DataLen);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < dataBlocks.length; b++) {
        if (i < dataBlocks[b].length) interleaved.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        interleaved.push(ecBlocks[b][i]);
      }
    }
    return interleaved;
  }

  function createMatrix(version, codewords) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, val) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    };

    const drawFinder = (top, left) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const rr = top + r;
          const cc = left + c;
          if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
          const on =
            (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
            (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
            (r >= 2 && r <= 4 && c >= 2 && c <= 4);
          setFunc(rr, cc, on);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const pos = ALIGNMENT_POS[version];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const r = pos[i];
        const c = pos[j];
        if (isFunc[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r + dr, c + dc, on);
          }
        }
      }
    }

    // Reserve format info & dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunc(8, i, 0);
        setFunc(i, 8, 0);
      }
    }
    for (let i = size - 8; i < size; i++) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
    setFunc(size - 8, 8, 1);

    // Version info for >= 7
    if (version >= 7 && VERSION_INFO[version]) {
      const vBits = VERSION_INFO[version];
      for (let i = 0; i < 18; i++) {
        const bit = (vBits >> i) & 1;
        const r = Math.floor(i / 3);
        const c = size - 11 + (i % 3);
        setFunc(r, c, bit);
        setFunc(c, r, bit);
      }
    }

    // Place data bits (zigzag right-to-left, skipping column 6)
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col = 5;
      for (let step = 0; step < size; step++) {
        const row = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (isFunc[row][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            const byte = codewords[bitIdx >> 3];
            bit = (byte >> (7 - (bitIdx & 7))) & 1;
          }
          modules[row][c] = bit;
          bitIdx++;
        }
      }
      upward = !upward;
    }

    // Apply mask 0 ((r + c) % 2 === 0) — clean & fast, works reliably across scanners
    const maskId = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && ((r + c) & 1) === 0) {
          modules[r][c] ^= 1;
        }
      }
    }

    // Write format info for ECL L + mask 0
    const fmt = FORMAT_INFO_L[maskId];
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> i) & 1;
      // Vertical around top-left and bottom-left
      if (i < 6) modules[i][8] = bit;
      else if (i < 8) modules[i + 1][8] = bit;
      else modules[size - 15 + i][8] = bit;

      // Horizontal around top-right and top-left
      if (i < 8) modules[8][size - 1 - i] = bit;
      else if (i === 8) modules[8][7] = bit;
      else modules[8][14 - i] = bit;
    }

    return modules;
  }

  function generate(text) {
    const bytes = encodeUtf8(String(text || ''));
    const version = selectVersion(bytes.length);
    if (version < 0) {
      throw new Error('QR payload exceeds max length (271 bytes)');
    }
    const codewords = buildCodewords(bytes, version);
    return createMatrix(version, codewords);
  }

  function renderSvg(text, opts) {
    const options = opts || {};
    const quiet = options.quietZone != null ? options.quietZone : 4;
    const fg = options.fg || '#0B0D12';
    const bg = options.bg || '#FFFFFF';
    const matrix = generate(text);
    const size = matrix.length;
    const total = size + quiet * 2;
    let d = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c]) {
          d += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Taktis Quick Connect QR"><rect width="100%" height="100%" fill="${bg}"/><path d="${d}" fill="${fg}"/></svg>`;
  }

  const api = { generate, renderSvg };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.TaktisQR = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);

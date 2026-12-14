// Pure TypeScript ISO/IEC 18004 QR Code matrix generator (Byte mode, EC Level M, Versions 1..8)
// Zero external dependencies so QR codes render offline in SVG cleanly.

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen)
  const buf = new Uint8Array(data.length + ecLen)
  buf.set(data, 0)
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i]
    if (factor === 0) continue
    for (let j = 0; j < gen.length; j++) {
      buf[i + j] ^= gfMul(gen[j], factor)
    }
  }
  return buf.slice(data.length)
}

interface VersionSpec {
  version: number
  size: number
  totalDataBytes: number
  ecPerBlock: number
  g1Blocks: number
  g1Data: number
  g2Blocks: number
  g2Data: number
  align: number[]
}

// EC Level M specs for Versions 1..8
const VERSIONS_M: VersionSpec[] = [
  { version: 1, size: 21, totalDataBytes: 16, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  { version: 2, size: 25, totalDataBytes: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { version: 3, size: 29, totalDataBytes: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { version: 4, size: 33, totalDataBytes: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { version: 5, size: 37, totalDataBytes: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { version: 6, size: 41, totalDataBytes: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { version: 7, size: 45, totalDataBytes: 124, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { version: 8, size: 49, totalDataBytes: 154, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
]

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }
  // Mode: Byte (0100), Count: 8 bits for versions 1..9
  pushBits(0b0100, 4)
  pushBits(bytes.length, 8)
  for (const b of bytes) pushBits(b, 8)
  // Terminator up to 4 zeros
  const capBits = spec.totalDataBytes * 8
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(spec.totalDataBytes)
  const byteLen = bits.length / 8
  for (let i = 0; i < byteLen; i++) {
    let val = 0
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]
    data[i] = val
  }
  const pads = [0xec, 0x11]
  for (let i = byteLen; i < spec.totalDataBytes; i++) {
    data[i] = pads[(i - byteLen) % 2]
  }

  const blocks: Uint8Array[] = []
  const ecs: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < spec.g1Blocks; i++) {
    const blk = data.slice(offset, offset + spec.g1Data)
    offset += spec.g1Data
    blocks.push(blk)
    ecs.push(rsRemainder(blk, spec.ecPerBlock))
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const blk = data.slice(offset, offset + spec.g2Data)
    offset += spec.g2Data
    blocks.push(blk)
    ecs.push(rsRemainder(blk, spec.ecPerBlock))
  }

  const out: number[] = []
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data)
  for (let c = 0; c < maxDataLen; c++) {
    for (const blk of blocks) {
      if (c < blk.length) out.push(blk[c])
    }
  }
  for (let c = 0; c < spec.ecPerBlock; c++) {
    for (const ec of ecs) {
      out.push(ec[c])
    }
  }
  return new Uint8Array(out)
}

function formatBitsForMask(mask: number): number {
  // EC Level M = 00
  const data = (0b00 << 3) | (mask & 0b111)
  let rem = data << 10
  const gen = 0b10100110111
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= gen << (i - 10)
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function versionBits(version: number): number {
  let rem = version << 12
  const gen = 0b1111100100101
  for (let i = 17; i >= 12; i--) {
    if (rem & (1 << i)) rem ^= gen << (i - 12)
  }
  return (version << 12) | rem
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

export interface QrMatrix {
  size: number
  modules: boolean[][]
}

export function generateQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = VERSIONS_M.find((v) => v.totalDataBytes - 2 >= bytes.length)
  if (!spec) {
    throw new Error('URL is too long for compact QR code')
  }

  const size = spec.size
  const codewords = encodeCodewords(bytes, spec)
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false))
  const base: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false))

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      base[r][c] = dark
      reserved[r][c] = true
    }
  }

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6)
        const core = inBox && dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFixed(r, c, border || core)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Alignment patterns
  const align = spec.align
  for (const ar of align) {
    for (const ac of align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) {
        continue
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFixed(ar + dr, ac + dc, dark)
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0)
    setFixed(i, 6, i % 2 === 0)
  }

  // Dark module
  setFixed(size - 8, 8, true)

  // Reserve format info cells
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = true
      reserved[i][8] = true
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true
    reserved[size - 1 - i][8] = true
  }

  // Version info for >= 7
  if (spec.version >= 7) {
    const vb = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((vb >> i) & 1) === 1
      const r = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      setFixed(r, c, dark)
      setFixed(c, r, dark)
    }
  }

  // Place data bits in zig-zag
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let up = true
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--
    for (let rowStep = 0; rowStep < size; rowStep++) {
      const r = up ? size - 1 - rowStep : rowStep
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc
        if (reserved[r][c]) continue
        let bit = false
        if (bitIdx < totalBits) {
          bit = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx++
        }
        base[r][c] = bit
      }
    }
    up = !up
  }

  let bestMask = 0
  let bestScore = Infinity
  let bestGrid = base

  for (let mask = 0; mask < 8; mask++) {
    const grid = base.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : maskPredicate(mask, r, c) ? !val : val)),
    )
    const fmt = formatBitsForMask(mask)
    for (let i = 0; i < 15; i++) {
      const dark = ((fmt >> i) & 1) === 1
      if (i < 6) grid[8][i] = dark
      else if (i < 8) grid[8][i + 1] = dark
      else if (i === 8) grid[7][8] = dark
      else grid[14 - i][8] = dark

      if (i < 8) grid[size - 1 - i][8] = dark
      else grid[8][size - 15 + i] = dark
    }

    let score = 0
    for (let r = 0; r < size; r++) {
      let runLen = 1
      for (let c = 1; c < size; c++) {
        if (grid[r][c] === grid[r][c - 1]) {
          runLen++
          if (runLen === 5) score += 3
          else if (runLen > 5) score += 1
        } else {
          runLen = 1
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let runLen = 1
      for (let r = 1; r < size; r++) {
        if (grid[r][c] === grid[r - 1][c]) {
          runLen++
          if (runLen === 5) score += 3
          else if (runLen > 5) score += 1
        } else {
          runLen = 1
        }
      }
    }
    if (score < bestScore) {
      bestScore = score
      bestMask = mask
      bestGrid = grid
    }
  }
  void bestMask
  return { size, modules: bestGrid }
}

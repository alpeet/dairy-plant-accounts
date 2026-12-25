/**
 * Minimal pure-JavaScript QR Code encoder (byte mode, error correction M).
 * Used for the statutory tax-invoice QR payload. No external dependency.
 *
 * Produces a boolean matrix and an SVG string. Versions 1–10 cover up to
 * 216 data codewords (about 213 bytes), enough for an invoice QR payload.
 */

const EXP = new Array(512);
const LOG = new Array(256);
(function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gmul(a, b) {
    if (!a || !b) return 0;
    return EXP[LOG[a] + LOG[b]];
}

function rsGenerator(n) {
    let poly = [1];
    for (let i = 0; i < n; i++) {
        const next = new Array(poly.length + 1).fill(0);
        const factor = EXP[i];
        for (let j = 0; j < poly.length; j++) {
            next[j] ^= poly[j];
            next[j + 1] ^= gmul(poly[j], factor);
        }
        poly = next;
    }
    return poly;
}

function rsEncode(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const res = new Array(ecCount).fill(0);
    for (const b of data) {
        const factor = b ^ res[0];
        res.shift();
        res.push(0);
        for (let i = 0; i < ecCount; i++) res[i] ^= gmul(gen[i + 1], factor);
    }
    return res;
}

// Error correction level M block structure per version (1–10).
const EC_M = {
    1: { total: 26, ec: 10, blocks: [{ count: 1, data: 16 }] },
    2: { total: 44, ec: 16, blocks: [{ count: 1, data: 28 }] },
    3: { total: 70, ec: 26, blocks: [{ count: 1, data: 44 }] },
    4: { total: 100, ec: 18, blocks: [{ count: 2, data: 32 }] },
    5: { total: 134, ec: 24, blocks: [{ count: 2, data: 43 }] },
    6: { total: 172, ec: 16, blocks: [{ count: 4, data: 27 }] },
    7: { total: 196, ec: 18, blocks: [{ count: 4, data: 31 }] },
    8: { total: 242, ec: 22, blocks: [{ count: 2, data: 38 }, { count: 2, data: 39 }] },
    9: { total: 292, ec: 22, blocks: [{ count: 3, data: 36 }, { count: 2, data: 37 }] },
    10: { total: 346, ec: 26, blocks: [{ count: 4, data: 43 }, { count: 1, data: 44 }] }
};

const ALIGNMENT = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
};

function dataCodewordCount(version) {
    return EC_M[version].blocks.reduce((s, b) => s + b.count * b.data, 0);
}

function chooseVersion(byteLength) {
    for (let v = 1; v <= 10; v++) {
        const countBits = v <= 9 ? 8 : 16;
        const neededBits = 4 + countBits + byteLength * 8;
        if (neededBits <= dataCodewordCount(v) * 8) return v;
    }
    throw new Error('QR payload is too large (maximum about 213 bytes)');
}

function buildBitstream(bytes, version) {
    const bits = [];
    const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    push(4, 4); // byte mode
    push(bytes.length, version <= 9 ? 8 : 16);
    for (const b of bytes) push(b, 8);
    const capacity = dataCodewordCount(version) * 8;
    let remain = capacity - bits.length;
    const term = Math.min(4, remain);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
        let v = 0;
        for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
        out.push(v);
    }
    const pads = [0xec, 0x11];
    let pi = 0;
    while (out.length < dataCodewordCount(version)) out.push(pads[pi++ % 2]);
    return out;
}

function interleave(bytes, version) {
    const spec = EC_M[version];
    const data = buildBitstream(bytes, version);
    const blocks = [];
    let offset = 0;
    for (const group of spec.blocks) {
        for (let i = 0; i < group.count; i++) {
            const chunk = data.slice(offset, offset + group.data);
            offset += group.data;
            blocks.push({ data: chunk, ec: rsEncode(chunk, spec.ec) });
        }
    }
    const out = [];
    const maxData = Math.max(...blocks.map(b => b.data.length));
    for (let i = 0; i < maxData; i++) {
        for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
    }
    const maxEc = Math.max(...blocks.map(b => b.ec.length));
    for (let i = 0; i < maxEc; i++) {
        for (const b of blocks) if (i < b.ec.length) out.push(b.ec[i]);
    }
    return out;
}

function bchDigit(data) {
    let digit = 0;
    let d = data;
    while (d !== 0) { digit++; d >>>= 1; }
    return digit;
}

function bchTypeInfo(data) {
    const G15 = 0x537;
    const G15_MASK = 0x5412;
    let d = data << 10;
    while (bchDigit(d) - bchDigit(G15) >= 0) d ^= (G15 << (bchDigit(d) - bchDigit(G15)));
    return ((data << 10) | d) ^ G15_MASK;
}

function bchTypeNumber(data) {
    const G18 = 0x1f25;
    let d = data << 12;
    while (bchDigit(d) - bchDigit(G18) >= 0) d ^= (G18 << (bchDigit(d) - bchDigit(G18)));
    return (data << 12) | d;
}

function maskBit(pattern, i, j) {
    switch (pattern) {
        case 0: return (i + j) % 2 === 0;
        case 1: return i % 2 === 0;
        case 2: return j % 3 === 0;
        case 3: return (i + j) % 3 === 0;
        case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
        case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
        case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
        default: return (((i + j) % 2) + ((i * j) % 3)) % 2 === 0;
    }
}

/**
 * Encode text as a QR matrix. Returns { size, version, mask, modules } where
 * modules[row][col] is true for a dark module.
 */
function encode(text, options = {}) {
    const value = String(text == null ? '' : text);
    if (!value) throw new Error('QR text is required');
    const bytes = Array.from(Buffer.from(value, 'utf8'));
    const version = chooseVersion(bytes.length);
    const maskPattern = options.mask == null ? 0 : options.mask;
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(null));

    const setupFinder = (row, col) => {
        for (let r = -1; r <= 7; r++) {
            for (let c = -1; c <= 7; c++) {
                if (row + r < 0 || size <= row + r || col + c < 0 || size <= col + c) continue;
                const inside = 0 <= r && r <= 6 && 0 <= c && c <= 6;
                const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (2 <= r && r <= 4 && 2 <= c && c <= 4));
                modules[row + r][col + c] = dark;
            }
        }
    };
    setupFinder(0, 0);
    setupFinder(size - 7, 0);
    setupFinder(0, size - 7);

    for (let r = 8; r < size - 8; r++) {
        if (modules[r][6] != null) continue;
        modules[r][6] = (r % 2 === 0);
    }
    for (let c = 8; c < size - 8; c++) {
        if (modules[6][c] != null) continue;
        modules[6][c] = (c % 2 === 0);
    }

    for (const row of (ALIGNMENT[version] || [])) {
        for (const col of (ALIGNMENT[version] || [])) {
            if (modules[row][col] != null) continue;
            for (let r = -2; r <= 2; r++) {
                for (let c = -2; c <= 2; c++) {
                    modules[row + r][col + c] = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
                }
            }
        }
    }

    // Version information for versions 7–10.
    if (version >= 7) {
        const bits = bchTypeNumber(version);
        for (let i = 0; i < 18; i++) {
            const mod = ((bits >> i) & 1) === 1;
            modules[Math.floor(i / 3)][(i % 3) + size - 8 - 3] = mod;
            modules[(i % 3) + size - 8 - 3][Math.floor(i / 3)] = mod;
        }
    }

    // Format information: ECC level M (00) and the chosen mask pattern.
    const formatBits = bchTypeInfo((0 << 3) | maskPattern);
    for (let i = 0; i < 15; i++) {
        const mod = ((formatBits >> i) & 1) === 1;
        if (i < 6) modules[i][8] = mod;
        else if (i < 8) modules[i + 1][8] = mod;
        else modules[size - 15 + i][8] = mod;
    }
    for (let i = 0; i < 15; i++) {
        const mod = ((formatBits >> i) & 1) === 1;
        if (i < 8) modules[8][size - i - 1] = mod;
        else if (i < 9) modules[8][15 - i - 1 + 1] = mod;
        else modules[8][15 - i - 1] = mod;
    }
    modules[size - 8][8] = true; // dark module

    // Place data bits in zig-zag order, skipping function modules.
    const allCodewords = interleave(bytes, version);
    let bitIndex = 7;
    let byteIndex = 0;
    let inc = -1;
    let row = size - 1;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col--;
        while (true) {
            for (let c = 0; c < 2; c++) {
                if (modules[row][col - c] == null) {
                    let dark = false;
                    if (byteIndex < allCodewords.length) dark = (((allCodewords[byteIndex] >>> bitIndex) & 1) === 1);
                    if (maskBit(maskPattern, row, col - c)) dark = !dark;
                    modules[row][col - c] = dark;
                    bitIndex--;
                    if (bitIndex === -1) { byteIndex++; bitIndex = 7; }
                }
            }
            row += inc;
            if (row < 0 || size <= row) { row -= inc; inc = -inc; break; }
        }
    }

    return { size, version, mask: maskPattern, modules: modules.map(r => r.map(Boolean)) };
}

/** Render a QR SVG string (with a 4-module quiet zone). */
function toSVG(text, options = {}) {
    const qr = encode(text, options);
    const quiet = options.quiet == null ? 4 : options.quiet;
    const scale = options.scale == null ? 4 : options.scale;
    const full = qr.size + quiet * 2;
    const px = full * scale;
    let path = '';
    for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
            if (qr.modules[r][c]) path += `M${(c + quiet) * scale},${(r + quiet) * scale}h${scale}v${scale}h-${scale}z`;
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${px}" height="${px}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
}

module.exports = { encode, toSVG, chooseVersion };

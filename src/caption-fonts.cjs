'use strict';

const { readFileSync } = require('node:fs');
const vendorPath = require('./vendor-path.cjs');
const { fontFamily, systemFontFile } = require('./text-style.cjs');
const bundledFonts = require('./ui/bundled-caption-fonts.js');
const fallbackFamily = 'Noto Sans CJK SC';
const fontFile = 'NotoSansCJKsc-Regular.otf';
const coverage = new Map();
const bundledById = new Map(bundledFonts.map((font) => [font.id, font]));

function captionFontFamily(id) {
  return bundledById.get(id)?.family ?? fontFamily(id);
}

// Read the Unicode cmap of a known, local OpenType face. A collection's
// table records use file-relative offsets. The first face is the named style
// of the Windows font files offered by the inspector.
function unicodeCoverage(file) {
  if (coverage.has(file)) return coverage.get(file);
  const tables = [];
  if (file) {
    try {
      const bytes = readFileSync(file);
      const face = bytes.toString('ascii', 0, 4) === 'ttcf' ? bytes.readUInt32BE(12) : 0;
      const count = bytes.readUInt16BE(face + 4);
      for (let i = 0; i < count; i++) {
        const record = face + 12 + i * 16;
        if (bytes.toString('ascii', record, record + 4) !== 'cmap') continue;
        const cmap = bytes.readUInt32BE(record + 8);
        const seen = new Set();
        for (let j = 0; j < bytes.readUInt16BE(cmap + 2); j++) {
          const entry = cmap + 4 + j * 8,
            platform = bytes.readUInt16BE(entry),
            encoding = bytes.readUInt16BE(entry + 2);
          if (platform !== 0 && !(platform === 3 && [1, 10].includes(encoding))) continue;
          const offset = cmap + bytes.readUInt32BE(entry + 4),
            format = bytes.readUInt16BE(offset);
          if (seen.has(offset) || (format !== 4 && format !== 12)) continue;
          seen.add(offset);
          const length = format === 4 ? bytes.readUInt16BE(offset + 2) : bytes.readUInt32BE(offset + 4);
          tables.push(Buffer.from(bytes.subarray(offset, offset + length)));
        }
        break;
      }
    } catch (err) {
      if (err.code !== 'ENOENT' && !(err instanceof RangeError)) throw err;
    }
  }
  const contains = (code) => tables.some((table) => hasGlyph(table, code));
  coverage.set(file, contains);
  return contains;
}

function hasGlyph(table, code) {
  const wide = table.readUInt16BE(0) === 12;
  if (!wide && code > 0xffff) return false;
  const count = wide ? table.readUInt32BE(12) : table.readUInt16BE(6) / 2;
  const endOffset = (i) => (wide ? 20 + 12 * i : 14 + 2 * i);
  const read = (index) => (wide ? table.readUInt32BE(index) : table.readUInt16BE(index));
  if (!count || (wide ? 16 + 12 * count : 16 + 8 * count) > table.length) return false;
  let low = 0,
    high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (read(endOffset(mid)) < code) low = mid + 1;
    else high = mid;
  }
  if (low === count) return false;
  const start = read(wide ? 16 + 12 * low : 16 + 2 * count + 2 * low);
  if (code < start) return false;
  if (wide) return read(24 + 12 * low) + code - start !== 0;
  const delta = read(16 + 4 * count + 2 * low),
    slot = 16 + 6 * count + 2 * low;
  const range = read(slot);
  if (!range) return ((code + delta) & 0xffff) !== 0;
  const position = slot + range + 2 * (code - start);
  if (position + 2 > table.length) return false;
  const glyph = read(position);
  return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
}

const clusters = new Intl.Segmenter('zh', { granularity: 'grapheme' });
function captionFontRuns(text, fontId = 'yahei') {
  const bundled = bundledById.get(fontId);
  const primary = unicodeCoverage(bundled ? vendorPath('fonts', 'families', bundled.file) : systemFontFile(fontId));
  const backup = unicodeCoverage(vendorPath('fonts', 'families', fontFile));
  const runs = [];
  for (const { segment } of clusters.segment(text)) {
    const glyphs = Array.from(segment)
      .filter((letter) => !/[\p{Default_Ignorable_Code_Point}\s]/u.test(letter))
      .map((letter) => letter.codePointAt(0));
    const fallback = glyphs.some((code) => code > 127 && !primary(code)) && glyphs.every(backup);
    const last = runs.at(-1);
    if (last && last.fallback === fallback) last.text += segment;
    else runs.push({ text: segment, fallback });
  }
  return runs;
}

module.exports = { captionFontFamily, captionFontRuns, fallbackFamily, isBundledCaptionFont: (id) => bundledById.has(id) };

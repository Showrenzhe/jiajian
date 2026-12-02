'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { formatSubtitles } = require('./subtitles.cjs');
const { captionFontFamily, captionFontRuns, fallbackFamily, isBundledCaptionFont } = require('./caption-fonts.cjs');
const vendorPath = require('./vendor-path.cjs');

function assColor(color) {
  return '&H00' + color.slice(5, 7) + color.slice(3, 5) + color.slice(1, 3);
}

const legacyAlignment = { bottom: 2, middle: 10, top: 6, custom: 10 };
function legacyStyle(style) {
  const family = style?.font ? captionFontFamily(style.font) : process.platform === 'win32' ? 'Microsoft YaHei' : null;
  const margin = style?.margin ?? 16;
  const font = family ? 'FontName=' + family + ',' : '';
  const base =
    font + 'FontSize=' + (style?.size ?? 18) + ',Outline=' + (style?.outlineWidth ?? 2) + ',Shadow=0,MarginV=' + margin;
  if (!style) return base;
  const alignment = legacyAlignment[style.position] + { left: -1, center: 0, right: 1 }[style.align ?? 'center'];
  return [
    base,
    'Alignment=' + alignment,
    'PrimaryColour=' + assColor(style.textColor),
    'OutlineColour=' + assColor(style.outlineColor),
    ...(style.legacyImplicitMargins && margin === 16 ? [] : ['MarginL=' + margin, 'MarginR=' + margin]),
    'Spacing=' + (style.spacing ?? 0),
    'Bold=' + (style.bold ? -1 : 0),
    'Italic=' + (style.italic ? -1 : 0),
    'Underline=' + (style.underline ? -1 : 0),
  ].join(',');
}

function captionFilename(stem, style) {
  return stem + (style?.layout?.mode === 'auto' ? '.ass' : '.srt');
}

// Escaping happens twice in libavfilter: first for option values, then for the graph.
function fontDirectoryOption() {
  const directory = vendorPath('fonts', 'families').split(path.sep).join('/');
  const option = directory.replace(/[':\\]/g, '\\$&');
  return option.replace(/['\\,;\[\]]/g, '\\$&');
}

function captionFilter(stem, style, alpha = false) {
  const base =
    'subtitles=filename=' +
    captionFilename(stem, style) +
    ':fontsdir=' +
    fontDirectoryOption() +
    ':charenc=UTF-8' +
    (alpha ? ':alpha=1' : '');
  return style?.layout?.mode === 'auto' ? base : base + ":force_style='" + legacyStyle(style) + "'";
}

function literal(text) {
  // The invisible word joiner keeps user-typed \N and override sequences literal.
  return text.replaceAll('\\', '\\\u2060').replaceAll('{', '\\{').replaceAll('}', '\\}').replaceAll('\n', '\\N');
}

function styledText(cue, style, family) {
  const marks = cue.highlights ?? [];
  const fontText = (text) =>
    captionFontRuns(text, style.font ?? 'yahei')
      .map((run) =>
        run.fallback ? '{\\fn' + fallbackFamily + '}' + literal(run.text) + '{\\fn' + family + '}' : literal(run.text),
      )
      .join('');
  let result = '',
    pos = 0;
  while (pos < cue.text.length) {
    let next = cue.text.length,
      mark;
    for (const entry of marks) {
      const at = cue.text.indexOf(entry.word, pos);
      if (at >= 0 && (at < next || (at === next && entry.word.length > (mark?.word.length ?? 0)))) {
        next = at;
        mark = entry;
      }
    }
    result += fontText(cue.text.slice(pos, next));
    if (!mark) break;
    result += '{\\1c' + assColor(mark.color) + '&\\b1}' + fontText(mark.word) + '{\\1c\\b' + (style.bold ? 1 : 0) + '}';
    pos = next + mark.word.length;
  }
  return result;
}

function timestamp(centiseconds) {
  const pad = (value) => String(value).padStart(2, '0');
  return (
    Math.floor(centiseconds / 360000) +
    ':' +
    pad(Math.floor(centiseconds / 6000) % 60) +
    ':' +
    pad(Math.floor(centiseconds / 100) % 60) +
    '.' +
    pad(centiseconds % 100)
  );
}

function header(size, style, family, scale) {
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: ' + size[0],
    'PlayResY: ' + size[1],
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: ' +
      [
        'Default',
        family,
        style.size * scale,
        assColor(style.textColor),
        assColor(style.textColor),
        assColor(style.outlineColor),
        '&H00000000',
        style.bold ? -1 : 0,
        style.italic ? -1 : 0,
        style.underline ? -1 : 0,
        0,
        100,
        100,
        (style.spacing ?? 0) * scale,
        0,
        1,
        (style.outlineWidth ?? 2) * scale,
        0,
        { left: 4, center: 5, right: 6 }[style.align ?? 'center'],
        0,
        0,
        0,
        1,
      ].join(','),
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    '',
  ].join('\n');
}

function event(start, end, item) {
  const zoom = Number((item.zoom * 100).toFixed(4));
  return (
    'Dialogue: 0,' +
    timestamp(start) +
    ',' +
    timestamp(end) +
    ',Default,,0,0,0,,{\\pos(' +
    item.x +
    ',' +
    item.y +
    ')\\fscx' +
    zoom +
    '\\fscy' +
    zoom +
    '}' +
    item.text +
    '\n'
  );
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(n, hi));
}

async function measure(items, options, prefix) {
  const {
    directory,
    size: [width, height],
    style,
    run,
    ffmpeg,
    signal,
  } = options;
  const stem = 'caption-metrics';
  const filename = path.join(directory, captionFilename(stem, style));
  const filter = captionFilter(stem, style, true) + ',alphaextract,bbox=min_val=0,metadata=mode=print:file=-';
  try {
    await fs.writeFile(filename, prefix + items.map((item, i) => event(i * 100, i * 100 + 100, item)).join(''));
    let index = -1;
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black@0:s=' + width + 'x' + height + ':r=1,format=rgba',
        '-vf',
        filter,
        '-filter_threads',
        '1',
        '-frames:v',
        String(items.length),
        '-f',
        'null',
        '-',
      ],
      {
        cwd: directory,
        signal,
        onLine: (line) => {
          const frame = /^frame:(\d+)/.exec(line);
          if (frame) {
            index = Number(frame[1]);
            return;
          }
          const side = /^lavfi\.bbox\.([xy][12])=(\d+)$/.exec(line);
          if (side && items[index]) items[index].bounds[side[1]] = Number(side[2]);
        },
      },
    );
  } finally {
    await fs.rm(filename, { force: true });
  }
}

async function writeCaptionTrack(options) {
  const { track, style, size, fps, directory, stem } = options;
  const filename = path.join(directory, captionFilename(stem, style));
  if (style?.layout?.mode !== 'auto') {
    const fontRuns = isBundledCaptionFont(style?.font) ? (text,escape) =>
      captionFontRuns(text, style.font).map(run => run.fallback
        ? '<font face="' + fallbackFamily + '">' + escape(run.text) + '</font>' : escape(run.text)).join('') : undefined;
    await fs.writeFile(filename, formatSubtitles(track, style, fontRuns), { flag: 'wx' });
    return;
  }
  const [width, height] = size;
  const scale = Math.min(width, height) / 384;
  const family = captionFontFamily(style.font ?? 'yahei');
  const prefix = header(size, style, family, scale);
  const items = new Map();
  const rows = track.cues.map((cue) => {
    const key = JSON.stringify([cue.text, cue.highlights]);
    if (!items.has(key)) {
      const align = style.align ?? 'center';
      items.set(key, {
        text: styledText(cue, style, family),
        x: Math.round({ left: 0.04, right: 0.96, center: 0.5 }[align] * width),
        y: Math.round(height / 2),
        zoom: 1,
        bounds: {},
      });
    }
    return { cue, item: items.get(key) };
  });
  const margin = (style.margin ?? 16) * scale;
  const safeX = style.layout.safeArea ? Math.ceil(width * 0.1) + 1 : 0;
  const safeY = style.layout.safeArea ? Math.ceil(height * 0.1) + 1 : 0;
  let pending = [...items.values()];
  // Measure glyph ink with the exact same libass build, fonts, highlights, line breaks and outline as the final pass.
  // Only oversized or initially clipped manual lines require a smaller second pass.
  while (pending.length) {
    await measure(pending, options, prefix);
    pending = pending.filter((item) => {
      const { x1, x2, y1, y2 } = item.bounds;
      if (x1 === undefined) return false;
      const clipped = x1 === 0 || y1 === 0 || x2 === width - 1 || y2 === height - 1;
      const w = x2 - x1 + 1,
        h = y2 - y1 + 1;
      const fit = Math.min((width - 2 * safeX) / w, (height - 2 * safeY) / h);
      if (style.layout.safeArea && (clipped || fit < 1) && item.zoom > 0.0001) {
        item.zoom *= clipped ? 0.5 : fit * 0.98;
        item.bounds = {};
        return true;
      }
      const custom = style.position === 'custom';
      const left = custom
        ? (width * (style.x ?? 50)) / 100 - w / 2
        : { left: margin, center: (width - w) / 2, right: width - margin - w }[style.align ?? 'center'];
      const top = custom
        ? (height * (style.y ?? 85)) / 100 - h / 2
        : { top: margin, middle: (height - h) / 2, bottom: height - margin - h }[style.position];
      item.x += Math.round((style.layout.safeArea ? clamp(left, safeX, width - safeX - w) : left) - x1);
      item.y += Math.round((style.layout.safeArea ? clamp(top, safeY, height - safeY - h) : top) - y1);
      return false;
    });
  }
  // ASS stores centiseconds. Snap each boundary to the first eligible output frame
  // so millisecond cue times and short manual events still select the intended frames.
  const frameTime = (ms) => Math.floor((Math.ceil((ms * fps) / 1000 - 1e-9) * 100) / fps + 1e-9);
  const events = rows.map(({ cue, item }) => event(frameTime(cue.start), frameTime(cue.end), item));
  await fs.writeFile(filename, prefix + events.join(''), { flag: 'wx' });
}

module.exports = { captionFilename, captionFilter, writeCaptionTrack };

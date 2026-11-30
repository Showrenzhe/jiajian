'use strict';

(() => {
  const messages =
    typeof module === 'object' && module.exports ? require('./messages-zh-cn.js') : window.editorMessages;

  const autoDefaults = Object.freeze({ mode: 'auto', columns: 0, safeArea: true });
  const legacyDefaults = Object.freeze({ mode: 'legacy', columns: 0, safeArea: false });
  const minMs = 800,
    maxMs = 6500;
  const graphemes = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
  const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  const opening = /[（《〈「『【〔［“‘(\[{]$/u;
  const closing = /^[。，、；：！？…）》〉」』】〕］”’.,!?;:%)\]}]/u;
  const punctuation = /[。，、；：！？….,!?;:][）》〉」』】”’)]*$/u;
  const protectedGroups =
    /(?:[\p{Script=Latin}][\p{Script=Latin}\p{M}0-9]*(?:[-'’][\p{Script=Latin}\p{M}0-9]+)*[ \t]+)?\d+(?:[.,:/-]\d+)*(?:[ \t]*(?:毫升|毫克|公斤|千克|厘米|毫米|分钟|小时|倍|元|折|件|个|克|斤|升|次|岁|秒|天|%|％|°[CF]?|[a-zA-Z]+))?|[\p{Script=Latin}][\p{Script=Latin}\p{M}0-9]*(?:[-'’][\p{Script=Latin}\p{M}0-9]+)*/gu;

  function normalizeLayout(value, defaults = autoDefaults) {
    if (value === undefined) return defaults;
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error(messages.captionLayout.invalidSettings);
    const base = value.mode === 'legacy' ? legacyDefaults : value.mode === 'auto' ? autoDefaults : defaults;
    const { mode = base.mode, columns = base.columns, safeArea = base.safeArea } = value;
    if (
      !['auto', 'legacy'].includes(mode) ||
      typeof safeArea !== 'boolean' ||
      !(columns === 0 || (Number.isInteger(columns) && columns >= 8 && columns <= 32))
    ) {
      throw Error(messages.captionLayout.invalidSettings);
    }
    return { mode, columns, safeArea };
  }

  function columnBudget(ratio, layout, style) {
    const [w, h, suggestion] = { '9:16': [9, 16, 14], '16:9': [16, 9, 16], '1:1': [1, 1, 15] }[ratio] ?? [9, 16, 14];
    // The ASS writer scales its styles from 384 units on the short side.
    const available = ((384 * w) / Math.min(w, h)) * (layout.safeArea ? 0.8 : 1) - 2 * (style.outlineWidth ?? 2);
    return Math.max(1, Math.min(layout.columns || suggestion, available / ((style.size ?? 18) + (style.spacing ?? 0))));
  }

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }
  function locked(cue) {
    return cue.manual === true || cue.text.includes('\n');
  }
  function lowerBound(items, value, get) {
    let low = 0,
      high = items.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (get(items[mid]) < value) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  // Each unit ends at a legal line break. Never cut a protected phrase, a grapheme,
  // or the punctuation attached to either side of it. Keep UTF-16 source offsets.
  function textUnits(cue) {
    const text = cue.text;
    const events = new Int32Array(text.length + 1);
    function protect(start, length) {
      if (length > 1) {
        events[start + 1]++;
        events[start + length]--;
      }
    }
    for (const part of text.matchAll(protectedGroups)) protect(part.index, part[0].length);
    for (const { word } of cue.highlights ?? []) {
      if (!word) continue;
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) protect(at, word.length);
    }
    for (let i = 1; i < text.length; i++) events[i] += events[i - 1];
    const wordEnds = new Set();
    for (const { index, segment } of words.segment(text)) wordEnds.add(index + segment.length);
    const units = [];
    let width = 0,
      lastVisible = '';
    for (const { index, segment } of graphemes.segment(text)) {
      if (index && !events[index] && !/^\s/u.test(segment) && !closing.test(segment) && !opening.test(lastVisible)) {
        units.push({ at: index, width, priority: punctuation.test(lastVisible) ? 3 : wordEnds.has(index) ? 1 : 0 });
      }
      // Latin letters and digits share roughly one full-width Chinese character per pair.
      width += /^[\x00-\x7F\p{Script=Latin}]/u.test(segment) ? 0.5 : 1;
      if (!/^\s/u.test(segment)) lastVisible = segment;
    }
    units.push({ at: text.length, width, priority: 0 });
    return [{ at: 0, width: 0, priority: 0 }, ...units];
  }

  function addTiming(cue, units) {
    const end = units.length - 1;
    units[0].time = cue.start;
    units[end].time = cue.end;
    let cursor = 0,
      previous = 0;
    for (const token of cue.words ?? []) {
      if (
        !token?.text ||
        !Number.isFinite(token.start) ||
        !Number.isFinite(token.end) ||
        token.start < cue.start ||
        token.start >= token.end ||
        token.end > cue.end
      )
        continue;
      const start = cue.text.indexOf(token.text, cursor);
      if (start < 0) continue;
      if (
        previous &&
        units[previous].at >= cursor &&
        units[previous].at <= start &&
        token.start - units[previous].time >= 120
      ) {
        units[previous].priority = 4;
        units[previous].pause = (token.start + units[previous].time) / 2;
      }
      cursor = start + token.text.length;
      // A legal boundary can also include trailing space or punctuation absent from ASR.
      const i = lowerBound(units, cursor, (unit) => unit.at);
      if (
        i <= previous ||
        i >= end ||
        /[\p{L}\p{N}]/u.test(cue.text.slice(cursor, units[i].at)) ||
        token.end < units[previous].time
      )
        continue;
      units[i].time = token.end;
      previous = i;
    }
    let from = 0;
    for (let i = 1; i <= end; i++) {
      if (units[i].time === undefined) continue;
      for (let j = from + 1; j < i; j++) {
        const fraction = (units[j].width - units[from].width) / (units[i].width - units[from].width);
        units[j].time = units[from].time + (units[i].time - units[from].time) * fraction;
      }
      from = i;
    }
    for (const pause of cue.pauses ?? []) {
      const time = typeof pause === 'number' ? pause : (pause.start + pause.end) / 2;
      if (!(time > cue.start && time < cue.end)) continue;
      const next = lowerBound(units, time, (unit) => unit.time);
      const i = time - units[next - 1].time < units[next].time - time ? next - 1 : next;
      if (i > 0 && i < end) {
        units[i].priority = 4;
        units[i].pause = time;
      }
    }
  }

  function lineEnd(units, from, until, budget) {
    let limit = from + 1;
    while (limit < until && units[limit + 1].width - units[from].width <= budget) limit++;
    if (limit === until) return limit;
    let best = limit,
      bestScore = -Infinity;
    for (let i = limit; i > from; i--) {
      const fill = (units[i].width - units[from].width) / budget;
      if (i < limit && fill < 0.5) break;
      const score = fill + 0.23 * units[i].priority - (units[until].width - units[i].width <= 1 ? 2 : 0);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    return best;
  }

  function timedSections(cue, units) {
    const end = units.length - 1;
    const count = Math.min(end, Math.ceil((cue.end - cue.start) / maxMs));
    const cuts = [0];
    for (let n = 1; n < count; n++) {
      const ideal = cue.start + ((cue.end - cue.start) * n) / count;
      const first = cuts.at(-1) + 1,
        last = end - (count - n);
      const closest = clamp(
        lowerBound(units, ideal, (unit) => unit.time),
        first,
        last,
      );
      let best = closest,
        bestCost = Infinity;
      for (let i = Math.max(first, closest - 3); i <= Math.min(last, closest + 2); i++) {
        const orphan = units[i].width - units[cuts.at(-1)].width <= 1 || units[end].width - units[i].width <= 1;
        const cost =
          Math.abs((units[i].pause ?? units[i].time) - ideal) - units[i].priority * 100 + (orphan ? maxMs : 0);
        if (cost < bestCost) {
          bestCost = cost;
          best = i;
        }
      }
      cuts.push(best);
    }
    cuts.push(end);
    return cuts;
  }

  function paginate(cue, budget, pageLimit, warn) {
    if (locked(cue)) return [cue];
    const units = textUnits(cue);
    addTiming(cue, units);
    const sections = timedSections(cue, units),
      pages = [];
    for (let s = 1; s < sections.length; s++) {
      let at = sections[s - 1];
      while (at < sections[s]) {
        if (pages.length === pageLimit || pages.length >= cue.end - cue.start) {
          warn('dense');
          return [cue];
        }
        const lines = [];
        for (let n = 0; n < 2 && at < sections[s]; n++) {
          const next = lineEnd(units, at, sections[s], budget);
          if (units[next].width - units[at].width > budget) warn('wide');
          lines.push(cue.text.slice(units[at].at, units[next].at).trim());
          at = next;
        }
        pages.push({ text: lines.join('\n'), until: units[at].pause ?? units[at].time });
      }
    }
    const duration = cue.end - cue.start;
    const min = Math.min(minMs, Math.floor(duration / pages.length));
    const max = Math.max(maxMs, Math.ceil(duration / pages.length));
    if ((min < minMs && pages.length > 1) || max > maxMs) warn('dense');
    let start = cue.start;
    return pages.map((page, index) => {
      const left = pages.length - index - 1;
      const end = clamp(
        Math.round(page.until),
        Math.max(start + min, cue.end - left * max),
        Math.min(start + max, cue.end - left * min),
      );
      // Timing hints are evidence for the source cue. Copying them to each output
      // page would put other pages' words outside its interval.
      const result = { text: page.text, start, end };
      if (cue.highlights?.length) {
        const marks = cue.highlights.filter((mark) => page.text.includes(mark.word));
        if (marks.length) result.highlights = marks;
      }
      start = end;
      return result;
    });
  }

  function compatible(left, right) {
    if (
      !left ||
      !right ||
      locked(left) ||
      locked(right) ||
      left.group !== right.group ||
      left.end !== right.start ||
      right.end - left.start > maxMs
    )
      return false;
    // A highlight belongs to its original cue. Merging cannot color another occurrence
    // in the neighbor, or exceed its source format's limit of 64 marks.
    const a = left.highlights ?? [],
      b = right.highlights ?? [];
    return (
      a.length + b.length <= 64 &&
      !a.some((mark) => right.text.includes(mark.word)) &&
      !b.some((mark) => left.text.includes(mark.word))
    );
  }

  function join(left, right) {
    const space = /[a-z0-9]$/i.test(left.text) && /^[a-z0-9]/i.test(right.text) ? ' ' : '';
    return {
      ...left,
      end: right.end,
      text: left.text + space + right.text,
      highlights: [...(left.highlights ?? []), ...(right.highlights ?? [])],
      words: [
        ...(left.words ?? [{ text: left.text, start: left.start, end: left.end }]),
        ...(right.words ?? [{ text: right.text, start: right.start, end: right.end }]),
      ],
      pauses: [...(left.pauses ?? []), ...(right.pauses ?? [])],
    };
  }

  function layoutCues(cues, options = {}) {
    const { layout, ratio = '9:16', style = {}, start = 0, end = Infinity, maxCues = 2000 } = options;
    const settings = normalizeLayout(layout);
    if (start >= end) return [];
    const clipped = [];
    for (const cue of cues) {
      if (cue.end <= start || cue.start >= end) continue;
      clipped.push(
        cue.start >= start && cue.end <= end
          ? cue
          : { ...cue, start: Math.max(start, cue.start), end: Math.min(end, cue.end) },
      );
    }
    if (settings.mode === 'legacy') return clipped;
    const merged = [];
    for (const cue of clipped) {
      const previous = merged.at(-1);
      if (
        previous &&
        (previous.end - previous.start < minMs || cue.end - cue.start < minMs) &&
        compatible(previous, cue)
      ) {
        merged[merged.length - 1] = join(previous, cue);
      } else merged.push(cue);
    }
    const emitted = new Set(),
      result = [];
    const warn = (code) => {
      if (!emitted.has(code)) {
        emitted.add(code);
        options.onWarning?.(code);
      }
    };
    const budget = columnBudget(ratio, settings, style);
    for (const [i, cue] of merged.entries()) {
      const remaining = Math.max(1, maxCues - result.length - (merged.length - i - 1));
      result.push(...paginate(cue, budget, remaining, warn));
    }
    return result;
  }

  function groupByShot(cues, shotEnds) {
    const shotAt = (ms) => lowerBound(shotEnds, ms + 1, (end) => end);
    return cues.map((cue) => ({ ...cue, group: [cue.group, shotAt(cue.start), shotAt(cue.end - 1)].join('/') }));
  }

  const api = { autoDefaults, legacyDefaults, normalizeLayout, layoutCues, groupByShot };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.captionLayout = api;
})();

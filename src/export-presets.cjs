'use strict';

const { layoutCues, groupByShot } = require('./ui/caption-layout.js');

const EXPORT_PRESETS = require('./ui/export-formats.js');

// Requantize shared boundaries once. Extra positioned pictures own a visual
// span but consume zero frames on the primary shot clock.
function clipsAtRate(plan, fps) {
  if (fps === plan.fps) return plan.clips;
  const voiceClock = plan.priority === 'voice' && (plan.narrationMode === 'segmented' || plan.narration);
  const durations = plan.clips.map((clip) => {
    if (clip.timelineDuration === 0 && !clip.outputFrames) return 0;
    if (voiceClock) return clip.timelineDuration ?? clip.plannedSeconds ?? clip.outputDuration;
    return Math.max(1 / fps, clip.shotDuration ?? clip.duration);
  });
  const last = durations.findLastIndex((seconds) => seconds > 0);
  let time = 0,
    assigned = 0;
  return plan.clips.map((clip, index) => {
    time += durations[index];
    const edge = index >= last ? Math.ceil(time * fps - 1e-7) : Math.round(time * fps);
    const frames = edge - assigned;
    assigned = edge;
    if (!clip.visuals?.length) return { ...clip, outputFrames: frames, outputDuration: frames / fps };
    // Placed hold clips draw from their own source range even when their
    // primary slot was collapsed by a short narration.
    const oldCount = clip.visuals.reduce((sum, part) => sum + (part.outputFrames ?? 0), 0);
    const budget =
      clip.videoFit === 'hold'
        ? Math.max(1, Math.ceil((clip.videoDuration ?? oldCount / plan.fps) * fps - 1e-7))
        : frames;
    let consumed = 0,
      previous = 0;
    const visuals = clip.visuals.map((part, i) => {
      consumed += part.plannedPartSeconds ?? part.outputDuration;
      const end = i === clip.visuals.length - 1 ? budget : Math.min(budget, Math.round(consumed * fps));
      const outputFrames = end - previous;
      previous = end;
      return { ...part, outputFrames, outputDuration: outputFrames / fps };
    });
    return { ...clip, visuals, outputFrames: frames, outputDuration: frames / fps };
  });
}

function clockBoundaries(clips, speech) {
  const edges = [0];
  for (const clip of clips)
    edges.push(edges.at(-1) + ((speech ? clip.timelineDuration : undefined) ?? clip.outputDuration));
  return edges;
}

/** @param {any} plan @param {string|{preset?:string}} [settings] */
function applyExportPreset(plan, settings = 'project') {
  const key = typeof settings === 'string' ? settings : (settings?.preset ?? 'project');
  if (!Object.hasOwn(EXPORT_PRESETS, key)) throw Error('无效的导出预设。');
  if (plan.kind !== 'montage' || key === 'project' || plan.exportPreset === key) return plan;
  const preset = EXPORT_PRESETS[key],
    fps = preset.fps;
  const clips = clipsAtRate(plan, fps);
  const oldPicture = clockBoundaries(plan.clips, false),
    picture = clockBoundaries(clips, false);
  const oldSpeech = clockBoundaries(plan.clips, true),
    speech = clockBoundaries(clips, true);
  const audioDuration = plan.audioDuration ?? plan.contentDuration ?? plan.duration;
  const contentDuration = Math.max(Math.ceil(audioDuration * fps - 1e-7) / fps, picture.at(-1));
  let cover = plan.cover;
  if (cover?.frames) {
    const frames = Math.max(1, Math.round((cover.frames * fps) / plan.fps));
    cover = { ...cover, frames, start: Math.min(cover.start, Math.max(0, contentDuration - frames / fps)) };
  }
  const duration = contentDuration + (cover?.frames ?? 0) / fps;
  function visualEdges(clip, index, edges, clock) {
    const parts = clip.visuals ?? [clip];
    const part = parts[clock.part];
    const start = clip.videoStart ?? edges[index];
    const before = parts.slice(0, clock.part).reduce((seconds, previous) => seconds + previous.outputDuration, 0);
    const length = clock.repeat === undefined ? part.outputDuration : part.outputDuration / (part.repeat ?? 1);
    const from = start + before + (clock.repeat ?? 0) * length;
    return [from, from + length];
  }
  function delta(clock) {
    if (clock?.kind === 'whole') return (picture[plan.voiceAnchorIndex] ?? plan.voiceStart) - plan.voiceStart;
    if (clock?.kind === 'picture') return picture[clock.index] - oldPicture[clock.index];
    if (clock?.kind === 'speech') return speech[clock.index] - oldSpeech[clock.index];
    if (clock?.kind === 'visual') {
      const index = clock.index;
      return (
        visualEdges(clips[index], index, picture, clock)[0] -
        visualEdges(plan.clips[index], index, oldPicture, clock)[0]
      );
    }
    return 0;
  }
  const output = {
    ...plan,
    clips,
    size: [...preset.size],
    fps,
    exportPreset: key,
    exportBitrate: preset.bitrate,
    duration,
    audioDuration,
    musicMix: { ...plan.musicMix, normalizeLufs: -14 },
    ...(cover && { cover, contentDuration }),
    ...(plan.musicAnchorIndex !== undefined && { musicStart: picture[plan.musicAnchorIndex] }),
    ...(plan.voiceAnchorIndex !== undefined && { voiceStart: picture[plan.voiceAnchorIndex] }),
  };
  if (plan.layers) {
    output.layers = plan.layers.flatMap((layer) => {
      const shift = delta(layer.exportClock);
      const start = Math.max(0, layer.start + shift);
      let end = Math.min(contentDuration, layer.end + shift);
      if (layer.fillsContent) end = contentDuration;
      if (layer.exportClock?.kind === 'picture') {
        const index = layer.exportClock.index;
        end =
          Math.abs(layer.end - oldPicture[index + 1]) < 1e-7 ? picture[index + 1] : Math.min(end, picture[index + 1]);
      }
      if (layer.exportClock?.kind === 'visual') {
        const clock = layer.exportClock,
          index = clock.index;
        const oldEnd = visualEdges(plan.clips[index], index, oldPicture, clock)[1];
        const newEnd = visualEdges(clips[index], index, picture, clock)[1];
        end = Math.abs(layer.end - oldEnd) < 1e-7 ? newEnd : Math.min(end, newEnd);
      }
      return end > start ? [{ ...layer, start, end }] : [];
    });
  }
  if (plan.rawCaptionGroups) {
    const style = plan.subtitleStyle,
      warnings = new Set();
    const shotEnds = speech.slice(1).map((s) => Math.round(s * 1000));
    for (const track of ['subtitles', 'videoSubtitles']) {
      if (!plan[track]) continue;
      const groups = plan.rawCaptionGroups[track] ?? [];
      const cues = groups.flatMap((group) => {
        const shifted = group.map((cue) => {
          const offset = Math.round(delta(cue.exportClock) * 1000);
          if (!offset) return cue;
          return {
            ...cue,
            start: cue.start + offset,
            end: cue.end + offset,
            ...(cue.words && {
              words: cue.words.map((word) => ({ ...word, start: word.start + offset, end: word.end + offset })),
            }),
            ...(cue.pauses && { pauses: cue.pauses.map((ms) => ms + offset) }),
          };
        });
        if (style?.layout?.mode !== 'auto') {
          return shifted
            .map(({ exportClock, group, pauses, ...cue }) => cue)
            .filter((cue) => cue.start < contentDuration * 1000);
        }
        return layoutCues(groupByShot(shifted, shotEnds), {
          ratio: preset.ratio,
          layout: style.layout,
          style,
          end: Math.round(contentDuration * 1000),
          onWarning: (code) => warnings.add(code),
        }).map(({ start, end, text, manual, highlights }) => ({
          start,
          end,
          text,
          ...(manual && { manual }),
          ...(highlights?.length && { highlights }),
        }));
      });
      output[track] = { ...plan[track], cues: cues.sort((a, b) => a.start - b.start) };
    }
    output.captionWarnings = [...warnings];
  }
  return output;
}

module.exports = { EXPORT_PRESETS, applyExportPreset };

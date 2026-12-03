'use strict';

// The editable range list keeps cuts, including adjacent cuts with no removed frames.
// Playback and export may join exactly adjacent ranges without changing this list.
(() => {
  const tolerance = 1e-6;
  function rangesOf(clip) {
    return clip.ranges?.length ? clip.ranges : [{start: clip.start, end: clip.end}];
  }

  function playbackRanges(ranges) {
    const joined = [];
    for (const range of ranges) {
      const previous = joined.at(-1);
      if (previous && Math.abs(previous.end - range.start) < 1e-9) previous.end = range.end;
      else joined.push({...range});
    }
    return joined;
  }

  // Verify the clock against the actual draft composition, including speed and narration.
  // A gap, a frozen frame, a repeated source or a substituted picture must never guess a cut.
  function mapPieces(clip, slot, entries) {
    if (clip.asset.kind !== 'video' || clip.asset.missing) return {reason: '请先选择可用的视频候选。'};
    if (clip.sourceEdit || clip.asset.vfr || !(clip.asset.fps > 0) || clip.look?.head || clip.look?.tail) {
      return {reason: '这条候选的源帧映射需要在片段精剪中核对。'};
    }
    const ranges = rangesOf(clip), pieces = [];
    const ordered=[...ranges].sort((a,b)=>a.start-b.start);
    if(ordered.some((item,i)=>i && item.start<ordered[i-1].end-tolerance)) {
      return {reason:'同一源帧在这条候选中重复出现，请进入片段精剪。'};
    }
    const matching = entries.filter(entry => entry.visual && entry.pictureOwner === clip);
    if (!matching.length) return {reason: '当前预览没有显示这条候选。'};
    let time = slot.start, entryIndex = 0;
    for (const [index, range] of ranges.entries()) {
      const start = time;
      let source = range.start, rate;
      while (source < range.end - tolerance) {
        const entry = matching[entryIndex];
        if (!entry || entry.loop || entry.cycle || entry.mediaStart !== undefined || entry.mediaEnd !== undefined ||
            !(entry.rate > 0) || time < entry.start-tolerance || time >= entry.end-tolerance ||
            Math.abs(entry.source+(time-entry.start)*entry.rate-source) > tolerance ||
            (rate && Math.abs(entry.rate-rate)>tolerance)) {
          return {reason: '此处包含补镜、重叠、冻结或未完整显示的源片段，请进入片段精剪。'};
        }
        rate = entry.rate;
        const span = Math.min((range.end-source)/rate, entry.end-time);
        time += span;
        source += span*rate;
        if (Math.abs(time-entry.end) < tolerance) entryIndex++;
      }
      pieces.push({index, start, end:time, rate, range});
    }
    if (entryIndex !== matching.length || Math.abs(time-slot.start-slot.span) > tolerance) {
      return {reason:'候选中有重复画面、固定空档或额外画面，请进入片段精剪。'};
    }
    return {pieces};
  }

  function split(clip, mapped, time, fps) {
    if (!mapped.pieces) return mapped;
    const at = Math.round(time*fps)/fps;
    const part = mapped.pieces.find(piece => at > piece.start+tolerance && at < piece.end-tolerance);
    if (!part) return {reason:'请把播放头放在保留段内部，避开片头、片尾和已有切点。'};
    if (mapped.pieces.length>=2000) return {reason:'候选已达到 2000 个保留段的上限。'};
    const raw = part.range.start+(at-part.start)*part.rate;
    const frame = Math.round(raw*clip.asset.fps);
    const source = frame/clip.asset.fps;
    if (Math.abs(raw-source)*clip.asset.fps > .02 || source<=part.range.start+tolerance || source>=part.range.end-tolerance) {
      return {reason:'该工程帧无法精确对应当前源帧，请逐帧定位或进入片段精剪。'};
    }
    const ranges = [...rangesOf(clip)];
    ranges.splice(part.index,1,{start:part.range.start,end:source},{start:source,end:part.range.end});
    return {ranges,selected:part.index+1};
  }

  function remove(clip,index) {
    const ranges = rangesOf(clip).filter((_,i)=>i!==index);
    if (!Number.isInteger(index) || index<0 || index>=rangesOf(clip).length) return {reason:'请先点选要移除的小段。'};
    if (!ranges.length) return {reason:'这是候选的最后一段。要删除候选，请使用「移除整个候选」。'};
    if (ranges.reduce((sum,r)=>sum+r.end-r.start,0)<.1-tolerance) return {reason:'移除后候选至少须有 0.1 秒画面。'};
    return {ranges,selected:Math.min(index,ranges.length-1)};
  }

  const api = {rangesOf,playbackRanges,mapPieces,split,remove};
  if (typeof module === 'object' && module.exports) module.exports=api;
  else window.timelinePieces=api;
})();

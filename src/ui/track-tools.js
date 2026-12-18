'use strict';

(() => {
  function splitRanges(start, end, { point, interval, maxParts = 16, minDuration = 0.1 } = {}) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new RangeError('素材裁切范围无效。');
    }
    if (!Number.isFinite(minDuration) || minDuration <= 0) throw new RangeError('最短片段时长必须大于 0。');
    if ((point === undefined) === (interval === undefined)) throw new Error('请选择按播放位置或固定时长切片。');
    if (!Number.isSafeInteger(maxParts) || maxParts < 1) throw new RangeError('可切分段数无效。');
    if (maxParts < 2) throw new RangeError('分镜数量已达上限，无法继续切分。');

    const tolerance = Math.min(1e-9, minDuration * 1e-6);
    const shortest = minDuration - tolerance;
    if (point !== undefined) {
      if (!Number.isFinite(point) || point - start < shortest || end - point < shortest) {
        throw new RangeError(`请将播放位置移到有效范围内，分割后每段至少 ${minDuration} 秒。`);
      }
      return [{ start, end: point }, { start: point, end }];
    }

    if (!Number.isFinite(interval) || interval < shortest) {
      throw new RangeError(`每段切片时长至少 ${minDuration} 秒。`);
    }
    const duration = end - start;
    const fullParts = Math.floor(duration / interval);
    const tail = duration - fullParts * interval;
    const count = fullParts + Number(tail >= shortest);
    if (!Number.isSafeInteger(count) || count > maxParts) {
      throw new RangeError(`当前工程最多可切成 ${maxParts} 段，请增大每段时长。`);
    }
    if (count < 2) throw new RangeError('素材时长不足以按当前设置切成两段。');

    // Counting the slices first avoids walking the file in small increments.
    const ranges = [];
    let position = start;
    for (let index = 1; index <= count; index += 1) {
      const next = index === count ? end : start + index * interval;
      if (next - position < shortest || next > end) throw new RangeError('切片边界过短，请增大每段时长。');
      ranges.push({ start: position, end: next });
      position = next;
    }
    return ranges;
  }

  // Candidate order drives montage choices. A physical lane may be empty above a candidate.
  function candidateVideoLanes(shot, limit = Infinity) {
    const reserved = new Map();
    for (const clip of shot) {
      const lane = clip?.videoLane;
      if (lane === undefined) continue;
      const positions = reserved.get(lane) ?? new Set();
      if (!Number.isInteger(lane) || lane < 0 || lane >= limit || positions.has(clip.videoStart)) {
        throw new Error('分镜中的视频轨编号无效或重复。');
      }
      positions.add(clip.videoStart);
      reserved.set(lane, positions);
    }
    let next = 0;
    return shot.map(clip => {
      if (clip?.videoLane !== undefined) return clip.videoLane;
      while (reserved.has(next)) next++;
      return next++;
    });
  }

  function pinCandidateLanes(shot) {
    const lanes = candidateVideoLanes(shot);
    shot.forEach((clip, i) => { clip.videoLane = lanes[i]; });
  }

  function fitVideoSpeed(sourceSeconds, windowSeconds) {
    return sourceSeconds > 0 && windowSeconds > 0 ? sourceSeconds / windowSeconds : 1;
  }

  // A 0.1-second cut can occupy a project window of up to one day.
  const minVideoSpeed = 0.000001;

  function videoSpeedDecision(clip, target, {min=.25,max=4,choice,hasGroup=false,explicit=false}={}) {
    const length=(clip.ranges?.reduce((sum,r)=>sum+r.end-r.start,0) ?? clip.end-clip.start)
      -(clip.look?.head ?? 0)-(clip.look?.tail ?? 0);
    if (!(length>0 && target>0 && min>=minVideoSpeed && max>=min) || ![length,target,min,max].every(Number.isFinite))
      throw RangeError((typeof module==='object' && module.exports ? require('./messages-zh-cn.js') : window.editorMessages).speedPlanningErrors.invalidWindow);
    const required=clip.asset?.kind==='image' ? 1 : length/target;
    const direction=clip.asset?.kind==='image' ? null : required>max+1e-9 ? 'high' : required<min-1e-9 ? 'low' : null;
    const choices=direction==='high' ? ['trim-start','trim-end','continue'] : direction==='low' ? ['loop','hold','group'] : [];
    const result={required,direction,choices,groupAvailable:hasGroup,target};
    if (clip.speedMode==='manual' || (clip.speedMode==='legacy' && !explicit))
      return {...result,status:'protected',speed:placedVideoSpeed(clip)};
    if (direction && (!choices.includes(choice) || (choice==='group' && !hasGroup)))
      return {...result,status:'choice',speed:required};
    const speed=clip.asset?.kind==='image' ? 1 : Math.max(min,Math.min(max,required));
    return {...result,status:'ready',speed,...(direction && {strategy:choice})};
  }

  function trimmedSpeedRanges(clip,decision) {
    const ranges=clip.ranges ?? [{start:clip.start,end:clip.end}];
    const length=ranges.reduce((sum,part)=>sum+part.end-part.start,0);
    const head=clip.look?.head ?? 0, tail=clip.look?.tail ?? 0;
    let remaining=Math.min(length-head-tail,decision.target*decision.speed);
    let skip=decision.strategy==='trim-end' ? length-tail-remaining : head;
    const kept=[];
    for (const part of ranges) {
      const span=part.end-part.start;
      if (skip>=span) {skip-=span;continue;}
      const start=part.start+skip;
      const take=Math.min(part.end-start,remaining);
      if (take>0) kept.push({start,end:Math.min(part.end,start+take)});
      remaining-=take;
      if (remaining<=1e-9) break;
      skip=0;
    }
    return kept;
  }

  function applyVideoSpeedDecision(clip, decision) {
    if (decision.status!=='ready' || clip.speedMode==='manual') return false;
    let changed=clip.speed!==decision.speed || clip.speedMode!=='auto' || clip.speedOverflow!==decision.strategy;
    if (decision.strategy==='trim-start' || decision.strategy==='trim-end') {
      const ranges=trimmedSpeedRanges(clip,decision);
      if (clip.ranges?.length!==ranges.length || ranges.some((range,i)=>range.start!==clip.ranges[i].start || range.end!==clip.ranges[i].end)) {
        clip.ranges=ranges;
        changed=true;
      }
      if (clip.look?.head || clip.look?.tail) {
        const {head,tail,...look}=clip.look;
        clip.look=look;
        changed=true;
      }
    }
    clip.speed=decision.speed;
    clip.speedMode='auto';
    if (decision.strategy) clip.speedOverflow=decision.strategy;
    else delete clip.speedOverflow;
    return changed;
  }

  function placedVideoSpeed(clip) {
    if (clip.speedMode==='manual' || clip.speedOverflow)
      return clip.speed ?? 1;
    const span = clip.videoWindow ?? (clip.videoFit === 'hold' ? clip.videoDuration : undefined);
    if (!clip.autoFitSpeed || !span) return clip.speed === undefined ? 1 : clip.speed;
    const retained = clip.ranges?.reduce((seconds, r) => seconds + (r.end - r.start), 0) ?? (clip.end - clip.start);
    return fitVideoSpeed(retained - (clip.look?.head ?? 0) - (clip.look?.tail ?? 0), span);
  }

  function sampleVideoRate(rate) {
    return rate > 16 || (rate > 0 && rate < 0.0625);
  }

  function shouldRetimeVideo(asset, rate) {
    return asset?.kind === 'video' && !asset.alpha && rate >= 4 && rate <= 16;
  }

  function nativeVideoRate(rate) {
    return Number.isFinite(rate) && rate > 0 ? Math.max(.0625,Math.min(16,rate)) : 1;
  }

  // A timeline tail trim limits the edited picture without changing its shot or playback rate.
  function pictureSpan(clip, shotSpan) {
    if(clip?.videoWindow!==undefined) return clip.videoWindow;
    if (clip?.videoFit === 'hold') return clip.videoDuration;
    return Math.min(shotSpan, clip?.videoDuration ?? shotSpan);
  }

  function videoLaneCells(shots, starts, widths) {
    const lanes = [];
    shots.forEach((shot, index) => {
      candidateVideoLanes(shot).forEach((lane, candidate) => {
        const clip = shot[candidate];
        (lanes[lane] ??= []).push({clip, index, start:clip.videoStart ?? starts[index], span:pictureSpan(clip, widths[index])});
      });
    });
    return lanes;
  }

  // Saved placement times have millisecond precision. Adjacent clip edges can
  // differ in seconds yet denote the same exported frame. Join only those edges
  // on the same row, leaving overlaps, reserved gaps and full-frame gaps alone.
  function pictureCutWindows(lanes, fps) {
    const windows=new Map();
    for(const cells of lanes) {
      if(!cells?.length) continue;
      const occupied=cells.filter(({clip})=>clip.enabled!==false).concat(reservedVideoCells(cells))
        .sort((a,b)=>a.start-b.start);
      let previous, end=-Infinity;
      for(const cell of occupied) {
        if(previous?.clip && cell.clip && end<cell.start && Math.round(end*fps)===Math.round(cell.start*fps)) {
          const cut=Math.max(end,Math.min(cell.start,Math.round(cell.start*fps)/fps));
          if(cut>end) windows.set(previous.clip,{...windows.get(previous.clip),end:cut});
          if(cut<cell.start) windows.set(cell.clip,{...windows.get(cell.clip),start:cut});
        }
        if(cell.start+cell.span>=end) {
          previous=cell;end=cell.start+cell.span;
        }
      }
    }
    return windows;
  }

  // A placed clip keeps its montage owner, but covers time on the physical lane.
  function emptyVideoCells(cells, starts, widths) {
    const occupied = [...cells].sort((a, b) => a.start - b.start);
    const gaps = [];
    let next = 0, busyUntil = 0;
    starts.forEach((start, index) => {
      const end = start + widths[index];
      let cursor = Math.max(start, busyUntil);
      while (next < occupied.length && occupied[next].start < end - 1e-7) {
        const cell = occupied[next++];
        if (cell.start > cursor + 1e-7) gaps.push({index, start:cursor, span:cell.start - cursor});
        busyUntil = Math.max(busyUntil, cell.start + cell.span);
        cursor = Math.max(cursor, busyUntil);
      }
      if (cursor < end - 1e-7) gaps.push({index, start:cursor, span:end - cursor});
    });
    return gaps;
  }

  // Keep empty insertions with their owning candidate, including after the last shot.
  function reservedVideoCells(cells) {
    return cells.flatMap(({clip,index})=>(clip.videoGaps ?? []).map(gap=>({...gap,index,gap,anchor:clip})));
  }

  function normalizeVideoGaps(gaps) {
    if(!Array.isArray(gaps) || gaps.some(gap=>!Number.isFinite(gap?.start) || gap.start<0 ||
        !Number.isFinite(gap.span) || gap.span<=0 || gap.start+gap.span>Number.MAX_SAFE_INTEGER)) throw Error('视频轨空位范围无效。');
    return gaps.map(({start,span})=>({start,span}));
  }

  function videoGroupLeaders(clips,lanes=candidateVideoLanes(clips)) {
    const seen=new Set();
    return clips.filter((clip,index)=>{
      if(!clip.videoGroup) return true;
      const key=lanes[index]+'/'+clip.videoGroup;
      if(seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function candidatePreferenceOwner(shot, clip) {
    if (!clip.videoGroup) return clip;
    const lanes = candidateVideoLanes(shot);
    const lane = lanes[shot.indexOf(clip)];
    return shot.find((item,index) => item.enabled !== false && item.videoGroup === clip.videoGroup && lanes[index] === lane) ?? clip;
  }

  function clipSourceSeconds(clip) {
    if (clip?.asset?.kind === 'image') {
      return Math.max(0.1, clip.videoDuration ?? clip.matchedDuration ?? clip.end ?? 3);
    }
    const retained = clip?.ranges?.reduce((sum, r) => sum + (r.end - r.start), 0) ?? ((clip?.end ?? 0) - (clip?.start ?? 0));
    return Math.max(0, retained - (clip?.look?.head ?? 0) - (clip?.look?.tail ?? 0));
  }

  function laneBoxMembers(shot, targetClip, lane) {
    if (!targetClip || !Array.isArray(shot) || !shot.includes(targetClip)) return targetClip ? [targetClip] : [];
    if (!targetClip.videoGroup) return [targetClip];
    const lanes = candidateVideoLanes(shot);
    const resolvedLane = lane ?? lanes[shot.indexOf(targetClip)];
    const members = shot.filter((clip, index) => clip.videoGroup === targetClip.videoGroup && lanes[index] === resolvedLane);
    return members.length ? members.sort((a, b) => (a.videoStart ?? 0) - (b.videoStart ?? 0)) : [targetClip];
  }

  function proportionalBoxWindows(clips, boxStart, boxSpan, fps = 30) {
    const count = Array.isArray(clips) ? clips.length : 0;
    const minSpan = 1 / (Number.isFinite(fps) && fps > 0 ? fps : 30);
    if (!count || !Number.isFinite(boxStart) || !Number.isFinite(boxSpan) || boxSpan < count * minSpan - 1e-7) {
      throw RangeError('当前分镜时长过短，无法在同框内继续拆分片段。');
    }
    if (count === 1) return [{ clip: clips[0], start: boxStart, span: boxSpan }];
    const weights = clips.map(clip => {
      if (clip?.speedMode === 'manual' && clip?.asset?.kind === 'video') {
        return Math.max(minSpan, clipSourceSeconds(clip) / (clip.speed || 1));
      }
      return Math.max(minSpan, clipSourceSeconds(clip));
    });
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let spans = weights.map(w => totalWeight > 0 ? boxSpan * (w / totalWeight) : boxSpan / count);
    if (spans.some(s => s < minSpan)) {
      const locked = new Array(count).fill(false);
      let remainingSpan = boxSpan;
      let settled = false;
      while (!settled) {
        settled = true;
        const freeWeight = weights.reduce((sum, w, i) => locked[i] ? sum : sum + w, 0);
        const freeCount = locked.filter(v => !v).length;
        for (let i = 0; i < count; i++) {
          if (locked[i]) continue;
          const share = freeWeight > 0 ? remainingSpan * (weights[i] / freeWeight) : (freeCount > 0 ? remainingSpan / freeCount : minSpan);
          if (share < minSpan - 1e-12) {
            spans[i] = minSpan;
            locked[i] = true;
            remainingSpan = Math.max(0, remainingSpan - minSpan);
            settled = false;
          } else {
            spans[i] = share;
          }
        }
      }
    }
    let cursor = boxStart;
    return clips.map((clip, index) => {
      const start = cursor;
      const span = index === count - 1 ? Math.max(minSpan, boxStart + boxSpan - cursor) : spans[index];
      cursor += span;
      return { clip, start, span };
    });
  }

  function joinedVideoSequence(shot,focus) {
    if(!focus?.videoGroup) return [];
    const variants=shot.filter(clip=>Boolean(clip.mirror)===Boolean(focus.mirror));
    const lanes=candidateVideoLanes(variants);
    const lane=lanes[variants.indexOf(focus)];
    return variants.filter((clip,i)=>clip.enabled!==false && clip.videoGroup===focus.videoGroup && lanes[i]===lane)
      .sort((a,b)=>a.videoStart-b.videoStart);
  }

  // Solo monitors a physical video track. Distinct placements on that track
  // play in time order even when their montage alternatives share one owner.
  function soloLaneSequence(shot, focus, controls, shotSpan) {
    if (focus?.videoStart === undefined || !controls || (focus.videoLane !== undefined && !controls['vis' + focus.videoLane]?.solo)) return [];
    const variants = shot.filter(clip => Boolean(clip.mirror) === Boolean(focus.mirror));
    const lanes = candidateVideoLanes(variants);
    const lane = lanes[variants.indexOf(focus)];
    if (!controls['vis' + lane]?.solo) return [];
    const sequence = variants.filter((clip, i) => lanes[i] === lane && clip.enabled !== false && clip.videoStart !== undefined)
      .sort((a, b) => a.videoStart - b.videoStart);
    if (sequence.length < 2 || !sequence.includes(focus) || !sequence.some(clip => clip.videoFit === 'hold')) return [];
    let end = 0;
    for (const clip of sequence) {
      const span = pictureSpan(clip, shotSpan ?? clip.shotDuration ?? clip.videoDuration ?? clip.duration);
      if (!(span > 0) || clip.videoStart < end - 1e-7) return [];
      end = clip.videoStart + span;
    }
    return sequence;
  }

  function usesPlacedVideoSource(clip, voicePriority) {
    return !voicePriority && clip?.asset?.kind === 'video' && clip.videoStart !== undefined
      && clip.videoDuration !== undefined && clip.matchedDuration === undefined;
  }
  function normalizeTimelineMarkers(rows, errors) {
    if (!Array.isArray(rows) || rows.length > 2000) throw new Error(errors.count);
    const ids = new Set();
    return Array.from(rows, row => {
      if (typeof row?.id !== 'string' || !/^[\w-]{1,64}$/.test(row.id) || ids.has(row.id)) throw new Error(errors.id);
      if (!Number.isFinite(row.time) || row.time < 0) throw new Error(errors.time);
      if (typeof row.name !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(row.name)) throw new Error(errors.name);
      const name = row.name.trim();
      if (!name.length || name.length > 100) throw new Error(errors.name);
      ids.add(row.id);
      return {id:row.id, name, time:row.time};
    });
  }

  const tools = { normalizeTimelineMarkers, splitRanges, candidateVideoLanes, pinCandidateLanes, minVideoSpeed, fitVideoSpeed, videoSpeedDecision, applyVideoSpeedDecision, placedVideoSpeed, sampleVideoRate, shouldRetimeVideo, nativeVideoRate, pictureSpan, videoLaneCells, emptyVideoCells,
    pictureCutWindows, reservedVideoCells, normalizeVideoGaps, videoGroupLeaders, candidatePreferenceOwner, clipSourceSeconds, laneBoxMembers, proportionalBoxWindows, joinedVideoSequence, soloLaneSequence, usesPlacedVideoSource };
  if (typeof module === 'object' && module.exports) module.exports = tools;
  else Object.assign(window, tools);
})();

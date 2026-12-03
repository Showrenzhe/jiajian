'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {mapPieces,split,remove,playbackRanges} = require('../src/ui/timeline-pieces.js');

function sample(ranges=[{start:0,end:2}]) {
  const clip={start:0,end:2,asset:{kind:'video',fps:24},ranges};
  let time=2;
  const entries=playbackRanges(ranges).map(range=>{
    const start=time;
    time+=range.end-range.start;
    return {pictureOwner:clip,start,end:time,source:range.start,rate:1,visual:true};
  });
  return {clip,slot:{start:2,span:time-2},entries};
}

test('相邻切点只改变剪辑段列表，允许单帧小段且不会重复切同一帧',()=>{
  const {clip,slot,entries}=sample();
  const mapped=mapPieces(clip,slot,entries);
  assert.ok(split(clip,mapped,2,24).reason);
  assert.ok(split(clip,mapped,4,24).reason);
  const a=split(clip,mapped,3,24);
  clip.ranges=a.ranges;
  const b=mapPieces(clip,slot,entries);
  assert.ok(split(clip,b,3,24).reason);
  const c=split(clip,b,3+1/24,24);
  assert.equal(c.selected,2);
  assert.equal(c.ranges.length,3);
  assert.deepEqual(playbackRanges(c.ranges),[{start:0,end:2}]);
  clip.ranges=c.ranges;
  assert.deepEqual(remove(clip,1).ranges,[{start:0,end:1},{start:1+1/24,end:2}]);
  clip.ranges=[{start:0,end:2}];
  assert.ok(remove(clip,0).reason);
});

test('保留段直接使用实际播放映射，拒绝缺源、叠帧、循环、冻结和不能对应的工程帧',()=>{
  const {clip,slot,entries}=sample([{start:0,end:1},{start:1.25,end:2}]);
  assert.deepEqual(mapPieces(clip,slot,entries).pieces.map(p=>p.start),[2,3]);
  for(const flag of [{cycle:1},{loop:true},{rate:0},{mediaEnd:3},{source:.25},{visual:false}]) {
    assert.ok(mapPieces(clip,slot,[{...entries[0],...flag},entries[1]]).reason);
  }
  clip.asset.vfr=true;
  assert.ok(mapPieces(clip,slot,entries).reason);
  delete clip.asset.vfr;
  const s=sample([{start:0,end:1},{start:.75,end:1.75}]);
  assert.ok(mapPieces(s.clip,s.slot,s.entries).reason);
  const t=sample();
  t.clip.asset.fps=25;
  assert.ok(split(t.clip,mapPieces(t.clip,t.slot,t.entries),2+1/24,24).reason);
});

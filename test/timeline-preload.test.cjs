'use strict';

const assert=require('node:assert/strict');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {test}=require('node:test');
const {createTimelinePreload}=require('../src/ui/timeline-preload.js');
const {sourceAt}=require('../src/ui/draft-transport.js');

function picture(id,start,rate=1) {
  return {asset:{id,kind:'video'},lane:'picture',visual:true,start,end:start+1,source:.5,rate};
}
function setup() {
  const jobs=[],live=new Set();
  const preload=createTimelinePreload({
    rateFor:e=>e.rate>=4 ? e.rate : 1,
    priority:e=>e.order ?? 0,
    prepare(asset,rate) {
      const job=Promise.withResolvers();
      jobs.push({...job,id:asset.id,rate});
      return job.promise;
    },
    decode(entry,source) {
      const item={asset:entry.asset,source};
      live.add(item);
      assert.ok(live.size<=2);
      return item;
    },
    seek(entry,item,time) {item.seek=time;},
    release(item) {assert.ok(live.delete(item));},
  });
  return {preload,jobs,live};
}

test('opening a timeline warms its current and next decoders and completes distant speed variants serially',async()=>{
  const {preload,jobs,live}=setup();
  const a=picture('a',0), b=picture('b',1,5.67), c=picture('c',2,24);
  preload.update([a,b,{...c,visual:false},c],1.4,true);
  assert.deepEqual([...live].map(item=>[item.asset.id,item.seek]),[['b',1.4],['c',2]]);
  for(const [index,id,rate] of [[0,'b',5.67],[1,'c',24],[2,'a',1]]) {
    assert.equal(jobs.length,index+1);
    assert.deepEqual([jobs[index].id,jobs[index].rate],[id,rate]);
    jobs[index].resolve({url:id,sourceScale:rate});await nextTurn();
  }
  const ready=[...live].find(item=>item.asset===b.asset);
  assert.equal(preload.take({...b}),ready,'rebuilt playback plan uses the decoded node');
  assert.equal(preload.source(b).sourceScale,5.67);
  live.delete(ready); // ownership transferred to playback
  preload.update([a,b,c],3,true);
  assert.deepEqual([...live].map(item=>item.asset.id).sort(),['a','b']);
  assert.equal(jobs.length,3);
});

test('a pending preparation cannot reinsert clips after a change of rate, source or project',async()=>{
  const {preload,jobs,live}=setup();
  const a=picture('a',0,4), b=picture('b',1,6), newA=picture('a',0,8);
  preload.update([a,b],0,true);
  preload.update([newA],0,true);
  jobs[0].resolve({url:'old'});
  await nextTurn();
  assert.deepEqual(jobs.map(job=>[job.id,job.rate]),[['a',4],['a',8]]);
  assert.equal(preload.source(newA),undefined);
  assert.ok([...live].every(item=>item.asset===newA.asset));
  preload.clear();
  jobs[1].resolve({url:'stale'});await nextTurn();
  assert.equal(live.size,0);
  assert.equal(preload.source(newA),undefined);
});

test('a playhead on overlapping tracks warms the visible picture and the underlying picture at the next cut',()=>{
  const {preload,jobs,live}=setup();
  const base={...picture('base',0),end:60};
  const old=picture('old',10), middle=picture('middle',20);
  const top={...picture('top',50,5.67),end:55,order:1};
  preload.update([base,old,middle,top],52,true);
  assert.deepEqual([...live].map(item=>[item.asset.id,item.seek]),[['top',52],['base',55]]);
  assert.equal(jobs[0].id,'top');
});

test('preloading and playback map the second loop through the same trimmed source intervals',()=>{
  const entry={source:10,rate:2,cycle:3,cycleParts:[{start:10,sourceDuration:1},{start:20,sourceDuration:2}]};
  const item={targetSet:true,cycleIndex:2};
  assert.equal(sourceAt(entry,2.25),20.5);
  assert.equal(sourceAt(entry,2.25,item),20.5);
  assert.deepEqual(item,{targetSet:false,cycleIndex:3});
});

test('a cut between retimed proxy frames never reveals the pre-trim frame',()=>{
  const entry={source:1,rate:20};
  assert.equal(sourceAt(entry,0),1);
  const seek=sourceAt(entry,0,undefined,{sourceScale:20,fps:30})/20;
  assert.ok(seek>2/30 && seek<2/30+.001);
});

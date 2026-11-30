'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const { saveProject } = require('../src/project-format.cjs');
const { inspectAsset } = require('../src/media.cjs');
const { ffmpeg } = require('./fixtures.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jiajian-placed-cuts-'));
app.setPath('userData', root);
app.setPath('sessionData', root);

async function check() {
  const catalog = new Map();
  for (const color of ['red', 'blue', 'lime']) {
    const file = path.join(root, color + '.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=' + color + ':s=960x540:r=30:d=4',
      '-threads', '2', '-c:v', 'libx264', '-preset', 'ultrafast', file]);
    catalog.set(color, await inspectAsset(file, 'video'));
  }
  // Legacy 60 fps placements store milliseconds. Frame 104 falls between
  // 1.733 and 1.734 seconds. Frame 670 falls in another such seam.
  // The fourth and fifth shots are preceded by genuine six- and one-frame gaps.
  function placed(id, start, end, videoStart, videoDuration) {
    return [{id, start, end, videoStart, videoDuration, videoFollowsShot:true,
      videoFit:'hold', speed:(end - start) / videoDuration, speedMode:'auto', autoFitSpeed:true}];
  }
  const shots = [placed('red', 0, 2.686071, 0, 1.733),
    placed('blue', 0, 3.468, 1.734, 2.066),
    placed('lime', 1.734322, 3.351911, 3.8, 1),
    placed('red', 0, 1, 4.9, 1),
    placed('blue', 0, 2.083, 5.9+1/60, 2.1-1/60),
    placed('red', .2, 2, 8, 1.65),
    placed('lime', 1.11728, 3.601978, 9.65, 1.516),
    placed('blue', .2, 2.782962, 11.167, 1.749)];
  const project = path.join(root, '倍速分镜.sdworkbench');
  await saveProject(project, {shots, shotSettings:shots.map(([clip])=>({duration:clip.videoDuration})),
    timelineMarkers:[{id:'cut',name:'第七镜尾',time:11.166}],
    proxyEnabled:true, ratio:'16:9', resolution:720, fps:60, fit:'fit', keepAudio:false,
    unordered:false, useOriginal:true, useMirrors:false, count:1, priority:'picture', musicIds:[],
    musicVolume:50, backgroundColor:'#000000'}, catalog);
  const win = await launchDesktop({show:false, dataDirectory:path.join(root,'profile'),
    dialogs:{async showOpenDialog(){return {canceled:false,filePaths:[project]};}}});
  const wc = win.webContents, frames = [], failures = [], counts = {};
  wc.setAudioMuted(true);
  wc.setBackgroundThrottling(false);
  win.setContentSize(1360,900);
  const read = code => wc.executeJavaScript(code, true).catch(error=>{throw new Error(code,{cause:error});});
  let subscribed = false;
  async function waitFor(check, label) {
    for (const until = Date.now() + 15000; Date.now() < until;) {
      if (await check()) return;
      await delay(15);
    }
    throw new Error('Timed out waiting for ' + label + ' ' + JSON.stringify(frames.slice(-4)));
  }
  function record(label, batch, allowed) {
    const colors = {};
    for (const frame of batch) colors[frame.color] = (colors[frame.color] || 0) + 1;
    counts[label] = {frames:batch.length, colors,firstRGB:batch[0]?.rgb};
    if (batch.length < 2 || batch.some(frame=>!allowed.includes(frame.color))) failures.push(label);
  }
  try {
    await read("document.querySelector('#home-open-project').click()");
    await waitFor(()=>read('!!document.querySelector(\'.sequence-video [data-drop-shot="3"]\')'), 'project timeline');
    await read("document.querySelector('.sequence-video [data-drop-shot]').click()");
    const coords = await read(`(() => {
      const tag=document.createElement('div');
      Object.assign(tag.style,{position:'fixed',top:0,left:0,width:'6px',height:'6px',zIndex:2147483647,pointerEvents:'none'});
      document.body.append(tag);
      let counter=0;
      function tick() {
        const ms=Math.round(timeline.playheadTime*1000);
        tag.style.backgroundColor='rgb('+((counter++%128)+50)+','+((ms>>8)&255)+','+(ms&255)+')';
        requestAnimationFrame(tick);
      }
      tick();
      const rect=document.querySelector('.preview-stage').getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,x:rect.left+rect.width*.38,y:rect.top+rect.height*.38};
    })()`);
    wc.beginFrameSubscription(false, image => {
      const {width,height} = image.getSize();
      const pixel = (x,y) => image.crop({x:Math.round(x*width/coords.width),
        y:Math.round(y*height/coords.height),width:1,height:1}).toBitmap();
      const [b,g,r] = pixel(coords.x,coords.y);
      const [low,high] = pixel(2,2);
      const color = r>140 && g<80 && b<80 ? 'red' : b>140 && g<80 && r<80 ? 'blue'
        : g>140 && r<80 && b<80 ? 'lime' : Math.max(r,g,b)<20 ? 'empty' : 'other';
      frames.push({head:(high*256+low)/1000,color,rgb:[r,g,b]});
    });
    subscribed = true;
    // A timeline marker uses the normal paused-ruler scrub path. It stores
    // millisecond times, so this lands just before project frame 670.
    await read("document.querySelector('[data-timeline-marker]').click()");
    await waitFor(()=>read('Math.abs(timeline.playheadTime-11.166)<.0001'), 'reported edit on the ruler');
    await waitFor(()=>read("document.querySelector('#preview-hint').checkVisibility() || (document.querySelector('#preview').readyState>=2 && !document.querySelector('#preview').seeking)"), 'paused source monitor');
    const markerFrom = frames.length;
    await waitFor(()=>frames.length>=markerFrom+7, 'paused marker compositor samples');
    record('paused ruler at shot 7 tail',frames.slice(-3),['lime']);
    if(await read("document.querySelector('#preview-hint').checkVisibility()")) failures.push('paused ruler entered the empty state');
    await read("document.querySelector('.sequence-video [data-drop-shot]').click()");
    const play = () => read("document.querySelector('#timeline-play').click()");
    const seek = at => read('timeline.seekDraft(' + at + ')');
    async function settled(at) {
      await seek(at);
      // An isolated profile builds its proxy on first use. Wait for the active
      // decoder to settle; a genuine gap has no main picture to wait for.
      await waitFor(()=>read(`(() => {
        const video=document.querySelector('.draft-transport-preview:not([hidden]) video.draft-main:not([hidden])');
        return !video || (video.readyState>=2 && !video.seeking);
      })()`), 'decoder at ' + at);
      const from = frames.length;
      await waitFor(()=>frames.slice(from).filter(f=>Math.abs(f.head-at)<.002).length>=7, 'compositor at ' + at);
      return frames.slice(-3);
    }
    await play();
    await waitFor(()=>read('timeline.isDraftPlaying() && timeline.playheadTime>.25'), 'transport');
    await play();
    record('red before first cut', await settled(1.7), ['red']);
    record('frame 104 at rounded edit', await settled(104/60), ['blue']);
    record('blue after first cut', await settled(1.77), ['blue']);
    record('nonzero source in third shot', await settled(4.15), ['lime']);
    record('six-frame intentional gap', await settled(4.85), ['empty']);
    record('picture following intentional gap', await settled(5.1), ['red']);
    record('one-frame intentional gap', await settled(5.9+.5/60), ['empty']);
    record('picture following one-frame gap', await settled(6), ['blue']);
    record('shot 7 before reported cut', await settled(11.14), ['lime']);
    record('reported frame 670', await settled(670/60), ['blue']);
    record('shot 8 after reported cut', await settled(11.2), ['blue']);
    for (const quality of ['original','proxy']) {
      await settled(.3);
      await read("{const selector=document.querySelector('#player-quality'); selector.value=" + JSON.stringify(quality)
        + "; selector.dispatchEvent(new Event('change'));}");
      await waitFor(()=>frames.slice(-3).every(f=>f.color==='red'), quality + ' ready');
      await play();
      await waitFor(()=>read('timeline.isDraftPlaying() && timeline.playheadTime>.55'), quality + ' playback');
      assert.equal(await read('timeline.draftState().proxy'), quality==='proxy', 'display actual ' + quality + ' source');
      const from = frames.length;
      await waitFor(()=>read('timeline.playheadTime>4.45'), quality + ' both cuts');
      await play();
      const batch = frames.slice(from).filter(f=>f.head>=.5 && f.head<4.5);
      record(quality + ' running cuts', batch, ['red','blue','lime']);
      assert.ok(['red','blue','lime'].every(color=>batch.some(frame=>frame.color===color)), 'observe all three shots');
    }
    await settled(2.0);
    await play();
    await waitFor(()=>read('timeline.isDraftPlaying() && timeline.playheadTime>2.2'), 'mid-shot playback');
    const toggleStart = frames.length;
    await read("{const selector=document.querySelector('#player-quality');selector.value='original';selector.dispatchEvent(new Event('change'));}");
    await waitFor(()=>read('timeline.playheadTime>2.7'), 'quality switch retained playback');
    await play();
    record('running quality switch on second shot',frames.slice(toggleStart),['blue']);
    console.log(JSON.stringify(counts));
    assert.deepEqual(failures, [], 'unexpected monitor pixels');
  } finally {
    if (subscribed) wc.endFrameSubscription();
    win.destroy();
  }
}
check().then(()=>app.exit(0), error=>{console.error(error);app.exit(1);});


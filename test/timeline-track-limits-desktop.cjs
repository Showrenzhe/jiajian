'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {app}=require('electron');
const {launchDesktop}=require('../src/desktop.cjs');
const {saveProject}=require('../src/project-format.cjs');
const {inspectAsset}=require('../src/media.cjs');
const {ffmpeg}=require('./fixtures.cjs');
const {clickVisible}=require('./desktop-input.cjs');
app.disableHardwareAcceleration();
async function check() {
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'jiajian-track-limits-'));
  const video=path.join(root,'四秒画面.mp4'),audio=path.join(root,'整段口播.wav');
  await ffmpeg(['-f','lavfi','-i','color=teal:s=160x90:r=24:d=4','-threads','2','-c:v','libx264',video]);
  await ffmpeg(['-f','lavfi','-i','sine=frequency=400:duration=0.3',audio]);
  const catalog=new Map([['v',await inspectAsset(video,'video')],['a',await inspectAsset(audio,'audio')]]);
  const clip=()=>({id:'v',start:0,end:4});
  const config={ratio:'16:9',resolution:720,fps:24,fit:'fit',keepAudio:false,unordered:false,useOriginal:true,useMirrors:false,
    count:1,priority:'picture',musicVolume:30,musicIds:[],narrationId:'a',extraWholeTracks:Array.from({length:249},()=>({narrationId:'a'})),
    shots:[Array.from({length:100},clip),[clip()]]};
  const project=path.join(root,'近限工程.jiajian');
  await saveProject(project,config,catalog);
  await assert.rejects(saveProject(path.join(root,'超口播.jiajian'),{...config,extraWholeTracks:[...config.extraWholeTracks,{narrationId:'a'}]},catalog),/整段口播/);
  await assert.rejects(saveProject(path.join(root,'超画面.jiajian'),{...config,shots:[[...config.shots[0],clip()]]},catalog),/分镜|候选/);
  const win=await launchDesktop({show:false,dataDirectory:path.join(root,'profile'),dialogs:{showOpenDialog:async()=>({canceled:false,filePaths:[project]})}});
  win.setContentSize(1400,900);const wc=win.webContents;wc.setBackgroundThrottling(false);wc.debugger.attach();
  const read=js=>wc.executeJavaScript(js,true);
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  async function wait(test,label) {for(const stop=Date.now()+20000;Date.now()<stop;) {if(await read(test))return;await delay(50);}throw Error(label+' '+await read(q('#notice')+'.textContent'));}
  try{
    await read(q('#home-open-project')+'.click()');
    const lastCandidate='[data-move-candidate][data-drop-shot="0"][data-candidate-index="99"]',lastVoice='[data-lane-key="whole249"] [data-voice-row="249"]';
    await wait('!!'+q(lastVoice)+' && !!'+q(lastCandidate),'显示第100条候选与第250条口播');
    await clickVisible(wc,lastCandidate);
    await wait(q(lastCandidate)+'.classList.contains("sequence-marked")','尾部候选可选');
    const candidateScroll=await read(q('#timeline-tracks-panel')+'.scrollTop');
    const ruler='.sequence-ruler .sequence-content';
    await read(q('#timeline-fit')+'.click()');
    await delay(100);
    const pt=await read('(()=>{const r='+q(ruler)+'.getBoundingClientRect();return {x:r.left+1,y:r.top+r.height/2}})()');
    for(const type of ['mousePressed','mouseReleased']) await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type,...pt,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
    await wait(q('#player-duration')+'.textContent==="00:00:08:00" && '+q(lastCandidate)+'.classList.contains("sequence-marked")','时间尺零秒回到八秒工程并保留选中项');
    const videoTitle=await read(q('.add-candidate')+'.title');
    const voiceTitle=await read(q('#add-whole-track')+'.title');
    assert.match(videoTitle,/100/);assert.match(voiceTitle,/250/);
    assert.ok(await read(q('.add-candidate')+'.disabled && '+q('#add-whole-track')+'.disabled'));
    await clickVisible(wc,lastVoice);
    await wait(q(lastVoice)+'.classList.contains("sequence-marked")','尾部整段轨可选');
    const voiceScroll=await read(q('#timeline-tracks-panel')+'.scrollTop');
    assert.ok(candidateScroll>0 && voiceScroll>candidateScroll);
    const result={movieSeconds:4,projectSeconds:8,candidates:100,wholeTracks:250,candidateScroll,voiceScroll,videoTitle,voiceTitle};
    if(process.env.JIAJIAN_LIMITS_EVIDENCE) await fs.writeFile(process.env.JIAJIAN_LIMITS_EVIDENCE,JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } finally{wc.debugger.detach();}
}
check().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});

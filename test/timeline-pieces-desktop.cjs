'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const {setTimeout:delay} = require('node:timers/promises');
const {app} = require('electron');
const {launchDesktop} = require('../src/desktop.cjs');
const {inspectAsset,exportBatch} = require('../src/media.cjs');
const {saveProject,loadProject} = require('../src/project-format.cjs');
const {createPreviewBatch} = require('../src/preview-plans.cjs');
const {ffmpeg} = require('./fixtures.cjs');
app.disableHardwareAcceleration();

async function run() {
  const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'jiajian-piece-'));
  app.setPath('userData',path.join(tmp,'electron'));
  const evidence=process.env.JIAJIAN_PIECES_EVIDENCE;
  const dest=path.resolve(evidence ?? tmp);
  const source=path.join(dest,'素材');
  await fs.mkdir(source,{recursive:true});
  const catalog=new Map(),colors=['steelblue','orange','navy','green','teal','gold'];
  const variants=['1A','1B','2A','2B','3A','3B'];
  const labels=['拿起开关','按一下','看灯亮了'];
  for(const [i,id] of variants.entries()) {
    const filepath=path.join(source,id+'.mp4');
    const marked=id==='2A'?",drawbox=color=magenta:t=fill:enable='between(n,24,29)'":'';
    await ffmpeg(['-y','-f','lavfi','-i','color='+colors[i]+':s=320x180:r=24:d=2'+marked,'-c:v','libx264','-threads','2',filepath]);
    catalog.set(id,await inspectAsset(filepath,'video'));
  }
  for(const [i,id] of ['01','02','03'].entries()) {
    const voice=evidence?path.join(dest,'口播',id+'.wav'):path.join(source,id+'.wav');
    if(!evidence) await ffmpeg(['-y','-f','lavfi','-i','sine=frequency='+(360+180*i)+':duration=0.65','-c:a','pcm_s16le',voice]);
    catalog.set(id,await inspectAsset(voice,'audio'));
  }
  const group=i=>variants.slice(i*2,i*2+2).map(id=>({id,start:0,end:2,...(id==='2A' && {matchedDuration:2,layers:[{kind:'text',text:'2A 专属',x:.2,y:.2,start:0,end:1.5,fontSize:30}]})}));
  const config={ratio:'16:9',resolution:720,fps:24,fit:'fit',keepAudio:false,unordered:false,useOriginal:true,useMirrors:false,
    count:8,musicVolume:40,priority:'picture',shots:[0,1,2].map(group),shotSettings:labels.map(name=>({name})),
    narrationMode:'segmented',segmentNarrationIds:[['01'],['02'],['03']],musicIds:[],
    generatedCaptions:Object.fromEntries(['01','02','03'].map((id,i)=>[id,{name:labels[i],cues:[{start:0,end:700,text:labels[i]}]}])),
    script:{title:'开关',mode:'segmented',tab:'narration',segmented:labels.map(dialogue=>({dialogue,note:''})),whole:[],textGroups:[]},
    packaging:{global:[{kind:'text',text:'开关演示',x:.8,y:.12,start:0,end:.7,fontSize:30}]}};
  const baseline=path.join(dest,'01 六帧剪辑起点.jiajian'),pure=path.join(tmp,'两刀.jiajian'),edited=path.join(dest,'02 六帧剪除完成.jiajian');
  const legacy=process.env.JIAJIAN_PIECES_LEGACY_WRITER;
  const writer=legacy ? require(path.resolve(legacy)).saveProject : saveProject;
  await writer(baseline,config,catalog,{overwrite:true});
  const originalBytes=await fs.readFile(baseline);
  const sourceVersion=JSON.parse(originalBytes).version;
  if(legacy) assert.equal(sourceVersion,2);
  const opens=[baseline,edited],saves=[pure,edited];
  const win=await launchDesktop({show:false,dataDirectory:path.join(tmp,'profile'),dialogs:{
    showOpenDialog:async()=>({canceled:false,filePaths:[opens.shift()]}),
    showMessageBox:async(_win,options)=>{assert.equal(options.title,'替换工程文件');return {response:1};},
    showSaveDialog:async()=>({canceled:false,filePath:saves.shift()})}});
  win.setContentSize(1440,900);
  const wc=win.webContents;wc.setBackgroundThrottling(false);wc.debugger.attach();
  const read=js=>wc.executeJavaScript(js,true);
  const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const ruler='.sequence-ruler .sequence-content',a='.sequence-video [data-move-candidate][data-drop-shot="1"][data-candidate-index="0"]';
  const b=a.replace('index="0"','index="1"');
  const scale='parseFloat('+q(ruler)+'.style.getPropertyValue("--timeline-second"))';
  const cursor='(('+q('.sequence-cursor')+'.getBoundingClientRect().left+'+q('.sequence-cursor')+'.offsetWidth/2-'+q(ruler)+'.getBoundingClientRect().left)/'+scale+')';
  const count='(document.querySelectorAll('+JSON.stringify(a+' .timeline-piece')+').length || Number(Boolean('+q(a+'[data-single-piece]')+')))';
  const notice=q('#notice')+'.textContent';
  const send=(type,data)=>wc.debugger.sendCommand('Input.'+type,data);
  const events=[];
  async function wait(check,label) {
    for(const until=Date.now()+7000;Date.now()<until;) {
      if(await read(check)) return;
      await delay(35);
    }
    throw Error(label+' '+JSON.stringify(await read('['+notice+','+count+',document.activeElement?.outerHTML.slice(0,350),'+q('dialog:modal')+'?.textContent?.slice(0,160)]')));
  }
  async function click(selector){await read(q(selector)+'.click()');}
  async function clickAt(selector,t) {
    const point=await read('(async()=>{const e='+q(selector)+'; e.scrollIntoView({block:"nearest",inline:"nearest"});await new Promise(requestAnimationFrame);const r=e.getBoundingClientRect(),x='+q(ruler)+'.getBoundingClientRect().left+'+scale+'*'+t+',y=r.top+r.height*.70,hit=document.elementFromPoint(x,y);return {x,y,ok:e.contains(hit),hit:hit?.outerHTML.slice(0,220)}})()');
    if(!point.ok) throw Error('应命中目标 '+selector+' '+JSON.stringify(point)+' '+JSON.stringify(await read('({mode:document.querySelector(".app-frame").dataset.mode,dialog:document.querySelector("dialog:modal")?.textContent?.slice(0,90),view:document.querySelector("#timeline-view").value,rect:document.querySelector("#timeline-clock").getBoundingClientRect().toJSON(),notice:'+notice+'})')));
    for(const type of ['mousePressed','mouseReleased']) await send('dispatchMouseEvent',{type,x:point.x,y:point.y,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
  }
  async function key(key,code,vk,modifiers=0) {
    for(const type of ['rawKeyDown','keyUp']) await send('dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers});
  }
  async function checkpoint(name) {
    events.push({name,seconds:+(await read(cursor)).toFixed(4),pieces:await read(count),
      selected:await read(q(a+' .timeline-piece-active')+'?.dataset.pieceIndex ?? null')});
    if(evidence) await delay(450);
  }
  const frames=[];let recording=false;
  async function capture() {
    while(recording) {
      const time=performance.now();
      const file=path.join(tmp,'frame-'+String(frames.length).padStart(5,'0')+'.jpg');
      const shot=await wc.capturePage();
      if(!shot.isEmpty()) {await fs.writeFile(file,shot.toJPEG(77));frames.push({time,file});}
      await delay(90);
    }
  }
  let captureTask;
  const cuts=async(n,label)=>wait(count+'==='+n,label);
  const select=async(selector,t)=>{await clickAt(selector,t);await wait(q(selector)+'.matches(".sequence-marked.sequence-selected")','重绘后片身仍是当前所选候选');};
  try {
    await click('#home-open-project');await wait('!!'+q(a)+' && '+scale+'>0','打开三镜工程');
    await click('#timeline-fit');await delay(200);
    if(evidence){recording=true;captureTask=capture();}
    await clickAt(ruler,1.9);await key(' ','Space',32);
    await wait(q('#timeline-play')+'.ariaPressed==="true"','播放第 2 镜口播');
    await wait(cursor+'>2.35','播放到第二句');await key('k','KeyK',75);
    await wait(q('#timeline-play')+'.ariaPressed==="false"','暂停口播');
    await checkpoint('播放至第二镜按一下后暂停');
    await clickAt(ruler,3);await wait('Math.abs('+cursor+'-3)<.026','定位分镜二');
    await select(b,2.4);await wait('Math.abs('+cursor+'-3)<.026','切换同镜候选后工程位置');
    await checkpoint('选中 2B，保持 3 秒');
    await select(a,2.5);await wait('Math.abs('+cursor+'-3)<.026','原位切回 2A');
    await checkpoint('原位选中 2A');
    await key('b','KeyB',66,2);await cuts(2,'第一刀');await checkpoint('在第 72 帧分割');
    await clickAt(ruler,3.25);await key('b','KeyB',66,2);await cuts(3,'第二刀');await checkpoint('在第 78 帧分割');
    await click('#save-project');await wait(notice+'.includes("工程已保存")','保存两刀工程');
    await select(a,3.125);await wait(q(a+' .timeline-piece-active')+'?.dataset.pieceIndex==="1"','选中中间六帧');
    await checkpoint('选中中间六帧');
    await key('Delete','Delete',46);await cuts(2,'去掉六帧');await checkpoint('移除中间段');
    for(const [n,label] of [[3,'去段'],[2,'第二刀'],[1,'第一刀']]) {
      await key('z','KeyZ',90,2);await cuts(n,'撤销 '+label);await checkpoint('撤销 '+label);
    }
    for(const [n,label] of [[2,'第一刀'],[3,'第二刀'],[2,'去段']]) {
      await key('z','KeyZ',90,10);await cuts(n,'重做 '+label);await checkpoint('重做 '+label);
    }
    await click('#save-project');await wait(notice+'.includes("工程已保存")','保存去段工程');
    await click('#open-project');await wait(notice+'.includes("已打开工程")','重新打开工程');await cuts(2,'重开保留两段');
    await wait(q(ruler)+'.getBoundingClientRect().height>1 && '+q(a)+'.getBoundingClientRect().height>8','重开后时间线可见');
    await click('#timeline-fit');await delay(250);
    await clickAt(ruler,3);await select(a,2.5);
    const edge=a+' .timeline-piece:first-child [data-piece-edge="start"]';
    async function trim(cancel) {
      const p=await read('(()=>{const e='+q(edge)+',r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+.8*r.height;return {x,y,ok:e.contains(document.elementFromPoint(x,y))}})()');
      assert.ok(p.ok,'可直接拖动的入点');
      const start=Number(await read(scale));
      const pointer=(type,x)=>send('dispatchMouseEvent',{type,x,y:p.y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1,modifiers:1});
      await pointer('mousePressed',p.x);await pointer('mouseMoved',p.x+start*.25);
      if(cancel) await key('Escape','Escape',27);
      await pointer('mouseReleased',p.x+start*.25);
      await wait(q(a+' .timeline-piece')+'.title.includes('+JSON.stringify(cancel?'0.000':'0.250')+')',cancel?'取消修剪':'提交修剪');
      await checkpoint(cancel?'Esc 取消拖边修剪':'拖入点六帧提交');
    }
    await trim(true);await trim(false);
    await key('z','KeyZ',90,2);await wait(q(a+' .timeline-piece')+'.title.includes("0.000")','撤销边缘修剪');
    events.push(await read('(()=>{const r='+q(ruler)+'.getBoundingClientRect(),h='+q('#timeline-clock')+'.getBoundingClientRect(),tab='+q('#timeline-tracks-tab')+'.getBoundingClientRect(),tool='+q('#timeline-piece-split')+'.getBoundingClientRect();return {name:"时间线几何",origin:r.left,headerWidth:r.left-h.left,rulerHeight:r.height+parseFloat(getComputedStyle(document.querySelector(".sequence-ruler")).borderBottomWidth),tabBottom:tab.bottom,toolTop:tool.top}})()'));

  } finally {recording=false;await captureTask;}
  if(frames.length>1) {
    const list=path.join(tmp,'capture.ffconcat');
    const lines=['ffconcat version 1.0'];
    frames.forEach((frame,i)=>{
      const seconds=((frames[i+1]?.time??(frame.time+120))-frame.time)/1000;
      lines.push("file '"+path.basename(frame.file)+"'","duration "+seconds.toFixed(3));
    });
    lines.push("file '"+path.basename(frames.at(-1).file)+"'");
    await fs.writeFile(list,lines.join('\n'));
    await ffmpeg(['-y','-f','concat','-safe','0','-i',list,'-vf','fps=12,format=yuv420p','-c:v','libx264','-threads','2','-preset','veryfast','-crf','24',path.join(dest,'真实窗口操作（无声）.mp4')]);
  }
  const original=await loadProject(baseline),twoCuts=await loadProject(pure),final=await loadProject(edited);
  assert.deepEqual(twoCuts.config.shots[1][0].ranges,[{start:0,end:1},{start:1,end:1.25},{start:1.25,end:2}]);
  assert.equal(twoCuts.config.shots[1][0].matchedDuration,2);
  assert.deepEqual(final.config.shots[1][0].ranges,[{start:0,end:1},{start:1.25,end:2}]);
  assert.equal(final.config.shots[1][0].matchedDuration,undefined);
  assert.deepEqual(final.config.shots.map(row=>row.length),[2,2,2]);
  const voiceFiles=project=>project.config.segmentNarrationIds.map(row=>row.map(id=>project.assets.get(id).path));
  assert.deepEqual(voiceFiles(final),voiceFiles(original));
  assert.deepEqual(final.config.packaging.global,original.config.packaging.global);
  assert.deepEqual(final.config.shots[1][0].layers,original.config.shots[1][0].layers);
  assert.equal(final.config.shots[1][1].layers,undefined);
  const cueText=project=>project.config.segmentNarrationIds.map(([id])=>project.config.generatedCaptions[id].cues.map(c=>c.text));
  assert.deepEqual(cueText(final),labels.map(label=>[label]));
  assert.deepEqual(await fs.readFile(baseline),originalBytes);

  async function exportOne(project,choice,mov) {
    const batch=createPreviewBatch(project.config,project.assets);
    assert.equal(batch.plans.length,8);
    const wanted=['1A',choice,'3A'].join(',');
    const plan=batch.plans.find(p=>p.clips.map(c=>path.basename(c.asset.path,'.mp4')).join(',')===wanted);
    assert.ok(plan,wanted);
    const folder=await fs.mkdtemp(path.join(tmp,'out-'));
    const result=await exportBatch([plan],folder);
    assert.deepEqual(result.failures,[]);
    await fs.copyFile(result.results[0].path,mov);
    const bytes=await ffmpeg(['-i',mov,'-an','-vf','crop=16:16:(iw-16)/2:(ih-16)/2,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
    const marked=[];
    for(let i=0;i<bytes.length;i+=3) if(bytes[i]>160 && bytes[i+1]<70 && bytes[i+2]>160) marked.push(i/3);
    const hash=async(opts)=>(await ffmpeg(['-i',mov,...opts,'-f','hash','-hash','sha256','pipe:1'])).toString().trim();
    return {frames:bytes.length/3,marked,video:await hash(['-an']),audio:await hash(['-vn'])};
  }
  const before=await exportOne(original,'2A',path.join(tmp,'before.mp4'));
  const split=await exportOne(twoCuts,'2A',path.join(tmp,'split.mp4'));
  const aCut=await exportOne(final,'2A',path.join(dest,'成片 1A-2A-3A.mp4'));
  const bBefore=await exportOne(original,'2B',path.join(tmp,'b-before.mp4'));
  const bCut=await exportOne(final,'2B',path.join(dest,'成片 1A-2B-3A.mp4'));
  assert.deepEqual(before.marked,[72,73,74,75,76,77]);
  assert.deepEqual(split,before,'只分割的解码画面与声音逐流一致');
  assert.deepEqual(aCut.marked,[]); assert.equal(aCut.frames,before.frames-6);
  assert.deepEqual(bCut,bBefore,'另一候选的成片逐流一致');
  const results={sourceVersion,savedVersion:JSON.parse(await fs.readFile(edited)).version,captions:cueText(final),boundLayer:final.config.shots[1][0].layers[0].text,fixedLayer:final.config.packaging.global[0].text,events,before,split,aCut,bBefore,bCut,windowCapture:{frames:frames.length,audio:false},
    narration:evidence?'Windows Huihui 本地合成中文逐句口播':'测试音调'};
  if(evidence) await fs.writeFile(path.join(dest,'逐帧核验.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify(results));
  wc.debugger.detach();
}
run().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});

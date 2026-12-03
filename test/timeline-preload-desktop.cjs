'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {app} = require('electron');
const {launchDesktop} = require('../src/desktop.cjs');
const {inspectAsset} = require('../src/media.cjs');
const {saveProject} = require('../src/project-format.cjs');
const {clickVisible,clickStudioCommand,dragLibraryItem} = require('./desktop-input.cjs');
const {ffmpeg} = require('./fixtures.cjs');

const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
const shot = index => '.sequence-video [data-drop-shot="'+index+'"][data-move-candidate]';

function colorOf([r,g,b]) {
  if (r>175 && g>175 && b<75) return 'yellow';
  if (r>175 && g<75 && b<75) return 'red';
  if (g>175 && r<75 && b<75) return 'lime';
  if (b>175 && g<75 && r<75) return 'blue';
  if (r>175 && g<75 && b>175) return 'magenta';
  return 'other';
}

async function fixtures(root) {
  const clips = [['red',2],['lime',5.67],['blue',20]];
  const catalog = new Map();
  for (const [color,rate] of clips) {
    const file = path.join(root,color+'.mp4');
    // The yellow head lies outside the saved trim. It exposes a cold decoder
    // starting at zero, even when the correct shot's file is already open.
    await ffmpeg(['-f','lavfi','-i',`color=${color}:s=320x180:r=30:d=${rate+2},drawbox=c=yellow:t=fill:enable='lt(t,1)'`,
      '-c:v','libx264','-threads','1','-preset','ultrafast',file]);
    catalog.set(color,await inspectAsset(file,'video'));
  }
  const shots = clips.map(([id,speed],i)=>[{id,start:1,end:1+speed,speed,speedMode:'legacy',
    autoFitSpeed:true,videoStart:i,videoDuration:1,videoFit:'hold'}]);
  const project = path.join(root,'旧工程预加载.jiajian');
  await saveProject(project,{shots,shotSettings:shots.map(()=>({duration:1})),ratio:'16:9',resolution:720,
    fps:30,fit:'fit',keepAudio:false,count:1,priority:'picture',musicIds:[],musicVolume:50,
    unordered:false,useOriginal:true,useMirrors:false},catalog);
  const data = JSON.parse(await fs.readFile(project,'utf8'));
  data.version = 7;
  await fs.writeFile(project,JSON.stringify(data));
  const replacement=path.join(root,'replacement.mp4');
  await ffmpeg(['-f','lavfi','-i','color=magenta:s=320x180:r=30:d=1','-c:v','libx264','-threads','1',replacement]);
  return {project,red:catalog.get('red').path,replacement};
}

// DevTools also sees paused media elements outside the DOM. Read their decoded
// pixels without attaching a node, changing its time, or starting a decoder.
async function decodedPictures(client) {
  const group = 'preload-read';
  try {
    const {result} = await client.sendCommand('Runtime.evaluate',{expression:'HTMLVideoElement.prototype',objectGroup:group});
    const {objects} = await client.sendCommand('Runtime.queryObjects',{prototypeObjectId:result.objectId,objectGroup:group});
    const response = await client.sendCommand('Runtime.callFunctionOn',{objectId:objects.objectId,returnByValue:true,
      functionDeclaration:`function() {return this.filter(v=>v.matches('video.draft-main') && !v.isConnected &&
        v.readyState>=2 && !v.seeking && v.paused).map(v=>{
        const c=document.createElement('canvas');c.width=c.height=1;
        const ctx=c.getContext('2d');ctx.drawImage(v,0,0,1,1);
        return {rgb:[...ctx.getImageData(0,0,1,1).data].slice(0,3), proxy:v.currentSrc.includes('track-proxy'),time:v.currentTime};
      });}`});
    assert.ok(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
    return response.result.value.map(row=>({...row,color:colorOf(row.rgb)}));
  } finally {await client.sendCommand('Runtime.releaseObjectGroup',{objectGroup:group});}
}

async function check() {
  const artifacts = process.env.JIAJIAN_TEST_SCREENSHOT ? path.dirname(process.env.JIAJIAN_TEST_SCREENSHOT) : path.resolve('run-data/test-artifacts');
  await fs.mkdir(artifacts,{recursive:true});
  const root = await fs.mkdtemp(path.join(artifacts,'preload-'));
  const profile = path.join(root,'profile');
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  const {red,project,replacement} = await fixtures(root);
  const cache = path.join(profile,'佳剪代理');
  const win = await launchDesktop({show:false,dataDirectory:profile,dialogs:{
    async showOpenDialog(_win,{title}) {assert.equal(title,'打开工程');return {canceled:false,filePaths:[project]};},
  }});
  win.setContentSize(1440,960);
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  wc.setAudioMuted(true);
  const client=wc.debugger;
  client.attach();
  const read=code=>wc.executeJavaScript(code,true);
  const click=selector=>clickVisible(wc,selector);
  const input=(method,args)=>client.sendCommand('Input.'+method,args);
  async function wait(check,label,limit=20000) {
    let value;
    for(const until=Date.now()+limit;Date.now()<until;) {
      value=await check();
      if(value) return value;
      await delay(40);
    }
    throw Error('等待超时 '+label+' '+await read("JSON.stringify({notice:document.querySelector('#notice').textContent,dialog:document.querySelector('dialog:modal')?.id,operation,shots:shots.map(s=>s.length),message:document.querySelector('#material-message').textContent})"));
  }
  async function key(name,code,modifiers=0) {
    for(const type of ['rawKeyDown','keyUp']) await input('dispatchKeyEvent',{type,key:name==='Space'?' ':name,code:name,windowsVirtualKeyCode:code,modifiers});
  }
  const report={};
  const cacheFiles=()=>fs.readdir(cache).then(names=>names.filter(file=>/^jj-.+\.mp4$/.test(file)),()=>[]);
  async function point(selector) {
    return read(`(async()=>{const el=${q(selector)};el.scrollIntoView({block:'nearest',inline:'nearest'});await new Promise(requestAnimationFrame);
      const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  }
  async function placeFile(file,index) {
    const drop=await point('#materials-heading');
    for(const type of ['dragEnter','dragOver','drop']) await input('dispatchDragEvent',{
      type,...drop,data:{items:[],files:[file],dragOperationsMask:1},
    });
    const tile='.material-tile[title='+JSON.stringify(path.basename(file))+']';
    const target='.sequence-video [data-drop-shot="'+index+'"].sequence-empty';
    await wait(()=>read('!!'+q(tile)),'文件从桌面拖入素材库');
    await dragLibraryItem(wc,await point(tile),()=>point(target),'application/x-sd-workbench-material',
      ()=>wait(()=>read(q(target)+'?.dataset.materialDrop==="active"'),'分镜显示可放入的位置'));
    await wait(()=>read(q(shot(index))+'?.title.startsWith('+JSON.stringify(path.basename(file))+')'),'素材已拖入正确分镜');
  }
  async function space() {
    await read(q('#timeline-clock')+'.focus()');
    await key('Space',32);
  }
  async function atClock(stamp) {
    await click('#player-time');
    await input('insertText',{text:stamp});
    await key('Enter',13);
  }
  async function probeCache(files) {
    return Promise.all(files.map(async file=>{
      const name=path.join(cache,file);
      const asset=await inspectAsset(name,'video');
      const pixel=await ffmpeg(['-i',name,'-vf','select=eq(n\\,15),scale=1:1:flags=area','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
      return {file,color:colorOf(pixel),duration:asset.duration,fps:asset.fps};
    }));
  }
  try {
    await click('#home-create');
    await wait(()=>read("mode==='montage' && !operation"),'新建工程');
    if(await read("document.querySelector('#editing-tour button')?.checkVisibility()")) await click('#editing-tour button');
    await click('#add-shot');
    const empty='.sequence-video [data-drop-shot="0"].sequence-empty';
    await wait(()=>read(q(empty)+'?.checkVisibility()'),'新建工程的空视频格');
    await placeFile(red,0);
    report.newDraft=await wait(async()=>{
      const rows=await decodedPictures(client);
      return rows.some(row=>row.color==='yellow') && rows;
    },'首次空格前，新拖入分镜已解码');
    await space();
    await wait(()=>read(q('#timeline-play')+".ariaPressed==='true'"),'新工程首播');
    await wait(()=>read("timeline.playheadTime>0.1"),'新工程播放头已推进');
    await space();
    await wait(()=>read(q('#timeline-play')+".ariaPressed==='false'"),'暂停新工程');
    assert.deepEqual(await cacheFiles(),[],'低分辨率原片没有预先存在的倍速文件');
    const beforeOpen=performance.now();
    await clickStudioCommand('file','home-open-project',click);
    await wait(()=>read('!!'+q(shot(2))),'从文件菜单恢复三镜旧工程');
    const files=await wait(async()=>{const rows=await cacheFiles();return rows.length>=2 && rows;},'第一次播放前两份倍速文件已完成');
    report.openToCacheMs=Math.round(performance.now()-beforeOpen);
    report.cache=await probeCache(files);
    for(const [color,sourceSeconds,rate] of [['lime',7.67,5.67],['blue',22,20]]) {
      assert.ok(report.cache.some(row=>row.color===color && row.fps===30 && Math.abs(row.duration-sourceSeconds/rate)<2/30),
        '应提前生成 '+rate+'× 的真实视频：'+JSON.stringify(report.cache));
    }
    report.oldDraft=await wait(async()=>{
      const rows=await decodedPictures(client);
      return rows.some(row=>row.color==='red' && !row.proxy) && rows.some(row=>row.color==='lime' && row.proxy) && rows;
    },'旧工程前两镜的非零入点已解码');
    assert.equal(await read(q('#timeline-play')+'.ariaPressed'),'false');
    await atClock('00:00:00:00');
    // Pair each Chromium compositor frame with the playhead and waiting label from
    // the same render. A small, animated corner marker also publishes paused frames.
    const geometry=await read(`(() => {
      const marker=document.createElement('i');
      Object.assign(marker.style,{position:'fixed',top:'0',left:'0',width:'6px',height:'6px',zIndex:'2147483647',pointerEvents:'none'});
      document.body.append(marker);
      window.preloadCutDiagnostics=[];
      let serial=0;
      function paint(){const clock=document.querySelector('#player-time').textContent.split(':').map(Number);
        const frame=(clock[0]*3600+clock[1]*60+clock[2])*30+clock[3];
        const wait=!!document.querySelector('.draft-preparing:not([hidden])');
        if ((frame>=28 && frame<=34) || (frame>=58 && frame<=64)) {
          const monitor=document.querySelector('.draft-transport-preview:not([hidden])');
          const v=monitor?.querySelector('video.draft-main:not([hidden])');
          const cover=monitor?.querySelector('.preview-frame-hold');
          window.preloadCutDiagnostics.push({serial:(serial+1)%100+100,frame,source:v?.currentTime,
            ready:v?.readyState,seeking:v?.seeking,proxy:v?.currentSrc.includes('track-proxy'),cover:!!cover});
        }
        marker.style.backgroundColor='rgb('+((++serial)%100+100)+','+frame+','+(wait?255:0)+')';requestAnimationFrame(paint);}
      paint();
      const box=document.querySelector('.preview-stage').getBoundingClientRect();
      return {w:innerWidth,h:innerHeight,x:box.x+box.width*.45,y:box.y+box.height*.45};
    })()`);
    const samples=[];
    wc.beginFrameSubscription(false,image=>{
      const {width,height}=image.getSize();
      const pixel=(x,y)=>image.crop({x:Math.round(x*width/geometry.w),y:Math.round(y*height/geometry.h),width:1,height:1}).toBitmap();
      const [b,g,r]=pixel(geometry.x,geometry.y);
      const [waitFlag,frame,serial]=pixel(2,2);
      samples.push({ms:performance.now(),frame,serial,color:colorOf([r,g,b]),waiting:waitFlag>128});
    });
    try {
      await wait(()=>samples.some(s=>s.frame===0 && s.color==='red'),'等待第一个已合成的红帧');
      const requestedAt=performance.now();
      await space();
      await wait(()=>samples.some(s=>s.frame>=82),'跨越两个剪点并显示第三镜');
      await space();
      await wait(()=>read(q('#timeline-play')+".ariaPressed==='false'"),'三镜实际播放后暂停');
      const running=samples.filter(s=>s.frame>=3 && s.frame<=81);
      assert.ok(running.length>12,'应连续采到三镜的合成画面');
      report.playback={samples:running.length,waiting:running.filter(s=>s.waiting).length,
        firstAdvanceMs:Math.round(samples.find(s=>s.ms>=requestedAt && s.frame>0).ms-requestedAt),
        maxClockStallMs:0,colors:[],cuts:[]};
      let prior=running[0];
      for(const s of running){
        if(s.frame!==prior.frame) {
          report.playback.maxClockStallMs=Math.max(report.playback.maxClockStallMs,Math.round(s.ms-prior.ms));
          prior=s;
        }
        if(report.playback.colors.at(-1)!==s.color) report.playback.colors.push(s.color);
      }
      for(const [frame,color] of [[0,'red'],[30,'lime'],[60,'blue']]) {
        const shown=running.find(s=>s.color===color);
        assert.ok(shown,'显示 '+color+' 分镜');
        report.playback.cuts.push({frame,firstCompositedFrame:frame===0 ? 0 : shown.frame});
        const interior=running.filter(s=>s.frame>=frame+5 && s.frame<frame+23);
        assert.ok(interior.length && interior.every(s=>s.color===color),'分镜中段应持续显示 '+color);
      }
      assert.equal(report.playback.waiting,0,'预热后的切镜不应出现等待标签');
      const unexpected=running.filter(s=>!['red','lime','blue'].includes(s.color));
      if(unexpected.length) {
        const diagnostics=await read('window.preloadCutDiagnostics');
        report.playback.unexpected=unexpected.map(s=>({...s,...diagnostics.find(v=>v.serial===s.serial && v.frame===s.frame)}));
      }
    } finally {wc.endFrameSubscription();}
    await atClock('00:00:01:10');
    await click(shot(1));
    await click('#track-speed');
    await key('a',65,2);
    await input('insertText',{text:'8'});
    await click('#track-speed-manual');
    await wait(()=>read(q('#track-speed-source')+'.textContent.includes("手动")'),'锁定新的 8× 速度');
    const changed=await wait(async()=>{const names=(await cacheFiles()).filter(file=>!files.includes(file));return names.length && names;},'编辑速度后重新生成预览文件');
    report.editedCache=await probeCache(changed);
    assert.ok(report.editedCache.some(row=>row.color==='lime' && Math.abs(row.duration-7.67/8)<2/30),'旧 5.67× 缓存不可套用到 8×');
    await space();
    await wait(()=>read(q('#timeline-play')+".ariaPressed==='true'"),'编辑后可直接续播');
    await space();
    await atClock('00:00:01:00');
    await click(shot(1));
    await key('Delete',46);
    await wait(()=>read('!!'+q('.sequence-video [data-drop-shot="1"].sequence-empty')),'移除旧绿片仍保留第二镜');
    await placeFile(replacement,1);
    await atClock('00:00:01:02');
    await space();
    await wait(()=>read(q('#timeline-play')+".ariaPressed==='true'"),'新素材立即播放');
    report.replacement=await wait(async()=>{
      const result=await read(`(()=>{const v=document.querySelector('.draft-transport-preview:not([hidden]) video.draft-main:not([hidden])');
        if (!v || v.readyState<2 || v.seeking) return;
        const c=document.createElement('canvas');c.width=c.height=1;const ctx=c.getContext('2d');
        ctx.drawImage(v,0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3);})()`);
      return result && colorOf(result)==='magenta' && {rgb:result};
    },'换素材后播放新紫色片段');
    await space();
    assert.ok(!report.playback.unexpected?.length,'裁切前的黄色与全黑画面均不得闪入播放');
  } finally {
    await fs.writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2));
    console.log('预加载实测',JSON.stringify(report),path.join(root,'report.json'));
    client.detach();
    win.destroy();
  }
}
check().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});

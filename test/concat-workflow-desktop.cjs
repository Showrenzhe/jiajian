'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app,nativeTheme} = require('electron');
const {launchDesktop} = require('../src/desktop.cjs');
const {inspectAsset} = require('../src/media.cjs');
const {saveProject} = require('../src/project-format.cjs');
const {fixtures} = require('./fixtures.cjs');
const {clickVisible,openExportSheet,closeExportSheet,followSystemTheme}=require('./desktop-input.cjs');

async function run() {
  const root=process.env.JIAJIAN_WORKFLOW_TEST_ROOT || await fs.mkdtemp(path.join(os.tmpdir(),'jiajian-concat-review-'));
  app.setPath('userData',path.join(root,'electron'));
  app.setPath('sessionData',path.join(root,'electron'));
  app.on('web-contents-created',(_event,contents)=>{
    contents.on('console-message',event=>{
      if(event.level==='error') console.error('Renderer:',event.message,event.sourceId,event.lineNumber);
    });
  });
  const files=await fixtures(root);
  const assets=new Map(await Promise.all(['red','green','blue'].map(async key=>[key,await inspectAsset(files[key],'video')])));
  const project=path.join(root,'颜色候选.sdworkbench');
  const shot=key=>({id:key,start:0,end:1,volume:100});
  await saveProject(project,{shots:[[shot('red'),shot('green')],[shot('blue')]],count:2,ratio:'16:9',
    resolution:720,fps:24,fit:'fit',priority:'picture',keepAudio:true,unordered:false,
    useOriginal:true,useMirrors:false,musicIds:[],musicVolume:40},assets);
  const evidence=process.env.JIAJIAN_WORKFLOW_EVIDENCE;
  const output=path.join(evidence || root,'workflow-exports');
  await fs.mkdir(output,{recursive:true});
  const existingOutputs=new Set(await fs.readdir(output));
  const unavailable=path.join(root,'不可写目标');
  await fs.mkdir(unavailable);
  let pickedDirectory=output;
  const win=await launchDesktop({show:false,dataDirectory:path.join(root,'profile'),dialogs:{
    async showOpenDialog(_win,opts){
      assert.ok(['打开工程','选择导出目录'].includes(opts.title),opts.title);
      return {canceled:false,filePaths:[opts.title==='打开工程'?project:pickedDirectory]};
    },
  }});
  const wc=win.webContents;win.setContentSize(1400,900);wc.setBackgroundThrottling(false);
  const read=code=>wc.executeJavaScript(code,true);
  async function click(selector,modifiers=0) {
    for (const end=Date.now()+5000;;) {
      try {await clickVisible(wc,selector,'left',{modifiers}); return;}
      catch(error) {if(Date.now()>end) throw error;await delay(40);}
    }
  }
  async function wait(code,message,timeout=15000) {
    for(const end=Date.now()+timeout;Date.now()<end;){if(await read(code))return;await delay(60);}
    const details=await read(`({notice:document.querySelector('#notice').textContent,focus:document.activeElement?.id,time:timeline.playheadTime,
      frame:[...document.querySelectorAll('.draft-main:not([hidden])')].map(n=>[n.tagName,n.readyState,n.currentTime,n.style.zIndex]),
      poster:(()=>{const p=document.querySelector('#ce-poster');return p&&[p.hidden,p.width,p.height,...p.getContext('2d').getImageData(p.width>>1,p.height>>1,1,1).data];})()})`);
    throw Error(message+' '+JSON.stringify(details));
  }
  const snap=async name=>{if(evidence){await delay(250);await fs.writeFile(path.join(evidence,name+'.jpg'),(await wc.capturePage()).toJPEG(85));}};
  async function checkSettingsWindow() {
    await click('#app-settings');
    await wait('document.querySelector("#cloud-settings-dialog[data-studio-settings]:modal")','打开剪辑台设置');
    assert.equal(await read('document.querySelectorAll(".studio-settings-pages button").length'),7);
    for (const theme of ['dark','light']) {
      nativeTheme.themeSource=theme;
      await wait('document.documentElement.dataset.theme==='+JSON.stringify(theme)+' && !document.documentElement.hasAttribute("data-theme-changing")','切换设置外观');
      for (const [width,height] of [[1920,1032],[850,600]]) {
        win.setContentSize(width,height);
        await wait('innerWidth==='+width+' && innerHeight==='+height,'调整设置窗口大小');
        await read('Promise.all(document.querySelector("#cloud-settings-dialog").getAnimations().map(a=>a.finished.catch(()=>{}))).then(()=>true)');
        const box=await read(`(() => {
          const d=document.querySelector('#cloud-settings-dialog'), r=d.getBoundingClientRect();
          const body=d.querySelector('.cloud-settings-body'), last=d.querySelector('[data-page=about]').getBoundingClientRect();
          return {w:r.width,h:r.height,x:r.x,y:r.y,fits:body.scrollWidth<=body.clientWidth && last.bottom<=r.bottom};
        })()`);
        assert.deepEqual(box,{w:760,h:500,x:(width-760)/2,y:(height-500)/2,fits:true},'设置窗口居中，分类与通用设置可见');
        await snap('设置-'+theme+'-'+width);
      }
    }
    await click('.studio-settings-pages [data-page=shortcuts]');
    await click('#studio-shortcuts-settings');
    await wait('document.querySelector("#cut-shortcuts-dialog:modal")','从设置打开快捷键');
    function escape() {
      for(const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'Escape'});
    }
    escape();
    await wait('!document.querySelector("#cut-shortcuts-dialog").open && document.activeElement.id==="studio-shortcuts-settings"','Esc 关闭子窗口并回焦');
    assert.ok(await read('document.querySelector("#cloud-settings-dialog").matches(":modal")'));
    escape();
    await wait('!document.querySelector("#cloud-settings-dialog").open && document.activeElement.id==="app-settings"','Esc 关闭设置并回到工作台入口');
    nativeTheme.themeSource='dark';
    win.setContentSize(1400,900);
    await wait('innerWidth===1400 && document.documentElement.dataset.theme==="dark"','恢复工作台外观');
  }
  try {
    await followSystemTheme(wc,click);
    nativeTheme.themeSource='dark';
    await click('#home-open-project');
    await wait('typeof shots!=="undefined" && shots.length===2 && !operation','打开真实草稿');
    await wait('!!document.querySelector("[data-move-candidate]")','轨道绘制候选');
    const realSelector=await read('document.querySelector("[data-move-candidate]")?.className');
    assert.ok(realSelector);
    await click('[data-move-candidate]');
    await wait('timeline.selectedCandidate && explicitMaterialShot()===shots[0]','明确选择第一镜');
    for(const [width,height] of [[1004,720],[1400,900]]) {
      win.setContentSize(width,height);
      await wait('innerWidth==='+width,'窗口调整到测试宽度');
      await read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))');
      const geometry=await read(`(() => {const rect=s=>document.querySelector(s).getBoundingClientRect();
        const play=rect('#player-play'), row=rect('.player-control-row'), first=rect('#monitor-first'),last=rect('#monitor-last');
        return {width:innerWidth,height:innerHeight,row:row.width,compact:document.querySelector('.monitor-navigation').hasAttribute('data-compact'),x:play.x+play.width/2,y:play.y+play.height/2,center:row.x+row.width/2,
          leftGap:first.left-rect('#player-more').right,rightGap:rect('.player-display').left-last.right};})()`);
      assert.ok(Math.abs(geometry.x-geometry.center-27)<1.5 && geometry.leftGap>=0 && geometry.rightGap>=0,'播放按钮对齐并为两侧工具留出空间 '+JSON.stringify(geometry));
      console.log('播放器中心',width,height,geometry.x,geometry.y);
    }
    await click('#monitor-last');
    await wait('Math.abs(timeline.playheadTime-(Math.ceil(timeline.draftDuration()*24)-1)/24)<1e-5','工程末帧');
    await click('#monitor-first');
    await wait('timeline.playheadTime===0','工程首帧');
    await click('#monitor-forward');
    await wait('Math.abs(timeline.playheadTime-1/24)<1e-5','工程按24帧步进');
    for(const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'Left'});
    await wait('timeline.playheadTime===0','播放条键盘按工程帧退回');
    await click('#player-time');
    await read('(()=>{const input=document.querySelector("#concat-timecode-input");input.value="00:00:00:12";input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));})()');
    await wait('Math.abs(timeline.playheadTime-0.5)<0.001','工程时码跳转半秒');
    const before=await read('timeline.playheadTime');
    await click('#inspector-tab-subtitles');
    const tile='.material-tile[data-material-id]';
    await click(tile);
    await wait('Boolean(auditionClip) && !document.querySelector("#return-to-edit").hidden','进入源预览');
    assert.equal(await read('timeline.playheadTime'),before);
    assert.equal(await read('explicitMaterialShot()===shots[0]'),true);
    await wait('document.querySelector("#preview").readyState>=2','源片可解码');
    await click('#monitor-last');
    await wait('Math.abs(document.querySelector("#preview").currentTime-44/30)<.002','源片定位第44帧');
    await click('#monitor-back');
    await wait('Math.abs(document.querySelector("#preview").currentTime-43/30)<.002','源片按30帧步退');
    await click('#monitor-first');
    await wait('document.querySelector("#preview").currentTime<.002','源片首帧');
    assert.equal(await read('timeline.playheadTime'),before);
    await click('#return-to-edit');
    await wait('!auditionClip','返回时间线');
    assert.equal(await read('timeline.playheadTime'),before);
    assert.ok(await read('document.querySelector("#inspector-tab-subtitles").ariaSelected==="true"'));
    await click('#material-list li:nth-child(3) .material-tile',8);
    assert.equal(await read('selectedMaterials.size'),3);
    await click('#material-list li:has(.material-tile[title*="红色原声"]) .material-quick-add');
    await wait('shots[0].length===3 && shots[1].length===1 && !operation','单卡直加选中镜');
    const firstRed='.sequence-video [data-candidate-index="0"][data-drop-shot="0"]';
    const secondRed='.sequence-video [data-candidate-index="2"][data-drop-shot="0"]';
    await click(firstRed);
    await click(secondRed,2);
    await wait('volumeGroup().length===2 && !document.querySelector("#track-volume-panel").hidden','选择同类有声候选');
    await read('(()=>{const field=document.querySelector("#track-volume");field.value=65;field.dispatchEvent(new Event("input",{bubbles:true}));})()');
    await click('#track-volume-apply');
    await wait('shots[0][0].volume===65 && shots[0][2].volume===65','批量音量写入');
    await click('#track-undo');
    await wait('shots[0].length===3 && shots[0][0].volume===100 && shots[0][2].volume===100','一次撤销还原两条音量');
    await click(firstRed);
    await clickVisible(wc,firstRed,'left',{clickCount:2});
    await wait('playerTools.monitoringCut && document.querySelector("#timeline-cut-editor").checkVisibility()','双击候选打开精剪');
    await click('#monitor-last');
    await wait('Number(document.querySelector("#player-position").value)>0.9','精剪末帧');
    await click('#monitor-first');await click('#monitor-forward');
    await wait('Math.abs(Number(document.querySelector("#player-position").value)-1/30)<.002','精剪按源片帧率步进');
    await click('#timeline-cut-editor button[data-action="cancel"]');
    await wait('!playerTools.monitoringCut','返回未修改的工程');
    await click(firstRed);
    await checkSettingsWindow();
    const focusBeforeExport=await read('({time:timeline.playheadTime,shot:shots.indexOf(explicitMaterialShot())})');
    await openExportSheet(wc,click);
    await wait('document.querySelector("#concat-export").open','打开导出');
    await wait('(()=>{const poster=document.querySelector("#ce-poster"); if(poster.hidden || !poster.width) return false; const rgb=poster.getContext("2d").getImageData(poster.width>>1,poster.height>>1,1,1).data; return rgb[0]>100 && rgb[0]>rgb[1]*2;})()','导出工作面显示实际红色编辑画面');
    await click('#ce-choose');
    await wait('document.querySelector("#ce-path").textContent.includes("workflow-exports")','显示授权目录');
    await click('#prepare-preview');
    await wait('previewBatch?.entries.length===2 && !operation','生成两条组合');
    const fieldStyle=await read(`(() => {
      const search=document.querySelector('#batch-search'), style=getComputedStyle(search);
      return {edges:['Top','Right','Bottom','Left'].map(edge=>style['border'+edge+'Style']+' '+style['border'+edge+'Width']),
        fill:style.backgroundColor,sortFill:getComputedStyle(document.querySelector('#batch-sort')).backgroundColor,shadow:style.boxShadow};
    })()`);
    assert.deepEqual(fieldStyle.edges,Array(4).fill('solid 1px'),'导出搜索框的四条边都是扁平细线');
    assert.equal(fieldStyle.fill,fieldStyle.sortFill,'搜索框与同排筛选器使用统一底色');
    assert.equal(fieldStyle.shadow,'none');
    await click('#batch-search');
    await wait('document.querySelector("#batch-search").matches(":focus-visible") && parseFloat(getComputedStyle(document.querySelector("#batch-search")).outlineWidth)>=2','搜索输入焦点清晰');
    await snap('导出-搜索焦点');
    await click('#clear-preview-selection');
    await click('#preview-batch-list .batch-select');
    assert.equal(await read('previewBatch.selected.size'),1);
    await click('#preview-batch-list .preview-composition');
    await wait('document.querySelector("#ce-player").readyState>=2 && !operation','导出页原位预览',45000);
    await snap('佳剪-导出-宽窗');
    nativeTheme.themeSource='light';
    await wait('document.documentElement.dataset.theme==="light" && !document.documentElement.hasAttribute("data-theme-changing")','导出浅色');
    await snap('佳剪-导出-浅色宽窗');
    wc.debugger.attach();
    try {
      for (const [width,columns] of [[1080,3],[1079,2],[720,2],[719,1]]) {
        await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:false});
        await wait('innerWidth==='+width,'应用导出组件测试宽度');
        assert.equal(await read('getComputedStyle(document.querySelector(".ce-grid")).gridTemplateColumns.split(" ").length'),columns);
        assert.equal(await read('document.querySelector("#ce-player").checkVisibility()'),width>=720);
        const item='#preview-batch-list .batch-select';
        const wasChecked=await read('document.querySelector("#preview-batch-list .batch-select").checked');
        await click(item);
        assert.notEqual(await read('document.querySelector("#preview-batch-list .batch-select").checked'),wasChecked);
        await click(item);
        assert.equal(await read('previewBatch.selected.size'),1);
      }
      await click('#preview-batch-list .preview-composition');
      await wait('document.querySelector("#ce-compact-monitor:modal") && document.querySelector("#ce-player").checkVisibility()','窄窗按需查看组合');
      await click('#ce-compact-monitor button');
    } finally {await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');wc.debugger.detach();}
    win.setContentSize(900,800);await snap('佳剪-导出-浅色窄窗');
    nativeTheme.themeSource='dark';
    await wait('document.documentElement.dataset.theme==="dark" && !document.documentElement.hasAttribute("data-theme-changing")','导出深色');
    await snap('佳剪-导出-窄窗');
    pickedDirectory=unavailable;
    await click('#ce-choose');
    await wait('document.querySelector("#ce-path").textContent.endsWith("不可写目标")','选择目录');
    await fs.rmdir(unavailable);
    await fs.writeFile(unavailable,'目录已在磁盘上被同名文件替换','utf8');
    await click('#start-export');
    await wait('!operation && (/失败|无法/.test(document.querySelector("#ce-result").textContent))','不可写目标反馈');
    assert.equal(await fs.readFile(unavailable,'utf8'),'目录已在磁盘上被同名文件替换');
    assert.equal(await read('previewBatch.selected.size'),1);
    const failureDetails=await read('[document.querySelector("#results").textContent,document.querySelector("#ce-feedback").textContent].join(" ")');
    assert.ok(failureDetails.trim(),'具体原因出现在导出页面');
    pickedDirectory=output;
    await click('#ce-choose');
    await wait('document.querySelector("#ce-path").textContent.includes("workflow-exports")','重新选择可写位置');
    await click('#start-export');
    await wait('!operation && document.querySelector("#output-status").textContent.includes("已保存 1 条")','导出已勾选组合',60000);
    const outputs=(await fs.readdir(output)).filter(name=>name.endsWith('.mp4')&&!existingOutputs.has(name));
    assert.equal(outputs.length,1);
    const media=await inspectAsset(path.join(output,outputs.at(-1)),'video');
    assert.ok(media.duration>0 && media.width>0 && media.height>0);
    await closeExportSheet(wc,click);
    assert.deepEqual(await read('({time:timeline.playheadTime,shot:shots.indexOf(explicitMaterialShot())})'),focusBeforeExport);
    assert.equal(await read('previewBatch.selected.size'),1);
    win.setContentSize(850,700);
    await wait('!document.querySelector("#monitor-first").checkVisibility()','窄播放器收起逐帧区');
    await wait('timeline.draftState() && Math.abs(timeline.draftState().time-'+focusBeforeExport.time+')<.001','导出后恢复原来的工程监视器和帧');
    await click('#player-more');
    await click('#player-last');
    await wait('Math.abs(timeline.playheadTime-(Math.ceil(timeline.draftDuration()*24)-1)/24)<.001','窄播放器菜单仍能定位工程末帧');
    console.log(JSON.stringify({checks:['source audition and return','explicit target','shift range','append one candidate','composition preview','one checked export','directory grant','project timecode','source/track/cut four navigation controls, keyboard and compact menu','multiple clip volume and one undo','export 719/720/1079/1080 responsive','compact preview','checked state and edit focus retained'],output:{name:outputs.at(-1),width:media.width,height:media.height,duration:media.duration}},null,2));
  } finally {win.destroy();}
}
run().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});

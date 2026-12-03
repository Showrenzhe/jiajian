'use strict';


const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const { fixtures } = require('./fixtures.cjs');
const {clickVisible, dragLibraryItem, followSystemTheme} = require('./desktop-input.cjs');

app.disableHardwareAcceleration();

async function check() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'jiajian-selection-'));
  const library = path.join(root, '素材目录');
  const project = path.join(root, '素材移除.sdworkbench');
  let saveTarget=project;
  const picks = [];
  const openedPickers = [];
  const win = await launchDesktop({ show: false, dataDirectory: path.join(root, 'profile'), dialogs: {
    async showOpenDialog(_win, options) {
      openedPickers.push(options.title);
      const next = picks.shift();
      assert.equal(options.title, next?.title);
      return { canceled: false, filePaths: next.files };
    },
    async showSaveDialog(_win, options) {
      assert.equal(options.title, '保存工程');
      return { canceled: false, filePath: saveTarget };
    },
  } });
  await fs.mkdir(library);
  const files = await fixtures(library);
  const original = await fs.readFile(files.red);
  win.setContentSize(1400, 960);
  const read = (expression) => win.webContents.executeJavaScript(expression, true).catch(error=>{throw Error(expression,{cause:error});});
  const query = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const count = (selector) => 'document.querySelectorAll(' + JSON.stringify(selector) + ').length';
  const click = (selector) => read(query(selector) + '.click()');
  async function wait(condition, label) {
    const end = Date.now() + 16000;
    while (Date.now() < end) {
      if (await read(condition)) return;
      await delay(50);
    }
    const state = await read('({notice:document.querySelector("#notice").textContent,focus:document.activeElement.outerHTML.slice(0,240),selected:document.querySelectorAll(".sequence-marked").length,materialRemoval:document.querySelector("#material-remove-dialog").open})');
    throw new Error(label + ' ' + JSON.stringify(state));
  }
  win.webContents.debugger.attach();
  await followSystemTheme(win.webContents);
  const send = (method, params) => win.webContents.debugger.sendCommand('Input.' + method, params);
  const mouse = (type, x, y) => send('dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1 });
  async function pressKey(key, code, modifiers = 0) {
    const event = { key, code:key.length === 1 && /[a-z]/i.test(key) ? 'Key'+key.toUpperCase() : key,
      modifiers, windowsVirtualKeyCode:code, nativeVirtualKeyCode:code };
    await send('dispatchKeyEvent', { ...event, type:'rawKeyDown' });
    await send('dispatchKeyEvent', { ...event, type:'keyUp' });
  }
  const pressDelete = () => pressKey('Delete', 46);
  async function pointerPoint(selector) {
    const point = await read('(() => {const el=' + query(selector) + ';el.scrollIntoView({block:"nearest",inline:"nearest"});'
      + 'const r=el.getBoundingClientRect();for (const n of [.5,.25,.65,.85,.12]) {const x=r.left+r.width*n,y=r.top+r.height/2;if(el.contains(document.elementFromPoint(x,y)))return {x,y};}return null;})()');
    assert.ok(point, selector + ' 应可用鼠标点击');
    return point;
  }
  async function actualClick(selector) {
    const point=await pointerPoint(selector);
    await mouse('mousePressed', point.x, point.y);
    await mouse('mouseReleased', point.x, point.y);
  }
  const videoMenu = '#video-track-menu[role="menu"]:popover-open';
  const commands = ['移除整个候选','在播放头分割','移除所选小段','静音片段','向左插入空分镜','向右插入空分镜'];
  const contextHint = '.timeline-context-hint[role=status]';
  async function rightClickTrack(point) {
    await read('window.videoRightClickCancelled=false;'
      +'window.addEventListener("contextmenu",e=>{window.videoRightClickCancelled=e.isTrusted && e.defaultPrevented;window.videoRightClickTarget=e.target.closest(\".sequence-block,.sequence-content,.sequence-head\")?.outerHTML.slice(0,180)},{once:true})');
    for (const type of ['mousePressed','mouseReleased']) {
      await send('dispatchMouseEvent',{type,...point,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
    }
    assert.ok(await read('window.videoRightClickCancelled'),'轨道应接管系统右键菜单');
  }
  async function openVideoMenu(point, disabled = [], muted = false) {
    await rightClickTrack(point);
    await wait('!!'+query(videoMenu),'在视频轨打开菜单');
    assert.ok(await read('document.activeElement==='+query(videoMenu)),'鼠标打开时焦点留在菜单本身');
    const items = await read('[...'+query(videoMenu)+'.querySelectorAll(\'[role="menuitem"]\')].filter(b=>b.checkVisibility()).map(b=>{const copy=b.cloneNode(true);copy.querySelectorAll("svg,kbd").forEach(el=>el.remove());return [copy.textContent.trim(),b.disabled]})');
    assert.deepEqual(items, commands.map(label => [muted && label==='静音片段' ? '取消静音' : label, disabled.includes(label) || label==='移除所选小段']));
    assert.deepEqual(await read('[...'+query(videoMenu)+'.querySelectorAll("button")].filter(b=>b.checkVisibility()).map(b=>b.querySelector("use").getAttribute("href"))'),
      ['#icon-track-delete','#icon-scene','#icon-track-delete',muted?'#icon-track-sound':'#icon-track-mute','#icon-track-insert-left','#icon-track-insert-left']);
    await wait(`(() => {
      const r=${query(videoMenu)}.getBoundingClientRect(), x=${point.x}, y=${point.y};
      return r.left>=-1 && r.right<=innerWidth+1 && r.top>=-1 && r.bottom<=innerHeight+1
        && x>=r.left-8 && x<=r.right+8 && y>=r.top-8 && y<=r.bottom+8;
    })()`,'菜单应靠近右击处并完整显示在窗口内');
  }
  async function chooseVideoCommand(action) {
    await actualClick(videoMenu+' [data-action="'+action+'"]');
    await wait('!'+query(videoMenu),'执行命令后关闭菜单');
  }
  async function checkSilentVideoPoint(point, hint='') {
    await rightClickTrack(point);
    assert.ok(await read('!document.querySelector("dialog[open],:popover-open")'),'轨头、行间空白和锁定视频轨应保持菜单关闭');
    const actual=await read(query(contextHint)+'.textContent');
    if(actual!==hint) throw Error('右键提示应为 '+JSON.stringify(hint)+'，实际 '+JSON.stringify(actual)+' '+JSON.stringify(await read('({target:window.videoRightClickTarget,focus:document.activeElement.outerHTML.slice(0,180),selection:[...document.querySelectorAll(".sequence-marked")].map(n=>n.textContent)})')));
  }
  async function menuActions(target, expected) {
    await rightClickTrack(await pointerPoint(target));
    await wait('!!'+query(videoMenu),'打开 '+target);
    const actions = await read('[...'+query(videoMenu)+'.querySelectorAll("[data-action]")].filter(b=>b.checkVisibility()).map(b=>b.dataset.action)');
    assert.deepEqual(actions.sort(), [...expected].sort(), target);
    const shortcuts = await read('[...'+query(videoMenu)+'.querySelectorAll("[data-action]")].filter(b=>b.checkVisibility()).map(b=>[b.dataset.action,b.getAttribute("aria-keyshortcuts"),b.dataset.menuKey,getComputedStyle(b,"::after").content])');
    for(const [action, accelerator, key, displayed] of shortcuts) {
      if(action==='delete') {
        assert.equal(accelerator,'Delete');
        assert.equal(key,'Delete');
        assert.notEqual(displayed,'none');
      } else assert.ok(!accelerator && !key, action+' 沿用实际存在的快捷键');
    }
  }
  async function capture(name) {
    if (!process.env.JIAJIAN_MENU_EVIDENCE) return;
    await read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
    await fs.mkdir(process.env.JIAJIAN_MENU_EVIDENCE,{recursive:true});
    const frame = await win.webContents.capturePage();
    assert.deepEqual([frame.getSize().width,frame.getSize().height],win.getContentSize());
    await fs.writeFile(path.join(process.env.JIAJIAN_MENU_EVIDENCE,name+'.jpg'),frame.toJPEG(88));
  }
  const emulate = theme => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[
    {name:'prefers-color-scheme',value:theme},{name:'prefers-reduced-motion',value:'reduce'}]});
  async function resizeTimeline(width,height) {
    win.setContentSize(width,height);
    await wait('innerWidth==='+width+' && innerHeight==='+height,'调整时间线窗口');
    // The ResizeObserver schedules a second frame to reposition the tracks and their controls.
    await read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))))');
  }
  const undo = () => click('#track-undo');
  const video = '.sequence-video .sequence-block[data-selectable]';
  const shotCount=count('.sequence-shots [data-reorder-shot]');
  const music = '.sequence-music .sequence-block[data-selectable]';
  const voice = '.sequence-voice .sequence-block[data-selectable]';
  const layer = '.sequence-layer .sequence-block[data-selectable]';
  const tile = (file) => '.material-tile[title=' + JSON.stringify(path.basename(file)) + ']';
  const slot='.sequence-video .sequence-empty[data-drop-shot="0"]';
  const wholeSlot='.sequence-voice .sequence-empty[data-voice-row="0"]';
  const segmentSlot=wholeSlot+'[data-voice-shot="1"]';
  const setVoiceMode = mode => read(query('#narration-mode')+'.value='+JSON.stringify(mode)+';'+query('#narration-mode')+'.dispatchEvent(new Event("change",{bubbles:true}))');
  async function clickBlank(selector) {
    await actualClick(selector);
    assert.ok(await read(query(selector)+'.textContent==="" && '+query(selector)+'.tabIndex<0 && !'+query(selector)+'.matches("button,[role=button]") && document.activeElement.id==="timeline-clock"'),
      '空轨格应无文字，点击后焦点留在时间线');
  }
  try {
    await clickVisible(win.webContents,'#home-create');
    await wait('!!'+query(slot),'空工程的视频轨道应有素材落点');
    await checkSilentVideoPoint(await pointerPoint(slot));
    const emptyHints = '.sequence-content[data-empty-hint]';
    for(const theme of ['dark','light']) {
      await emulate(theme);
      await wait('document.documentElement.dataset.theme==='+JSON.stringify(theme),'切换空轨外观');
      await read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
      for(const type of ['video','voice']) {
        const hint = '.sequence-'+type+' '+emptyHints;
        const {x,y,ink}=await read(`(() => {
          const el=${query(hint)}, style=getComputedStyle(el,"::after"), r=el.getBoundingClientRect();
          if(!el.dataset.emptyHint || style.position!=="absolute" || style.pointerEvents!=="none" || style.content==="none")
            throw Error("空轨提示应可见、不拦截输入且不占用布局高度");
          const ctx=document.createElement("canvas").getContext("2d");
          ctx.fillStyle=style.color;ctx.fillRect(0,0,1,1);
          return {x:Math.round(r.left+12),y:Math.round(r.top+r.height/2+12),ink:[...ctx.getImageData(0,0,1,1).data].slice(0,3)};
        })()`);
        const pixel=await win.webContents.capturePage({x,y,width:1,height:1});
        const [b,g,r]=pixel.toBitmap();
        const lum=rgb=>rgb.map(c=>c/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
          .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
        const levels=[lum(ink),lum([r,g,b])].sort((a,b)=>a-b);
        const contrast=(levels[1]+.05)/(levels[0]+.05);
        assert.ok(contrast>=4.5,`${theme} ${type} 空态提示对比度 ${contrast}`);
      }
    }
    await capture('light-empty-tracks');
    await clickBlank(slot);
    await clickBlank(wholeSlot);
    await pressKey('Enter',13);
    await pressKey(' ',32);
    assert.ok(await read(query(slot)+'.tabIndex<0 && !'+query(slot)+'.matches("button,[role=button]") && document.activeElement.id==="timeline-clock"'),'空位是静态落点，键盘焦点留在时间线');
    assert.deepEqual(openedPickers,[],'点击空工程落点及按回车、空格均不应打开文件框');
    picks.push({ title: '选择素材文件', files: [files.red, files.green, files.blue] });
    await actualClick('#material-import');
    await actualClick('#material-import-files');
    await wait(count(video)+'===3 && '+count('.material-used')+'===3','三个素材均应标记已用');
    await actualClick(video);
    await pressDelete();
    await wait(count(video)+'===2 && !'+query(tile(files.red))+'.dataset.used','删除一个候选应移除它的使用标志并保留源素材');
    await wait(query('#workspace-toast-undo')+'.checkVisibility()', '单个删除也应出现撤销');
    await click('#add-shot');
    assert.ok(await read(query('#workspace-toast-undo')+'.hidden'),'再编辑时，旧提示不能撤销新增分镜');
    await undo();
    await actualClick(video);
    await wait(count(video+'.sequence-marked')+'===1','点选已有候选');
    await clickBlank(slot);
    await wait(count(video+'.sequence-marked')+'===0','点击已建分镜空位应像轨道空白一样清除选区');
    const emptyPoint=await pointerPoint(slot), nextPoint=await pointerPoint(video);
    await mouse('mousePressed',emptyPoint.x,emptyPoint.y);await mouse('mouseMoved',nextPoint.x,nextPoint.y);
    await mouse('mouseReleased',nextPoint.x,nextPoint.y);
    await wait(count(video+'.sequence-marked')+'===1','可从空候选格开始框选相邻素材');
    assert.deepEqual(openedPickers,['选择素材文件'],'只有素材库显式导入打开了文件框');
    await undo();
    await wait(count(video)+'===3 && '+query(tile(files.red))+'.dataset.used==="true"','撤销应恢复视频及使用标志');
    await setVoiceMode('segmented');
    await wait('!!'+query(segmentSlot),'分镜应显示自己的空口播落点');
    await checkSilentVideoPoint(await pointerPoint(segmentSlot));
    await actualClick(video);
    await clickBlank(segmentSlot);
    assert.equal(await read(count(video+'.sequence-marked')),0,'点击空口播格清除选区');
    const fromVoice=await pointerPoint(segmentSlot), toVideo=await pointerPoint(video);
    await mouse('mousePressed',fromVoice.x,fromVoice.y);await mouse('mouseMoved',toVideo.x,toVideo.y);
    await mouse('mouseReleased',toVideo.x,toVideo.y);
    await wait(count(video+'.sequence-marked')+'>0','可从分镜口播空格开始框选素材');
    assert.deepEqual(openedPickers,['选择素材文件'],'从口播空格起拖或松手应保留文件框的关闭状态');
    await setVoiceMode('whole');
    await wait('!!'+query(wholeSlot)+' && !'+query(segmentSlot),'恢复整段口播');

    const box = await read('(() => {const [a,b]=document.querySelectorAll('+JSON.stringify(video)+');a.scrollIntoView({block:"nearest",inline:"nearest"});'
      +'const one=a.getBoundingClientRect(),two=b.getBoundingClientRect(),row=a.closest(".sequence-row").getBoundingClientRect();'
      +'const x=one.left+one.width*.45,y=row.top+1.4;return {x,y,toX:two.left+two.width*.65,toY:two.top+two.height*.62,hit:document.elementFromPoint(x,y)?.className};})()');
    assert.match(box.hit,/sequence-content/,'从轨道空白处框选');
    await actualClick(video);
    const originalSelection = await read(query(video+'.sequence-marked')+'.textContent');
    await checkSilentVideoPoint({x:box.x,y:box.y});
    assert.equal(await read(query(video+'.sequence-marked')+'.textContent'),originalSelection,'右击空白不改变原选区');
    await mouse('mousePressed',box.x,box.y);
    await mouse('mouseMoved',box.toX,box.toY);
    await wait(count(video+'.sequence-marked')+'===2','拖动中应预览两个候选');
    await pressKey('Escape',27);
    await wait(query('.timeline-marquee')+'.hidden','Esc 应立即收起时间线选框');
    await mouse('mouseReleased',box.toX,box.toY);
    assert.equal(await read(count(video+'.sequence-marked')),1,'取消后松手应保留原来的单选');
    assert.equal(await read(query(video+'.sequence-marked')+'.textContent'),originalSelection);
    await mouse('mousePressed',box.x,box.y);
    await mouse('mouseMoved',(box.x+box.toX)/2,box.toY);
    await mouse('mouseMoved',box.toX,box.toY);
    await mouse('mouseReleased',box.toX,box.toY);
    await wait(count(video+'.sequence-marked')+'===2','鼠标框选两个候选');
    await pressDelete();
    await wait(count(video)+'===1 && '+count('.material-used')+'===1','单次 Del 移除两个候选');
    await actualClick('#workspace-toast-undo');
    await wait(count(video)+'===3 && '+count('.material-used')+'===3','一次撤销恢复整个选区');
    assert.equal(await read(query('#workspace-toast-undo')+'.hidden'),true,'撤销删除后应收起同一个撤销按钮');

    picks.push({ title:'选择配乐', files:[files.music] });
    await click('#inspector-tab-music');
    await click('#pick-music');
    await wait(count(music)+'===1','添加配乐');
    picks.push({ title:'选择口播音频', files:[files.otherMusic] });
    await click('#inspector-tab-narration');
    if (!await read(query('#whole-track-settings')+'.open')) await click('#whole-track-summary');
    await click('#pick-narration');
    await wait(count(voice)+'===1','添加口播');
    assert.equal(await read(count('.sequence-video '+emptyHints+',.sequence-voice '+emptyHints)),0,'有素材的视频轨和口播轨应收起空态提示');
    const packedVideo=video+'[data-drop-shot="1"]';
    await actualClick(packedVideo);
    await click('#track-more');
    await click('#clip-actions');
    await read('[...document.querySelectorAll(".sequence-dialog[open] button")].find(button=>button.textContent==="候选包装").click()');
    await read('(() => {const d=document.querySelector(".sequence-dialog[open]");d.querySelector("textarea").value="删除验收";d.querySelector("form").requestSubmit()})()');
    await wait(count(layer)+'===1','添加包装文字');
    for(const row of ['.sequence-shots','.sequence-music','.sequence-voice','.sequence-layer.kind-text']) {
      await checkSilentVideoPoint(await pointerPoint(row+' .sequence-head .track-kind'));
    }
    const shotStrip = '.sequence-shots [data-reorder-shot]';
    await actualClick(packedVideo);
    await checkSilentVideoPoint(await pointerPoint(shotStrip),'此处无菜单，可双击进入编辑');
    assert.ok(await read(query(shotStrip)+'.matches(".sequence-marked:focus") && '+count('.sequence-marked')+'===1'),'右击分镜后焦点和唯一选区同步');
    await pressKey('c',67,2);
    await wait(query('#notice')+'.textContent.includes("请选择一个视频、口播或字幕片段")','分镜不支持复制时不复制之前选中的视频');
    await pressKey('Escape',27);
    await wait('!'+query(contextHint)+'.textContent && document.activeElement==='+query(shotStrip),'Esc 清除操作提示并保留分镜焦点');
    await read(query(shotStrip)+'.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))');
    await wait('!!document.querySelector("dialog[open]")','提示对应真实分镜编辑入口');
    await pressKey('Escape',27);
    await wait('!document.querySelector("dialog[open]")','取消分镜编辑');
    await menuActions(layer,['delete']);
    await pressKey('Delete',46);
    await wait(count(layer)+'===0','菜单中的 Delete 只移除包装文字');
    await undo();
    await wait(count(layer)+'===1','撤销恢复包装文字');
    await emulate('dark');
    await wait('document.documentElement.dataset.theme==="dark"','深色时间线');
    await menuActions(voice,['delete','mute','speed']);
    await capture('dark-voice-menu');
    await pressKey('Escape',27);
    await wait('document.activeElement==='+query(voice),'Esc 回到整段口播');
    await pressKey('F10',121,8);
    await wait('document.activeElement.matches("#video-track-menu:popover-open [data-action=delete]")','Shift+F10 打开整段口播并聚焦首项');
    await pressKey('End',35);
    await wait('document.activeElement.dataset.action==="speed"','End 聚焦倍速命令');
    await pressKey('Escape',27);
    await menuActions(music,['delete','mute','speed']);
    await chooseVideoCommand('mute');
    const musicMute='.sequence-music [data-track-action="muted"]';
    await wait(query(musicMute)+'.ariaPressed==="true"','配乐菜单与轨头共用静音状态');
    await menuActions(music,['delete','mute','speed']);
    await chooseVideoCommand('mute');
    await wait(query(musicMute)+'.ariaPressed==="false"','从菜单取消静音');
    await resizeTimeline(1366,768);
    await menuActions(music,['delete','mute','speed']);
    await capture('compact-music-menu');
    await chooseVideoCommand('speed');
    await wait('!!document.querySelector("dialog[open] input[type=number]")','配乐菜单复用倍速编辑');
    await pressKey('Escape',27);
    await wait('!document.querySelector("dialog[open]")','取消倍速修改');
    await wait('document.activeElement==='+query(music),'取消后回到配乐片段');
    await resizeTimeline(1400,960);
    await actualClick(packedVideo);
    await click('#timeline-play');
    const monitor='.draft-transport-preview:not([hidden])', title=monitor+' .draft-text-overlay';
    await wait(query(title)+'?.textContent==="删除验收"','时间线播放器显示当前片段的文字包装');
    await click('#timeline-play');
    await read('window.checkedTrackVideo='+query(monitor+' video'));
    await wait('!!window.checkedTrackVideo && window.checkedTrackVideo.paused','待预览画面暂停再操作轨头');
    const layerEye='.sequence-layer [data-track-action="hidden"]';
    await actualClick(layerEye);
    await wait('!'+query(title)+' && '+query(layerEye)+'.ariaPressed==="true"','关闭眼睛立即隐藏暂停帧上的文字');
    await actualClick(layerEye);
    await wait(query(title)+'?.textContent==="删除验收"','再次打开眼睛在原帧恢复文字');
    assert.ok(await read('window.checkedTrackVideo==='+query(monitor+' video')+' && window.checkedTrackVideo.paused'),'切眼睛保留播放器节点和暂停状态');
    for (const [name, target] of [['配乐',music], ['包装',layer], ['口播',voice]]) {
      await actualClick(target);
      await pressDelete();
      await wait(count(target)+'===0', name+'选中后按 Del');
      await undo();
      await wait(count(target)+'===1',name+'撤销后恢复');
    }

    picks.push({ title:'选择素材文件夹',files:[library] });
    await click('#material-import');
    await click('#material-import-directory');
    await wait('!!'+query('#material-folders .material-folder'),'添加素材目录');
    await read(query('#material-folders .material-folder') + '.dispatchEvent(new MouseEvent("dblclick", {bubbles:true}))');
    await wait(query(tile(files.red))+'?.dataset.used==="true" && !!'+query(tile(files.still))+' && !'+query(tile(files.still))+'.dataset.used','文件夹应区分已用与未用素材');
    await click('#add-shot');
    const emptyShot='.sequence-video .sequence-empty[data-drop-shot="3"]';
    await wait('!!'+query(emptyShot),'新建空分镜保留候选落点');
    const libraryDrop = selector=>'(() => {const source='+query(tile(files.red))+',target='+query(selector)+',dt=new DataTransfer();'
      +'for(const [el,type] of [[source,"dragstart"],[target,"dragover"],[target,"drop"],[source,"dragend"]])el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt}));})()';
    await read(libraryDrop(emptyShot));
    await wait(count(video)+'===4 && '+query(video+'[data-drop-shot="3"]')+'?.title.includes("红色")','从素材库拖入空分镜应落在该格');
    await undo();await wait('!!'+query(emptyShot),'撤销拖入应恢复空位');
    await undo();await wait('!'+query(emptyShot),'撤销新增分镜');
    await read(libraryDrop('.sequence-video [data-drop-shot="1"]'));
    await wait(count(video)+'===4 && '+query(tile(files.red)+' .material-used')+'.title.includes("1、2")','重复源文件用于两个分镜时应标出两个分镜号');
    const pickCount=openedPickers.length;
    const secondRow=slot+'[data-candidate-index="1"]';
    await actualClick(video);
    const cell=(shot,lane)=>video+'[data-drop-shot="'+shot+'"][data-candidate-index="'+lane+'"]';
    const secondUpper=cell(1,0), secondLower=cell(1,1);
    const redName=path.basename(files.red), greenName=path.basename(files.green);
    const owns=(selector,name)=>query(selector+' .sequence-clip-name')+'?.textContent==='+JSON.stringify(name);
    const undoKey=()=>pressKey('z',90,2), redoKey=()=>pressKey('y',89,2);
    const originalOrder=shotCount+'===3 && '+owns(cell(0,0),redName)+' && '+owns(secondUpper,greenName)+' && '+owns(secondLower,redName);
    await wait(originalOrder,'第二镜上下轨应分别为绿色和红色候选');
    for(const [theme,name] of [['light','浅色'],['dark','深色']]) {
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[
        {name:'prefers-color-scheme',value:theme},{name:'prefers-reduced-motion',value:'reduce'}]});
      await wait('document.documentElement.dataset.theme==='+JSON.stringify(theme),'切换右键菜单主题');
      await openVideoMenu(await pointerPoint(cell(0,0)));
      assert.match(await read('getComputedStyle('+query(videoMenu)+').backdropFilter'),/blur\(/,'视频菜单使用磨砂材质');
      const rect=await read(`(()=>{
        const clip=${query(cell(0,0))}.getBoundingClientRect(), menu=${query(videoMenu)}.getBoundingClientRect();
        const x=Math.max(0,Math.floor(Math.min(clip.x-95,menu.x-32))), y=Math.max(0,Math.floor(Math.min(clip.y-75,menu.y-32)));
        return {x,y,width:Math.min(innerWidth-x,Math.ceil(Math.max(640,menu.right+72-x))),
          height:Math.min(innerHeight-y,Math.ceil(Math.max(260,menu.bottom+36-y)))};
      })()`);
      await fs.writeFile(path.join(root,'视频轨道菜单-'+name+'.png'),(await win.webContents.capturePage(rect)).toPNG());
      await pressKey('Escape',27);
    }
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]});
    await checkSilentVideoPoint(await pointerPoint(secondRow));
    await actualClick(cell(0,0));
    await openVideoMenu(await pointerPoint(secondUpper),['静音片段']);
    await pressKey('ArrowUp',38);
    assert.equal(await read('document.activeElement.dataset.action'),'right','从菜单向上到最后一项');
    await pressKey('Escape',27);
    await wait('!'+query(videoMenu)+' && document.activeElement==='+query(secondUpper),'取消候选菜单后焦点返回右击的片段');
    assert.ok(await read(query(secondUpper)+'.matches(".sequence-marked") && '+count('.sequence-marked')+'===1'),'Esc 后保留右击的候选为唯一选区');
    await pressDelete();
    const greenRemoved='![...document.querySelectorAll(".sequence-video .sequence-clip-name")].some(el=>el.textContent==='+JSON.stringify(greenName)+')';
    await wait(count(video)+'===3 && '+owns(cell(0,0),redName)+' && '+greenRemoved,'Esc 后 Delete 仅移除右击的绿色候选');
    await undoKey();await wait(originalOrder,'撤销恢复右击的绿色候选');
    await read(query(secondUpper)+'.focus()');
    await pressKey('F10',121,8);
    await wait('!!'+query(videoMenu),'Shift+F10 对焦点候选显示同一菜单');
    assert.equal(await read('document.activeElement.dataset.action'),'delete','键盘打开时焦点落在首个可用命令');
    await pressKey('Escape',27);
    await actualClick(cell(0,0));
    const cursorPoint=await read(`(() => {
      const target=${query(cell(0,0))}.getBoundingClientRect(), cursor=${query('.sequence-cursor')}.getBoundingClientRect();
      const x=cursor.right-1, y=target.top+target.height/2;
      return document.elementFromPoint(x,y)?.matches('.sequence-cursor') && {x,y};
    })()`);
    assert.ok(cursorPoint,'播放头应覆盖候选起点');
    await openVideoMenu(cursorPoint);
    await pressKey('Escape',27);
    await openVideoMenu(await pointerPoint(secondLower));
    await chooseVideoCommand('delete');
    await wait(count(video)+'===3 && !'+query(secondLower)+' && '+owns(cell(0,0),redName)+' && '+owns(secondUpper,greenName),
      '从第二轨删除只移除右击的候选，保留其他分镜的同源素材及同镜上轨');
    await undoKey(); await wait(originalOrder,'Ctrl+Z 恢复删除的指定候选');
    await openVideoMenu(await pointerPoint(secondLower));
    await chooseVideoCommand('left');
    const blank=(shot,lane=0)=>'.sequence-video .sequence-empty[data-drop-shot="'+shot+'"][data-candidate-index="'+lane+'"]';
    const strip=shot=>'.sequence-shots [data-drop-shot="'+shot+'"]';
    const aligned=(target,index)=>'Math.abs(parseFloat('+query(target)+'.style.left)-parseFloat('+query(strip(index))+'.style.left))<1';
    const leftInserted=shotCount+'===4 && '+count(video)+'===4 && !!'+query(blank(1))+' && !!'+query(blank(1,1))+
      ' && '+owns(cell(2,0),greenName)+' && '+owns(cell(2,1),redName)+' && '+aligned(cell(2,1),2)+' && '+aligned(layer,2);
    await wait(leftInserted,'从第二视频轨向左插入真正的空分镜，上下轨和绑定包装整体后移');
    await wait(query(monitor)+' && !'+query(monitor+' video'),'播放头定位空镜，预览不能残留前一个画面');
    await undoKey(); await wait(originalOrder+' && '+aligned(secondLower,1),'撤销空分镜恢复原片位置');
    await redoKey(); await wait(leftInserted,'重做重新腾出完整分镜和落点');
    await read(libraryDrop(blank(1,1)));
    await wait(shotCount+'===4 && '+count(video)+'===5 && '+owns(cell(1,1),redName)+' && '+aligned(cell(1,1),1),'拖入的素材属于新增分镜，同时能进入指定视频轨');
    saveTarget=path.join(root,'填入空分镜.sdworkbench');
    await click('#save-project');
    await wait(query('#notice')+'.textContent.includes("工程已保存")','保存新增分镜');
    const inserted=(await require('../src/project-format.cjs').loadProject(saveTarget)).config;
    assert.deepEqual(inserted.shots.map(group=>group.length),[1,1,2,1]);
    assert.ok(inserted.shots[1][0].videoStart < inserted.shots[2][1].videoStart,'重开磁盘工程保留新增分镜与后续轨道位置');
    assert.ok(!inserted.shots.flat().some(clip=>clip.videoGaps?.length),'新操作只保存结构分镜');
    saveTarget=project;
    await undoKey();await wait(leftInserted,'撤销填充只还原新镜空槽');
    await undoKey();await wait(originalOrder,'撤销新镜');
    await openVideoMenu(await pointerPoint(cell(2,0)),['静音片段']);
    await chooseVideoCommand('right');
    await wait(shotCount+'===4 && '+count(video)+'===4 && !!'+query(blank(3))+' && '+owns(cell(2,0),path.basename(files.blue)),'在末尾向右追加独立空镜');
    await read(libraryDrop(blank(3)));
    await wait(shotCount+'===4 && '+owns(cell(3,0),redName)+' && '+aligned(cell(3,0),3),'末尾新增分镜可以接收素材');
    await undoKey();await wait('!!'+query(blank(3)),'撤销末镜素材');
    await undoKey();await wait(originalOrder,'撤销末尾分镜');
    const stripLock='[data-control-key="shot-strip"] [data-track-action="locked"]';
    await actualClick(stripLock);
    await wait(query(stripLock)+'.ariaPressed==="true"','锁定分镜轨');
    await openVideoMenu(await pointerPoint(secondLower),commands.slice(-2));
    await pressKey('Escape',27);
    await undoKey();
    await wait(query(stripLock)+'.ariaPressed==="false"','撤销分镜轨锁定');
    const previewVolume=query('#preview')+'.volume';
    const mutedWave=secondLower+' .waveform-muted';
    await actualClick(secondLower);
    await read(query('#track-volume')+'.value="37";'+query('#track-volume-apply')+'.click()');
    await wait(previewVolume+'===.37','当前片段预览采用 37% 音量');
    await click('#timeline-play');
    await wait(query(monitor+' video')+'?.volume===.37','实时预览采用片段音量');
    await click('#timeline-play');
    await openVideoMenu(await pointerPoint(secondLower)); await chooseVideoCommand('mute');
    await wait('!!'+query(mutedWave)+' && !'+query(cell(0,0)+' .waveform-muted')+' && '+previewVolume+'===0 && '+query(monitor+' video')+'?.muted && document.activeElement==='+query(secondLower),'立即静音当前实例与实时预览并归还焦点');
    await undoKey(); await wait('!'+query(mutedWave),'撤销恢复片段原声');
    await redoKey(); await wait('!!'+query(mutedWave),'重做静音');
    await wait(query('#draft-save-status')+'.dataset.state==="saved"', '片段静音写入自动草稿');
    const draftDir=path.join(root,'profile','drafts');
    const draftFiles=(await fs.readdir(draftDir)).filter(file=>file.endsWith('.sdworkbench'));
    const drafts=await Promise.all(draftFiles.map(async file=>JSON.parse(await fs.readFile(path.join(draftDir,file),'utf8')).config));
    assert.ok(drafts.some(config=>config.shots[1]?.[1]?.sourceMuted && config.shots[1][1].volume===37 && !config.shots[0][0].sourceMuted),'自动草稿保存独立静音和原来音量');
    saveTarget=path.join(root,'片段静音.sdworkbench');
    await click('#save-project'); await wait(query('#notice')+'.textContent.includes("工程已保存")','保存单个片段静音');
    const savedMute=(await require('../src/project-format.cjs').loadProject(saveTarget)).config;
    assert.ok(savedMute.shots[1][1].sourceMuted && savedMute.shots[1][1].volume===37 && !savedMute.shots[0][0].sourceMuted);
    picks.push({title:'打开工程',files:[saveTarget]});
    await click('#open-project'); await wait(query('#notice')+'.textContent.includes("已打开工程") && !!'+query(mutedWave),'重开后独立片段仍静音');
    saveTarget=project;
    await actualClick(cell(0,0)); await wait(previewVolume+'===1','同源另一片段原声正常');
    await actualClick(tile(files.red)); await wait(previewVolume+'===1','素材库试听原片有声');
    await actualClick(secondLower); await wait(previewVolume+'===0','选中静音片段的播放器保持静音');
    const laneMute='[data-control-key="vis1"] [data-track-action="muted"]';
    // Open a second command in the same event turn, before the previous edit's next paint.
    await read(`document.addEventListener('click', () => {
      const clip=${query(secondLower)}, r=clip.getBoundingClientRect();
      clip.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,
        clientX:r.left+r.width/2,clientY:r.top+r.height/2}));
    }, {once:true})`);
    await actualClick(laneMute);
    await read('new Promise(done=>requestAnimationFrame(done))');
    assert.ok(await read(query(videoMenu)+'===document.activeElement'),'连续操作时整轨静音的刷新应保留刚打开的菜单和焦点');
    await pressKey('Escape',27);
    assert.ok(await read(query(secondLower)+'===document.activeElement'),'退出菜单应将焦点交还刚刚右击的片段');
    await openVideoMenu(await pointerPoint(secondLower),[],true); await chooseVideoCommand('mute');
    await wait('!!'+query(mutedWave)+' && '+previewVolume+'===0 && !'+query(secondLower)+'.title.includes("已静音")','取消片段静音时整轨静音仍生效');
    await click('#keep-audio');
    await wait('!'+query('#keep-audio')+'.checked && '+query(laneMute)+'.ariaPressed==="true"','关闭全局原声，保留整轨静音');
    await read('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
    await actualClick(laneMute);
    await wait(query(laneMute)+'.ariaPressed==="false" && !'+query('#keep-audio')+'.checked && '+previewVolume+'===0','整轨取消静音后仍遵循全局原声开关');
    assert.ok(await read(query(laneMute)+'===document.activeElement'),'单独切换整轨静音后焦点应保留在轨道按钮');
    await click('#keep-audio');
    await wait('!'+query(mutedWave)+' && '+previewVolume+'===.37 && '+query('#track-volume')+'.value==="37"','开启全局原声后恢复原有 37% 音量');
    await checkSilentVideoPoint(await pointerPoint('.sequence-video .track-kind'));
    assert.deepEqual(openedPickers.slice(pickCount),['打开工程'],'只有显式重开工程应打开文件框');
    await actualClick(tile(files.red));
    await pressDelete();
    await wait(query('#material-remove-dialog')+'.open && '+query('#material-remove-detail')+'.textContent.includes("2 个对应片段")','两个分镜的同源实例应合并确认');
    await pressKey('Escape',27);
    await wait(originalOrder+' && !'+query('#material-remove-dialog')+'.open','取消后所有候选和分镜顺序保留');
    await pressDelete(); await actualClick('#material-remove-confirm');
    await wait(count(video)+'===2 && !'+query(tile(files.red))+' && '+owns(secondUpper,greenName)+' && '+shotCount+'===3', '从素材库移除两个分镜中的同源候选，保留其他片段和分镜');
    assert.deepEqual(await fs.readFile(files.red), original, '删除库素材后原文件的每个字节都应保留');
    await undo();
    await wait(count(video)+'===4 && '+query(tile(files.red))+'?.dataset.used==="true"', '撤销应还原文件夹素材及其使用标记');
    await actualClick(tile(files.red));
    await pressDelete();
    await actualClick('#material-remove-confirm');
    await wait('!' + query(tile(files.red)), '再次移除在用素材');
    const action=(lane,command)=>'[data-control-key="'+lane+'"] [data-track-action="'+command+'"]';
    const lock=action('vis0','locked'), hide=action('vis0','hidden'), solo=action('music0','solo'), mute=action('vis0','muted');
    assert.deepEqual(await read('[...document.querySelectorAll(\'[data-lane-key="vis0"] [data-track-action]\')].map(el=>el.dataset.trackAction)'),
      ['disabled','locked','hidden','muted','solo']);
    await actualClick(video);
    await actualClick(lock);
    await wait(query(lock)+'.ariaPressed==="true"','锁定视频轨');
    assert.equal(await read(query(video)+'.closest(".sequence-content").inert'),true);
    const lockedPoint=await read('(() => {const r='+query(video)+'.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
    await checkSilentVideoPoint(lockedPoint);
    await read(query('#timeline-clock')+'.focus()');await pressDelete();
    assert.equal(await read(count(video)),2);
    await undo();await wait(query(lock)+'.ariaPressed==="false"','轨道锁可撤销');
    for(const key of [hide,solo,mute]) {
      await actualClick(key);
      await wait(query(key)+'.ariaPressed==="true"','轨头开关应立即反馈状态');
    }
    const layerHide='.sequence-layer [data-track-action="hidden"]';
    await actualClick(layerHide);
    await wait(query(layerHide)+'.ariaPressed==="true"','旧工程包装轨首次切换绑定持久轨号');
    await click('#save-project');
    await wait(query('#notice') + '.textContent.includes("工程已保存")', '保存素材库移除状态');
    picks.push({title: '打开工程', files: [project]});
    await click('#open-project');
    await wait(query('#notice') + '.textContent.includes("已打开工程")', '重新载入磁盘工程');
    assert.equal(await read(count(video) + '===2 && !' + query(tile(files.red)) + ' && '+owns(secondUpper,greenName)+' && '+shotCount+'===3'), true,
      '重开后同源轨道片段均已移除，独立片段与三个分镜保留');
    await wait([hide,solo,mute,layerHide].map(selector=>query(selector)+'.ariaPressed==="true"').join(' && '),'重开保留视频、配乐和包装轨操作');
    const fixture=JSON.parse(await fs.readFile(path.join(root,'片段静音.sdworkbench'),'utf8'));
    const config=fixture.config,voiceId=config.narrationId;
    config.narrationMode='segmented';
    config.segmentNarrationIds=[[],[voiceId],[]];
    config.segmentVoiceCuts=[[],[null],[]];
    config.generatedCaptions={[voiceId]:{name:'绑定字幕',cues:[{start:0,end:400,text:'跟随分镜'}]}};
    config.timelineCaptions={name:'独立字幕',cues:[{start:300,end:500,text:'固定时间'}]};
    async function reopenFixture(name) {
      const file=path.join(root,name+'.sdworkbench');
      await fs.writeFile(file,JSON.stringify(fixture));
      picks.push({title:'打开工程',files:[file]});
      await click('#open-project');
      await wait(query('#notice')+'.textContent.includes("已打开工程") && '+shotCount+'===3','打开'+name);
    }
    await reopenFixture('带分镜口播与固定字幕');
    const speechCaption='[data-lane-key="caption0"] .sequence-block';
    const fixedCaption='[data-lane-key="pasted-captions"] .sequence-block';
    await wait(aligned(voice,1)+' && '+aligned(speechCaption,1),'插入前分镜口播和字幕对齐');
    await actualClick(cell(0,0));
    await checkSilentVideoPoint(await pointerPoint(fixedCaption),'此处无菜单，可双击进入编辑');
    assert.ok(await read(query(fixedCaption)+'.matches(".sequence-marked:focus") && '+count('.sequence-marked')+'===1'),'右击字幕将旧的视频选区移到字幕');
    const retained=await read(`(async()=>{
      const old=${query(fixedCaption)};
      timeline.refresh();
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const current=${query(fixedCaption)};
      return current!==old && current.matches('.sequence-marked:focus') &&
        document.querySelectorAll('.sequence-marked').length===1 && current.textContent==='固定时间';
    })()`);
    assert.ok(retained,'时间线重绘后，右击字幕仍同时持有焦点和唯一选区');
    await pressKey('c',67,2);
    await wait(query('#notice')+'.textContent.includes("已复制字幕")','Ctrl+C 的复制对象为字幕');
    await pressDelete();
    await wait('!'+query(fixedCaption)+' && '+originalOrder,'Delete 仅删除右击字幕并保留全部原候选');
    await undoKey();
    await wait(query(fixedCaption)+'?.textContent==="固定时间" && '+originalOrder,'撤销恢复刚删除的固定字幕');
    const fixedTimeRatio='parseFloat('+query(fixedCaption)+'.style.left)/parseFloat('+query(strip(0))+'.style.width)';
    const fixedAt=await read(fixedTimeRatio);
    await openVideoMenu(await pointerPoint(cell(0,0)));
    await chooseVideoCommand('right');
    await wait(leftInserted+' && '+aligned(voice,2)+' && '+aligned(speechCaption,2),'向右插入空镜后分镜口播、字幕、视频和包装仍对齐');
    assert.ok(Math.abs(await read(fixedTimeRatio)-fixedAt)<.002,'独立字幕保持绝对时间');
    await undoKey();await wait(originalOrder+' && '+aligned(voice,1),'撤销恢复口播和视频');
    // A legacy free-positioned clip extends across the first cut on the lower lane.
    const originalStart = config.shots[1][1].videoStart;
    config.shots[1][1].videoStart=1.25;
    await reopenFixture('跨越分镜边界的旧工程');
    await openVideoMenu(await pointerPoint(cell(0,0)));
    await chooseVideoCommand('right');
    await wait(query('#notice')+'.textContent.includes("跨过此分镜边界") && '+originalOrder,'跨界片段给出可执行的提示，原工程完整保留');

    // Older projects can have pictures on the timeline without an explicit library bin.
    delete config.materialBins;
    delete config.libraryFolders;
    delete config.materialFolderKeys;
    config.shots[1][1].videoStart=originalStart;
    await reopenFixture('仅从时间线恢复素材库的旧工程');
    const redTile = tile(files.red);
    const selectRed = redTile+' ~ input[type="checkbox"]';
    const libraryHasRed = '!!'+query(redTile);
    const libraryDialogClosed = '!'+query('#material-remove-dialog')+'.open';
    const otherShots = owns(secondUpper,greenName)+' && '+owns(cell(2,0),path.basename(files.blue));
    const tilePoint = await pointerPoint(redTile);
    await mouse('mouseMoved',tilePoint.x,tilePoint.y);
    await actualClick(selectRed);
    await wait(query(selectRed)+'.checked && document.activeElement==='+query(selectRed),'素材库保留已勾选素材和键盘焦点');
    await openVideoMenu(await pointerPoint(secondLower),[],true);
    await chooseVideoCommand('delete');
    await wait(count(video)+'===3 && !'+query(secondLower)+' && '+owns(cell(0,0),redName)+' && '+otherShots+
      ' && '+libraryHasRed+' && '+libraryDialogClosed,'右键删除只影响第二镜的红色片段，仍可在素材库找到原片');
    await actualClick(redTile);
    await wait('document.activeElement==='+query(redTile),'按 Delete 前先在素材库预览同一源视频');
    await actualClick(cell(0,0));
    await pressDelete();
    const lastRemoved = count(video)+'===2 && !'+query(cell(0,0))+' && '+otherShots+' && '+libraryHasRed+
      ' && !'+query(redTile)+'.dataset.used && '+libraryDialogClosed;
    await wait(lastRemoved,'Delete 移除最后一个红色实例后原片仍在库中，已用标记清除');
    saveTarget=path.join(root,'仅移除轨道实例.sdworkbench');
    await click('#save-project');
    await wait(query('#notice')+'.textContent.includes("工程已保存")','保存删除最后实例后的工程');
    picks.push({title:'打开工程',files:[saveTarget]});
    await click('#open-project');
    await wait(query('#notice')+'.textContent.includes("已打开工程") && '+lastRemoved,'重开工程保留未使用的素材和其他镜头');
    await dragLibraryItem(win.webContents,await pointerPoint(redTile),()=>pointerPoint(blank(0)),
      'application/x-sd-workbench-material',()=>wait(query(blank(0))+'?.dataset.materialDrop==="active"','素材库原片可再次拖入第一镜'));
    const redRestored = count(video)+'===3 && '+owns(cell(0,0),redName)+' && '+otherShots+' && '+query(redTile)+'?.dataset.used==="true"';
    await wait(redRestored,'重新拖入源视频后只新增一个实例并恢复已用标记');
    await pressDelete();
    await wait(lastRemoved,'素材卡拖放后直接按 Delete 只移除刚放入的片段');
    await undoKey();
    await wait(redRestored,'撤销恢复刚放入的红色实例');
    const addPoint = await pointerPoint(redTile);
    await mouse('mouseMoved',addPoint.x,addPoint.y);
    await actualClick(redTile+' ~ .material-quick-add');
    await wait(query('#material-add-dialog')+'.open','素材卡加号打开分镜选择器');
    await actualClick('#material-add-confirm');
    await wait(count(video)+'===4 && '+owns(cell(3,0),redName),'加号将同一原片加入新分镜');
    await pressDelete();
    await wait(redRestored+' && !'+query(cell(3,0))+' && '+libraryDialogClosed,'通过加号放入后直接按 Delete，移除新增片段并保留同源旧片段');
    assert.deepEqual(await fs.readFile(files.red),original,'轨道删除和再次拖入均保留磁盘原视频');
    assert.deepEqual(picks,[]);
    console.log('视频轨右键菜单、空分镜插入、撤销重做、框选删除、保留同源素材及重新拖入后直接删除通过。');
  } finally {
    win.webContents.debugger.detach();
    win.destroy();
  }
}

check().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app,nativeTheme} = require('electron');
const {launchDesktop} = require('../src/desktop.cjs');
const {inspectAsset} = require('../src/media.cjs');
const {saveProject,loadProject} = require('../src/project-format.cjs');
const {ffmpeg,postScriptName} = require('./fixtures.cjs');
const vendorPath = require('../src/vendor-path.cjs');
const {clickStudioCommand, clickVisible, followSystemTheme} = require('./desktop-input.cjs');
const bundledFonts = require('../src/ui/bundled-caption-fonts.js');
app.commandLine.appendSwitch('force-device-scale-factor','1');

async function run(root) {
  app.setPath('userData',path.join(root,'electron'));
  const video = path.join(root,'一起吃早餐.mp4');
  const voice = path.join(root,'早餐旁白.wav');
  await Promise.all([
    ffmpeg(['-f','lavfi','-i','color=c=teal:s=144x256:r=24:d=9','-c:v','libx264','-threads','1',video]),
    ffmpeg(['-f','lavfi','-i','sine=frequency=320:d=9',voice]),
  ]);
  const catalog = new Map([['v',await inspectAsset(video,'video')],['a',await inspectAsset(voice,'audio')]]);
  const subtitles = {name:'早餐字幕.srt',cues:[
    {start:0,end:8060,text:'A 早上起来先热一杯牛奶，再把吐司放进烤箱，等厨房里有了香气，坐下来一起吃早餐。'},
    {start:8060,end:8980,text:'开动了！'}]};
  const spoken = {name:'原口播',cues:[{start:0,end:2000,text:'一起吃早餐'},{start:2100,end:8000,text:'第二句台词'}]};
  const file = path.join(root,'早餐旧工程.jiajian'), saved = path.join(root,'早餐排版.jiajian');
  await saveProject(file,{shots:[[{id:'v', start:0, end:9}]],ratio:'9:16',resolution:720,fps:24,fit:'fit',keepAudio:false,
    unordered:false,useOriginal:true,useMirrors:false,musicIds:[],musicVolume:30,count:1,narrationId:'a',
    timelineCaptions:{name:'时间轴字幕',cues:[{start:8300,end:8970,text:'落点',
      words:[{text:'落点',start:8440,end:8600}],highlights:[{word:'落点',color:'#ffeedd'}]}]},
    subtitles, generatedCaptions:{a:spoken}, subtitleStyle:{position:'custom',x:2,y:2,font:'arial'}},catalog);
  const old = JSON.parse(await fs.readFile(file));
  old.version = 7;
  delete old.config.subtitleStyle.layout;
  await fs.writeFile(file,JSON.stringify(old));
  const open = [file,saved];
  app.on('web-contents-created', (_event, contents) => contents.on('console-message',event => {
    if (event.level === 'error') console.error(event.message,event.sourceId,event.lineNumber);
  }));
  const win = await launchDesktop({show:false,dataDirectory:path.join(root,'profile'),dialogs:{
    async showOpenDialog() {return {canceled:false,filePaths:[open.shift()]};},
    async showSaveDialog() {return {canceled:false,filePath:saved};},
  }});
  win.setContentSize(1366,768);
  win.show();
  const wc = win.webContents, read = expr => wc.executeJavaScript(expr,true);
  wc.setBackgroundThrottling(false);
  wc.debugger.attach();
  async function wait(expr) {
    for (const until=Date.now()+15000; Date.now()<until;) {
      if (await read(expr)) return;
      await delay(40);
    }
    throw Error('等待超时 '+expr+' / '+ await read('JSON.stringify({operation,mode,projectName,notice:document.querySelector("#notice").textContent,project:document.querySelector("#project-status").textContent})'));
  }
  async function click(selector) {
    for (const until=Date.now()+4000;;) {
      try {await clickVisible(wc,selector); return;}
      catch(error) {if (Date.now()>=until) throw error; await delay(50);}
    }
  }
  async function change(selector, value) {
    await read('(()=>{const e=document.querySelector('+JSON.stringify(selector)+'); e.value='+JSON.stringify(value)
      +'; e.dispatchEvent(new Event("input",{bubbles:true})); e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  }
  const layout = () => read('captionInspector.read().layout');
  await followSystemTheme(wc,click);
  await click('#home-open-project');
  await wait('!operation && projectName.includes("早餐旧工程")');
  if (await read('document.querySelector("#editing-tour button")?.checkVisibility()')) await click('#editing-tour button');
  await click('#inspector-tab-subtitles');
  assert.deepEqual(await layout(), {mode:'legacy',columns:0,safeArea:false});
  assert.ok(await read('document.querySelector("#caption-safe-field").hidden'));
  await change('#caption-layout-mode','auto');
  assert.deepEqual(await layout(), {mode:'auto',columns:0,safeArea:true});
  await change('#caption-layout-columns','11');
  await click('#caption-save-preset');
  await change('#caption-preset-name','早餐竖屏');
  await click('#caption-confirm-preset');
  await click('#caption-safe-field');
  await change('#caption-layout-mode','legacy');
  await click('#caption-personal-presets button[title="早餐竖屏"]');
  assert.deepEqual(await layout(), {mode:'auto',columns:11,safeArea:true});
  assert.equal(await read('document.querySelector("#caption-preset-label").textContent'),'早餐竖屏');
  await click('#timeline-play');
  await wait('document.querySelector(".draft-text-overlay")?.textContent.length > 0');
  await click('#timeline-play');
  const cue = '.draft-transport-preview .draft-text-overlay';
  const sample = await read('document.querySelector('+JSON.stringify(cue)+').textContent');
  assert.ok(sample.includes('\n') && sample.length < subtitles.cues[0].text.length);
  await wait('document.fonts.status === "loaded"');
  const fontPixels = 'parseFloat(getComputedStyle(document.querySelector('+JSON.stringify(cue)+')).fontSize)';
  const initialPixels = await read(fontPixels);
  const originalSize = await read("document.querySelector('#caption-size-slider').valueAsNumber");
  const minimum = await read(`(() => {
    const slider = document.querySelector('#caption-size-slider');
    slider.scrollIntoView({block:'center',behavior:'instant'});
    const r = slider.getBoundingClientRect(), x = r.left+3, y = r.top+r.height/2;
    return document.elementFromPoint(x,y) === slider ? {x,y} : null;
  })()`);
  assert.ok(minimum,'真实滑块应可点击');
  await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',...minimum,button:'left',buttons:1,clickCount:1});
  await wait(fontPixels+' < '+initialPixels*.8);
  assert.equal(await read('timelineState().subtitleStyle.size'),8,'松手前主播放器与时间线均应采用当前字号');
  await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',...minimum,button:'left',buttons:0,clickCount:1});
  await change('#caption-size-slider',originalSize);
  await wait('Math.abs('+fontPixels+' - '+initialPixels+') < 1');
  const fontNode = await wc.debugger.sendCommand('DOM.getDocument');
  const selectedText = await wc.debugger.sendCommand('DOM.querySelector',{nodeId:fontNode.root.nodeId,selector:cue});
  await wc.debugger.sendCommand('DOM.enable');
  await wc.debugger.sendCommand('CSS.enable');
  const used = await wc.debugger.sendCommand('CSS.getPlatformFontsForNode',{nodeId:selectedText.nodeId});
  assert.ok(used.fonts.some(font=>font.isCustomFont && font.glyphCount>0 && font.familyName.includes('Noto Sans CJK')),JSON.stringify(used.fonts));
  const inside = await read('(()=>{const el=document.querySelector('+JSON.stringify(cue)+');const r=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();'
    +'const stroke=parseFloat(getComputedStyle(el).webkitTextStrokeWidth)/2;'
    +'return r.left-stroke>=p.left+p.width*.1-1 && r.right+stroke<=p.right-p.width*.1+1 && r.top-stroke>=p.top+p.height*.1-1 && r.bottom+stroke<=p.bottom-p.height*.1+1;})()');
  assert.ok(inside,'草稿两行字幕应包含在四边 10% 的安全区内');
  const menu = await read('[...document.querySelectorAll("#caption-font option")].map(o=>[o.value,o.textContent])');
  for (const font of bundledFonts) {
    assert.ok(menu.some(([id,label])=>id===font.id && label===font.label));
    await change('#caption-font',font.id);
    await click('#timeline-play');
    await wait('document.querySelector('+JSON.stringify(cue)+')?.style.fontFamily.includes('+JSON.stringify(font.id)+')');
    await click('#timeline-play');
    await wait('document.fonts.status==="loaded"');
    const {nodeId} = await wc.debugger.sendCommand('DOM.querySelector',{nodeId:fontNode.root.nodeId,selector:cue});
    const {fonts} = await wc.debugger.sendCommand('CSS.getPlatformFontsForNode',{nodeId});
    const expected = postScriptName(await fs.readFile(vendorPath('fonts','families',font.file)));
    assert.ok(fonts.some(face=>face.isCustomFont && face.glyphCount && face.postScriptName===expected),
      font.label+' '+JSON.stringify(fonts));
    if (font.script === 'latin') assert.ok(fonts.some(face=>face.isCustomFont && face.familyName.includes('Noto Sans CJK')));
  }
  for (const theme of ['light','dark']) {
    nativeTheme.themeSource = theme;
    await wait('document.documentElement.dataset.theme==='+JSON.stringify(theme)+' && !document.documentElement.hasAttribute("data-theme-changing")');
    await read('document.querySelector("#caption-layout-heading").scrollIntoView({block:"center",behavior:"instant"})');
    await wait('[...document.querySelectorAll("#caption-layout-mode,#caption-layout-columns,#caption-safe-field")].every(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})');
    assert.equal(await read('document.documentElement.scrollWidth'),1366);
    if (process.env.JIAJIAN_CAPTION_EVIDENCE) {
      await fs.mkdir(process.env.JIAJIAN_CAPTION_EVIDENCE,{recursive:true});
      const image = await win.capturePage();
      assert.deepEqual(image.getSize(),{width:1366,height:768});
      await fs.writeFile(path.join(process.env.JIAJIAN_CAPTION_EVIDENCE,'1366x768-'+theme+'.png'),image.toPNG());
    }
    win.setContentSize(1000,680);
    await read('document.querySelector("#caption-font").scrollIntoView({block:"center",behavior:"instant"})');
    await wait('(()=>{const el=document.querySelector("#caption-font"),r=el.getBoundingClientRect();return r.width>60 && el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)})()');
    win.setContentSize(1366,768);
  }
  await change('#caption-layout-mode','legacy');
  assert.deepEqual(await read('montageConfig().subtitles'),subtitles);
  await click('#caption-personal-presets button[title="早餐竖屏"]');
  await change('#caption-font',bundledFonts[0].id);
  await click('#inspector-tab-narration');
  if (!await read('document.querySelector("#whole-track-settings").open')) await click('#whole-track-summary');
  await click('#review-narration');
  await click('#recognize-voice-captions');
  const words = '.sequence-dialog[open] textarea';
  await wait('Boolean(document.querySelector('+JSON.stringify(words)+'))');
  await change(words,'先倒牛奶\n再烤吐司');
  await click('.sequence-dialog[open] .sequence-primary');
  await wait('!document.querySelector(".sequence-dialog[open]") && !document.querySelector("#narration-review").open');
  const pasted = '[data-lane-key="pasted-captions"] .sequence-block';
  async function editPasted() {
    await read('document.querySelector('+JSON.stringify(pasted)+').ondblclick()');
    await wait('Boolean(document.querySelector('+JSON.stringify(words)+'))');
  }
  await editPasted();
  await click('.sequence-dialog[open] .sequence-primary');
  await wait('!document.querySelector(".sequence-dialog[open]")');
  assert.deepEqual(await read('montageConfig().timelineCaptions'),old.config.timelineCaptions);
  await editPasted();
  await change(words,'结束');
  await change('.sequence-dialog[open] input[type="number"]','8.68');
  await click('.sequence-dialog[open] .sequence-primary');
  await wait('!document.querySelector(".sequence-dialog[open]")');
  await clickStudioCommand('file','save-project',click);
  await wait('!operation && document.querySelector("#notice").textContent.includes("工程已保存")');
  const stored = (await loadProject(saved)).config;
  assert.deepEqual(stored.subtitleStyle.layout,{mode:'auto',columns:11,safeArea:true});
  assert.equal(stored.subtitleStyle.font,bundledFonts[0].id);
  assert.deepEqual(stored.subtitles,subtitles);
  assert.deepEqual(stored.timelineCaptions.cues,[{start:8680,end:8970,text:'结束',manual:true}]);
  assert.deepEqual(stored.generatedCaptions[stored.narrationId].cues,
    [{...spoken.cues[0],text:'先倒牛奶\n再烤吐司',manual:true},spoken.cues[1]]);
  await clickStudioCommand('file','home-open-project',click);
  await wait('!operation && projectName.includes("早餐排版")');
  assert.deepEqual(await layout(),stored.subtitleStyle.layout);
  assert.equal(await read('captionInspector.read().font'),bundledFonts[0].id);
  assert.deepEqual(await read('montageConfig().subtitles'),subtitles);
  await click('#inspector-tab-subtitles');
  const draftFont = bundledFonts.at(-1).id;
  await change('#caption-font',draftFont);
  const draftButton = '#draft-list .draft-open[title='+JSON.stringify(await read('draftTitle()'))+']';
  await clickStudioCommand('file','title-home',click);
  await wait('document.querySelector('+JSON.stringify(draftButton)+')?.checkVisibility()');
  await click(draftButton);
  await wait('!operation && !document.querySelector("#editor-workspace").hidden && captionInspector.read().font==='+JSON.stringify(draftFont));
  await click('#timeline-play');
  await wait('document.querySelector('+JSON.stringify(cue)+')?.style.fontFamily.includes('+JSON.stringify(draftFont)+')');
  await click('#timeline-play');
  await clickStudioCommand('file','title-home',click);
  await click('#home-create');
  await wait('!projectName && !operation && captionInspector.read().layout.mode==="auto"');
  assert.deepEqual(await layout(), {mode:'auto',columns:11,safeArea:true});
  assert.equal(await read('captionInspector.read().font'), draftFont);
  require('node:fs').writeSync(1, 'caption-layout: all assertions passed\n');
  win.destroy();
}

async function main() {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent,'jiajian-caption-'));
  try {await run(root);}
  finally {
    const actual = await fs.realpath(root);
    assert.equal(path.dirname(actual),parent);
    assert.ok(path.basename(actual).startsWith('jiajian-caption-'));
    await fs.rm(actual,{recursive:true,force:true,maxRetries:2,retryDelay:100}).catch(error=>{
      if (!['EBUSY','EPERM','ENOTEMPTY'].includes(error.code)) throw error;
    });
  }
}
main().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});

'use strict';

if (process.type === 'browser' && process.env.JIAJIAN_TEST_SCREENSHOT) require('./desktop-failure-hook.cjs');

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

async function dragLibraryItem(contents, source, target, mimeType, hover, cancel=false) {
  const client = contents.debugger;
  const send = (method, params) => client.sendCommand('Input.' + method, params);
  let data,point=source;
  const capture = (_event, method, params) => { if (method === 'Input.dragIntercepted') data = params.data; };
  client.on('message', capture);
  await send('setInterceptDrags', { enabled: true });
  try {
    await send('dispatchMouseEvent', { type:'mouseMoved', x:source.x, y:source.y });
    await send('dispatchMouseEvent', { type:'mousePressed', x:source.x, y:source.y, button:'left', buttons:1, clickCount:1 });
    await send('dispatchMouseEvent', { type:'mouseMoved', x:source.x+9, y:source.y, button:'left', buttons:1 });
    await send('dispatchMouseEvent', { type:'mouseMoved', x:source.x+18, y:source.y, button:'left', buttons:1 });
    const end = Date.now() + 3000;
    while (!data && Date.now() < end) await delay(20);
    assert.ok(data?.items.some(item => item.mimeType === mimeType), '素材库应发起原生拖放 ' + mimeType);
    point=typeof target==='function' ? await target() : target;
    await send('dispatchDragEvent', {type:'dragEnter', x:point.x, y:point.y, data});
    // Entering video tracks can reveal a temporary lane and move the target.
    if(typeof target==='function') point=await target();
    await send('dispatchDragEvent', {type:'dragOver',x:point.x,y:point.y,data});
    await hover();
    if(!cancel && typeof target==='function') {
      point=await target();
      // Real native drags continue sending dragOver while stationary. Chromium
      // must acknowledge the live target again if a render replaced the row.
      for(let repeat=0;repeat<2;repeat++) await send('dispatchDragEvent',{type:'dragOver',x:point.x,y:point.y,data});
    }
    await send('dispatchDragEvent', { type:cancel?'dragCancel':'drop', x:point.x, y:point.y, data });
  } finally {
    client.off('message', capture);
    await send('dispatchMouseEvent', { type:'mouseReleased', x:point.x, y:point.y, button:'left', clickCount:1 });
    await send('setInterceptDrags', { enabled: false });
  }
}

// Use Chromium's input pipeline so a hidden, disabled or covered control cannot pass a navigation test.
async function clickVisible(contents, selector, button = 'left', { stableFrames = 1, modifiers = 0, clickCount = 1 } = {}) {
  const point = await contents.executeJavaScript(`(async () => {
    const selector = ${JSON.stringify(selector)};
    document.querySelector(selector)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    let previous, point;
    // Scrolling can rebuild a row, and a sheet can move even after it is visible.
    for (let frame = 0; frame < ${stableFrames}; frame++) {
      await new Promise(requestAnimationFrame);
      const target = document.querySelector(selector);
      if (!target?.checkVisibility() || target.matches(':disabled') || target.closest('[inert]')) return null;
      const { x, y, width, height } = target.getBoundingClientRect();
      const next = { x: x + width / 2, y: y + height / 2 };
      if (!target.contains(document.elementFromPoint(next.x, next.y))) return null;
      if (previous && (previous !== target || Math.abs(point.x - next.x) > .25 || Math.abs(point.y - next.y) > .25)) return null;
      previous = target;
      point = next;
    }
    return point;
  })()`);
  if (!point) throw new Error('无法点击可见的控件 ' + selector);
  const client = contents.debugger;
  const alreadyAttached = client.isAttached();
  if (!alreadyAttached) client.attach();
  try {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await client.sendCommand('Input.dispatchMouseEvent', { type, ...point, button, modifiers, clickCount });
    }
  } finally {
    if (!alreadyAttached) client.detach();
  }
}

async function clickStudioCommand(menu, target, click) {
  await click('[data-menu="'+menu+'"]');
  await click('#studio-command-menu [data-command="'+target+'"]');
}

async function openExportSheet(contents, click = selector => clickVisible(contents, selector)) {
  if (!await contents.executeJavaScript("document.querySelector('#concat-export').open")) {
    await click('#studio-export');
  }
  await contents.executeJavaScript("Promise.all(document.querySelector('#concat-export').getAnimations().map(a => a.finished.catch(()=>{}))).then(()=>true)");
}

async function closeExportSheet(contents, click = selector => clickVisible(contents, selector)) {
  if (await contents.executeJavaScript("document.querySelector('#concat-export').open")) {
    await click('#concat-export-close');
    await contents.executeJavaScript("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
    assert.equal(await contents.executeJavaScript("document.querySelector('#concat-export').contains(document.querySelector('#preview-batch'))"),false);
  }
}

async function followSystemTheme(contents, click = selector => clickVisible(contents, selector)) {
  await click('#app-settings');
  const page = '.studio-settings-pages [data-page="appearance"]';
  const until = Date.now() + 7000;
  while (!await contents.executeJavaScript(`(() => {
    const dialog = document.querySelector('#cloud-settings-dialog:modal[data-studio-settings]');
    const target = dialog?.querySelector('${page}');
    if (!target?.checkVisibility()) return false;
    const r = target.getBoundingClientRect();
    return target.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })()`)) {
    if (Date.now() >= until) throw Error('打开设置后，外观类别未显示在可点击位置');
    await delay(25);
  }
  await contents.executeJavaScript("Promise.all(document.querySelector('#cloud-settings-dialog').getAnimations().map(a => a.finished.catch(()=>{}))).then(()=>true)");
  await click(page);
  await click('#appearance-settings label:has(input[value="system"])');
  await click('.studio-settings-close');
  assert.equal(await contents.executeJavaScript('document.documentElement.dataset.appearance'),'system');
}

module.exports = { clickVisible, dragLibraryItem, clickStudioCommand, openExportSheet, closeExportSheet, followSystemTheme };

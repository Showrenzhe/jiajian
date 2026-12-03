'use strict';

window.mountTimelineSelection = function (host, {busy, changed, removed}) {
  const entries = new WeakMap();
  const scroller = host.closest('#timeline-tracks-panel');
  const frame = document.createElement('div');
  frame.className = 'timeline-marquee';
  frame.hidden = true;
  let selected = new Set(), painted = new Set(), visible = [], gesture, scrollFrame, suppressClick = false;
  const nodesByKey = new Map();

  function bind(node, key, remove, boxed = true) {
    entries.set(node, {key, remove, boxed});
    node.dataset.selectable = 'true';
    node.setAttribute('aria-pressed','false');
  }
  function paint() {
    host.toggleAttribute('data-group-selected', selected.size > 0);
    for (const key of new Set([...painted,...selected])) {
      const on=selected.has(key);
      if(painted.has(key)===on) continue;
      for(const node of nodesByKey.get(key) ?? []) {
        node.classList.toggle('sequence-marked',on);
        node.setAttribute('aria-pressed',String(on));
      }
    }
    painted=new Set(selected);
    changed(selected.size);
  }
  function selectOnly(key) {
    selected=key===undefined ? new Set() : new Set([key]);
    paint();
  }
  function attach(canvas) {
    visible = [...canvas.querySelectorAll('[data-selectable]')].filter(node=>!node.closest('[data-track-locked]'));
    nodesByKey.clear();
    for(const node of visible) {
      const key=entries.get(node).key;
      const prior=nodesByKey.get(key);
      if(prior) prior.push(node);else nodesByKey.set(key,[node]);
    }
    painted.clear();
    selected = new Set([...selected].filter((key) => nodesByKey.has(key)));
    canvas.append(frame);
    paint();
  }
  function removeSelection() {
    if (busy() || !selected.size) return false;
    const actions = new Map();
    for (const node of visible) {
      const entry = entries.get(node);
      if (selected.has(entry.key)) actions.set(entry.key,entry.remove);
    }
    selected.clear();
    for (const remove of actions.values()) remove();
    paint();
    if (actions.size) removed();
    return actions.size > 0;
  }
  function point(x, y, canvas = frame.parentElement.getBoundingClientRect()) {
    const viewport = host.getBoundingClientRect(), pane = scroller.getBoundingClientRect();
    const left = viewport.left + (host.querySelector('.sequence-head')?.offsetWidth ?? 0);
    return {x:Math.max(left, Math.min(viewport.right,x))-canvas.left,
      y:Math.max(Math.max(canvas.top,pane.top), Math.min(canvas.bottom,pane.bottom,y))-canvas.top};
  }
  function update() {
    if (!gesture?.active || gesture.cancelled || !frame.parentElement) return;
    const canvas = frame.parentElement.getBoundingClientRect();
    const end = point(gesture.x,gesture.y,canvas), start = gesture.start;
    const x = Math.min(start.x,end.x), y = Math.min(start.y,end.y);
    const width=Math.abs(end.x-start.x), height=Math.abs(end.y-start.y);
    const left=canvas.left+x, top=canvas.top+y;
    const next = new Set(gesture.base);
    for (const node of visible) {
      if (!entries.get(node).boxed) continue;
      const r = node.getBoundingClientRect();
      if (r.width && r.height && r.right>left && r.left<left+width && r.bottom>top && r.top<top+height) next.add(entries.get(node).key);
    }
    Object.assign(frame.style, {left:x+'px', top:y+'px', width:width+'px', height:height+'px'});
    frame.hidden = false;
    if(next.size!==selected.size || [...next].some(key=>!selected.has(key))) {
      selected=next;
      paint();
    }
  }
  function autoScroll(now) {
    scrollFrame=undefined;
    if (!gesture?.active || gesture.cancelled) return;
    const bounds = host.getBoundingClientRect(), pane = scroller.getBoundingClientRect();
    const elapsed=Math.min(50,Math.max(1,now-gesture.lastFrame));
    gesture.lastFrame=now;
    const step = (value,low,high) => (value<low+15 ? -1 : value>high-15 ? 1 : 0)*.72*elapsed;
    const left = host.scrollLeft, top = scroller.scrollTop;
    host.scrollLeft += step(gesture.x,bounds.left+90,bounds.right);
    scroller.scrollTop += step(gesture.y,pane.top,pane.bottom);
    update();
    if (left!==host.scrollLeft || top!==scroller.scrollTop) scrollFrame=requestAnimationFrame(autoScroll);
  }
  function finish(cancelled) {
    if (!gesture) return;
    const {active,id,before} = gesture;
    gesture = undefined;
    cancelAnimationFrame(scrollFrame);
    scrollFrame=undefined;
    if (host.hasPointerCapture(id)) host.releasePointerCapture(id);
    frame.hidden = true;
    if (active && cancelled) { selected=before;paint(); }
    if (active && !cancelled) {
      suppressClick=true;
      setTimeout(()=>{suppressClick=false;},0);
      host.focus({preventScroll:true});
    }
  }
  host.addEventListener('pointerdown',(event)=>{
    const target=event.target;
    if (busy() || event.button!==0 || !event.isPrimary || !frame.parentElement
      || target.closest('.sequence-ruler,.sequence-cursor,.sequence-height-handle,.sequence-head,.sequence-edge')
      || !target.closest('.sequence-canvas')) return;
    const node=target.closest('button.sequence-block');
    const additive=event.ctrlKey || event.metaKey || event.shiftKey;
    if (node && (node.draggable || node.matches('[data-reorder-shot],[data-move-candidate]') || node.closest('.sequence-layer')) && !additive) return;
    gesture={id:event.pointerId,start:point(event.clientX,event.clientY),initialX:event.clientX,initialY:event.clientY,
      x:event.clientX,y:event.clientY,before:new Set(selected),base:additive?new Set(selected):new Set(),active:false};
    if (node && additive) {event.stopPropagation();event.preventDefault();}
  },true);
  window.addEventListener('pointermove',(event)=>{
    if (gesture?.id!==event.pointerId || gesture.cancelled) return;
    gesture.x=event.clientX;gesture.y=event.clientY;
    if (!gesture.active) {
      if (Math.hypot(gesture.x-gesture.initialX,gesture.y-gesture.initialY)<4) return;
      gesture.active=true;host.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    if(scrollFrame===undefined) {
      gesture.lastFrame=performance.now();
      scrollFrame=requestAnimationFrame(autoScroll);
    }
  },true);
  window.addEventListener('pointerup',(event)=>{if(gesture?.id===event.pointerId) {gesture.x=event.clientX;gesture.y=event.clientY;update();finish(false);}},true);
  host.addEventListener('pointercancel',(event)=>{if(gesture?.id===event.pointerId) finish(true);});
  window.addEventListener('keydown',(event)=>{
    if (event.key!=='Escape' || event.isComposing || !gesture?.active) return;
    event.preventDefault();event.stopPropagation();
    gesture.cancelled=true;
    cancelAnimationFrame(scrollFrame);
    frame.hidden=true;
    selected=new Set(gesture.before);
    paint();
    // Retain capture through release so the resulting click cannot select a clip.
  },true);
  window.addEventListener('blur',()=>finish(true));
  host.addEventListener('click',(event)=>{
    if (suppressClick) {event.preventDefault();event.stopPropagation();return;}
    const node=event.target.closest('[data-selectable]');
    if (!node) {
      if (event.target.closest('.sequence-content:not(.sequence-ruler .sequence-content)') && !event.target.closest('button.sequence-block')) {selected.clear();paint();}
      return;
    }
    const key=entries.get(node).key;
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      if (selected.has(key)) selected.delete(key);else selected.add(key);
      event.preventDefault();event.stopPropagation();
      host.focus({preventScroll:true});
    } else selected=new Set([key]);
    paint();
  },true);
  host.addEventListener('keydown',(event)=>{
    if (event.key==='Delete' && window.editorCommands.execute('delete-selection',{timelineSelection:true})) {event.preventDefault();event.stopPropagation();}
    if (event.key==='Escape' && selected.size) {selected.clear();paint();event.preventDefault();}
  });
  return {bind,attach,removeSelection,get size(){return selected.size;},
    single(){return selected.size===1 ? nodesByKey.get(selected.values().next().value)?.[0] : undefined;},
    keys(){return selected.values();},
    selectOnly,selectNode(node){selectOnly(entries.get(node)?.key);},
    clear(){finish(true);selected.clear();paint();}};
};

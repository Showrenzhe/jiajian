'use strict';

let materialSelectionAnchor;
let cardShot;
let volumeGroupState;

function selectVisibleMaterials(last, fallback, all=false) {
  if (operation) return;
  const tiles=[...materialList.querySelectorAll('.material-tile[data-material-id]')].filter(tile=>materialItems.has(tile));
  const clicked=tiles.indexOf(last);
  let anchor=tiles.findIndex(tile=>tile.dataset.materialId===materialSelectionAnchor);
  if (anchor<0) anchor=Math.max(0,tiles.indexOf(fallback ?? last));
  const items=all ? tiles : tiles.slice(Math.min(anchor,clicked),Math.max(anchor,clicked)+1);
  materialSelectionAnchor=tiles[anchor]?.dataset.materialId;
  selectedMaterials.clear();
  for (const tile of items.slice(0,maxCandidates)) {
    const item=materialItems.get(tile);
    selectedMaterials.set(item.id,item);
  }
  updateMaterialBatchControls();
  materialMessage(items.length>maxCandidates ? '最多可选择 '+maxCandidates+' 项素材。' : '');
}

function explicitMaterialShot() {
  if ($('#timeline-view').value==='cards') return shots.includes(cardShot) ? cardShot : undefined;
  if (!timeline?.selectionCount) return;
  if (timeline.selectionCount===1 && timeline.selectedShot) return timeline.selectedShot;
  const clips=timeline.selectedCandidates ?? [];
  if (clips.length!==timeline.selectionCount) return;
  const owners=new Set(clips.map(clip=>shots.find(shot=>shot.includes(clip))));
  if(owners.size===1) return [...owners][0];
}

function addMaterialAtSelection(item) {
  if(operation) {materialMessage('请等待当前操作完成。');return;}
  const shot=explicitMaterialShot();
  if(!shot) return chooseMaterialTarget([item]);
  if(shot.length>=maxCandidates) return materialMessage('当前分镜候选已满，请选择其他分镜。');
  return addLibraryMaterials([item],shot);
}

function volumeGroup() {
  if(!timeline || timeline.selectionCount<2) return [];
  const clips=timeline?.selectedCandidates ?? [];
  return clips.length>1 && clips.length===timeline.selectionCount &&
    clips.every(clip=>clip.asset.kind==='video' && clip.asset.hasAudio) ? clips : [];
}

function paintMarkedVolume() {
  const scope=$('#track-volume-scope'), input=$('#track-volume');
  if(!scope) return;
  const clips=volumeGroup();
  scope.disabled=clips.length>0;
  if(!clips.length) {
    if(timeline?.selectionCount>1) {
      $('#track-volume-panel').disabled=true;
      $('#track-volume-panel').hidden=true;
    }
    input.placeholder='';
    if(volumeGroupState) {
      volumeGroupState=undefined;
      volumeTarget=undefined;
      queueMicrotask(updateTrackSelection);
    }
    return;
  }
  const values=clips.map(clip=>clip.volume ?? 100);
  const changed=!volumeGroupState || clips.length!==volumeGroupState.clips.length ||
    clips.some((clip,i)=>clip!==volumeGroupState.clips[i] || values[i]!==volumeGroupState.values[i]);
  if(changed) {
    volumeGroupState={clips,values};
    input.value=values.every(value=>value===values[0]) ? values[0] : '';
    input.placeholder='多个值';
  }
  scope.value='clip';
  $('#track-volume-panel').hidden=false;
  $('#track-volume-panel').disabled=Boolean(operation) || clips.some(clip=>videoLocked(shots.find(shot=>shot.includes(clip)),clip));
  $('#track-volume-name').textContent='已选 '+clips.length+' 个候选';
  $('#track-volume-apply').disabled=!(input.valueAsNumber>=0 && input.valueAsNumber<=100);
}

function applyMarkedVolume() {
  const clips=volumeGroup();
  if(!clips.length) return false;
  const value=$('#track-volume').valueAsNumber;
  if(!operation && value>=0 && value<=100 && !$('#track-volume-panel').disabled) {
    for(const clip of clips) clip.volume=value;
    updateControls();
  }
  return true;
}

function mountConcatWorkflow() {
  const inspectorTitle=$('#export-heading');
  const chooseTarget=document.createElement('button');
  chooseTarget.type='button';
  chooseTarget.id='material-context-target';
  chooseTarget.setAttribute('role','menuitem');
  chooseTarget.textContent='选择其他分镜或新建…';
  chooseTarget.hidden=true;
  materialMenu.prepend(chooseTarget);
  presentEditorCommand(chooseTarget,chooseTarget.id,{visible:true});
  commandRegistry.bind(chooseTarget.id,{
    palette:false,
    when:context=>!!context?.libraryTarget && canPlaceMaterial() && !chooseTarget.hidden,
    run:context=>chooseMaterialTarget(context.libraryTarget.items),
  });
  const returnButton=document.createElement('button');
  returnButton.id='return-to-edit';returnButton.className='quiet';returnButton.type='button';
  returnButton.textContent='返回时间线';returnButton.hidden=true;
  $('#preview-heading').parentElement.append(returnButton);
  returnButton.onclick=()=>{leaveAudition();$('#timeline-clock').focus({preventScroll:true});};
  const projectButton=document.createElement('button');
  projectButton.id='inspector-output-settings';
  projectButton.type='button';projectButton.className='quiet';projectButton.textContent='成片设置';
  inspectorTitle.parentElement.append(projectButton);
  projectButton.onclick=()=>{activateInspectorTab($('#inspector-tab-visual'));$('#ratio').focus();};
  let lastTargetLabel;
  window.syncConcatAddLabels=(force=false,owner=explicitMaterialShot())=>{
    const label=owner ? '加入'+shotLabel(shots.indexOf(owner)) : '选择目标分镜';
    if(!force && label===lastTargetLabel) return;
    lastTargetLabel=label;
    for(const button of materialList.querySelectorAll('.material-quick-add')) {
      button.title=label;
      button.setAttribute('aria-label',label);
    }
  };
  window.syncConcatInspector=()=>{
    const count=timeline?.selectionCount ?? 0;
    const owner=explicitMaterialShot();
    const clip=owner && (timeline?.selectedCandidate ?? (owner.includes(selected) ? selected : undefined));
    const marked=count===1 && !owner ? document.querySelector('#timeline-clock .sequence-marked') : null;
    const title=count>1 ? '已选 '+count+' 项' : clip ? shotLabel(shots.indexOf(owner))+' · '+clip.asset.name :
      owner ? shotLabel(shots.indexOf(owner)) : marked ? marked.getAttribute('aria-label') || marked.title?.split(' · ')[0] || marked.textContent.trim() : '工程设置';
    if(inspectorTitle.textContent!==title) inspectorTitle.textContent=title;
    window.syncConcatAddLabels(false,owner);
  };
  document.addEventListener('click',event=>{
    const card=event.target.closest('#shots .shot');
    if(card) {cardShot=shots[Number(card.dataset.shotIndex)];window.syncConcatInspector();}
  });
  $('#timeline-clock').addEventListener('pointerdown',event=>{
    if(!auditionOrigin || event.button!==0) return;
    const scrub=event.target.closest('.sequence-ruler,.sequence-cursor');
    const select=event.target.closest('[data-selectable]') && !(event.ctrlKey || event.metaKey || event.shiftKey);
    if(scrub || select) leaveAudition(false);
  },true);
  materialList.addEventListener('keydown',event=>{
    const tile=event.target.closest('.material-tile');
    if(!tile || !materialItems.has(tile)) return;
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a') {
      event.preventDefault();event.stopPropagation();selectVisibleMaterials(tile,tile,true);
    } else if(event.shiftKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','End','Home'].includes(event.key)) {
      event.preventDefault();event.stopPropagation();browseMaterial(tile,event.key,true);
    }
  },true);
  const clock=$('#player-time'), clockInput=document.createElement('input');
  clockInput.id='concat-timecode-input';clockInput.setAttribute('aria-label','输入时分秒帧');clockInput.hidden=true;
  clock.setAttribute('role','button');clock.tabIndex=0;clock.title='输入时间码定位';clock.after(clockInput);
  const closeClock=()=>{clockInput.hidden=true;clock.hidden=false;clock.focus();};
  const editClock=()=>{
    if(playerTools.monitoringCut || (!monitorClip() && !timeline?.canPlayDraft())) return;
    clockInput.value=clock.textContent;clockInput.setCustomValidity('');clockInput.hidden=false;clock.hidden=true;clockInput.focus();clockInput.select();
  };
  clock.onclick=editClock;
  clock.onkeydown=event=>{if(['Enter',' '].includes(event.key)) {event.preventDefault();editClock();}};
  clockInput.addEventListener('blur',()=>{clock.hidden=false;clockInput.hidden=true;});
  clockInput.onkeydown=event=>{
    event.stopPropagation();
    if(event.key==='Escape') {event.preventDefault();closeClock();return;}
    if(event.key!=='Enter') return;
    event.preventDefault();
    const match=/^(\d+):([0-5]\d):([0-5]\d):(\d{2})$/.exec(clockInput.value.trim());
    const rate=auditionClip?.asset.fps || previewFps();
    if(!match || +match[4]>=rate) {clockInput.setCustomValidity('请输入时:分:秒:帧，帧号应小于工程帧率。');clockInput.reportValidity();return;}
    const seconds=(+match[1]*3600)+(+match[2]*60)+(+match[3])+(+match[4]/rate);
    if(auditionClip) playerTools.seek(auditionClip.start+seconds);
    else timeline?.seekEditorTime(seconds);
    closeClock();
  };
  mountConcatExport();
}

document.addEventListener('DOMContentLoaded',mountConcatWorkflow,{once:true});


function mountConcatExport() {
  const sheet=document.createElement('dialog');
  sheet.id='concat-export';sheet.setAttribute('aria-labelledby','concat-export-title');
  sheet.innerHTML=`<header><h2 id="concat-export-title">导出</h2><button type="button" id="concat-export-close" aria-label="返回剪辑台" title="返回剪辑台">×</button></header>
    <main class="ce-grid"><section class="ce-panel ce-preview"><h3>预览</h3><canvas id="ce-poster" aria-label="当前编辑画面" hidden></canvas><video id="ce-player" controls playsinline crossorigin="anonymous" preload="metadata" hidden></video><p id="ce-monitor"></p><div id="ce-batch"></div></section>
    <section class="ce-panel ce-spec"><h3>输出规格</h3><dl><dt>预设</dt><dd><select id="ce-format" aria-label="输出预设"></select></dd><dt>画幅与帧率</dt><dd id="ce-ratio"></dd><dt>编码器</dt><dd><select id="ce-codec" aria-label="视频编码器"></select></dd></dl><button type="button" id="ce-settings">导出设置…</button></section>
    <section class="ce-panel ce-dest"><h3>目的地</h3><div class="ce-path-row"><output id="ce-path">导出时选择目录</output><button type="button" id="ce-choose">浏览…</button></div></section></main>
    <footer><div id="ce-jobs"></div><output id="ce-feedback" role="status" hidden></output><div id="ce-result"></div><div class="ce-footer"><output id="ce-selection" aria-live="polite"></output><div id="ce-actions"></div></div></footer>`;
  document.body.append(sheet);
  const presetSelect=sheet.querySelector('#ce-format');
  for(const [key,option] of Object.entries(window.exportFormats)) presetSelect.add(new Option(option.label,key));
  const encoderSelect=sheet.querySelector('#ce-codec');
  for(const option of document.querySelector('#export-encoder').options) encoderSelect.add(new Option(option.text,option.value));
  let settingPending=false;
  async function applySetting(patch) {
    settingPending=true;refresh();
    try {await exportSettings.changeOptions(patch);}
    catch(error){$('#ce-monitor').textContent=error.message;}
    finally {settingPending=false;refresh();}
  }
  presetSelect.onchange=()=>applySetting({preset:presetSelect.value});
  encoderSelect.onchange=()=>applySetting({encoder:encoderSelect.value});
  const compactQuery=matchMedia('(max-width:719px)');
  const compactMonitor=document.createElement('dialog');
  compactMonitor.id='ce-compact-monitor';
  compactMonitor.setAttribute('aria-label','组合预览');
  compactMonitor.innerHTML='<header><h2>组合预览</h2><button type="button" aria-label="关闭组合预览">×</button></header>';
  document.body.append(compactMonitor);
  const mounts=[];
  let directory, trigger, beforeTab, beforeTimelineTime, posterEvents;
  const video=sheet.querySelector('#ce-player');
  const previewPosition=document.createComment('组合播放器');
  video.before(previewPosition);
  compactMonitor.querySelector('button').onclick=()=>compactMonitor.close();
  compactMonitor.addEventListener('close',()=>{
    video.pause();
    previewPosition.after(video);
  });
  compactQuery.addEventListener('change',()=>{
    if(compactQuery.matches) video.pause();
    else if(compactMonitor.open) compactMonitor.close();
  });
  const mount=(selector,slot)=>{
    const node=document.querySelector(selector), marker=document.createComment('剪辑台控件原位');
    node.before(marker);
    sheet.querySelector(slot).append(node);
    mounts.push({node,marker});
  };
  function refresh() {
    if(!sheet.open) return;
    const options=exportSettings.options ?? {};
    const format=window.exportFormats[options.preset] ?? window.exportFormats.project;
    if(!settingPending) presetSelect.value=options.preset ?? 'project';
    presetSelect.disabled=encoderSelect.disabled=settingPending || Boolean(operation);
    $('#ce-ratio').textContent=(format.ratio ?? $('#ratio').value)+' · '+(format.size?.join(' × ') ?? $('#resolution').selectedOptions[0].textContent)+' · '+(format.fps ?? previewFps())+' fps';
    if(!settingPending) encoderSelect.value=options.encoder ?? 'libx264';
    $('#ce-path').textContent=directory?.path ?? '导出时选择目录';
    $('#ce-choose').disabled=Boolean(operation);
    $('#ce-selection').textContent=previewBatch ? '已勾选 '+previewBatch.selected.size+' / '+previewBatch.entries.length+' 条' : '计划生成 '+($('#count').value || 0)+' 条';
    sheet.dataset.batch=String(Boolean(previewBatch));
    $('#ce-monitor').textContent=previewBatch?.current ? '当前组合 '+(previewBatch.current.index+1) : previewBatch ? '选择组合的播放按钮查看成片。' : '生成预览后可挑选需要的组合。';
    if(!previewBatch && !video.hidden) {video.pause();video.removeAttribute('src');video.load();video.hidden=true;}
    $('#concat-export-close').disabled=Boolean(operation);
    $('#ce-settings').disabled=Boolean(operation);
  }
  new MutationObserver(()=>{
    if(!sheet.open) return;
    const feedback=$('#ce-feedback');
    feedback.textContent=notice.textContent;
    feedback.hidden=notice.hidden || !notice.textContent;
  }).observe(notice,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  $('#export-settings-dialog').addEventListener('close',refresh);
  window.refreshConcatExport=refresh;
  window.concatOutputGrant=()=>sheet.open ? directory?.token : undefined;
  $('#ce-choose').onclick=async()=>{
    try {const picked=await api.chooseExportDirectory();if(picked) directory=picked;refresh();}
    catch(error){$('#ce-path').textContent=error.message;}
  };
  $('#ce-settings').onclick=()=>exportSettings.open({editor:true});
  window.showConcatExportVideo=clip=>{
    if(!sheet.open) return false;
    posterEvents?.abort();
    $('#ce-poster').hidden=true;
    if(compactQuery.matches && !compactMonitor.open) {
      compactMonitor.append(video);
      compactMonitor.showModal();
    }
    video.hidden=false;
    if(video.getAttribute('src')!==clip.asset.url) video.src=clip.asset.url;
    video.play().catch(()=>{});
    refresh();
    return true;
  };
  window.openConcatExport=()=>{
    if(sheet.open || mode!=='montage' || operation) return;
    trigger=document.activeElement;
    beforeTab=$('.timeline-header [role="tab"][aria-selected="true"]');
    const draft=timeline?.draftState();
    beforeTimelineTime=draft?.time;
    if(draft?.playing) timeline.toggleDraftPlayback();
    player.pause();
    mount('#preview-batch','#ce-batch');
    mount('.export-actions','#ce-actions');
    mount('#batch-job','#ce-jobs');
    mount('#output','#ce-result');
    $('#ce-feedback').hidden=true;
    sheet.showModal();
    const poster=$('#ce-poster');
    poster.hidden=true;
    const stage=document.querySelector('.preview-stage');
    posterEvents=new AbortController();
    function drawPoster() {
      const overlay=stage.querySelector('.draft-transport-preview:not([hidden])');
      const source=overlay ? [...overlay.querySelectorAll('video.draft-main:not([hidden]),img.draft-main:not([hidden])')]
        .sort((a,b)=>Number(b.style.zIndex)-Number(a.style.zIndex))[0] : !still.hidden ? still : player;
      if(!source || (source instanceof HTMLVideoElement && (source.readyState<2 || source.seeking))) return;
      const width=source.videoWidth || source.naturalWidth, height=source.videoHeight || source.naturalHeight;
      if(!width || !height) return;
      poster.width=width;poster.height=height;
      poster.getContext('2d').drawImage(source,0,0);
      poster.hidden=false;
      posterEvents.abort();
    }
    for(const type of ['load','loadeddata','seeked','canplay']) stage.addEventListener(type,drawPoster,{capture:true,signal:posterEvents.signal});
    drawPoster();
    editorWorkspace.setAttribute('data-under-export','');
    exportSettings.loadOptions().then(refresh).catch(error=>{$('#ce-monitor').textContent=error.message;});
    refresh();$('#concat-export-close').focus();
    if(previewBatch) renderPreviewBatch();
  };
  $('#concat-export-close').onclick=()=>sheet.close();
  sheet.addEventListener('cancel',event=>{if(operation) event.preventDefault();});
  sheet.addEventListener('close',()=>{
    posterEvents?.abort();
    editorWorkspace.removeAttribute('data-under-export');
    video.pause();video.hidden=true;video.removeAttribute('src');video.load();
    for(const {node,marker} of mounts.splice(0)) marker.replaceWith(node);
    if(beforeTab && !beforeTab.disabled) activateTimelineTab(beforeTab);
    if(beforeTimelineTime!=null && timeline?.canPlayDraft() && !playerTools.monitoringCut) timeline.seekEditorTime(beforeTimelineTime);
    trigger?.focus({preventScroll:true});
  });
}

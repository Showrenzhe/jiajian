'use strict';

const $ = (selector) => document.querySelector(selector);
const api = window.workbench;
const commandRegistry = window.editorCommands;
function bindWorkbenchButton(id, run, when = () => mode === 'montage', enabled = button => !button.disabled) {
  const button = $('#' + id);
  commandRegistry.bind(id,{when:context => !operation && enabled(button) && when(context) &&
    (context?.source !== 'palette' || mode !== 'montage' || $('#timeline-cut-editor').hidden), run});
  presentEditorCommand(button,id,{visible:true});
  button.addEventListener('click', () => commandRegistry.execute(id,{target:button}));
}
const workspaceToast = window.mountWorkspaceToast($('#workspace-toast'));
const homeLabels = window.editorMessages.workspaceHome;
const shots = [];
const mutedVideoTracks = new Set();
let laneControls = {};
let monitoredLanes;
const audioTargets = [];
const maxShots = 1000;
const maxCandidates = 100;
const maxExports = 50;
const maxMontageBatch = 1000;
const maxExtraWholeTracks = 249;
const minClipSeconds = 0.1;
const maxStillSeconds = 60;
const music = [];
const musicSpeeds = new Map();
let primarySpeedEdit;
let musicStartFrom = null;
const segmentNarrations = new WeakMap();
const shotTransitions = new WeakMap();
const shotProperties = new WeakMap();
let primaryVoiceFollow=null;
const voiceEdits = new WeakMap();
const packaging = window.createTimelinePackaging();
let sceneCuts = [];
let editCover;
let timeline;
let cutEditor;
const clipRows = new WeakMap();
const trackPreviewButtons = new WeakMap();
const editAssets = new Map();
const materialAliases = new Map();
const materialBins = new Map();
function currentMaterialBin(scope = subprojects.active?.id ?? null) {
  if (!materialBins.has(scope)) materialBins.set(scope, {ids:new Set(), hidden:new Set()});
  return materialBins.get(scope);
}
const sourceNames = new Map();
let volumeOverrides=[];
const processedMaterials = [];
const subprojects = window.createSubprojects({ shots, serialize: serializeClip, revive: (row) => reviveClip(row, editAssets),voiceIO:{read:readScopeVoice,write:writeScopeVoice} });
const narrationCaptions = new Map();
let narrationTrimSettings = window.narrationTrim.smartDefaults;
let musicMixSettings = window.musicMix.smartDefaults;
const batchLabels = window.editorMessages.batchRandom;
let batchRandom = window.batchVariations.newSettings();
let batchSubprojectScope = false;
for (const label of document.querySelectorAll('[data-batch-label]')) label.textContent = batchLabels[label.dataset.batchLabel];

function showBatchSettings(settings) {
  batchRandom = settings;
  $('#batch-seed').value = settings.seed;
  $('#batch-min-shots').value = settings.minDifferentShots;
  $('#batch-avoid-opening').checked = settings.avoidSameOpening;
}
showBatchSettings(batchRandom);
$('#batch-min-shots').addEventListener('change', event => {
  const input = event.currentTarget;
  if (input.value !== '' && input.validity.valid) batchRandom = {...batchRandom, minDifferentShots:input.valueAsNumber};
  else input.value = batchRandom.minDifferentShots;
  updateControls();
});
$('#batch-avoid-opening').addEventListener('change', event => {
  batchRandom = {...batchRandom, avoidSameOpening:event.currentTarget.checked};
  updateControls();
});

function batchCoverage(count, space) {
  if (space <= 0n || !Number.isSafeInteger(count) || count < 0) return '';
  const tenths = (BigInt(count) * 1000n + space / 2n) / space;
  return count && !tenths ? '<0.1%' : Number(tenths) / 10 + '%';
}

function batchReport(summary, projectId) {
  const row = summary.subprojects?.find(project => project.id === projectId) ?? summary;
  const space = BigInt(row.totalSpace);
  return [row.name, batchLabels.partial(row.actual,row.requested), batchLabels.space(space.toLocaleString('zh-CN')),
    space > 0n && batchLabels.actualCoverage(batchCoverage(row.actual,space)), batchLabels[row.reason]].filter(Boolean).join(' · ');
}
const mixLabels = window.editorMessages.musicMix;
const mixPanel = $('#music-mix-settings');
const mixFields = [...mixPanel.querySelectorAll('[data-mix-field]')];
const musicMeasurements = new WeakMap();
for (const label of mixPanel.querySelectorAll('[data-mix-label]')) label.textContent=mixLabels[label.dataset.mixLabel];
function showMusicMix(settings) {
  musicMixSettings=settings;
  $('#music-mix-values').hidden=settings.mode==='legacy';
  for (const input of mixFields) {
    const key=input.dataset.mixField;
    if (input.type==='checkbox') input.checked=settings[key];
    else input.value=settings[key] ?? '';
    input.disabled=!settings.ducking && (key==='releaseMs' || key==='duckDb');
  }
}
function musicMeasurement(asset,recheck=false) {
  if (!asset?.url || asset.missing || musicMixSettings.mode!=='smart') return;
  let record=musicMeasurements.get(asset);
  if (!record || (recheck===true && record.done)) {
    record={done:false};
    record.work=api.musicLoudness(asset.id).catch(()=>null).then(result=>{
      record.done=true;
      const prior=asset.musicLoudness;
      asset.musicLoudness=result ?? {integratedLufs:null,truePeakDbtp:null};
      if (music.includes(asset) && musicMixSettings.mode==='smart') {
        syncMusicAnalysis();
        if (timeline?.draftState() && (prior?.integratedLufs!==result?.integratedLufs || prior?.truePeakDbtp!==result?.truePeakDbtp)) timeline.refreshMonitoring();
      }
      return true;
    });
    musicMeasurements.set(asset,record);
  }
  return record.work;
}
let shortMusic;
function musicPcm(asset,speed,jobs) {
  if (asset.duration>4 || asset.duration/speed>4 || !asset.duration) return;
  if (shortMusic?.asset!==asset || shortMusic.speed!==speed || (jobs && shortMusic.done)) {
    const record={asset,speed};
    record.work=api.shortMusicPcm(asset.id,speed).then(result=>{record.pcm=result;},()=>{}).then(()=>{record.done=true;return true;});
    shortMusic=record;
  }
  jobs?.add(shortMusic.work);
  return shortMusic.pcm;
}
function syncMusicAnalysis() {
  const failed=musicMixSettings.mode==='smart' && music.some(asset=>asset.musicLoudness && !Number.isFinite(asset.musicLoudness.integratedLufs));
  const status=$('#music-analysis-status');
  status.hidden=!failed;
  status.textContent=failed ? mixLabels.measurementFailed : '';
}
showMusicMix(musicMixSettings);
mixPanel.addEventListener('change',event=>{
  const input=event.target, key=input.dataset.mixField;
  if (!key) return;
  if (!input.validity.valid || (input.type==='number' && input.value==='')) {
    input.reportValidity();
    showMusicMix(musicMixSettings);
    return;
  }
  let value=input.value;
  if (input.type==='checkbox') value=input.checked;
  else if (input.type==='number') value=input.valueAsNumber;
  else if (key==='normalizeLufs') value=value ? Number(value) : null;
  showMusicMix(window.musicMix.normalizeSettings({...musicMixSettings,[key]:value}));
  music.forEach(musicMeasurement);
  syncMusicAnalysis();
  updateControls(undefined,true);
  if (timeline?.draftState()) timeline.refreshMonitoring();
});
function selectedMixIndex() {
  if (previewBatch?.selected.has(previewBatch.current?.index)) return previewBatch.current.index;
  return previewBatch?.selected.values().next().value;
}
$('#listen-music-mix').addEventListener('click',async()=>{
  if (!previewBatch) await preparePreview();
  const index=selectedMixIndex();
  if (index!==undefined) await playComposition(index);
});
const trimLabels = window.editorMessages.narrationTrim;
const trimPanel = $('#narration-trim-settings');
const trimMode = $('#narration-trim-mode');
const trimFields = [...trimPanel.querySelectorAll('[data-trim-field]')];
for (const label of trimPanel.querySelectorAll('[data-trim-label]')) label.textContent=trimLabels[label.dataset.trimLabel];
function showNarrationTrim(settings) {
  narrationTrimSettings=settings;
  trimMode.value=settings.mode;
  for (const input of trimFields) input.value=settings[input.dataset.trimField];
  $('#narration-trim-values').hidden=settings.mode==='legacy';
  $('#narration-trim-help').textContent=settings.mode==='legacy' ? trimLabels.legacyHelp : trimLabels.smartHelp;
}
showNarrationTrim(narrationTrimSettings);
trimPanel.addEventListener('change',event=>{
  const input=event.target;
  if (input===trimMode) {
    showNarrationTrim({...narrationTrimSettings,mode:input.value});
  } else if (input.dataset.trimField) {
    if (!input.value || !input.validity.valid) { input.reportValidity();input.value=narrationTrimSettings[input.dataset.trimField];return; }
    narrationTrimSettings={...narrationTrimSettings,[input.dataset.trimField]:input.valueAsNumber};
  }
  updateControls();
});
const narrationMeasurements = new WeakMap();
function measuredNarration(asset, jobs) {
  if (!asset?.url || asset.missing) return asset;
  const {thresholdDb,minSilenceMs}=narrationTrimSettings;
  const key=thresholdDb+'/'+minSilenceMs;
  let record=narrationMeasurements.get(asset);
  // An explicit playback rechecks the file identity in the main process. Redraws
  // reuse the completed measurement and never queue work on the transport clock.
  if (!record || record.key!==key || (jobs && record.done && !jobs.has(record.promise))) {
    record={key,pauses:record?.key===key ? record.pauses : undefined};
    narrationMeasurements.set(asset,record);
    record.promise=api.narrationPauses({id:asset.id,thresholdDb,minSilenceMs}).then(pauses=>{
      if (!Array.isArray(pauses)) return false;
      record.pauses=pauses;
      if (narrationMeasurements.get(asset)===record) {
        timeline?.refresh();
        if (timeline?.draftState() && !timeline.isDraftPlaying()) timeline.refreshMonitoring();
      }
      return true;
    }).catch(()=>false).then(ok=>{record.done=true;return ok;});
  }
  if (jobs) jobs.add(record.promise);
  return record.pauses ? {...asset,narrationPauses:record.pauses} : asset;
}
const timelineCaptions = [];
const extraWholeTracks = [];
let narration = null;
let subtitles = null;
let mode = 'home';
let operation = '';
let selected;
let trackPreviewClock;
let proxyResume;
let projectProxyEnabled = true;
let timelineMarkers = [];
let pendingTimelineSeek;
let previewBatch;
let projectName = '';
let projectToken;
let attachedScript = null;
let activeWorkflow = '';
let navigationRequest = 0;
let homeToolOpener;
let scriptOrigin;
let scriptWorkspace;
let workflowManifest;
let editHistory;
let editRevision = 0;
let editBaseline;
let applyingEdit = false;
let selectedTrackRow;
let volumeTarget;
let reviewNarration;
let reviewCaptionText = '';
let cloudTtsDialog;
let cloudTtsSettingsDialog;

const player = $('#preview');
const still = $('#still-preview');
const previewHandoff = createPreviewFrameHandoff(player.closest('.preview-stage'));
const captionInspector = window.mountCaptionInspector({
  api, player, still,
  sourceCue: () => {
    const segmented = $('#narration-mode').value === 'segmented';
    const voice = segmented
      ? shots.flatMap((shot)=>segmentNarrations.get(shot) ?? []).map((asset)=>narrationCaptions.get(asset?.id)).find(Boolean)
      : subtitles || narrationCaptions.get(narration?.id) || extraWholeTracks.map((row)=>row.subtitles || narrationCaptions.get(row.narration?.id)).find(Boolean);
    const source = selected?.videoSubtitles || voice || shots.flat().find((clip)=>clip.videoSubtitles)?.videoSubtitles || {cues:timelineCaptions};
    return typeof source === 'string' ? {text:source} : source?.cues?.[0];
  },
});
const playerTools = window.mountPlayerTools({
  panel: $('.editor-player'), getClip: () => selected, isEditor: () => mode === 'montage',
  getTrackClock: () => trackPreviewClock, seekTrackSource: seekTimelineVideo,
  isLibraryVideo: () => $('#preview-heading').textContent === '素材预览' && selected?.asset.kind === 'video',
  isTrack: () => $('#preview-heading').textContent === '轨道预览', validClip, notify: say,
  onImageTime:(clip,time)=>timeline?.syncPlayer(clip,time),
  getDraft:()=>timeline?.draftState(),
  getIdleDraft:()=>!operation && mode==='montage' && !selected && timeline
    ? {time:timeline.playheadTime,end:timeline.draftDuration()} : null,
  toggleDraft:()=>toggleTimelinePlayback(),
  seekDraft:time=>timeline?.seekDraft(time),
  canProxy:canProxyPreview, changeQuality:changePreviewQuality,
});
const notice = $('#notice');
const countField = $('#count');

const activateInspectorTab = setupTabs($('#inspector-tabs'), () => updateMontageSteps());
const activateTimelineTab = setupTabs($('.timeline-header [role="tablist"]'), updateTrackScrollbar);
const shotViewport = $('#shots');
const visualTrackLane = $('#visual-track-lane');
const narrationTrackLane = $('#narration-track-lane');
const trackScrollbar = $('#track-horizontal-scroll');
const trackExpansion = new WeakMap();
const trackDisclosures = new WeakMap();
let trackPartId = 0;

function bindTrackDisclosure(toggle, body, owner, part, label, initiallyExpanded = true) {
  body.id ||= `track-part-${++trackPartId}`;
  toggle.setAttribute('aria-controls', body.id);
  let parts = trackExpansion.get(owner);
  if (!parts) {
    parts = new Map();
    trackExpansion.set(owner, parts);
  }
  const setExpanded = (expanded, animate = false) => {
    parts.set(part, expanded);
    if (!expanded && body.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    body.classList.toggle('animate-track-disclosure', animate);
    toggle.classList.toggle('animate-track-disclosure', animate);
    body.inert = !expanded;
    body.hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = `${expanded ? '折叠' : '展开'}${label}`;
    toggle.setAttribute('aria-label', toggle.title);
    if (animate) {
      // Disarm entry transitions before an ancestor is reopened or a different tab is shown.
      Promise.allSettled(body.getAnimations().map(animation => animation.finished)).then(() => {
        if (!body.getAnimations().length) body.classList.remove('animate-track-disclosure');
      });
    }
  };
  setExpanded(parts.get(part) ?? initiallyExpanded);
  trackDisclosures.set(toggle, setExpanded);
  toggle.addEventListener('click', () => setExpanded(body.hidden, true));
}

function setAllTrackDisclosures(expanded) {
  timeline?.fold(expanded);
  for (const toggle of document.querySelectorAll('#timeline-tracks-panel .track-disclosure')) {
    if (!toggle.closest('#script-brief[hidden], #narration-track-lane[hidden]')) trackDisclosures.get(toggle)(expanded);
  }
}

const mirroredScroll = new WeakMap();

function mirrorScroll(source, target) {
  if (Math.abs(target.scrollLeft - source.scrollLeft) < 0.5) return;
  target.scrollLeft = source.scrollLeft;
  mirroredScroll.set(target, target.scrollLeft);
}

function onTrackScroll(source, target) {
  const mirrored = mirroredScroll.get(source);
  mirroredScroll.delete(source);
  if (!trackScrollbar.hidden && source.scrollLeft !== mirrored) mirrorScroll(source, target);
}

function setTrackScrollbarRange(viewport,overflow) {
  const hidden=$('#timeline-tracks-panel').hidden || overflow<=0;
  if(trackScrollbar.hidden!==hidden) trackScrollbar.hidden=hidden;
  if(trackScrollbar.getAttribute('aria-controls')!==viewport.id) trackScrollbar.setAttribute('aria-controls', viewport.id);
  if (trackScrollbar.hidden) return;
  const size = `${overflow}px`;
  if (trackScrollbar.style.getPropertyValue('--track-horizontal-overflow') !== size) {
    trackScrollbar.style.setProperty('--track-horizontal-overflow', size);
  }
}

function updateTrackScrollbar() {
  const viewport = activeTrackViewport();
  setTrackScrollbarRange(viewport,viewport.scrollWidth-viewport.clientWidth);
  if(!trackScrollbar.hidden) mirrorScroll(viewport, trackScrollbar);
}

function zoomTrackScrollbar(viewport,overflow,left) {
  setTrackScrollbarRange(viewport,overflow);
  if(trackScrollbar.hidden) return;
  trackScrollbar.scrollLeft=left;
  mirroredScroll.set(trackScrollbar,left);
  mirroredScroll.set(viewport,left);
}

function activeTrackViewport() {
  return $('#timeline-view').value === 'time' ? $('#timeline-clock') : shotViewport;
}

const trackSizeObserver = new ResizeObserver(updateTrackScrollbar);
for (const viewport of [shotViewport, $('#timeline-clock')]) {
  trackSizeObserver.observe(viewport);
  viewport.addEventListener('scroll', () => {
    if (viewport === activeTrackViewport()) onTrackScroll(viewport, trackScrollbar);
  });
}
trackScrollbar.addEventListener('scroll', () => onTrackScroll(trackScrollbar, activeTrackViewport()));

const panelLayout = window.mountPanelLayout($('#editor-workspace'), { actions: $('#workbench-actions') });
async function openEditorForImport() {
  if (await setMode('montage') && mode === 'montage') return importMaterials();
}

const draftLibrary = window.mountDraftLibrary($('#draft-library'), {
  load: api.listDrafts, open: openDraft, importMaterials: openEditorForImport,
  async remove({ id, revision }) {
    await api.deleteDraft({ id, expectedRevision: revision });
    draftAutosave.forget(id);
  },
  notify: sayProject,
  onDeleted(name) {
    sayProject('');
    workspaceToast.show(homeLabels.draftDeleted(name));
  },
  showEmptyImport: () => mode === 'drafts',
});
const draftAutosave = window.createDraftAutosave({
  create: api.createDraft,
  save: api.saveDraft,
  onState(state, error) {
    const status = $('#draft-save-status');
    status.dataset.state = state;
    status.textContent = {
      idle: '自动保存草稿', pending: '草稿待保存', saving: '正在保存草稿…',
      saved: '草稿已保存', error: '草稿保存失败',
    }[state];
    status.title = error?.message ?? status.textContent;
    const backupFailed = window.editorMessages.projectSpeedFormat.backupFailed;
    if (state === 'error' && error?.message === backupFailed) {
      workspaceToast.show(error.message);
    } else if (state === 'saved' && $('#workspace-toast-message').textContent === backupFailed) {
      workspaceToast.dismiss();
    }
  },
});
api.onBeforeDraftClose(async (purpose, awaitDecision) => {
  if (cutEditor?.dirty()) {
    if (purpose === 'update') throw new Error('请先应用或放弃当前片段的裁剪，再重启更新。');
    await awaitDecision();
    if (!await cutEditor.confirmLeave()) return false;
    draftAutosave.stage(draftTitle(), JSON.stringify(montageConfig()));
  }
  if (purpose === 'update') {
    if (operation) throw new Error('请等待当前任务完成后，再重启更新。');
    if (cloudTtsSettingsDialog?.hasUnsavedChanges()) throw new Error('请先保存或关闭配音设置，再重启更新。');
    if (scriptWorkspace && !scriptWorkspace.flush()) throw new Error('脚本草稿保存失败，请检查后重试。');
    if (mode === 'montage') draftAutosave.stage(draftTitle(), JSON.stringify(montageConfig()));
  }
  return draftAutosave.flush();
});
const thumbnailQueue = [];
let thumbnailsLoading = 0;
const materialFolders = new Map();
const knownMaterialFolders = new Map();
const folderTree = window.createMaterialFolderTree();
const libraryScope = () => subprojects.active?.id ?? null;
const currentLibraryFolder = () => materialFolderPath.at(-1);
function visibleLibraryFolders() {
  const parent = currentLibraryFolder();
  if (parent && !folderTree.rows.has(parent.id)) return parent.folders;
  const organized = folderTree.children(libraryScope(), parent?.id ?? null);
  return parent ? organized : [...organized, ...materialFolders.values()];
}

function rememberLibraryFolder({ id, name, sourceKey }, persistent = false) {
  const folder = { id, name, sourceKey, persistent: persistent || knownMaterialFolders.get(sourceKey)?.persistent };
  knownMaterialFolders.set(sourceKey, folder);
  materialFolders.set(id, folder);
}
const selectedMaterials = new Map();
const materialPanel = $('.editor-materials');
const libraryWaves = window.mountWaveforms(materialPanel);
const reviewWaveform = window.attachPlayerWaveform($('#narration-review-audio'));
const materialList = $('#material-list');
const materialMenu = $('#material-context-menu');
let materialMenuTarget;
bindWheelZoom(materialPanel, (levelAfter, event) => {
  const style = getComputedStyle(materialList);
  const width = materialList.clientWidth;
  if (!width) return;
  const gap = parseFloat(style.columnGap);
  const columns = style.gridTemplateColumns.split(' ').length;
  const minimum = parseFloat(style.getPropertyValue('--material-min-width'));
  const maxColumns = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
  const next = levelAfter(columns,1,maxColumns,-1);
  if (next === columns) return;

  const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest('#material-list > li, #material-folders > li');
  const before = tile?.getBoundingClientRect();
  const fraction = before ? (event.clientY - before.top) / before.height : 0;
  // Leave room for a scrollbar to appear without immediately dropping another column.
  const targetWidth = Math.max(minimum, (width + gap) / (next + .5) - gap);
  materialPanel.style.setProperty('--material-tile-width', `${targetWidth}px`);
  if (tile) {
    const after = tile.getBoundingClientRect();
    materialPanel.scrollTop += after.top + fraction * after.height - event.clientY;
  }
});
const materialItems = new WeakMap();
const materialMarquee = document.createElement('div');
materialMarquee.className = 'material-marquee';
materialMarquee.hidden = true;
materialMarquee.setAttribute('aria-hidden', 'true');
materialPanel.append(materialMarquee);
const materialDragType = 'application/x-sd-workbench-material';
let materialFolderPath = [];
let materialBrowseRequest = 0;
let materialPreviewRequest = 0;
let previewedMaterial;
let locatedMaterial;
let materialDrag;
let materialDropTarget;
let materialToAdd;
let materialSelectionDrag;
const sceneSplitInputs = [];
let sceneSplitOutput = '';

function setMaterialAspect(frame, width, height) {
  if (width > 0 && height > 0) frame.style.setProperty('--material-aspect', String(width / height));
}

function loadMaterialThumbnails() {
  while (thumbnailsLoading < 4 && thumbnailQueue.length) {
    const target = thumbnailQueue.shift();
    if (!target.isConnected) continue;
    thumbnailsLoading += 1;
    const id = target.dataset.previewId ?? target.dataset.folderId ?? target.dataset.materialId;
    const tile = target.matches('.material-tile, .material-folder');
    const result = tile ? api.materialTilePreview(id) : api.videoThumbnail(id).then((url) => ({ url }));
    result.then(({ url, duration, width, height, hdr }) => {
      if (hdr && target.isConnected) markHdrMaterial(target);
      const detail = target.querySelector('.material-duration');
      if (detail && Number.isFinite(duration)) {
        detail.textContent = libraryTime(duration);
        detail.dataset.sourceSeconds = String(duration);
      }
      if (!url || !target.isConnected) return;
      const image = document.createElement('img');
      image.alt = '';
      image.draggable = false;
      image.addEventListener('load', () => {
        const frame = target.querySelector('.material-thumbnail, .shot-poster-image, .folder-preview');
        if (!frame) return;
        if (frame.classList.contains('material-thumbnail')) setMaterialAspect(frame, width ?? image.naturalWidth, height ?? image.naturalHeight);
        frame.replaceChildren(image);
      }, { once: true });
      image.src = url;
    }).catch(() => {}).finally(() => {
      thumbnailsLoading -= 1;
      loadMaterialThumbnails();
    });
  }
}

function queueVisibleThumbnails(entries, observer) {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    observer.unobserve(target);
    thumbnailQueue.push(target);
  }
  loadMaterialThumbnails();
}
const thumbnailObserver = new IntersectionObserver(queueVisibleThumbnails, { root: materialPanel, rootMargin: '100px' });
const shotThumbnailObserver = new IntersectionObserver(queueVisibleThumbnails, { root: shotViewport, rootMargin: '100px' });

function say(message) {
  notice.textContent = message;
  notice.hidden = !message;
}

let hdrPolicy, hdrPolicyRequest;
function updateHdrNotice() {
  const notice=$('#material-hdr-notice');
  const hasHdr=Boolean(materialList.querySelector('.material-hdr'));
  notice.hidden=!hasHdr || hdrPolicy?.toneMapAvailable!==false || hdrPolicy.hdrMode!=='sdr';
  if (!notice.hidden) notice.textContent=window.editorMessages.hdr.fallback;
  if (hasHdr && !hdrPolicy && !hdrPolicyRequest) {
    hdrPolicyRequest=api.hdrPolicy().then(policy=>{
      hdrPolicy ??= policy;
      updateHdrNotice();
    }).catch(()=>{}).finally(()=>{hdrPolicyRequest=undefined;});
  }
}

function candidate(asset) {
  asset=editAssets.get(asset.id)??asset;
  return { asset, start: 0, end: asset.kind === 'image' ? 3 : asset.duration, volume: 100, speed: 1, ...(asset.kind==='video' && {speedMode:'auto'}) };
}

function originalMaterial(clip) { return clip.sourceEdit?.asset ?? clip.asset; }
function originalMaterialKey(clip) {
  const asset = originalMaterial(clip);
  return asset.sourceKey ?? asset.id;
}
function namedRender(asset, source) { return { ...asset, get name() { return source.name; } }; }

function describe(asset) {
  if (asset.missing) return '素材缺失，可从素材库重新定位';
  const size = `${asset.width} × ${asset.height}`;
  if (asset.kind === 'image') return `${size} · 图片`;
  return `${size} · ${asset.duration.toFixed(2)} 秒 · ${asset.codec.toUpperCase()}${asset.hasAudio ? '' : ' · 无音轨'}`;
}

function validClip(clip) {
  if (clip.asset.kind === 'image') return clip.end >= minClipSeconds && clip.end <= maxStillSeconds;
  return Number.isFinite(clip.start) && Number.isFinite(clip.end) && clip.start >= 0
    && clip.end <= clip.asset.duration && clip.end - clip.start >= minClipSeconds - 1e-9
    && Number.isFinite(clip.speed ?? 1) && (clip.speed ?? 1) >= window.minVideoSpeed && (clip.speed ?? 1) <= Number.MAX_SAFE_INTEGER;
}

function seekPreview() {
  if (selected && selected.asset.kind !== 'image' && player.readyState >= 1 && validClip(selected)) {
    player.currentTime = trackPreviewClock?.sourceAt(0) ?? selected.start;
  }
}

function syncPreviewClock(clip, heading) {
  trackPreviewClock = heading === '轨道预览' && clip.asset.kind === 'video' && validClip(clip)
    ? createTrackPreviewClock(clip) : undefined;
  const rate = window.nativeVideoRate(trackPreviewClock?.rate ?? clip.speed);
  if (player.defaultPlaybackRate !== rate) player.defaultPlaybackRate = rate;
  if (player.playbackRate !== rate) player.playbackRate = rate;
}

function updatePreviewMetadata(clip) {
  const label = clip.asset.kind === 'audio' ? '音频' : player.dataset.proxyFor !== clip.asset.id ? '原片'
    : player.dataset.originalProxy === 'true' ? window.editorMessages.hdr.normalized : '流畅预览';
  const seconds = trackPreviewClock?.duration ?? clip.asset.duration;
  $('#preview-meta').textContent = clip.asset.kind === 'image' ? '图片' : `${label} · ${seconds.toFixed(2)} 秒`;
}

function seekTimelineVideo(clip, time, holdFrame = true) {
  const target=Math.max(clip.start,Math.min(clip.end,time));
  if(proxyResume?.clip===clip) proxyResume.time=target;
  if(player.seeking) {
    // Keep the latest pointer position while the decoder finishes its in-flight seek.
    pendingTimelineSeek={clip,time:target,holdFrame};
    return;
  }
  if(player.readyState && player.currentSrc===player.getAttribute('src')) {
    pendingTimelineSeek=undefined;
    if(Math.abs(player.currentTime-target)>1e-6) {
      if (holdFrame) previewHandoff.capture();
      player.currentTime=target;
    }
  } else pendingTimelineSeek={clip,time:target,holdFrame};
  if (holdFrame) previewHandoff.revealWhen(player);
}

function canProxyPreview(asset) {
  return asset?.kind === 'video' && !asset.alpha && Math.max(asset.width,asset.height) > 480;
}

function needsNormalizedPreview(asset) {
  return asset?.kind==='video' && !asset.alpha && Boolean(asset.vfr || asset.hdr);
}

function previewFps() { return Number($('#fps').value); }

function previewProxy(asset,reduced) {
  return reduced || needsNormalizedPreview(asset) ? api.trackProxy(asset.id,previewFps(),!reduced) : null;
}

function usePreviewProxy(asset, track) {
  if (mode !== 'montage' || !canProxyPreview(asset)) return false;
  const quality = $('#player-quality').value;
  return quality === 'proxy' || (quality === 'auto' && projectProxyEnabled && track);
}

function timelinePreviewSource(asset, retimeRate, playing) {
  const reduced=usePreviewProxy(asset,true);
  function standardSource() {
    const fps=previewFps();
    const proxy=needsNormalizedPreview(asset) || $('#player-quality').value==='proxy'
      ? previewProxy(asset,reduced) : reduced ? api.playbackProxy(asset.id,fps) : null;
    return proxy?.then(url=>url && {url,reduced,fps:asset.vfr ? fps : asset.fps});
  }
  if(retimeRate>1) {
    const fps=Number($('#fps').value);
    // A paused scrub can immediately show the original while priming the next playback.
    const prepared=api.retimedPreview(asset.id,{rate:retimeRate,fps,original:!reduced}).catch(()=>null);
    if(playing) return prepared.then(url=>url ? {url,sourceScale:retimeRate,reduced,fps} : standardSource());
  }
  return standardSource();
}

function switchPreviewSource(clip, url, proxy, original=false) {
  if (player.getAttribute('src') === url) return;
  if (!timeline?.draftState()) previewHandoff.capture();
  const time = pendingTimelineSeek?.time ?? proxyResume?.time ?? (player.readyState ? player.currentTime : clip.start);
  proxyResume = {clip, url, time, playing:proxyResume?.playing ?? !player.paused};
  pendingTimelineSeek = undefined;
  if (proxy) player.dataset.proxyFor = clip.asset.id;
  else delete player.dataset.proxyFor;
  player.dataset.originalProxy=String(original);
  player.src = url;
  if (!timeline?.draftState()) previewHandoff.revealWhen(player);
  player.hidden = false;
  $('.player-picture').hidden = false;
  $('#preview-hint').hidden = true;
  updatePreviewMetadata(clip);
}

async function loadPreviewProxy(clip, request, reduced) {
  const url = await previewProxy(clip.asset,reduced)?.catch(()=>null);
  if (selected !== clip || materialPreviewRequest !== request) return;
  if (url) switchPreviewSource(clip,url,true,!reduced);
  else if ($('#player-quality').value === 'proxy') say('此素材当前使用原画预览。');
}

function changePreviewQuality() {
  const draft = timeline?.draftState();
  if (draft) timeline.seekDraft(draft.time,true);
  const clip = selected;
  if (!canProxyPreview(clip?.asset) && !needsNormalizedPreview(clip?.asset)) return;
  const request = ++materialPreviewRequest;
  const reduced=usePreviewProxy(clip.asset,$('#preview-heading').textContent === '轨道预览');
  if (reduced || needsNormalizedPreview(clip.asset)) void loadPreviewProxy(clip,request,reduced);
  else switchPreviewSource(clip,clip.asset.url,false);
}

function preview(clip, heading, materialId) {
  if (clip.asset.missing) {
    clearPreview();
    say('素材缺失，请在素材库的缺失清单中重新定位。');
    return;
  }
  const request = ++materialPreviewRequest;
  proxyResume = undefined;
  pendingTimelineSeek = undefined;
  previewedMaterial = materialId;
  selected = clip;
  heading ??= mode === 'montage' && trackShot() ? '轨道预览' : '素材预览';
  const holdPicture = heading === '轨道预览' && clip.asset.kind !== 'audio';
  if (holdPicture) {
    previewHandoff.capture();
    previewHandoff.moveTo(player.parentElement);
  } else previewHandoff.clear();
  player.pause();
  const isImage = clip.asset.kind === 'image';
  if (isImage && document.pictureInPictureElement === player) playerTools.closeFloating();
  syncPreviewClock(clip, heading);
  const reduced=usePreviewProxy(clip.asset, heading === '轨道预览');
  const wantProxy = reduced || needsNormalizedPreview(clip.asset);
  const usingProxy = wantProxy && player.dataset.proxyFor === clip.asset.id && player.dataset.originalProxy===String(!reduced) && !player.error;
  if (!usingProxy) delete player.dataset.proxyFor;
  if (isImage) {
    still.src = clip.asset.url;
    if (still.complete) setPreviewAspect(still.naturalWidth, still.naturalHeight);
  } else if (!usingProxy && (player.getAttribute('src') !== clip.asset.url || player.error)) {
    player.src = clip.asset.url;
  } else {
    setPreviewAspect(player.videoWidth, player.videoHeight);
    seekPreview();
  }
  player.hidden = isImage;
  still.hidden = !isImage;
  $('.player-picture').hidden = false;
  $('#preview-hint').hidden = true;
  $('#preview-heading').textContent = heading;
  updatePreviewMetadata(clip);
  if (wantProxy && !usingProxy) void loadPreviewProxy(clip,request,reduced);
  $('#preview-name').textContent = clip.asset.name;
  $('#preview-name').hidden = false;
  $('.preview-readout-name').textContent = clip.asset.name;
  updatePreviewTimecode(isImage || trackPreviewClock ? 0 : clip.start);
  if (mode === 'montage' && heading !== '成片预览' && $('#inspector-tab-visual').ariaSelected!=='true') activateInspectorTab($('#inspector-tab-visual'));
  playerTools.reset();
  timeline?.selectClip(clip);
  const previousMaterial=locatedMaterial;
  locatedMaterial = heading === '素材预览' ? clip.asset.sourceKey ?? clip.asset.id : undefined;
  if(locatedMaterial || previousMaterial) {
    timeline?.locateMaterial(locatedMaterial, Boolean(locatedMaterial));
    for (const row of visualTrackLane.querySelectorAll('[data-clip-source]')) {
      row.classList.toggle('material-instance', row.dataset.clipSource === locatedMaterial);
    }
    let firstShot;
    for (const card of visualTrackLane.querySelectorAll('.shot')) {
      const shot = shots[Number(card.dataset.shotIndex)];
      const match = locatedMaterial && shot?.some(item => originalMaterialKey(item) === locatedMaterial);
      card.classList.toggle('material-shot', Boolean(match));
      if (match && !firstShot) firstShot = card;
    }
    if (firstShot && shotViewport.clientWidth) {
      const area = shotViewport.getBoundingClientRect(), rect = firstShot.getBoundingClientRect();
      if (rect.left < area.left || rect.left >= area.right) shotViewport.scrollLeft += rect.left - area.left;
    }
  }
  updateMaterialSelection();
  updateTrackSelection();
  if (holdPicture) previewHandoff.revealWhen(isImage ? still : player);
}

function clearPreview() {
  previewHandoff.clear(player.parentElement);
  materialPreviewRequest += 1;
  proxyResume = undefined;
  pendingTimelineSeek = undefined;
  delete player.dataset.proxyFor;
  previewedMaterial = undefined;
  locatedMaterial = undefined;
  timeline?.locateMaterial(undefined);
  for (const row of visualTrackLane.querySelectorAll('.material-instance, .material-shot')) row.classList.remove('material-instance', 'material-shot');
  selected = undefined;
  trackPreviewClock = undefined;
  player.pause();
  player.removeAttribute('src');
  player.load();
  player.hidden = true;
  still.removeAttribute('src');
  still.hidden = true;
  $('.player-picture').hidden = true;
  $('#preview-heading').textContent = '素材预览';
  $('#preview-meta').textContent = '';
  $('#preview-name').hidden = true;
  $('#preview-hint').textContent = mode === 'montage' ? '在素材库或轨道选择一个素材' : '选择素材进行预览';
  $('#preview-hint').hidden = false;
  playerTools.reset();
  updateMaterialSelection();
  updateTrackSelection();
}

player.addEventListener('loadedmetadata', () => {
  if (player.currentSrc !== player.src) return;
  if (!player.hidden) setPreviewAspect(player.videoWidth, player.videoHeight);
  player.playbackRate = window.nativeVideoRate(trackPreviewClock?.rate ?? selected?.speed);
  const resume = proxyResume?.clip === selected && proxyResume?.url === player.currentSrc ? proxyResume : undefined;
  const seek = pendingTimelineSeek?.clip === selected ? pendingTimelineSeek : resume;
  if (seek) {
    player.currentTime = Math.max(selected.start, Math.min(selected.end, seek.time));
    pendingTimelineSeek = undefined;
    proxyResume = undefined;
    if (resume?.playing) player.play().catch(() => {});
  } else seekPreview();
  updateTrackSelection();
});
function setPreviewAspect(width, height) {
  if (width && height) player.closest('.preview-stage').style.setProperty('--preview-ratio', width / height);
}
still.addEventListener('load', () => {
  if (!still.hidden) setPreviewAspect(still.naturalWidth, still.naturalHeight);
});
player.addEventListener('seeked', () => {
  if(pendingTimelineSeek && pendingTimelineSeek.clip===selected && player.currentSrc===player.getAttribute('src')) {
    seekTimelineVideo(selected,pendingTimelineSeek.time,pendingTimelineSeek.holdFrame);
  }
  if (trackPreviewClock) timeline?.syncPlayer(selected,player.currentTime);
  updateTrackPlayhead();
});
player.addEventListener('play', () => {
  if (selected && (player.currentTime < selected.start || player.currentTime >= (trackPreviewClock?.sourceEnd ?? selected.end))) seekPreview();
});
player.addEventListener('timeupdate', () => {
  const end=trackPreviewClock?.sourceEnd ?? selected?.end;
  if (selected?.asset.kind==='video' && !player.paused && player.currentTime>=end) {
    player.pause();
    if(validClip(selected) && player.currentTime>end) player.currentTime=end;
  }
  if (selected && !player.hidden) updatePreviewTimecode(trackPreviewClock?.timeAt(player.currentTime) ?? player.currentTime);
  updateTrackPlayhead();
});
function updatePreviewTimecode(seconds) {
  const milliseconds = Math.max(0, Math.round((seconds || 0) * 1000));
  const whole = Math.floor(milliseconds / 1000);
  const minutes = String(Math.floor(whole / 60)).padStart(2, '0');
  const remainder = String(whole % 60).padStart(2, '0');
  const fraction = String(milliseconds % 1000).padStart(3, '0');
  $('.preview-timecode').textContent = selected?.asset.kind === 'image' ? '图片' : `${minutes}:${remainder}.${fraction}`;
}
function previewError(kind, element) {
  if (selected?.asset.kind !== kind) return;
  if (kind === 'video' && player.dataset.proxyFor === selected.asset.id) {
    const clip = selected, url = clip.asset.url;
    const time = pendingTimelineSeek?.time ?? proxyResume?.time ?? (player.currentTime || clip.start);
    proxyResume = { clip, url, time, playing: proxyResume?.playing ?? !player.paused };
    pendingTimelineSeek = undefined;
    delete player.dataset.proxyFor;
    player.src = url;
    updatePreviewMetadata(clip);
    return;
  }
  previewHandoff.clear(player.parentElement);
  element.hidden = true;
  $('.player-picture').hidden = true;
  $('#preview-hint').textContent = '播放器暂不支持此编码，可继续尝试导出。';
  $('#preview-hint').hidden = false;
  playerTools.sync();
}

player.addEventListener('error', () => previewError(selected?.asset.kind === 'audio' ? 'audio' : 'video', player));
still.addEventListener('error', () => previewError('image', still));

function template(id) {
  return $(id).content.firstElementChild.cloneNode(true);
}

function bindTrackPreview(button, clip) {
  trackPreviewButtons.set(button, clip);
  if (clip.asset.kind === 'video') {
    const hint = '双击进入裁剪，空格播放或暂停，左右键微调播放头';
    button.title = `${clip.asset.name} · ${hint}`;
    button.setAttribute('aria-description', hint);
    button.setAttribute('aria-keyshortcuts', 'Space ArrowLeft ArrowRight');
  }
  button.addEventListener('click', () => preview(clip));
}

function openCandidateCut(clip) {
  const shot = shots.find(items => items.includes(clip));
  if (mode !== 'montage' || operation || clip.asset.kind !== 'video' || !shot) return false;
  if (videoLocked(shot, clip)) { say('此视频轨道已锁定。'); return false; }
  if (!validClip(clip)) { say('请先修正素材的入点和出点。'); return false; }
  timeline?.stopDraftPlayback();
  player.pause();
  if (proxyResume) proxyResume.playing = false;
  try { return cutEditor.openCut(clip); }
  catch (error) { say(error.message); return false; }
}

function setCandidateEnabled(clip, enabled) {
  const owner=shots.find(shot=>shot.includes(clip));
  if (operation || !owner || videoLocked(owner,clip)) return;
  if (enabled) delete clip.enabled;
  else clip.enabled = false;
  renderLists();
}

function setVisualTrackMuted(index, muted) {
  if (operation || !Number.isInteger(index) || index < 0 || index >= maxCandidates) return;
  if (muted) mutedVideoTracks.add(index);
  else mutedVideoTracks.delete(index);
  updateTrackMonitoring();
}

function videoLocked(shot,clip) {
  if(!shot || !clip) return false;
  const index=shot.indexOf(clip);
  return index>=0 && laneControls['vis'+window.candidateVideoLanes(shot)[index]]?.locked===true;
}

function monitoredTrackControls() {
  if(!monitoredLanes) {
    const segmented=$('#narration-mode').value==='segmented';
    monitoredLanes=window.trackControls.forLayout(laneControls,shots,shots.map(shot=>segmentNarrations.get(shot)),
      1+extraWholeTracks.length,music.length,segmented);
  }
  return monitoredLanes;
}

function updateTrackMonitoring(videoVisibility=false) {
  updateControls(undefined,true);
  timeline?.refreshMonitoring(videoVisibility && !playerTools.monitoringCut);
}

function toggleTrackControl(key, action, on) {
  if(operation || !window.trackControls.actions(key).includes(action)) return;
  if(action==='muted' && /^vis\d+$/.test(key)) {
    setVisualTrackMuted(Number(key.slice(3)),on);
    return;
  }
  const flags={...laneControls[key]};
  if(on) flags[action]=true; else delete flags[action];
  laneControls={...laneControls};
  if(Object.keys(flags).length) laneControls[key]=flags; else delete laneControls[key];
  if(action==='locked') updateControls(undefined,true);
  else updateTrackMonitoring(action==='disabled' || /^vis\d+$/.test(key) && (action==='hidden' || action==='solo'));
}

let foregroundProgress;
async function cutoutAsset(asset) {
  if (operation || !asset) return null;
  operation = 'foreground';
  const modal = document.createElement('dialog');
  modal.className = 'layer-motion-dialog';
  modal.setAttribute('aria-label', 'AI 前景抠像');
  const title = document.createElement('h2'); title.textContent = 'AI 前景抠像';
  const label = document.createElement('p'); label.textContent = '正在识别「' + asset.name + '」中的人物和物品';
  const bar = document.createElement('progress'); bar.max = 1; bar.value = 0; bar.className = 'foreground-progress';
  const close = document.createElement('button'); close.textContent = '取消抠像';
  let cancelling = false;
  const cancel = () => {
    if (cancelling) return;
    cancelling = true; close.disabled = true; label.textContent = '正在取消…'; api.cancel().catch(() => {});
  };
  close.onclick = cancel; modal.oncancel = (event) => { event.preventDefault(); cancel(); };
  foregroundProgress = bar;
  modal.append(title, label, bar, close); document.body.append(modal); modal.showModal(); updateControls();
  try {
    const result = await api.createForeground(asset.id);
    if (cancelling || !result) return null;
    editAssets.set(result.id, result);
    return result;
  } catch (error) {
    if (!cancelling) say(error.message);
    return null;
  } finally {
    foregroundProgress = null; modal.close(); window.afterDialogExit(modal); operation = ''; updateControls();
  }
}
async function cutoutCandidate(clip) {
  const asset = await cutoutAsset(clip.asset);
  if (asset && shots.some((shot) => shot.includes(clip))) {
    clip.asset = asset;
    if (asset.kind === 'video') clip.end = Math.min(clip.end, asset.duration);
    preview(clip, '轨道预览'); renderLists(); say('已将当前候选替换为透明前景素材。');
  }
}
async function editCandidateMotion(clip) {
  const duration=clip.end-clip.start;
  const changed=await window.editLayerMotion({kind:'candidate',...clip.transform,start:0,end:duration}, {url:clip.asset.url,kind:clip.asset.kind,duration,sourceStart:clip.start});
  if (changed && shots.some((shot)=>shot.includes(clip))) {
    clip.transform=Object.fromEntries(['x','y','scale','rotation','opacity','keyframes','mask'].filter((key)=>changed[key]!=null).map((key)=>[key,changed[key]]));
    renderLists();
  }
}

function assetRow(clip, list, trim, lane) {
  const row = template('#asset-template');
  row.tabIndex = 0;
  if (trim) {
    clipRows.set(clip, row);
    row.dataset.clipSource = originalMaterialKey(clip);
    row.classList.toggle('material-instance', row.dataset.clipSource === locatedMaterial);
  }
  const label = row.querySelector('.asset-name');
  label.textContent = clip.asset.name;
  label.title = clip.asset.name;
  const meta=row.querySelector('.asset-meta');
  function updateDuration() {
    const seconds=window.candidatePlaybackSeconds(clip);
    const label=Number.isFinite(clip.matchedDuration) ? '已匹配 ' : '候选 ';
    meta.textContent=trim && Number.isFinite(seconds) ? label+seconds.toFixed(2)+' 秒 · '+describe(clip.asset) : describe(clip.asset);
  }
  updateDuration();
  bindTrackPreview(row.querySelector('.preview-asset'), clip);
  row.addEventListener('click', (event) => {
    if (!event.target.closest('button, input, select, textarea, label')) preview(clip);
  });
  row.querySelector('.remove-asset').addEventListener('click', () => {
    if(trim && videoLocked(list,clip)) return;
    if (trim) {
      removeTrackCandidate(list, clip);
      finishTrackRemoval(selected === clip);
      return;
    }
    list.splice(list.indexOf(clip), 1);
    if (selected === clip) clearPreview();
    renderLists();
  });
  row.querySelector('.trim-fields').hidden = !trim;
  if (trim) {
    row.dataset.videoLane=lane;
    row.addEventListener('dblclick', event => {
      if (!event.target.closest('input,select,textarea,label,button:not(.preview-asset)')) openCandidateCut(clip);
    });
    const toggle = row.querySelector('.clip-toggle');
    toggle.hidden = false;
    bindTrackDisclosure(toggle, row.querySelector('.trim-fields'), clip, 'trim', `${clip.asset.name} 的参数`, !validClip(clip));
    const isImage = clip.asset.kind === 'image';
    row.querySelector('.speed-field').hidden = isImage;
    if (isImage) {
      row.querySelector('.start').parentElement.hidden = true;
      row.querySelector('.end-label').textContent = '停留（秒）';
    }
    row.classList.toggle('invalid', !validClip(clip));
    for (const field of isImage ? ['end'] : ['start', 'end', 'speed']) {
      const input = row.querySelector(`.${field}`);
      const value=isImage && field==='end' ? clip.matchedDuration ?? clip.end : field==='speed' ? clip.speed ?? 1 : clip[field];
      input.value = Number.isFinite(value) ? value : '';
      if (field === 'speed') { input.min=window.minVideoSpeed; input.removeAttribute('max'); input.step='any'; }
      if (field !== 'speed') input.max = isImage ? maxStillSeconds : clip.asset.duration;
      input.disabled = Boolean(operation);
      if (isImage) input.min = minClipSeconds;
      const alignTrim=!isImage && field!=='speed' && Boolean(clip.autoFitSpeed || clip.matchedDuration && clip.speedMode==='auto');
      input.addEventListener(alignTrim ? 'change' : 'input', async () => {
        const next={...clip,[field]:input.valueAsNumber};
        if(clip.ranges && field!=='speed' && validClip(next)) next.ranges=window.trimRetainedRanges(clip.ranges,next.start,next.end);
        let decision;
        if(alignTrim) {
          const seconds=clip.matchedDuration ?? clip.videoWindow ?? clip.videoDuration;
          if(!validClip(next) || !(seconds>0)) { input.value=clip[field]; return; }
          try {
            decision=await decideCandidateSpeed(next,seconds,list,{reuse:true});
            if(!decision) {input.value=clip[field];return;}
          } catch(error) {input.value=clip[field];say(error.message);return;}
        } else delete clip.matchedDuration;
        // Apply the overflow strategy to the newly edited source bounds.
        clip[field]=next[field];
        if(next.ranges) clip.ranges=next.ranges;
        if(decision) {
          window.applyVideoSpeedDecision(clip,decision);
          row.querySelector('.speed').value=clip.speed ?? 1;
        }
        if(field==='speed') lockCandidateSpeed(clip,input.valueAsNumber);
        if(selected===clip && validClip(clip)) syncPreviewClock(clip,'轨道预览');
        updateDuration();
        row.classList.toggle('invalid', !validClip(clip));
        updateControls(input);
      });
      input.addEventListener('blur', () => updateControls());
    }
  }
  return row;
}

function insertShotError(index) {
  if (operation) return '请等待当前操作完成。';
  if (laneControls['shot-strip']?.locked) return '分镜轨道已锁定。';
  if (shots.length>=maxShots) return '分镜数量已达上限。';
  if (!Number.isInteger(index) || index<0 || index>shots.length) return '分镜位置已改变。';
  const rows=attachedScript?.segmented;
  if (rows && index<rows.length && rows.length>=maxShots) return '分段台词已达上限，无法在此插入分镜。';
  return '';
}

function insertShot(index,clips=[],displayed) {
  const error=insertShotError(index);
  if (error) {say(error);return;}
  const rows=attachedScript?.segmented;
  const before=[...shots];
  const timing=()=>window.draftTimeline.timing(timelineState(),window.candidatePlaybackSeconds,id=>editAssets.get(id),displayed?.focus ?? selected);
  const previous=before.length && (displayed ?? timing());
  shots.splice(index,0,clips);
  if(previous) {
    const next=timing();
    const oldEnd=previous.starts.at(-1)+previous.widths.at(-1);
    const newEnd=next.starts.at(-1)+next.widths.at(-1);
    const nextStarts=next.starts.filter((_,i)=>i!==index);
    const moved=subprojects.rebaseVideoTimes(before,[...previous.starts,oldEnd],[...nextStarts,newEnd],
      next.widths.filter((_,i)=>i!==index),next.starts[index],next.starts[index]+next.widths[index]);
    if(!moved) {
      shots.splice(index,1);
      say('有视频片段跨过此分镜边界，请先调整该片段的位置或长度，再插入分镜。');
      return;
    }
  }
  subprojects.reorderVoiceFollows(before);
  if (rows && index<rows.length) {
    rows.splice(index,0,{dialogue:'',note:''});
    renderScriptBrief();
  }
  renderLists();
  return clips;
}

function moveShot(shot, destination) {
  const from = shots.indexOf(shot);
  if (laneControls['shot-strip']?.locked) return false;
  if (operation || from < 0 || destination === from || !Number.isInteger(destination) || !shots[destination]) return false;
  const before = [...shots];
  const timing=()=>window.draftTimeline.timing(timelineState(),window.candidatePlaybackSeconds,id=>editAssets.get(id),selected);
  const previous=timing();
  shots.splice(from, 1);
  shots.splice(destination, 0, shot);
  if (!subprojects.reorderVideoPlacements(before,previous,timing())) {
    shots.splice(0,shots.length,...before);
    say('目标位置已有固定的视频片段，请先移开该片段，再移动分镜。');
    return false;
  }
  subprojects.reorderVoiceFollows(before);
  const rows = attachedScript?.segmented;
  if (rows && Math.min(from, destination) < rows.length) {
    while (rows.length <= Math.max(from, destination)) rows.push({dialogue: '', note: ''});
    const [line] = rows.splice(from, 1);
    rows.splice(destination, 0, line);
    renderScriptBrief();
  }
  renderLists();
  // Identical empty shots can swap without changing the serialized project key.
  timeline?.refresh();
  return true;
}

function captionText(caption) {
  return caption?.cues ? caption.cues.map((cue) => cue.text).join('\n') : caption;
}

function showSegmentCaption(element, assetId) {
  const text = captionText(narrationCaptions.get(assetId)) ?? '';
  element.dataset.captionAsset = assetId;
  element.textContent = text;
  element.title = text;
  element.hidden = !text;
}

function segmentNarrationRow(tracks, index, shotIndex) {
  const row = template('#segment-narration-template');
  row.tabIndex = 0;
  const asset = tracks[index];
  const number = index + 1;
  row.dataset.track = number;
  row.querySelector('.segment-track-number').textContent = `口播轨 ${number}`;
  bindTrackDisclosure(row.querySelector('.segment-track-toggle'), row.querySelector('.segment-track-actions'),
    tracks, index, `口播轨 ${number}`);
  const name = row.querySelector('.segment-narration-name');
  name.textContent = asset ? `${asset.name} · ${asset.duration.toFixed(2)} 秒` : '未添加';
  name.title = asset?.name ?? '';
  if (asset) showSegmentCaption(row.querySelector('.segment-caption'), asset.id);
  const choose = row.querySelector('.pick-segment-narration');
  choose.textContent = asset ? '更换口播' : '添加口播';
  choose.setAttribute('aria-label', `${choose.textContent}，口播轨 ${number}`);
  choose.addEventListener('click', () => pick('narration', 1, ([picked]) => {
    if (picked) tracks[index] = picked;
  }));
  const review = row.querySelector('.review-segment-narration');
  review.hidden = !asset;
  review.setAttribute('aria-label', `${shotLabel(shotIndex)}口播轨 ${number}，试听／字幕`);
  review.addEventListener('click', () => openNarrationReview(asset, attachedScript?.segmented[shotIndex]?.dialogue, false, shotLabel(shotIndex),voiceSpeed(asset,shots[shotIndex],index)));
  const remove = row.querySelector('.remove-segment-narration');
  remove.hidden = !asset && index !== tracks.length - 1;
  remove.setAttribute('aria-label', `移除口播轨 ${number} 的音频`);
  remove.addEventListener('click', () => {
    if (operation) return;
    tracks[index] = null;
    while (tracks.at(-1) === null) {
      trackExpansion.get(tracks)?.delete(tracks.length - 1);
      tracks.pop();
    }
    finishTrackRemoval(false);
  });
  return row;
}

function shotLabel(index) {
  return shotProperties.get(shots[index])?.name || `分镜 ${String(index + 1).padStart(2, '0')}`;
}

function shotRow(shot, index, previousPosters) {
  const row = template('#shot-template');
  row.dataset.shotIndex = index;
  row.classList.toggle('material-shot', Boolean(locatedMaterial && shot.some(clip => originalMaterialKey(clip) === locatedMaterial)));
  const shotName = shotLabel(index);
  row.querySelector('.shot-name').textContent = shotName;
  if (shot.length) {
    const first = shot[0];
    const poster = row.querySelector('.shot-poster');
    poster.hidden = false;
    poster.dataset.materialId = first.asset.id;
    poster.setAttribute('aria-label', `预览${shotName} · ${first.asset.name}`);
    poster.title = first.asset.name;
    poster.querySelector('.shot-poster-caption').textContent = first.asset.name;
    const existing = previousPosters.get(first.asset.id)?.pop();
    if (existing) {
      poster.querySelector('.shot-poster-image').append(existing);
    } else if (first.asset.kind === 'image') {
      const image = new Image();
      image.loading = 'lazy';
      image.alt = '';
      image.src = first.asset.url;
      poster.querySelector('.shot-poster-image').append(image);
    } else {
      shotThumbnailObserver.observe(poster);
    }
    bindTrackPreview(poster, first);
    poster.addEventListener('dblclick', () => openCandidateCut(first));
  }
  bindTrackDisclosure(row.querySelector('.shot-toggle'), row.querySelector('.shot-body'), shot, 'body', shotName);
  row.querySelector('.shot-size').textContent = `${shot.length} 条候选`;
  row.querySelector('.no-candidates').hidden = shot.length > 0;
  const up = row.querySelector('.move-up');
  up.disabled = index === 0;
  up.addEventListener('click', () => commandRegistry.execute('move-shot-left',{shot}));
  const down = row.querySelector('.move-down');
  down.disabled = index === shots.length - 1;
  down.addEventListener('click', () => commandRegistry.execute('move-shot-right',{shot}));
  row.querySelector('.remove-shot').addEventListener('click', () => {
    shots.splice(index, 1);
    finishTrackRemoval(shot.includes(selected));
  });
  row.querySelector('.add-candidate').addEventListener('click', () => importCandidates(shot));
  const lanes=window.candidateVideoLanes(shot);
  row.querySelector('.candidates').append(...shot.map((clip,i) => assetRow(clip,shot,true,lanes[i])));
  const transition = shotTransitions.get(shot);
  const kind = row.querySelector('.shot-transition-kind');
  const duration = row.querySelector('.shot-transition-duration');
  const durationField = row.querySelector('.shot-transition-time');
  kind.value = transition?.kind ?? 'none';
  duration.value = transition ? transition.duration ?? '' : 0.4;
  durationField.hidden = kind.value === 'none';
  const transitionSummary = row.querySelector('.shot-transition-summary');
  const updateTransitionSummary = () => { transitionSummary.textContent = `转场 · ${kind.selectedOptions[0].textContent}`; };
  updateTransitionSummary();
  bindTrackDisclosure(row.querySelector('.transition-toggle'), row.querySelector('.shot-transition-fields'), shot, 'transition', `${shotName}的转场`, Boolean(transition));
  kind.addEventListener('change', () => {
    if (kind.value === 'none') shotTransitions.delete(shot);
    else {
      if (!duration.checkValidity() || !duration.value) duration.value = 0.4;
      shotTransitions.set(shot, { kind: kind.value, duration: duration.valueAsNumber });
    }
    durationField.hidden = kind.value === 'none';
    updateTransitionSummary();
    updateControls();
  });
  duration.addEventListener('input', () => {
    shotTransitions.set(shot, { kind: kind.value, duration: duration.valueAsNumber });
    updateControls(duration);
  });
  duration.addEventListener('blur', () => updateControls());
  return row;
}

function segmentNarrationPanel(shot, index) {
  const row = template('#segment-narration-panel-template');
  row.dataset.shotIndex = index;
  const shotName = shotLabel(index);
  const tracks = segmentNarrations.get(shot) ?? [];
  row.querySelector('.segment-narration-title').textContent = `${shotName} · ${tracks.length} 轨`;
  bindTrackDisclosure(row.querySelector('.segment-toggle'), row.querySelector('.segment-narration-body'), shot, 'segments', `${shotName}的分段口播`);
  row.querySelector('.segment-narration-tracks').append(...tracks.map((_, trackIndex) => segmentNarrationRow(tracks, trackIndex, index)));
  const matchVisual = row.querySelector('.match-shot-visual');
  matchVisual.hidden = !tracks.some(Boolean);
  matchVisual.setAttribute('aria-label', `给${shotName}添加画面`);
  matchVisual.addEventListener('click', async () => {
    const heldFocus = document.activeElement === matchVisual;
    const previousCount = shot.length;
    await importCandidates(shot);
    const added = shot[previousCount];
    if (added) preview(added);
    if (heldFocus && mode === 'montage' && document.activeElement === document.body) {
      const next = added ? visualTrackLane.querySelector(`[data-shot-index="${shots.indexOf(shot)}"] .shot-poster`)
        : narrationTrackLane.querySelector(`[data-shot-index="${shots.indexOf(shot)}"] .match-shot-visual`);
      next?.focus();
    }
  });
  row.querySelector('.add-segment-narration').addEventListener('click', () => {
    if (operation || tracks.length > maxExtraWholeTracks) return;
    trackExpansion.get(shot)?.delete('segments');
    tracks.push(null);
    segmentNarrations.set(shot, tracks);
    renderLists();
  });
  return row;
}

function renderLists() {
  subprojects.applyFallbacks();
  renderSubprojectPicker();
  shotViewport.style.setProperty('--shot-count', Math.max(1, shots.length));
  shotThumbnailObserver.disconnect();
  const posters = new Map();
  for (const poster of visualTrackLane.querySelectorAll('.shot-poster[data-material-id]')) {
    const image = poster.querySelector('img');
    if (!image?.naturalWidth) continue;
    const key = poster.dataset.materialId;
    if (!posters.has(key)) posters.set(key, []);
    posters.get(key).push(image);
  }
  visualTrackLane.replaceChildren(visualTrackLane.firstElementChild, ...shots.map((shot, i) => shotRow(shot, i, posters)));
  narrationTrackLane.replaceChildren(narrationTrackLane.firstElementChild, ...shots.map(segmentNarrationPanel));
  $('#audio-list').replaceChildren(...audioTargets.map((clip) => assetRow(clip, audioTargets, false)));
  $('#shots-empty').hidden = shots.length > 0;
  $('#tracks-expand-all').disabled = $('#tracks-collapse-all').disabled = !shots.length && !attachedScript;
  $('#audio-empty').hidden = audioTargets.length > 0;
  $('#shot-summary').textContent = `${shots.length} 组`;
  $('#audio-summary').textContent = `${audioTargets.length} 条`;
  renderMusicStart();
  renderMaterials();
  updateControls();
  updateTrackScrollbar();
}

function renderSubprojectPicker() {
  const select = $('#subproject-select');
  select.replaceChildren(new Option('主工程 · 公共素材', ''), ...subprojects.projects.map((item) => new Option(item.name, item.id)));
  select.value = subprojects.active?.id ?? '';
  $('#subproject-materials').hidden = !subprojects.active;
  $('#subproject-batch').hidden = !subprojects.projects.length;
  $('#subproject-fill').hidden = !subprojects.projects.length || !shots.length;
  $('#subproject-variables').hidden=!subprojects.active;
}

function selectedSubprojectScope() {
  const scope = [];
  for (const row of $('#subproject-batch-list').children) {
    if (row.querySelector('input[type=checkbox]').checked) scope.push({ id: row.dataset.id, count: row.querySelector('input[type=number]').valueAsNumber });
  }
  return scope;
}
function updateSubprojectScope() {
  const rows = selectedSubprojectScope();
  const total = rows.reduce((sum, item) => sum + item.count, 0);
  const invalid = rows.some((item) => !Number.isInteger(item.count) || item.count < 1);
  let space = 0n, reachable = 0;
  for (const row of $('#subproject-batch-list').children) {
    if (!row.querySelector('input[type=checkbox]').checked) continue;
    const capacity = BigInt(row.dataset.space);
    space += capacity;
    reachable += Math.min(row.querySelector('input[type=number]').valueAsNumber, Number(capacity));
  }
  $('#subproject-batch-status').textContent = invalid ? '每个已选子工程至少生成一条，数量须为整数。'
    : total > 1000 ? '本批超过 1000 条，请减少数量。' : [`已选 ${rows.length} 个子工程，共 ${total} 条`,
      space > 0n && batchLabels.space(space.toLocaleString('zh-CN')), space > 0n && batchLabels.coverage(batchCoverage(reachable,space)),
      space > 0n && BigInt(reachable)*5n >= space*4n && batchLabels.nearLimit].filter(Boolean).join(' · ');
  $('#subproject-batch-confirm').disabled = $('#subproject-batch-new-seed').disabled = invalid || !rows.length || total > 1000;
}
function subprojectBatchSpace(project, baseVoice) {
  const {pictures,segments,whole} = subprojects.batchSources(project,baseVoice);
  return batchSpace(pictures,segments.map(row=>row.map(track=>track?.id)),
    whole.map(track=>({narration:track?.id,subtitles:track?.srt}))).combinations;
}

function repeatPreview(fresh = false) {
  if (operation) return;
  if (!batchSubprojectScope) return preparePreview(undefined,fresh);
  subprojects.pack();
  const voice = subprojects.batchBaseVoice();
  const scope = subprojects.projects
    .filter(project=>project.participates && subprojectBatchSpace(project,voice)>0n)
    .map(project=>({id:project.id,count:project.count ?? 1}));
  if (!scope.length) return say(batchLabels.noProjects);
  return preparePreview(scope,fresh);
}

$('#subproject-batch').addEventListener('click', () => {
  if (operation) return;
  subprojects.pack();
  const list = $('#subproject-batch-list');
  const baseVoice = subprojects.batchBaseVoice();
  list.replaceChildren(...subprojects.projects.map((project) => {
    const row = document.createElement('label');
    row.className = 'subproject-batch-item';
    row.dataset.id = project.id;
    const check = document.createElement('input'), count = document.createElement('input'), name = document.createElement('span');
    const combinations = subprojectBatchSpace(project,baseVoice);
    const ready = combinations > 0n;
    row.dataset.space = combinations.toString();
    check.type = 'checkbox'; check.checked = ready && project.participates !== false; check.disabled = !ready;
    check.setAttribute('aria-label', `${project.name} 参与批量混剪`);
    name.textContent = ready ? project.name : `${project.name} · 分镜缺少可用素材`;
    count.type = 'number'; count.min = '1'; count.max = '1000'; count.step = '1'; count.value = project.count ?? 1;
    count.disabled = !ready;
    count.setAttribute('aria-label', `${project.name} 成片数量`);
    row.append(check, name, count);
    return row;
  }));
  updateSubprojectScope();
  $('#subproject-batch-dialog').showModal();
});
$('#subproject-batch-list').addEventListener('input', updateSubprojectScope);
$('#subproject-batch-close').addEventListener('click', () => $('#subproject-batch-dialog').close());
$('#subproject-apply-count').addEventListener('click', () => {
  const field = $('#subproject-common-count');
  if (!field.reportValidity() || !field.value) return;
  for (const row of $('#subproject-batch-list').children) {
    if (row.querySelector('input[type=checkbox]').checked) row.querySelector('input[type=number]').value = field.value;
  }
  updateSubprojectScope();
});
function generateSubprojectBatch(fresh) {
  if (operation) return;
  const scope = selectedSubprojectScope();
  $('#subproject-batch-dialog').close();
  preparePreview(scope, fresh);
}
$('#subproject-batch-confirm').addEventListener('click', () => generateSubprojectBatch(false));
$('#subproject-batch-new-seed').addEventListener('click', () => generateSubprojectBatch(true));

function changedSubproject() {
  clearPreview();
  selectedMaterials.clear();
  materialBrowseRequest += 1;
  materialFolderPath = [];
  $('#material-search').value = '';
  cutEditor?.close();
  timeline?.reset(true);
  renderNarration();renderSubtitles();renderWholeTracks();renderScriptBrief();
  renderLists();
}
function voiceSpeed(asset,shot,row) {
  const edit = shot ? voiceEdits.get(shot)?.[row] : row ? extraWholeTracks[row-1]?.speedEdit : primarySpeedEdit;
  return asset && edit?.id===asset.id ? edit.speed ?? 1 : 1;
}

function setVoiceSpeed(asset,shot,row,speed) {
  if (shot) {
    const tracks = voiceEdits.get(shot) ?? [];
    const previous = tracks[row]?.id===asset.id ? tracks[row] : {};
    tracks[row] = {...previous,id:asset.id,speed};
    voiceEdits.set(shot,tracks);
  } else if (row) extraWholeTracks[row-1].speedEdit = {id:asset.id,speed};
  else primarySpeedEdit = {id:asset.id,speed};
}

function packVoiceCut(asset,edit) {
  if (!asset || edit?.id!==asset.id || (!edit.ranges && (edit.speed ?? 1)===1)) return null;
  return {...(edit.ranges && {ranges:edit.ranges}),...(edit.offset && {offset:edit.offset}),...(edit.speed && edit.speed!==1 && {speed:edit.speed})};
}

function readScopeVoice() {
  const voice=(asset)=>asset?{id:asset.id,...(narrationCaptions.has(asset.id)&&{caption:narrationCaptions.get(asset.id)})}:{id:null};
  const whole=[{narration,subtitles,follow:primaryVoiceFollow},...extraWholeTracks].map((t,i)=>({...voice(t.narration),...(voiceSpeed(t.narration,null,i)!==1 && {speed:voiceSpeed(t.narration,null,i)}),...(t.subtitles&&{srt:t.subtitles}),...(shots.includes(t.follow)&&{follow:shots.indexOf(t.follow)})}));
  const segments=shots.map((shot,index)=>({index,items:(segmentNarrations.get(shot)??[]).map((asset,j)=>{
    if(!asset)return null;
    const cut=packVoiceCut(asset,voiceEdits.get(shot)?.[j]);
    return {...voice(asset),...(cut&&{cut})};
  })}));
  return {whole,segments};
}
function writeScopeVoice(scope) {
  function resolve(row) {
    if(!row?.id)return null;
    if(row.caption)narrationCaptions.set(row.id,row.caption);else narrationCaptions.delete(row.id);
    return editAssets.get(row.id)??null;
  }
  const [first,...extra]=scope.whole;
  narration=resolve(first);subtitles=first?.srt??null;primaryVoiceFollow=shots[first?.follow]??null;
  extraWholeTracks.splice(0,extraWholeTracks.length,...extra.map((r)=>({narration:resolve(r),subtitles:r?.srt??null,follow:shots[r?.follow]??null})));
  scope.whole.forEach((r,i)=>{if(editAssets.has(r?.id)) setVoiceSpeed(editAssets.get(r.id),null,i,r.speed ?? 1);});
  for(const {index,items} of scope.segments) {
    const shot=shots[index];segmentNarrations.set(shot,items.map(resolve));
    voiceEdits.set(shot,items.map((r)=>r?.cut?{id:r.id,...r.cut}:null));
  }
}
function resolveScriptText(text) {
  const project=subprojects.active;
  if(!project)return text;
  const values=new Map([['子工程',project.name],...(project.variables??[]).map(({key,text})=>[key,text])]);
  return String(text??'').replace(/\{\{\s*([^{}]+?)\s*\}\}/g,(token,key)=>values.get(key.trim())??token);
}
$('#subproject-variables').onclick=()=>{
  const project=subprojects.active;if(operation || !project)return;
  $('#subproject-variable-text').value=(project.variables??[]).map(({key,text})=>key+'='+text).join('\n');
  $('#subproject-template-text').value=project.scriptOverride??'';
  $('#subproject-variable-status').textContent='';$('#subproject-variable-dialog').showModal();
};
$('#subproject-variable-close').onclick=()=>$('#subproject-variable-dialog').close();
$('#subproject-variable-save').onclick=()=>{
  const project=subprojects.active;if(!project)return;
  const variables=[],seen=new Set();
  for(const line of $('#subproject-variable-text').value.split(/\r?\n/).filter((s)=>s.trim())) {
    const pos=line.indexOf('='),key=line.slice(0,pos).trim(),text=line.slice(pos+1).trim();
    if(pos<1 || !key || key==='子工程'||key.length>50||/[{}]/.test(key)||seen.has(key)||text.length>300 || variables.length>=100){
      $('#subproject-variable-status').textContent='每行填写一个「变量名=值」，变量名不可重复；「子工程」自动取门店名称。';return;}
    variables.push({key,text});seen.add(key);
  }
  project.variables=variables;project.scriptOverride=$('#subproject-template-text').value.trim();
  $('#subproject-variable-dialog').close();renderScriptBrief();updateControls();
};
window.mountSubprojectFill({api,shots,subprojects,shotName:(s,i)=>shotProperties.get(s)?.name ?? shotLabel(i),
  begin:(busy)=>{operation=busy?'subproject-fill':'';updateControls();},busy:()=>Boolean(operation),maxCandidates,
  apply:(assignments,mapping)=>{
    const updates=assignments.map(({project,shot,assets})=>({project,shot,clips:assets.map(candidate)}));
    for(const {assets} of assignments) for(const asset of assets) editAssets.set(asset.id,asset);
    subprojects.fill(updates,mapping);changedSubproject();
  },
});

$('#subproject-select').addEventListener('change', async (event) => {
  if (operation) return;
  const next = event.target.value;
  if (cutEditor?.dirty() && !await cutEditor.confirmLeave()) { event.target.value=subprojects.active?.id ?? ''; return; }
  subprojects.select(next || null);
  changedSubproject();
});
function describeSubprojectShot() {
  const shot = shots[Number($('#subproject-shot').value)];
  const overridden = subprojects.overridden(shot);
  $('#subproject-current').textContent = `${overridden ? '专属素材' : '公共素材'} · ${shot?.map((clip) => clip.asset.name).join('、') || '此分镜为空'}`;
  $('#subproject-revert').disabled = !overridden;
}
$('#subproject-materials').addEventListener('click', () => {
  if (!subprojects.active || !shots.length) return;
  const select = $('#subproject-shot');
  select.replaceChildren(...shots.map((shot, index) => new Option(shotProperties.get(shot)?.name || shotLabel(index), String(index))));
  select.value = String(Math.max(0, shots.indexOf(trackShot())));
  describeSubprojectShot();
  $('#subproject-material-dialog').showModal();
});
$('#subproject-shot').addEventListener('change', describeSubprojectShot);
$('#subproject-close').addEventListener('click', () => $('#subproject-material-dialog').close());
$('#subproject-revert').addEventListener('click', () => {
  const shot = shots[Number($('#subproject-shot').value)];
  if (operation || !subprojects.active || !shot) return;
  subprojects.revert(shot);
  $('#subproject-material-dialog').close();
  changedSubproject();
});
$('#subproject-replace').addEventListener('click', () => {
  const shot = shots[Number($('#subproject-shot').value)];
  if (operation || !subprojects.active || !shot) return;
  $('#subproject-material-dialog').close();
  pick('visual', Math.min(maxCandidates, maxExports), (assets) => {
    if (!assets.length) return;
    shot.splice(0, shot.length, ...assets.map(candidate));
    preview(shot[0], '轨道预览');
  });
});

function updateMaterialSelection() {
  const activeId=previewedMaterial ?? (selected && originalMaterial(selected).id);
  for (const tile of document.querySelectorAll('.material-tile')) {
    const pressed=String(tile.dataset.materialId===activeId);
    if(tile.ariaPressed!==pressed) tile.ariaPressed=pressed;
  }
}

function updateMaterialBatchControls() {
  const count = selectedMaterials.size;
  $('#material-selection-actions').hidden = count === 0;
  $('#material-selected-count').textContent = `已选 ${count} 项`;
  $('#material-add-selected').disabled = !canPlaceMaterial() || [...selectedMaterials.values()].some(item => item.kind === 'audio');
  $('#material-clear-selection').disabled = Boolean(operation);
  for (const check of document.querySelectorAll('#material-list .material-select')) {
    const tile = check.previousElementSibling;
    check.checked = selectedMaterials.has(tile.dataset.materialId);
    check.disabled = Boolean(operation);
    tile.dataset.materialSelected = String(check.checked);
  }
}

function selectMaterial(item, checked) {
  if (operation) return;
  if (!checked) selectedMaterials.delete(item.id);
  else if (selectedMaterials.size >= maxCandidates && !selectedMaterials.has(item.id)) {
    materialMessage(`一个分镜最多添加 ${maxCandidates} 项候选。`);
    updateMaterialBatchControls();
    return;
  } else selectedMaterials.set(item.id, item);
  materialMessage();
  updateMaterialBatchControls();
}

function browseMaterial(tile, key) {
  const rows = materialList.children;
  const index = Array.prototype.indexOf.call(rows, tile.parentElement);
  const columns = getComputedStyle(materialList).gridTemplateColumns.split(' ').length;
  let next;
  switch (key) {
    case 'Home': next = 0; break;
    case 'End': next = rows.length - 1; break;
    case 'ArrowLeft': next = index - 1; break;
    case 'ArrowRight': next = index + 1; break;
    case 'ArrowUp': next = index - columns; break;
    case 'ArrowDown':
      if (Math.floor(index / columns) === Math.floor((rows.length - 1) / columns)) return;
      next = Math.min(index + columns, rows.length - 1);
      break;
    default: return;
  }
  const neighbor = rows[next]?.querySelector('.material-tile');
  if (!neighbor || (neighbor === tile && tile.getAttribute('aria-pressed') === 'true')) return;
  neighbor.focus();
  previewLibraryMaterial(materialItems.get(neighbor), neighbor);
}

function handlePreviewKey(event) {
  if (!['montage', 'audio'].includes(mode) || operation || event.defaultPrevented || event.isComposing
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const { target, key } = event;
  if (![' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)
      || target.isContentEditable || $('dialog[open], :popover-open, .app-frame[data-navigation="floating"]')) return;
  const material = materialItems.get(target);
  if (material && key !== ' ') {
    event.preventDefault();
    browseMaterial(target, key);
    return;
  }
  if (!selected || selected.asset.kind === 'image' || !validClip(selected) || player.hidden || player.error) return;
  if (!(mode === 'audio' && target === document.body) && trackPreviewButtons.get(target) !== selected
      && (!material || material.id !== (previewedMaterial ?? originalMaterial(selected).id))
      && !(target.dataset.processedId && target.dataset.processedId === previewedMaterial)) return;
  if (key === ' ') {
    event.preventDefault();
    if (!event.repeat) void playerTools.togglePlay();
  } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
    event.preventDefault();
    playerTools.step(key === 'ArrowLeft' ? -1 : 1);
  }
}

function materialPoint(clientX, clientY) {
  const panel = materialPanel.getBoundingClientRect();
  const x = clientX - panel.left - materialPanel.clientLeft;
  const y = clientY - panel.top - materialPanel.clientTop;
  return {
    x: materialPanel.scrollLeft + Math.max(0, Math.min(x, materialPanel.clientWidth)),
    y: materialPanel.scrollTop + Math.max(0, Math.min(y, materialPanel.clientHeight)),
  };
}

function startMaterialMarquee(event) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || operation || materialSelectionDrag || !materialList.childElementCount) return;
  const { target, clientX, clientY, pointerId, ctrlKey, metaKey } = event;
  if (target !== materialPanel && (!materialList.contains(target) || target.closest('button, input'))) return;
  if (clientY < materialList.getBoundingClientRect().top) return;
  event.preventDefault();
  materialSelectionDrag = {
    pointerId, clientX, clientY, start: materialPoint(clientX, clientY), append: ctrlKey || metaKey,
  };
  materialPanel.setPointerCapture(pointerId);
}

function drawMaterialMarquee() {
  const { start, clientX, clientY } = materialSelectionDrag;
  const end = materialPoint(clientX, clientY);
  if (materialMarquee.hidden && Math.hypot(end.x - start.x, end.y - start.y) < 4) return;
  Object.assign(materialMarquee.style, {
    left: `${Math.min(start.x, end.x)}px`,
    top: `${Math.min(start.y, end.y)}px`,
    width: `${Math.abs(start.x - end.x)}px`,
    height: `${Math.abs(start.y - end.y)}px`,
  });
  materialMarquee.hidden = false;
}

function moveMaterialMarquee(event) {
  if (materialSelectionDrag?.pointerId !== event.pointerId) return;
  materialSelectionDrag.clientX = event.clientX;
  materialSelectionDrag.clientY = event.clientY;
  drawMaterialMarquee();
}

function cancelMaterialMarquee() {
  if (!materialSelectionDrag) return;
  const { pointerId } = materialSelectionDrag;
  materialSelectionDrag = undefined;
  materialMarquee.hidden = true;
  if (materialPanel.hasPointerCapture(pointerId)) materialPanel.releasePointerCapture(pointerId);
}

function finishMaterialMarquee(event) {
  if (materialSelectionDrag?.pointerId !== event.pointerId) return;
  moveMaterialMarquee(event);
  const { append } = materialSelectionDrag;
  const area = !materialMarquee.hidden && materialMarquee.getBoundingClientRect();
  cancelMaterialMarquee();
  if (!area || operation) return;

  if (!append) selectedMaterials.clear();
  let overflow = false;
  for (const tile of materialList.querySelectorAll('.material-tile')) {
    const bounds = tile.getBoundingClientRect();
    if (bounds.right <= area.left || bounds.left >= area.right || bounds.bottom <= area.top || bounds.top >= area.bottom) continue;
    const item = materialItems.get(tile);
    if (selectedMaterials.has(item.id)) continue;
    if (selectedMaterials.size === maxCandidates) {
      overflow = true;
      break;
    }
    selectedMaterials.set(item.id, item);
  }
  materialMessage(overflow ? `一个分镜最多添加 ${maxCandidates} 项候选。` : '');
  updateMaterialBatchControls();
  materialPanel.focus({preventScroll:true});
}

function libraryTarget(element) {
  const folderButton = element.closest('.material-folder');
  if (folderButton) {
    const folders = visibleLibraryFolders();
    const folder = folders.find(({ id }) => id === folderButton.dataset.folderId);
    if (folder) return { anchor: folderButton, items: [folder], folder: true };
  }
  const processed = element.closest('[data-processed-id]');
  if (processed) {
    const asset = processedMaterials.find(({ id }) => id === processed.dataset.processedId);
    if (asset) return { anchor: processed, items: [{ ...asset, clip: { asset } }] };
  }
  const tile = element.closest('#material-list li')?.querySelector('.material-tile');
  const item = materialItems.get(tile);
  if (item) return { anchor: tile, items: selectedMaterials.has(item.id) ? [...selectedMaterials.values()] : [item] };
  if (element === materialPanel && selectedMaterials.size) return { anchor: materialPanel, items: [...selectedMaterials.values()] };
}

const materialRemovalDialog = $('#material-remove-dialog');
let pendingMaterialRemoval;

function libraryRemovalPlan({items, folder}) {
  const managed = folder && folderTree.rows.get(items[0].id);
  const keys = new Set();
  const idsWithoutSource = new Set();
  const include = (key, id) => { if (key) keys.add(key); else if (id) idsWithoutSource.add(id); };
  if (managed) {
    // Linked directories are browsing shortcuts. Only explicitly filed assets
    // belong to this subtree; independent entries elsewhere keep their source.
    const subtree = folderTree.descendants(managed.id);
    const inside = new Set(), outside = new Set();
    for (const row of folderTree.rows.values()) {
      if (row.scope !== libraryScope()) continue;
      const destination = subtree.has(row.id) ? inside : outside;
      for (const id of row.assetIds) destination.add(id);
    }
    for (const id of inside) include(editAssets.get(id)?.sourceKey, id);
    for (const id of currentMaterialBin().ids) if (!inside.has(id)) outside.add(id);
    for (const id of outside) {
      keys.delete(editAssets.get(id)?.sourceKey);
      idsWithoutSource.delete(id);
    }
  } else {
    for (const item of items) include(item.sourceKey ?? item.clip?.asset.sourceKey, item.clip?.asset.id ?? item.assetId ?? item.id);
  }
  const matches = asset => keys.has(asset?.sourceKey) || idsWithoutSource.has(asset?.id);
  const videoIds = new Set(), locked = new Set();
  let count = 0;
  for (const shot of shots) {
    const lanes = window.candidateVideoLanes(shot);
    shot.forEach((clip, index) => {
      const asset = originalMaterial(clip);
      if (asset.kind !== 'video' || !matches(asset)) return;
      count++;
      videoIds.add(asset.id);
      if (laneControls['vis'+lanes[index]]?.locked) locked.add(lanes[index]+1);
    });
  }
  const usage = materialUsage();
  const used = [...keys, ...idsWithoutSource].some(key => usage.has(key));
  const label = items.length === 1 ? '「' + items[0].name + '」' : items.length + ' 项素材';
  return {managed, keys, matches, videoIds, count, used, locked, label};
}

function removeLibraryItems(target) {
  if (operation || mode !== 'montage' || materialRemovalDialog.open) return;
  if (materialMenu.matches(':popover-open')) materialMenu.hidePopover();
  target.anchor.focus({preventScroll:true});
  const plan = libraryRemovalPlan(target);
  if (plan.locked.size) {
    materialMessage('请先解锁视频轨 ' + [...plan.locked].sort((a,b)=>a-b).join('、') + '，再移除' + plan.label + '。');
    return;
  }
  if (!plan.used && !plan.count) { applyLibraryRemoval(target, plan); return; }
  const scope = subprojects.active ? '子工程「' + subprojects.active.name + '」' : '主工程';
  $('#material-remove-detail').textContent = '从素材库移除' + plan.label + '。' + (plan.count
    ? '同时删除' + scope + '视频轨道上的 ' + plan.count + ' 个对应片段。'
    : '工程中已使用这项素材的内容会保留。');
  $('#material-remove-scope').textContent = [
    target.folder && '目录外独立导入的素材会保留。',
    plan.count && !subprojects.active && subprojects.projects.length && '沿用这些公共分镜的子工程也会同步更新。',
    plan.count && '分镜、独立音轨和字幕会保留。',
    '磁盘原文件会保留，可按 Ctrl+Z 撤销。',
  ].filter(Boolean).join('');
  pendingMaterialRemoval = {target, plan};
  materialRemovalDialog.showModal();
  $('#material-remove-cancel').focus();
}

$('#material-remove-cancel').addEventListener('click', () => materialRemovalDialog.close());
materialRemovalDialog.addEventListener('close', () => {
  if (materialRemovalDialog.open) return;
  pendingMaterialRemoval?.target.anchor.focus({preventScroll:true});
  pendingMaterialRemoval = undefined;
});
$('#material-remove-confirm').addEventListener('click', () => {
  if (!materialRemovalDialog.open || !pendingMaterialRemoval) return;
  const {target, plan} = pendingMaterialRemoval;
  pendingMaterialRemoval = undefined;
  materialRemovalDialog.close();
  applyLibraryRemoval(target, plan);
});

function applyLibraryRemoval({folder}, {managed, keys, matches, videoIds, count, label}) {
  const bin = currentMaterialBin();
  if (managed) folderTree.remove(managed);
  const parent = folderTree.rows.get(currentLibraryFolder()?.id);
  if (!folder && parent?.sourceKey) {
    const hidden = (folderTree.files.get(parent.id) ?? []).filter(matches).map(file => file.sourceKey);
    if (hidden.length) parent.hiddenKeys = [...new Set([...(parent.hiddenKeys ?? []), ...hidden])];
  }
  for (const row of folderTree.rows.values()) {
    if (row.scope === libraryScope()) row.assetIds = row.assetIds.filter(id => !matches(editAssets.get(id)));
  }
  if (count) {
    // A standalone project's implicit shot length follows its chosen picture.
    // Keep neighboring clips in time; subprojects share explicit shot settings.
    const widths = !subprojects.projects.length && window.draftTimeline.timing(
      timelineState(), window.candidatePlaybackSeconds, id => editAssets.get(id), selected).widths;
    subprojects.removeMaterialReferences(videoIds);
    preserveShotWidths(widths, selected);
  }
  for (const key of keys) bin.hidden.add(key);
  for (const id of bin.ids) {
    if (matches(editAssets.get(id))) bin.ids.delete(id);
  }
  if (!subprojects.projects.length) {
    for (const id of materialAliases.keys()) {
      if (matches(editAssets.get(id)) && !shots.some((shot) => shot.some((clip) => originalMaterial(clip).id === id))) materialAliases.delete(id);
    }
    for (let i = processedMaterials.length - 1; i >= 0; i--) {
      if (matches(processedMaterials[i])) processedMaterials.splice(i, 1);
    }
  }
  if (folder) materialBrowseRequest += 1;
  if (selected && matches(originalMaterial(selected)) && (videoIds.has(originalMaterial(selected).id) || $('#preview-heading').textContent === '素材预览')) clearPreview();
  selectedMaterials.clear();
  renderLists();
  materialPanel.focus({ preventScroll: true });
  const feedback = count ? '，同时删除了 ' + count + ' 个视频片段' : folder ? '，独立导入的素材已保留' : '';
  materialMessage('已从素材库移除' + label + feedback + '，可按 Ctrl+Z 撤销。');
}

function showMaterialMenu(target, x, y) {
  materialMenuTarget = target;
  $('#material-context-rename').hidden = !target.folder;
  const remove = $('#material-context-remove');
  const removeTitle = commandRegistry.get(remove.id).titleFor({libraryTarget:target});
  presentEditorCommand(remove,remove.id,{title:removeTitle,visible:true});
  const audio = $('#material-context-audio');
  audio.hidden = !target.items.every((item) => item.kind === 'video' || item.kind === 'audio');
  const bounds = target.anchor.getBoundingClientRect();
  target.anchor.focus({ preventScroll: true });
  materialMenu.showPopover();
  const pointX = x ?? bounds.left, pointY = y ?? bounds.bottom;
  const left = Math.max(0, Math.min(pointX, innerWidth - materialMenu.offsetWidth));
  const top = Math.max(0, Math.min(pointY, innerHeight - materialMenu.offsetHeight));
  materialMenu.style.left = left + 'px';
  materialMenu.style.top = top + 'px';
  materialMenu.style.transformOrigin = (pointX - left) + 'px ' + (pointY - top) + 'px';
  materialMenu.style.setProperty('--menu-shift-y', pointY - top > materialMenu.offsetHeight / 2 ? '3px' : '-3px');
  remove.focus({ preventScroll: true });
}

materialMenu.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || !materialMenuTarget) return;
  const target = materialMenuTarget;
  materialMenu.hidePopover();
  commandRegistry.execute(button.id,{libraryTarget:target});
});
materialMenu.addEventListener('keydown', (event) => {
  if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
    event.preventDefault();
    const buttons = [...materialMenu.querySelectorAll('button:not([hidden])')];
    const next = ['Home','End'].includes(event.key) ? (event.key === 'Home' ? 0 : buttons.length - 1)
      : (buttons.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    materialMenu.hidePopover();
    materialMenuTarget.anchor.focus({ preventScroll: true });
  }
});
materialPanel.tabIndex = -1;
materialPanel.addEventListener('contextmenu', (event) => {
  if (operation || mode !== 'montage' || event.target === materialPanel) return;
  const target = libraryTarget(event.target);
  if (!target) return;
  event.preventDefault();
  showMaterialMenu(target, event.clientX, event.clientY);
});
materialPanel.addEventListener('keydown', (event) => {
  if (operation || mode !== 'montage' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey
      || event.target.isContentEditable || event.target.closest('textarea,input:not([type=checkbox]),select,[role="textbox"],dialog')
      || document.querySelector('dialog[open]')) return;
  if (event.key === 'F2' && !event.shiftKey) {
    const target = libraryTarget(event.target);
    if (!target?.folder) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) commandRegistry.execute('material-context-rename',{libraryTarget:target});
  } else if (event.key === 'Delete' && !event.shiftKey) {
    const target = materialMenu.matches(':popover-open') ? materialMenuTarget : libraryTarget(event.target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) commandRegistry.execute('material-context-remove',{libraryTarget:target});
  } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
    const target = libraryTarget(event.target);
    if (!target) return;
    event.preventDefault();
    showMaterialMenu(target);
  }
});

function materialMessage(message = '') {
  const status = $('#material-message');
  status.textContent = message;
  status.hidden = !message;
}

function renderMaterialFolders(current, folders) {
  const breadcrumb = $('#material-breadcrumb');
  breadcrumb.hidden = !current;
  if (breadcrumb.dataset.folderId !== (current?.id ?? '')) {
    breadcrumb.dataset.folderId = current?.id ?? '';
    breadcrumb.replaceChildren();
    if (current) {
      const back = document.createElement('button');
      const path = document.createElement('span');
      back.type = 'button';
      back.className = 'material-back';
      back.title = '返回上一级';
      back.setAttribute('aria-label', back.title);
      back.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#icon-chevron"/></svg>';
      back.addEventListener('click', () => {
        materialBrowseRequest += 1;
        const previous = materialFolderPath.pop();
        materialMessage();
        $('#material-search').value = '';
        renderMaterials();
        ($('#material-folders .material-folder[data-folder-id="' + CSS.escape(previous.id) + '"]')
          ?? $('#material-breadcrumb .material-back') ?? materialPanel).focus();
      });
      enableFolderDrop(back, () => materialFolderPath.at(-2));
      path.textContent = ['素材库', ...materialFolderPath.map(({ name }) => name)].join(' / ');
      path.title = path.textContent;
      breadcrumb.append(back, path);
    }
  }
  const list = $('#material-folders');
  const previous = new Map([...list.children].map((row) => [row.firstElementChild.dataset.folderId, row]));
  reconcileMaterialRows(list, folders.map((folder) => {
    if (previous.get(folder.id)?.firstElementChild.title === folder.name) return previous.get(folder.id);
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'material-folder';
    button.title = folder.name;
    button.setAttribute('aria-description', '单击选中，双击或按 Enter 打开');
    button.setAttribute('aria-keyshortcuts', 'Enter F2 Delete');
    button.dataset.folderId = folder.id;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const symbol = document.createElementNS(icon.namespaceURI, 'use');
    icon.setAttribute('class', 'material-folder-icon');
    icon.setAttribute('aria-hidden', 'true');
    symbol.setAttribute('href', '#icon-library-folder');
    icon.append(symbol);
    const name = document.createElement('span');
    name.className = 'material-folder-name';
    name.textContent = folder.name;
    const frame = document.createElement('span');
    frame.className = 'folder-art';
    const preview = document.createElement('span');
    preview.className = 'folder-preview';
    frame.append(icon, preview);
    button.append(frame, name);
    const previewId = folderTree.rows.has(folder.id) ? folderTree.sources.get(folder.sourceKey) : folder.id;
    if (previewId) {
      button.dataset.previewId = previewId;
      thumbnailObserver.observe(button);
    }
    enableFolderDrop(button, () => folder);
    button.addEventListener('click', () => {
      selectedMaterials.clear();
      updateMaterialBatchControls();
      button.focus({ preventScroll: true });
    });
    button.addEventListener('dblclick', () => openMaterialFolder(folder.id));
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (!event.repeat) openMaterialFolder(folder.id);
    });
    row.append(button);
    return row;
  }));
  list.hidden = folders.length === 0;
  $('#material-browse').hidden = !current && !folders.length;
}

function enableFolderDrop(button, destination) {
  button.addEventListener('dragover', event => {
    if (operation || !materialDrag || !event.dataTransfer.types.includes(materialDragType)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    button.classList.add('material-folder-drop');
  });
  button.addEventListener('dragleave', event => {
    if (!button.contains(event.relatedTarget)) button.classList.remove('material-folder-drop');
  });
  button.addEventListener('drop', async event => {
    button.classList.remove('material-folder-drop');
    if (operation || !materialDrag || !event.dataTransfer.types.includes(materialDragType)) return;
    event.preventDefault();
    event.stopPropagation();
    const source = currentLibraryFolder(), target = destination(), items = materialDrag.items;
    clearMaterialDrag();
    operation = 'import';
    try {
      const from = await managedFolder(source);
      const to = await managedFolder(target);
      const assets = await Promise.all(items.map(item => item.clip?.asset ?? api.loadMaterialFile(item.id)));
      if (from?.sourceKey) {
        const linkedKeys = new Set((folderTree.files.get(from.id) ?? source?.files ?? []).map(item => item.sourceKey));
        from.hiddenKeys = [...new Set([...(from.hiddenKeys ?? []), ...assets.map(asset => asset.sourceKey).filter(key => linkedKeys.has(key))])];
      }
      assignLibraryAssets(assets, to);
      selectedMaterials.clear();
      materialMessage('已移至「' + (to?.name ?? '素材库') + '」。');
    } catch (error) { materialMessage(error.message); }
    finally { operation = ''; renderLists(); }
  });
}

function assignLibraryAssets(assets, destination) {
  const ids = new Set(assets.map(asset => asset.id));
  const bin = currentMaterialBin();
  for (const row of folderTree.rows.values()) if (row.scope === libraryScope()) row.assetIds = row.assetIds.filter(id => !ids.has(id));
  for (const asset of assets) {
    editAssets.set(asset.id, asset);
    bin.ids.add(asset.id);
    bin.hidden.delete(asset.sourceKey);
    if (destination) destination.assetIds.push(asset.id);
  }
}

async function openMaterialFolder(id) {
  if (operation) return;
  const request = ++materialBrowseRequest;
  materialMessage('正在读取文件夹…');
  try {
    const managed = folderTree.rows.get(id);
    const listing = managed ?? await api.browseMaterialFolder(id);
    const warning = managed ? await folderTree.read(api, managed) : listing.warnings?.join(' · ');
    if (request !== materialBrowseRequest || currentMaterialBin().hidden.has(listing.sourceKey)) return;
    selectedMaterials.clear();
    materialFolderPath.push(listing);
    $('#material-search').value = '';
    renderMaterials();
    materialMessage(warning);
    $('#material-breadcrumb .material-back').focus();
  } catch (error) {
    if (request === materialBrowseRequest) materialMessage(error.message);
  }
}

async function attachSourceDirectory(source, parent) {
  const legacySiblings = parent ? [] : [...materialFolders.values()].filter(item => item.sourceKey !== source.sourceKey);
  const result = await folderTree.importDirectory(api, libraryScope(), parent?.id ?? null, source, legacySiblings);
  knownMaterialFolders.set(source.sourceKey, {id:source.id, name:source.name, sourceKey:source.sourceKey, persistent:true});
  materialFolders.delete(source.id);
  currentMaterialBin().hidden.delete(source.sourceKey);
  return result;
}

// Older drafts linked a whole external tree without storing its folder names.
// Promote it on the first organizing action, keeping the user's location.
async function managedFolder(folder) {
  if (!folder || folderTree.rows.has(folder.id)) return folderTree.rows.get(folder?.id);
  if (folderTree.rows.has(materialFolderPath[0]?.id)) {
    const existing = [...folderTree.rows.values()].find(row => row.scope === libraryScope() && row.sourceKey === folder.sourceKey);
    if (existing) return existing;
  }
  const root = materialFolderPath[0] ?? folder;
  const {row} = await attachSourceDirectory(root);
  let parentId = null;
  for (const [index, old] of materialFolderPath.entries()) {
    const managed = index === 0 ? row : folderTree.children(libraryScope(), parentId).find(child => child.sourceKey === old.sourceKey);
    if (!managed) throw Error('文件夹已改变，请重新打开。');
    if (old.files) folderTree.files.set(managed.id, old.files);
    materialFolderPath[index] = managed;
    parentId = managed.id;
  }
  return [...folderTree.rows.values()].find(item => item.scope === libraryScope() && item.sourceKey === folder.sourceKey);
}

let folderNaming;
function openFolderNameDialog(row) {
  const dialog = $('#material-folder-dialog'), input = $('#material-folder-name');
  folderNaming = {row, opener:document.activeElement};
  $('#material-folder-title').textContent = row ? '重命名文件夹' : '新建文件夹';
  $('#material-folder-submit').textContent = row ? '保存' : '新建';
  input.value = row?.name ?? folderTree.uniqueName('新建文件夹', visibleLibraryFolders());
  $('#material-folder-error').hidden = true;
  dialog.showModal();
  input.focus();
  input.select();
}
function createMaterialFolder() { if (!operation) openFolderNameDialog(); }
function renameLibraryFolder(row) { if (!operation) openFolderNameDialog(row); }
$('#material-folder-cancel').addEventListener('click', () => $('#material-folder-dialog').close());
$('#material-folder-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!folderNaming || operation) return;
  const state = folderNaming;
  const value = $('#material-folder-name').value.trim();
  operation = 'organize';
  try {
    const parent = await managedFolder(currentLibraryFolder());
    const old = await managedFolder(state.row);
    const siblings = visibleLibraryFolders();
    const folder = old ?? folderTree.create(libraryScope(), parent?.id ?? null, value, siblings);
    if (old) folderTree.rename(old, value, siblings);
    $('#material-folder-dialog').close();
    $('#material-search').value = '';
    renderMaterials();
    $('#material-folders [data-folder-id="' + CSS.escape(folder.id) + '"]')?.focus();
    materialMessage();
  } catch (error) {
    const label = $('#material-folder-error');
    label.textContent = error.message;
    label.hidden = false;
    $('#material-folder-name').focus();
  } finally { operation = ''; updateControls(); }
});

async function addMaterialFolder() {
  if (operation) return;
  operation = 'import';
  updateControls();
  try {
    const folder = await api.pickMaterialFolder();
    if (!folder) return;
    const parent = await managedFolder(currentLibraryFolder());
    const {row, warnings} = await attachSourceDirectory(folder, parent);
    materialBrowseRequest += 1;
    $('#material-search').value = '';
    renderMaterials();
    materialMessage(warnings.join(' · ') || `已导入「${row.name}」。`);
  } catch (error) {
    materialMessage(error.message);
  } finally {
    operation = '';
    updateControls();
  }
}

function showLibraryPreview(asset, id, autoplay) {
  const clip = candidate(asset);
  preview(clip, '素材预览', id);
  if (autoplay && asset.kind !== 'image') {
    player.play().catch(error => {
      if (selected === clip && error.name !== 'AbortError') materialMessage('播放器未能播放此素材。');
    });
  }
}

async function previewLibraryMaterial(item, focusedTile) {
  if (item.clip) {
    showLibraryPreview(item.clip.asset, item.id, !focusedTile);
    return;
  }
  const request = ++materialPreviewRequest;
  player.pause();
  timeline?.stopDraftPlayback();
  try {
    // Holding an arrow key should probe only the folder item the user settles on.
    if (focusedTile) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (request !== materialPreviewRequest || document.activeElement !== focusedTile) return;
    }
    const asset = await api.loadMaterialFile(item.id);
    if (request === materialPreviewRequest && mode === 'montage' && !timeline?.isDraftPlaying() && !currentMaterialBin().hidden.has(item.sourceKey)) {
      showLibraryPreview(asset, item.id, !focusedTile);
    }
  } catch (error) {
    if (request === materialPreviewRequest) materialMessage(error.message);
  }
}

function canPlaceMaterial() {
  return !operation && (shots.length < maxShots || shots.some((shot) => shot.length < maxCandidates));
}

function lockCandidateSpeed(clip,speed) {
  clip.speed=speed;
  clip.speedMode='manual';
  delete clip.speedOverflow;
  delete clip.autoFitSpeed;
  delete clip.matchedDuration;
}

function groupAvailable(clip,group) {
  const lanes=window.candidateVideoLanes(group);
  const controls=monitoredTrackControls();
  return group.some((other,i)=>other!==clip && originalMaterialKey(other)!==originalMaterialKey(clip)
    && other.enabled!==false && !other.asset.missing && validClip(other)
    && window.trackControls.allows(controls,'vis'+lanes[i],'visual'));
}

async function decideCandidateSpeed(clip,seconds,group,{explicit=false,unlock=false,reuse=false}={}) {
  const target=unlock ? {...clip,speedMode:'auto'} : clip;
  const options={...window.videoSpeedControls.range,explicit,hasGroup:groupAvailable(clip,group)};
  let decision=window.videoSpeedDecision(target,seconds,{...options,choice:reuse ? clip.speedOverflow : undefined});
  if(decision.status==='choice') {
    const choice=await window.videoSpeedControls.choose(clip.asset.name,decision);
    if(!choice) return null;
    decision=window.videoSpeedDecision(target,seconds,{...options,choice});
  }
  return decision;
}

function shotVideoSlot(shot) {
  const index=shots.indexOf(shot);
  if(index<0) return;
  const {starts,widths}=window.draftTimeline.timing(timelineState(),window.candidatePlaybackSeconds,id=>editAssets.get(id),selected);
  return {start:starts[index],span:widths[index],starts,widths};
}

async function fitDroppedClips(clips,shot,slot) {
  if (!slot || slot.joinClip) return true;
  const group=[...(shot ?? []),...clips];
  for (const clip of clips) {
    if(clip.asset.kind!=='video') continue;
    const decision=await decideCandidateSpeed(clip,slot.span,group);
    if(!decision) return false;
    Object.assign(clip,placementIn(slot),{autoFitSpeed:true,videoFollowsShot:slotBelongsToShot(slot,shots.indexOf(shot))});
    window.applyVideoSpeedDecision(clip,decision);
  }
  return true;
}

async function planJoinedBox(shot, clips, targetLane, videoSlot, {explicit=false, unlockClip=undefined}={}) {
  const anchor=videoSlot?.joinClip;
  if(!shot || !anchor || !shot.includes(anchor)) throw Error('分镜片段位置已变化，请重新操作。');
  const lanes=window.candidateVideoLanes(shot);
  const lane=targetLane ?? lanes[shot.indexOf(anchor)];
  if(laneControls['vis'+lane]?.locked) throw Error('视频轨道已锁定，请先解锁。');
  const existing=window.laneBoxMembers(shot,anchor,lane);
  const shotIndex=shots.indexOf(shot);
  const layout=videoSlot.starts && videoSlot.widths ? videoSlot : shotVideoSlot(shot);
  const firstStart=videoSlot.boxStart ?? existing[0].videoStart ?? layout?.starts?.[shotIndex] ?? 0;
  const last=existing.at(-1);
  const fallbackSpan=layout?.widths?.[shotIndex] ?? window.candidatePlaybackSeconds(last) ?? 3;
  const lastEnd=(last.videoStart ?? firstStart)+window.pictureSpan(last,fallbackSpan);
  const boxStart=firstStart, boxSpan=videoSlot.boxSpan ?? (lastEnd-firstStart);
  const pivot=Math.max(0,existing.indexOf(anchor));
  const insertAt=videoSlot.joinSide==='before' ? pivot : pivot+1;
  const combined=clips.length ? [...existing.slice(0,insertAt),...clips,...existing.slice(insertAt)] : [...existing];
  const fps=Number($('#fps').value) || 30;
  const windows=window.proportionalBoxWindows(combined,boxStart,boxSpan,fps);
  const shotStart=layout?.starts?.[shotIndex], shotWidth=layout?.widths?.[shotIndex];
  const followsShot=existing.every(m=>m.videoFollowsShot===true || m.videoStart===undefined)
    || (existing.every(m=>m.videoFollowsShot!==false) && Number.isFinite(shotStart) && Number.isFinite(shotWidth)
      && boxStart>=shotStart-0.05 && boxStart<shotStart+shotWidth-1e-7);
  const pool=[...shot.filter(c=>!clips.includes(c)),...clips];
  const sharedChoices={};
  const planned=[];
  for(const {clip,start,span} of windows) {
    const unlocked=clip===unlockClip;
    if(clip.asset.kind!=='video' || (!unlocked && (clip.speedMode==='manual' || (clip.speedMode==='legacy' && !explicit)))) {
      planned.push({clip,start,span,decision:null,unlocked});
      continue;
    }
    const target=unlocked || explicit ? {...clip,speedMode:'auto'} : clip;
    const options={...window.videoSpeedControls.range,explicit:explicit || unlocked,hasGroup:groupAvailable(clip,pool)};
    const probe=window.videoSpeedDecision(target,span,options);
    const reuseChoice=probe.direction ? (sharedChoices[probe.direction] ?? (!explicit && !unlocked ? clip.speedOverflow : undefined)) : undefined;
    let decision=window.videoSpeedDecision(target,span,{...options,choice:reuseChoice});
    if(decision.status==='choice') {
      const choice=await window.videoSpeedControls.choose(clip.asset.name,decision);
      if(!choice) return null;
      if(probe.direction) sharedChoices[probe.direction]=choice;
      decision=window.videoSpeedDecision(target,span,{...options,choice});
    }
    planned.push({clip,start,span,decision,unlocked});
  }
  return {shot,lane,existing,clips,combined,planned,followsShot,widths:layout?.widths};
}

function commitJoinedBox(plan) {
  const {shot,lane,existing,combined,planned,followsShot,widths}=plan;
  const prefOwner=window.candidatePreferenceOwner(shot,existing[0]);
  const groupPref=prefOwner?.batchPreference;
  window.pinCandidateLanes(shot);
  const groupId=existing.find(m=>m.videoGroup)?.videoGroup ?? crypto.randomUUID();
  let changed=false;
  for(const {clip,start,span,decision,unlocked} of planned) {
    if(unlocked) clip.speedMode='auto';
    const nextGroup=combined.length>1 ? groupId : undefined;
    if(clip.videoLane!==lane || clip.videoGroup!==nextGroup || clip.videoStart!==start || clip.videoDuration!==span
       || clip.videoFit!=='hold' || clip.videoWindow!==undefined || clip.videoFollowsShot!==followsShot || clip.matchedDuration!==undefined) {
      changed=true;
    }
    clip.videoLane=lane;
    if(nextGroup) clip.videoGroup=nextGroup;
    else delete clip.videoGroup;
    clip.videoStart=start;
    clip.videoDuration=span;
    clip.videoFit='hold';
    delete clip.videoWindow;
    clip.videoFollowsShot=followsShot;
    delete clip.matchedDuration;
    if(decision) {
      clip.autoFitSpeed=true;
      if(window.applyVideoSpeedDecision(clip,decision)) changed=true;
    }
    delete clip.batchPreference;
  }
  if(groupPref && groupPref!=='normal') combined[0].batchPreference=groupPref;
  const positions=existing.map(m=>shot.indexOf(m)).filter(idx=>idx>=0);
  const firstPos=positions.length ? Math.min(...positions) : shot.length;
  const memberSet=new Set(combined);
  const without=shot.filter(c=>!memberSet.has(c));
  const insertPos=Math.min(firstPos,without.length);
  without.splice(insertPos,0,...combined);
  shot.splice(0,shot.length,...without);
  if (shot.every((item, index) => item.videoLane === index)) {
    for (const item of shot) delete item.videoLane;
  }
  if(widths && shots.includes(shot)) preserveShotWidths(widths,combined[0]);
  return changed;
}

function fillVideoGap(anchor,gap,clip) {
  if(clip!==anchor) {
    anchor.videoGroup ??= crypto.randomUUID();
    clip.videoGroup=anchor.videoGroup;
  }
  anchor.videoGaps.splice(anchor.videoGaps.indexOf(gap),1);
  if(!anchor.videoGaps.length) delete anchor.videoGaps;
}

function appendVideoClips(shot, clips, targetLane, videoSlot, shotIndex=shots.indexOf(shot)) {
  const lanes=availableVideoSlots(shot,clips.length,targetLane,videoSlot);
  const implicit=window.candidateVideoLanes([...shot,...clips]).slice(shot.length);
  const {anchor,gap}=videoSlot ?? {};
  if(gap && (!shot.includes(anchor) || !anchor.videoGaps?.includes(gap))) throw Error('视频轨空位已发生变化。');
  if(videoSlot) {
    const placement=placementIn(videoSlot);
    for(const clip of clips) {
      Object.assign(clip,placement);
      if (clip.autoFitSpeed) clip.videoFollowsShot=slotBelongsToShot(videoSlot,shotIndex);
    }
  }
  if (lanes.some((lane,i)=>lane!==implicit[i])) {
    window.pinCandidateLanes(shot);
    clips.forEach((clip,i)=>{clip.videoLane=lanes[i];});
  }
  if(gap) fillVideoGap(anchor,gap,clips[0]);
  shot.push(...clips);
  if(videoSlot && shots.includes(shot)) preserveShotWidths(videoSlot.widths,clips[0]);
}

function removeTrackCandidate(shot,clip) {
  if(videoLocked(shot,clip)) return;
  const lanes=window.candidateVideoLanes(shot);
  const lane=lanes[shot.indexOf(clip)];
  const members=clip.videoGroup ? window.laneBoxMembers(shot,clip,lane) : [];
  const remaining=members.filter(m=>m!==clip);
  let boxStart=0, boxSpan=0, groupPref;
  if(members.length>1 && remaining.length>=1) {
    const prefOwner=window.candidatePreferenceOwner(shot,clip);
    groupPref=prefOwner?.batchPreference;
    const shotIndex=shots.indexOf(shot);
    const layout=shotIndex>=0 ? shotVideoSlot(shot) : undefined;
    const firstStart=members[0].videoStart ?? layout?.starts?.[shotIndex] ?? 0;
    const last=members.at(-1);
    const fallbackSpan=layout?.widths?.[shotIndex] ?? window.candidatePlaybackSeconds(last) ?? 0;
    boxStart=firstStart;
    boxSpan=(last.videoStart ?? firstStart)+window.pictureSpan(last,fallbackSpan)-firstStart;
  }
  // Removing a lower candidate leaves the remaining tracks in their physical lanes.
  window.pinCandidateLanes(shot);
  subprojects.removeCandidate(shot,clip);
  if(members.length>1 && remaining.length>=1) {
    for(const item of remaining) delete item.batchPreference;
    if(groupPref && groupPref!=='normal') remaining[0].batchPreference=groupPref;
    if(remaining.length===1) delete remaining[0].videoGroup;
    if(boxSpan>0 && remaining.every(m=>m.videoFollowsShot===true)) {
      try {
        const fps=Number($('#fps').value) || 30;
        const windows=window.proportionalBoxWindows(remaining,boxStart,boxSpan,fps);
        const range=window.videoSpeedControls.range;
        for(const {clip:member,start,span} of windows) {
          member.videoStart=start;
          member.videoDuration=span;
          member.videoFit='hold';
          delete member.videoWindow;
          if(member.asset.kind==='video' && member.speedMode!=='manual' && member.speedMode!=='legacy') {
            const options={...range,hasGroup:groupAvailable(member,shot)};
            const probe=window.videoSpeedDecision(member,span,options);
            const fallbackChoice=member.speedOverflow ?? (probe.direction==='high' ? 'continue' : probe.direction==='low' ? 'hold' : undefined);
            const decision=window.videoSpeedDecision(member,span,{...options,choice:fallbackChoice});
            member.autoFitSpeed=true;
            window.applyVideoSpeedDecision(member,decision);
          }
        }
      } catch { /* retain stored member windows if shot is narrower than remaining frames */ }
    }
  }
}

function availableVideoSlots(shot,count,targetLane,videoSlot) {
  const index=shots.indexOf(shot);
  let occupied=new Set(window.candidateVideoLanes(shot));
  if(videoSlot || (index>=0 && shots.some(owner=>owner.some(clip=>clip.videoStart!==undefined)))) {
    const layout=videoSlot ?? window.draftTimeline.timing(timelineState(),window.candidatePlaybackSeconds,id=>editAssets.get(id),selected);
    const start=videoSlot?.start ?? layout.starts[index], end=start+(videoSlot?.span ?? layout.widths[index]);
    const cells=window.videoLaneCells(shots,layout.starts,layout.widths);
    occupied=new Set();
    cells.forEach((lane,i)=>{
      const reserved=window.reservedVideoCells(lane).filter(cell=>cell.gap!==videoSlot?.gap);
      if([...lane,...reserved].some(cell=>cell.start<end-1e-7 && cell.start+cell.span>start+1e-7)) occupied.add(i);
    });
  }
  const slots=[];
  let next=videoSlot ? targetLane ?? 0 : 0;
  for(let i=0;i<count;i++) {
    while(occupied.has(next) || laneControls['vis'+next]?.locked) next++;
    const lane=i===0 && targetLane!==undefined ? targetLane : next;
    if(!Number.isInteger(lane) || lane<0 || lane>=maxCandidates || occupied.has(lane)) throw Error('没有可用的视频轨道，请选择其他空位。');
    if(laneControls['vis'+lane]?.locked) throw Error('视频轨道已锁定，请先解锁。');
    occupied.add(lane);
    slots.push(lane);
  }
  return slots;
}

function focusPlacedClip(clip) {
  if ($('#timeline-view').value === 'cards') clipRows.get(clip)?.focus();
  else timeline.focusCandidate(clip);
}

async function addLibraryMaterials(items, shot, targetIndex, targetLane, videoSlot, droppedOnShot=false) {
  if (operation || mode !== 'montage' || !items.length || (shot ? shot.length >= maxCandidates : shots.length >= maxShots)) return;
  operation = 'import';
  materialPreviewRequest += 1;
  say('');
  const slowImport = setTimeout(() => updateControls(), 180);
  let placed;
  try {
    const resolved = await Promise.allSettled(items.map(async (item) => item.clip?.asset ?? await api.loadMaterialFile(item.id)));
    const clips = resolved.map((result, index) => {
      const item = items[index];
      if (result.status === 'rejected') throw new Error(`无法添加「${item.name}」。${result.reason.message}`);
      return candidate(result.value);
    });
    // The storyboard strip and card view identify a shot but have no timeline cell.
    const remaining = maxCandidates - (shot?.length ?? 0);
    if (clips.length > remaining) throw new Error(`该分镜还可添加 ${remaining} 条候选，请减少所选素材。`);
    if (shot && videoSlot?.joinClip) {
      const joinPlan = await planJoinedBox(shot, clips, targetLane, videoSlot);
      if (!joinPlan) return;
      for (const { asset } of clips) editAssets.set(asset.id, asset);
      trackExpansion.get(shot)?.delete('body');
      commitJoinedBox(joinPlan);
    } else {
      const shotSlot=droppedOnShot && shot && !videoSlot ? shotVideoSlot(shot) : undefined;
      if(!await fitDroppedClips(clips,shot,videoSlot ?? shotSlot)) return;
      for (const { asset } of clips) editAssets.set(asset.id, asset);
      if (shot) {
        trackExpansion.get(shot)?.delete('body');
        appendVideoClips(shot, clips, targetLane, videoSlot);
        if(shotSlot) preserveShotWidths(shotSlot.widths,clips.find(clip=>clip.autoFitSpeed));
      } else {
        const newShot = [];
        appendVideoClips(newShot, clips, targetLane, videoSlot,targetIndex ?? shots.length);
        while(Number.isInteger(targetIndex) && shots.length<targetIndex && shots.length<maxShots-1) shots.push([]);
        shots.push(newShot);
        if(videoSlot) preserveShotWidths(videoSlot.widths,clips[0]);
      }
    }
    for (const { id } of items) selectedMaterials.delete(id);
    activateTimelineTab($('#timeline-tracks-tab'));
    preview(clips[0], '轨道预览', items[0].id);
    placed = clips[0];
  } catch (error) {
    say(error.message);
  } finally {
    clearTimeout(slowImport);
    operation = '';
    renderLists();
  }
  if (placed) focusPlacedClip(placed);
}

function chooseMaterialTarget(items) {
  if (operation || !items.length) return;
  const target = $('#material-add-target');
  const options = [new Option('新建分镜', 'new'), ...shots.map((shot, index) => new Option(
    `${shotLabel(index)} · ${shot.length} 条候选`, String(index),
  ))];
  options[0].disabled = shots.length >= maxShots;
  shots.forEach((shot, index) => { options[index + 1].disabled = shot.length + items.length > maxCandidates; });
  shots.forEach((shot, index) => {
    if (!shot.length) return;
    const lanes = window.candidateVideoLanes(shot);
    const leaders = window.videoGroupLeaders(shot, lanes);
    for (const leader of leaders) {
      const lane = lanes[shot.indexOf(leader)];
      if (laneControls['vis' + lane]?.locked) continue;
      const members = window.laneBoxMembers(shot, leader, lane);
      const opt = new Option(`${shotLabel(index)} · 视频 ${lane + 1}（同框后接，当前 ${members.length} 段）`, `join:${index}:${shot.indexOf(members.at(-1))}:after`);
      opt.disabled = shot.length + items.length > maxCandidates;
      options.push(opt);
    }
  });
  const firstAvailable = options.findIndex((option) => !option.disabled);
  if (firstAvailable < 0) return;
  target.replaceChildren(...options);
  target.selectedIndex = firstAvailable;
  materialToAdd = items;
  $('#material-add-name').textContent = items.length === 1 ? items[0].name : `${items.length} 项素材将加入同一个分镜。`;
  $('#material-add-dialog').showModal();
  target.focus();
}

function highlightMaterialDrop(target, interval, joinSide) {
  if (materialDropTarget && target !== materialDropTarget) {
    delete materialDropTarget.dataset.materialDrop;
    delete materialDropTarget.dataset.joinSide;
    materialDropTarget.removeAttribute('data-material-interval');
    materialDropTarget.style.removeProperty('--drop-left');
    materialDropTarget.style.removeProperty('--drop-width');
  }
  materialDropTarget = target;
  if (!target) return;
  target.dataset.materialDrop = 'active';
  if (joinSide) target.dataset.joinSide = joinSide;
  else delete target.dataset.joinSide;
  target.toggleAttribute('data-material-interval',Boolean(interval));
  if(interval) {
    target.style.setProperty('--drop-left',interval.left+'px');
    target.style.setProperty('--drop-width',interval.width+'px');
  }
}

function clearMaterialDrag() {
  materialDrag = undefined;
  highlightMaterialDrop(undefined);
  timeline?.clearLibraryLane();
}

function materialDropAt(event) {
  const types = Array.from(event.dataTransfer?.types ?? []);
  const library=materialDrag && types.includes(materialDragType);
  if (mode !== 'montage' || operation || (library && !materialDrag.visual)) return;
  let target=event.target;
  // Re-entering the panel restores the temporary row and shifts the storyboard underneath it.
  if(library && timeline.showLibraryLane(materialDrag,maxCandidates) && event.clientX) {
    target=document.elementFromPoint(event.clientX,event.clientY) ?? target;
  }
  if(target.closest('[data-track-locked], .track-toolbar, #track-playhead-row, #script-brief, .timeline-lane-label, .sequence-head')) return;
  if (types.includes('Files') || types.includes(processedAudioDrag)) {
    const audio = processedDropTarget(target);
    if (audio) return audioDropPlace(audio);
  }
  if (!(types.includes('Files') || library)) return;
  if (target.closest('.narration-lane')) return;
  if (target.closest('.sequence-video, .candidate-new-lane')) {
    const place=timeline.materialVideoDrop({target,clientX:event.clientX,altKey:event.altKey},library);
    const count=library ? materialDrag.items.length : 1;
    if(!place || (place.shot ? place.shot.length+count>maxCandidates : shots.length>=maxShots)) return;
    if(count>1 && place.videoSlot && !place.videoSlot.joinClip) {
      try { availableVideoSlots(place.shot ?? [],count,place.targetLane,place.videoSlot); }
      catch { return; }
    }
    return place;
  }
  const row = target.closest('.shot, [data-drop-shot]');
  const shot = row ? shots[Number(row.dataset.shotIndex ?? row.dataset.dropShot)] : undefined;
  if (!row && target.closest('#timeline-cut-editor, .sequence-row:not(.sequence-video, .sequence-shots)')) return;
  if (shot ? shot.length >= maxCandidates : shots.length >= maxShots) return;
  const targetLane = row?.matches('.sequence-empty[data-candidate-index]') ? Number(row.dataset.candidateIndex) : undefined;
  return { target: row ?? target.closest('#shots-empty') ?? $('#new-shot-drop'), shot, targetLane, targetIndex:row?.dataset.dropShot==null ? undefined : Number(row.dataset.dropShot) };
}

function trackShot() {
  return mode === 'montage' ? shots.find((shot) => shot.includes(selected)) : undefined;
}

function canRemoveEmptyShot(shot) {
  return !shot.length && !(segmentNarrations.get(shot) ?? []).some(Boolean);
}

function updateTrackPlayhead(ready=selected?.asset.kind==='video' && player.readyState>=1 && !player.error && validClip(selected) && trackShot()) {
  const time=ready ? trackPreviewClock?.timeAt(player.currentTime) ?? Math.max(selected.start,Math.min(selected.end,player.currentTime)) : 0;
  if(ready) $('#track-playhead').value=time;
  const value=time.toFixed(3)+' 秒', label=$('#track-playhead-time');
  if(label.textContent!==value) label.textContent=value;
}

let speedInspectorClip, speedInspectorValue;
function updateTrackSelection() {
  const shot = trackShot();
  const row = shot ? clipRows.get(selected) : undefined;
  if (row !== selectedTrackRow) {
    selectedTrackRow?.classList.remove('track-selected');
    row?.classList.add('track-selected');
    selectedTrackRow = row;
  }
  const video = shot && selected.asset.kind === 'video' && validClip(selected);
  const ready = video && player.readyState >= 1 && !player.error;
  const busy = Boolean(operation);
  const locked=videoLocked(shot,selected);
  const canSlice = video && !locked && shot.length === 1 && shots.length < maxShots;
  const playhead = $('#track-playhead');
  $('#track-playhead-row').hidden = !video || !$('#track-preview-axis').checked;
  playhead.disabled = busy || !ready;
  if (ready) {
    playhead.min = trackPreviewClock ? 0 : selected.start;
    playhead.max = trackPreviewClock?.duration ?? selected.end;
  }
  updateTrackPlayhead(Boolean(ready));
  const interval = $('#track-slice-interval').valueAsNumber;
  $('#track-slice').disabled = busy || !canSlice || !(interval >= minClipSeconds && selected.end - selected.start > interval + 1e-9);
  $('#track-delete').disabled = busy || ((!shot || locked) && !timeline?.selectionCount);
  const keepAudio = $('#keep-audio').checked;
  const target = shot && selected.asset.kind === 'video' && selected.asset.hasAudio ? selected : null;
  const volume = $('#track-volume');
  const speedPanel=$('#track-speed-panel');
  speedPanel.hidden=!shot || selected.asset.kind!=='video';
  speedPanel.disabled=busy || locked;
  if(!speedPanel.hidden) {
    $('#track-speed-source').textContent=window.videoSpeedControls.describe(selected);
    const rate=selected.speed ?? 1;
    if(speedInspectorClip!==selected || speedInspectorValue!==rate) {
      $('#track-speed').value=rate;
      speedInspectorClip=selected;
      speedInspectorValue=rate;
    }
  } else speedInspectorClip=undefined;
  $('#track-volume-panel').hidden = !target;
  $('#track-volume-panel').disabled = busy || locked;
  if (target !== volumeTarget) {
    volumeTarget = target;
    volume.value = target?.volume ?? 100;
    $('#track-volume-name').textContent = target?.asset.name ?? '';
  }
  const lane = shot && window.candidateVideoLanes(shot)[shot.indexOf(selected)];
  const key = 'vis'+lane;
  const trackPreview = shot && $('#preview-heading').textContent==='轨道预览';
  const controls=trackPreview && monitoredTrackControls();
  $('.player-picture').toggleAttribute('data-track-hidden', Boolean(trackPreview && !window.trackControls.allows(controls,key,'visual')));
  player.volume = target && trackPreview ? (keepAudio && !target.sourceMuted && !mutedVideoTracks.has(lane) && window.trackControls.allows(controls,key,'audio') ? target.volume / 100 : 0) : 1;
  $('#track-volume-apply').disabled = busy || !target || !(volume.valueAsNumber >= 0 && volume.valueAsNumber <= 100);
}

$('#track-speed-manual').addEventListener('click',()=>{
  const owner=trackShot(), input=$('#track-speed');
  if(operation || !owner || videoLocked(owner,selected) || selected.asset.kind!=='video') return;
  if(!input.reportValidity() || !(input.valueAsNumber>=window.minVideoSpeed && input.valueAsNumber<=Number.MAX_SAFE_INTEGER)) {input.focus();return;}
  lockCandidateSpeed(selected,input.valueAsNumber);
  speedInspectorClip=undefined;
  preview(selected,'轨道预览'); renderLists();
});
$('#track-speed-auto').addEventListener('click',async()=>{
  const owner=trackShot(), clip=selected;
  if(operation || !owner || videoLocked(owner,clip) || clip.asset.kind!=='video') return;
  const voice=segmentVoiceMatchTarget(timelineState(),shots.indexOf(owner));
  const slot=shotVideoSlot(owner);
  const lanes=window.candidateVideoLanes(owner), lane=lanes[owner.indexOf(clip)];
  const members=clip.videoGroup ? window.laneBoxMembers(owner,clip,lane) : [];
  if(members.length>1) {
    try {
      const boxStart=voice ? slot.start : undefined;
      const boxSpan=voice?.seconds;
      const joinPlan=await planJoinedBox(owner,[],lane,{...slot,joinClip:clip,...(boxStart!==undefined && {boxStart}),...(boxSpan!==undefined && {boxSpan})},{explicit:true,unlockClip:clip});
      if(!joinPlan || selected!==clip || !owner.includes(clip) || videoLocked(owner,clip)) return;
      speedInspectorClip=undefined;
      commitJoinedBox(joinPlan);
      preview(clip,'轨道预览'); renderLists();
    } catch(error) {say(error.message);}
    return;
  }
  const seconds=voice?.seconds ?? clip.videoWindow ?? clip.videoDuration ?? slot.span;
  try {
    const decision=await decideCandidateSpeed(clip,seconds,owner,{explicit:true,unlock:true});
    if(!decision || selected!==clip || !owner.includes(clip) || videoLocked(owner,clip)) return;
    clip.speedMode='auto';
    speedInspectorClip=undefined;
    if(voice) window.voiceAlignment.matchCandidateDuration(clip,seconds,decision);
    else {
      if(!clip.videoDuration && !clip.videoWindow) Object.assign(clip,placementIn(slot),{videoFollowsShot:true});
      clip.autoFitSpeed=true;
      delete clip.matchedDuration;
      window.applyVideoSpeedDecision(clip,decision);
    }
    preview(clip,'轨道预览'); renderLists();
  } catch(error) {say(error.message);}
});

function applyTrackVolume() {
  const shot = trackShot();
  const volume = $('#track-volume').valueAsNumber;
  if (operation || !shot || !selected.asset.hasAudio || !(volume >= 0 && volume <= 100)) return;
  const scope = $('#track-volume-scope').value;
  for(const owner of scope==='all'?shots:[shot]) {
    const lanes=window.candidateVideoLanes(owner);
    owner.forEach((clip,i)=>{
      if(scope!=='all' && scope!=='shot' && clip!==selected) return;
      if(clip.asset.kind==='video' && clip.asset.hasAudio && !laneControls['vis'+lanes[i]]?.locked) clip.volume=volume;
    });
  }
  updateControls();
}

function splitFittedRanges(clip,parameters) {
  const speed=clip.speed || 1;
  const {head=0,tail=0}=clip.look ?? {};
  const source=window.waveformSource(clip.ranges ?? [{start:clip.start,end:clip.end}],head,tail);
  const windowDuration=clip.videoWindow ?? clip.videoDuration;
  const length=Math.min(source.duration,windowDuration*speed);
  return window.splitRanges(0,length,parameters).map(({start,end},index,parts)=>{
    // Source-bound edits keep their original coordinate system across cuts.
    const sourceEdit=clip.ranges || clip.look || clip.layers?.length
      ? {start:clip.start,end:clip.end,look:{...clip.look,head:head+start,tail:tail+source.duration-end}}
      : {start:clip.start+start,end:clip.start+end};
    const span=index===parts.length-1 ? windowDuration-start/speed : (end-start)/speed;
    return {...sourceEdit,videoStart:clip.videoStart+start/speed,
      ...(clip.videoWindow!==undefined ? {videoWindow:span} : {videoDuration:span})};
  });
}

function sliceTrack() {
  const shot = trackShot();
  if(videoLocked(shot,selected) || laneControls['shot-strip']?.locked) return;
  if (operation || !shot || shot.length !== 1 || selected.asset.kind !== 'video' || !validClip(selected)) return;
  try {
    const index = shots.indexOf(shot);
    const options={interval:$('#track-slice-interval').valueAsNumber,minDuration:minClipSeconds,maxParts:maxShots-shots.length+1};
    const ranges=selected.videoFit==='hold' || selected.videoWindow!==undefined ? splitFittedRanges(selected,options) : window.splitRanges(selected.start,selected.end,options);
    if (ranges.length < 2) {
      say('当前片段不足以按该间隔拆成两段。');
      return;
    }
    const outgoing = shotTransitions.get(shot);
    shotTransitions.delete(shot);
    const [first, ...rest] = ranges;
    delete selected.matchedDuration;
    const original = { ...selected };
    delete original.videoGaps;
    Object.assign(selected, first);
    const additions = rest.map((range) => [{ ...original, ...range,
      ...(original.videoStart!==undefined && range.videoStart===undefined && {videoStart:original.videoStart+(range.start-first.start)/(original.speed || 1)}) }]);
    if(selected.videoGaps?.length) {
      const before=selected.videoGaps.filter(gap=>gap.start<selected.videoStart);
      const after=selected.videoGaps.filter(gap=>gap.start>=selected.videoStart);
      if(before.length) selected.videoGaps=before;
      else delete selected.videoGaps;
      if(after.length) additions.at(-1)[0].videoGaps=after;
    }
    if (outgoing) shotTransitions.set(additions.at(-1), outgoing);
    shots.splice(index + 1, 0, ...additions);
    preview(selected);
    renderLists();
    say(`已拆成 ${ranges.length} 组连续分镜。`);
  } catch (error) {
    say(error.message);
  }
}

function removeSelectedTrack() {
  if (!operation && timeline?.removeSelected()) return;
  const shot = trackShot();
  if (operation || !shot || videoLocked(shot,selected)) return;
  removeTrackCandidate(shot, selected);
  finishTrackRemoval();
}

function finishTrackRemoval(clearStalePreview = true) {
  const before = editRevision;
  if (clearStalePreview && selected && !trackShot()) clearPreview();
  renderNarration();
  renderSubtitles();
  renderWholeTracks();
  // renderLists rebuilds the removed shot rows before controls read their indices.
  renderMusic({ refreshControls: false });
  renderLists();
  const clock = $('#timeline-clock');
  const focusTarget = clock.checkVisibility() ? clock : $('#timeline-view');
  focusTarget.focus({ preventScroll: true });
  if (editRevision !== before && editHistory.canUndo()) {
    workspaceToast.show(homeLabels.removed, () => {
      if (!changeHistory('undo')) return;
      focusTarget.focus({ preventScroll: true });
      workspaceToast.show(homeLabels.undone);
    });
  }
}

function cleanEmptyShots() {
  if (operation) return;
  const populated = shots.filter((shot) => !canRemoveEmptyShot(shot));
  const removed = shots.length - populated.length;
  if (!removed) return;
  shots.splice(0, shots.length, ...populated);
  finishTrackRemoval(false);
  say(`已清理 ${removed} 组空分镜。`);
}

function changeHistory(action) {
  if (mode !== 'montage' || operation) return;
  const config = action === 'reset' ? editBaseline : editHistory[action]();
  if (!config) return;
  workspaceToast.dismissUndo();
  restoreProject({ name: projectName, config }, { retainHistory: true });
  if (action === 'reset') editHistory.record(montageConfig());
  updateControls();
  return true;
}

function segmentVariants(active, selection) {
  const choices = row=>window.trackControls.preferSolo(row,i=>laneControls['voice'+i]?.solo).length;
  if (selection === 'ordered') return BigInt(Math.max(1, choices([...new Set(active.flat())])));
  return active.reduce((count, row) => count * BigInt(Math.max(1, choices(row))), 1n);
}

function subtitleBatchCapacity() {
  return maxExtraWholeTracks - extraWholeTracks.length + Number(!subtitles);
}

function draftTitle() {
  const first = shots.find((shot) => shot.length)?.[0].asset.name;
  return (projectName || attachedScript?.title?.trim() || first?.replace(/\.[^.]+$/, '') || '未命名草稿').slice(0, 100);
}

async function flushCurrentDraft() {
  if (await draftAutosave.flush()) return true;
  sayProject(`草稿保存失败，请返回编辑处理。${$('#draft-save-status').title}`);
  return false;
}

function updateMontageSteps() {
  const steps = $('#montage-steps');
  steps.hidden = mode !== 'montage';
  if (steps.hidden) return;
  const voiceTab = $('#inspector-tab-narration').ariaSelected === 'true' || $('#inspector-tab-subtitles').ariaSelected === 'true';
  const stage = previewBatch || operation === 'export' ? 3 : voiceTab ? 1 : !$('#prepare-preview').disabled ? 2 : 0;
  for (const [i, item] of Array.from(steps.children).entries()) {
    if (i === stage) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }
}

function batchSpace(videoShots, trackRows, wholeRows) {
  const variants = Number($('#use-original').checked) + Number($('#use-mirrors').checked);
  const segmented = $('#narration-mode').value === 'segmented';
  const segmentSelection = $('#segment-narration-selection').value;
  const participates=key=>window.trackControls.participates(laneControls,key);
  const activeSegments=trackRows.map(tracks=>tracks.flatMap((asset,index)=>asset && participates('voice'+index) ? [index] : []));
  const activeWhole=wholeRows.flatMap((row,index)=>
    window.trackControls.wholeRowParticipates(laneControls,index,row.narration,row.subtitles) ? [index] : []);
  const wholeChoices=window.trackControls.preferSolo(activeWhole,index=>wholeRows[index].narration && laneControls['whole'+index]?.solo);
  const hasNarration=segmented ? activeSegments.some(row=>row.length) : wholeChoices.some(index=>wholeRows[index].narration);
  const narrationChoices = segmented ? segmentVariants(activeSegments, segmentSelection) : BigInt(Math.max(1,wholeChoices.length));
  const videoRows=videoShots.map(shot=>{
    const lanes=window.candidateVideoLanes(shot);
    const indices=shot.flatMap((clip,index)=>clip.enabled!==false && participates('vis'+lanes[index]) ? [index] : []);
    return {clips:indices.map(index=>shot[index]),lanes:indices.map(index=>lanes[index])};
  });
  const videoChoices = videoRows.map(({clips,lanes}) => {
    const solo = window.trackControls.preferSolo(clips, clip => laneControls['vis'+lanes[clips.indexOf(clip)]]?.solo);
    const leaders = window.videoGroupLeaders(solo, solo.map(clip => lanes[clips.indexOf(clip)]));
    return window.batchVariations.eligibleCandidates(leaders).length * variants;
  });
  const musicRows = window.trackControls.preferSolo(music.flatMap((asset,i)=>participates('music'+i) ? [i] : []), i=>laneControls['music'+i]?.solo);
  const combinations = videoShots.length ? window.batchVariations.combinationCount([
    ...videoChoices, narrationChoices, packaging.choices(shots,laneControls), Math.max(1,musicRows.length),
  ]) : 0n;
  return {variants,segmented,segmentSelection,videoRows,hasNarration,combinations};
}

function updateControls(group, keepDraftPlayback = false) {
  monitoredLanes=undefined;
  if (applyingEdit) return;
  if (processedMaterials.length) updateProcessedUsage(materialUsage());
  const trackRows = shots.map(shot=>segmentNarrations.get(shot) ?? []);
  const {variants,segmented,segmentSelection,videoRows,hasNarration,combinations} =
    batchSpace(shots,trackRows,[{narration,subtitles},...extraWholeTracks]);
  const participates=key=>window.trackControls.participates(laneControls,key);
  const noEnabled = videoRows.findIndex((row,index)=>shots[index].length && !row.clips.length);
  const invalidTrim = videoRows.some(row=>row.clips.some(clip=>!validClip(clip)));
  const audioMode = mode === 'audio';
  const batchCapacity = combinations > maxMontageBatch ? maxMontageBatch : Number(combinations);
  countField.max = Math.max(1, batchCapacity);
  if (countField.valueAsNumber > Number(countField.max)) countField.value = countField.max;
  $('#combinations').textContent = variants === 0 ? '至少选择一种参与混剪的素材。'
    : noEnabled >= 0 && shots[noEnabled].some(clip=>clip.enabled!==false) ? `分镜 ${noEnabled+1} 的候选都在已禁用的视频轨道上。请启用其中一条轨道。`
    : noEnabled >= 0 ? `分镜 ${noEnabled + 1} 未勾选任何候选，请至少启用一条画面参与混剪。` : invalidTrim ? '请检查素材的裁切、停留时长或速度。'
    : combinations === 0n ? '每组分镜至少添加一条候选。' : `可生成 ${combinations.toLocaleString('zh-CN')} 种不重复组合。${combinations > maxMontageBatch ? '每批最多 1,000 条。' : ''}`;
  const count = countField.valueAsNumber;
  const coverage = batchCoverage(count, combinations);
  $('#batch-coverage').textContent = coverage ? [batchLabels.coverage(coverage),
    BigInt(count) * 5n >= combinations * 4n && batchLabels.nearLimit].filter(Boolean).join(' · ') : '';
  const musicVolume = $('#music-volume').valueAsNumber;
  const narrationVolumeField = $('#narration-volume');
  if (!hasNarration && !(narrationVolumeField.valueAsNumber >= 0 && narrationVolumeField.valueAsNumber <= 100)) {
    narrationVolumeField.value = 100;
  }
  const narrationVolume = narrationVolumeField.valueAsNumber;
  const invalidTransition = shots.some((shot) => {
    const item = shotTransitions.get(shot);
    return item && !(item.duration >= 0.1 && item.duration <= 2);
  });
  const validMontage = !invalidTrim && Number.isInteger(count) && count >= 1 && count <= batchCapacity
    && !invalidTransition && narrationVolume >= 0 && narrationVolume <= 100
    && (!$('#caption-enabled').checked || [...$('#subtitle-style-settings').querySelectorAll('input[type="number"]')].every((node)=>node.value !== '' && node.validity.valid))
    && (!music.some((asset,index)=>participates('music'+index)) || (musicVolume >= 0 && musicVolume <= 100));
  const busy = Boolean(operation);
  const config = mode === 'montage' || previewBatch || projectName ? montageConfig() : null;
  if (busy && operation !== 'quick-save') timeline?.stopDraftPlayback();
  const configKey = config ? JSON.stringify(config) : '';
  const renderKey = config?.timelineMarkers || config?.batchSubprojectScope ? JSON.stringify(renderConfig(config)) : configKey;
  if (mode === 'montage') timeline?.refresh(renderKey,keepDraftPlayback);
  if (mode === 'montage' && !busy) {
    if (editHistory?.record(config, group ? { group } : undefined)) {
      editRevision++;
      workspaceToast.dismissUndo();
    }
    draftAutosave.stage(draftTitle(), configKey);
  }
  if (previewBatch && previewBatch.configKey !== renderKey) discardPreviewBatch();
  const projectStatus = $('#project-status');
  projectStatus.textContent = draftTitle();
  projectStatus.title = projectStatus.textContent;

  const shotStripLocked=Boolean(laneControls['shot-strip']?.locked);
  $('#add-shot').disabled = busy || shotStripLocked || shots.length >= maxShots;
  $('#match-all-voice-duration').disabled = busy || !segmented || !shots.length;
  $('#import-materials').disabled = busy || (audioMode ? audioTargets.length >= maxExports : shots.length >= maxShots);
  for (const [index, button] of [...document.querySelectorAll('.add-candidate')].entries()) {
    button.disabled = busy || shots[index].length >= maxCandidates;
  }
  narrationTrackLane.hidden = !segmented;
  for (const [index, panel] of [...narrationTrackLane.querySelectorAll('.segment-narration-panel')].entries()) {
    panel.querySelector('.add-segment-narration').disabled = busy || trackRows[index].length > maxExtraWholeTracks;
    panel.querySelector('.match-shot-visual').disabled = busy || shots[index].length >= maxCandidates;
  }
  for (const control of document.querySelectorAll('.pick-segment-narration, .remove-segment-narration, .review-segment-narration')) {
    const index=Number(control.closest('[data-track]').dataset.track)-1;
    control.disabled=busy || Boolean(laneControls['voice'+index]?.locked);
  }
  for (const control of document.querySelectorAll('.remove-asset, .remove-shot, .trim-fields input')) control.disabled = busy;
  for (const row of visualTrackLane.querySelectorAll('[data-video-lane]')) {
    if(laneControls['vis'+row.dataset.videoLane]?.locked) {
      for(const control of row.querySelectorAll('.remove-asset,.trim-fields input')) control.disabled=true;
    }
  }
  for(const button of document.querySelectorAll('.remove-shot')) button.disabled=busy || shotStripLocked;
  for (const [index, button] of [...document.querySelectorAll('.move-up')].entries()) button.disabled = busy || shotStripLocked || index === 0;
  for (const [index, button] of [...document.querySelectorAll('.move-down')].entries()) button.disabled = busy || shotStripLocked || index === shots.length - 1;
  if (busy) workspaceToast.dismissUndo();
  for (const id of ['tab-montage', 'tab-scene-split', 'tab-audio', 'tab-home', 'tab-drafts', 'home-create', 'home-montage', 'home-import', 'home-open-project', 'open-project', 'save-project']) {
    $(`#${id}`).disabled = busy;
  }
  draftLibrary.setBusy(busy);
  for (const control of document.querySelectorAll('#title-home, #app-settings, #tab-script, [data-workflow], #project-new, #project-open-file, #project-continue, .project-reopen, #service-actions button')) {
    control.disabled = busy;
  }
  $('#montage-settings').disabled = busy;
  $('#background-color-row').hidden = $('#fit').value !== 'fit';
  for (const control of document.querySelectorAll('.shot-transition select, .shot-transition input')) control.disabled = busy;
  $('#material-import').disabled = busy;
  $('#empty-import-visual').disabled = busy || shots.length >= maxShots;
  $('#subproject-select').disabled = busy;
  $('#subproject-batch').disabled = busy;
  $('#subproject-materials').disabled = busy || !shots.length;
  $('#material-folder-import').disabled = busy;
  $('#material-audio-open').disabled = busy;
  const newShotDrop = $('#new-shot-drop');
  newShotDrop.setAttribute('aria-disabled', String(busy || shots.length >= maxShots));
  newShotDrop.textContent = shots.length >= maxShots ? '分镜数已达上限，可拖到已有分镜添加候选'
    : '＋ 拖到这里新建分镜，拖到已有分镜添加候选';
  const canPlace = canPlaceMaterial();
  for (const button of document.querySelectorAll('.material-quick-add')) button.disabled = !canPlace;
  updateMaterialBatchControls();
  $('#pick-music').disabled = music.length >= maxCandidates;
  for(const [i,button] of [...$('#music-list').querySelectorAll('button')].entries()) button.disabled=busy || Boolean(laneControls['music'+i]?.locked);
  for(const button of document.querySelectorAll('#pick-narration,#remove-narration')) button.disabled=busy || Boolean(laneControls.whole0?.locked);
  for(const button of document.querySelectorAll('#pick-subtitles,#remove-subtitles')) button.disabled=busy || Boolean(laneControls.caption0?.locked);
  for(const row of $('#whole-track-list').children) {
    const i=Number(row.dataset.track)-1;
    for(const button of row.querySelectorAll('button')) {
      const audio=button.className.includes('narration'), caption=button.className.includes('subtitles');
      button.disabled=busy || (!caption && Boolean(laneControls['whole'+i]?.locked)) || (!audio && Boolean(laneControls['caption'+i]?.locked));
    }
  }
  $('#whole-narration').hidden = segmented;
  $('#whole-subtitles').hidden = segmented;
  $('#segment-subtitles-help').hidden = !segmented;
  if (!$('#inspector-panel-subtitles').hidden) captionInspector.refresh();
  $('#whole-track-settings').hidden = segmented;
  $('#whole-track-summary').textContent = `管理整段口播轨 · ${1 + extraWholeTracks.length} 轨`;
  const scriptCount = attachedScript?.[segmented ? 'segmented' : 'whole'].filter(({ dialogue }) => dialogue.trim()).length ?? 0;
  $('#narration-source-summary').textContent = scriptCount ? `已载入脚本的 ${scriptCount} 条台词，一次设置，整批生成。`
    : segmented ? '可在批量配音窗口填入各分镜台词。'
      : '可在批量配音窗口输入台词或音频提示词。';
  $('#whole-track-help').hidden = !extraWholeTracks.length;
  $('#add-whole-track').disabled = extraWholeTracks.length >= maxExtraWholeTracks;
  $('#subs2srs-split').disabled = busy;
  $('#empty-split-narration').disabled = busy;
  $('#pick-subtitle-batch').disabled = subtitleBatchCapacity() === 0;
  $('#segment-narration-settings').hidden = !segmented;
  $('#narration-timing').hidden = !hasNarration;
  for (const input of [trimMode,...trimFields]) input.disabled=busy;
  $('#voice-follow-settings').hidden=segmented || $('#priority').value!=='picture';
  if(!$('#voice-follow-settings').hidden) syncVoiceFollow();
  $('#segment-narration-help').textContent = segmentSelection === 'ordered'
    ? '每条成片在各分镜使用同一轨号，空轨保持无口播。'
    : '每组分镜随机抽一条已添加的口播。';
  $('#priority-help').textContent = $('#priority').value === 'voice'
    ? (segmented ? '对白保持原速，裁短相邻口播接缝的静音。画面不足先补同组候选，仍不足则复用同组素材，再统一加速对齐。'
      : '整段口播保持原速。画面不足先从各自分镜补候选，仍不足则复用同组素材，画面较长时统一加速对齐。')
    : `${segmented ? '每组分镜' : ''}保留完整画面，超出的口播会被裁剪。`;
  $('#prepare-preview').disabled = busy || !validMontage;
  for (const button of [$('#batch-same-seed'),$('#batch-new-seed')]) button.disabled = busy || (batchSubprojectScope ? !subprojects.projects.some(project=>project.participates) : !validMontage);
  const listenIndex=selectedMixIndex();
  $('#listen-music-mix').disabled=busy || (previewBatch ? listenIndex===undefined : !validMontage);
  $('#music-listen-help').textContent=listenIndex!==undefined ? mixLabels.listenSelected(listenIndex+1) : previewBatch ? mixLabels.listenNone : mixLabels.listenFirst;
  updateMontageSteps();
  $('#timeline-play').disabled=busy || !(validMontage || timeline?.canPlayDraft());
  syncTimelinePlayButton();
  $('#voice-alignment-row').hidden = $('#priority').value !== 'voice';
  if (!$('#voice-alignment-row').hidden && $('#voice-alignment').value === 'reference') {
    $('#priority-help').textContent = '口播保持原速。画面比口播长时裁短，画面比口播短时慢放至口播结束。';
  }
  $('#prepare-preview').hidden = audioMode;
  $('#export-settings-entry').hidden = audioMode;
  $('#export-settings-entry').disabled = busy;
  presentEditorCommand($('#prepare-preview'),'prepare-preview',{visible:true});
  $('#start-export').disabled = busy || (audioMode ? audioTargets.length === 0 : previewBatch ? previewBatch.selected.size === 0 : !validMontage);
  presentEditorCommand($('#start-export'),'start-export',{visible:true});
  $('#cancel-export').hidden = operation !== 'export';
  if (selected && $('#preview-heading').textContent === '轨道预览') {
    syncPreviewClock(selected, '轨道预览');
    updatePreviewMetadata(selected);
  }
  playerTools.sync();
  updateTrackSelection();
  $('#track-undo').disabled = busy || !editHistory?.canUndo();
  $('#track-redo').disabled = busy || !editHistory?.canRedo();
  $('#track-reset').disabled = busy || !editBaseline || configKey === JSON.stringify(editBaseline);
  $('#track-clean').disabled = busy || !shots.some(canRemoveEmptyShot);
  if (previewBatch) {
    const { entries, selected: selectedEntries } = previewBatch;
    const visible = previewBatch.filtered ?? entries;
    $('#invert-preview-selection').disabled = busy || !visible.length;
    $('#preview-batch-summary').textContent = `已选 ${selectedEntries.size} / ${entries.length} 条 · 当前显示 ${visible.length} 条`;
    $('#select-all-previews').disabled = busy || !visible.length || (visible.length === selectedEntries.size && visible.every((item) => selectedEntries.has(item.index)));
    $('#clear-preview-selection').disabled = busy || selectedEntries.size === 0;
    for (const control of document.querySelectorAll('.batch-select, .preview-composition')) control.disabled = busy;
  }
  updateSceneSplitControls();
}

const workspaceMotion = matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
let workspaceTransition;
workspaceMotion.addEventListener('change', () => workspaceTransition?.skipTransition());
function finishWorkspaceGesture() {
  if (workspaceTransition && !$('.app-frame').classList.contains('workspace-origin')) workspaceTransition.skipTransition();
}
document.addEventListener('pointerdown', finishWorkspaceGesture, true);
document.addEventListener('keydown', finishWorkspaceGesture, true);

function navigateWorkspace(value, change) {
  navigationRequest++;
  const libraryModes = ['home', 'drafts', 'project'];
  const enteringEditor = value === 'montage' && libraryModes.includes(mode);
  const returningToLibrary = mode === 'montage' && libraryModes.includes(value);
  workspaceTransition?.skipTransition();
  workspaceTransition = undefined;
  const frame = $('.app-frame');
  const root = document.documentElement;
  root.classList.remove('workspace-transitioning');
  frame.classList.remove('workspace-origin');
  if (!(enteringEditor || returningToLibrary) || !workspaceMotion.matches || !document.startViewTransition) {
    change();
    return true;
  }
  // Capture only the outgoing frame. A document scope preserves viewport coordinates for fixed editor panels.
  root.classList.add('workspace-transitioning');
  frame.classList.add('workspace-origin');
  let committed = false;
  const transition = document.startViewTransition({
    types: [enteringEditor ? 'open-editor' : 'return-library'],
    update() {
      if (workspaceTransition !== transition) return;
      frame.classList.remove('workspace-origin');
      change();
      committed = true;
    },
  });
  workspaceTransition = transition;
  transition.ready.catch(() => {}); // A second navigation or a motion preference change can skip the visual phase.
  const clear = () => {
    if (workspaceTransition !== transition) return;
    root.classList.remove('workspace-transitioning');
    workspaceTransition = undefined;
  };
  transition.finished.then(clear, clear);
  return transition.updateCallbackDone.then(() => committed);
}

function setMode(value) {
  if (value !== mode && cutEditor?.dirty()) return cutEditor.confirmLeave().then(allowed=>allowed && setMode(value));
  return navigateWorkspace(value, () => commitMode(value));
}

function commitMode(value, { focusDraft = false, workflowId = activeWorkflow } = {}) {
  if (value === mode && (value !== 'workflow' || workflowId === activeWorkflow)) return;
  workspaceToast.dismiss();
  const localTools = $('#home-local-tools');
  const returningTool = value === 'home' ? homeToolOpener : null;
  homeToolOpener = mode === 'home' && localTools.contains(document.activeElement) ? document.activeElement : null;
  draftLibrary.cancelCoverTransition();
  timeline?.stopDraftPlayback();
  if (mode === 'montage') cutEditor?.close();
  cancelMaterialMarquee();
  const selectionOrigin = workspaceNavigation.selectionBounds();
  const savingDraft = mode === 'montage' ? draftAutosave.flush() : null;
  mode = value;
  showMissingMaterials();
  if (mode === 'workflow') activeWorkflow = workflowId;
  const home = mode === 'home' || mode === 'drafts';
  const audio = mode === 'audio';
  const editor = audio || mode === 'montage';
  const project = mode === 'project';
  const script = mode === 'script';
  const service = mode === 'workflow';
  const scene = mode === 'scene-split';
  $('.app-frame').dataset.mode = mode;
  workspaceNavigation.changeMode();
  const entry = mode === 'workflow' ? [...document.querySelectorAll('.tabs [data-workflow]')]
    .find((button) => button.dataset.workflow === activeWorkflow) : mode === 'montage' ? $('#home-montage') : $(`#tab-${project ? 'montage' : mode}`);
  const activeNav = entry?.closest('.tabs') ? entry : null;
  for (const button of document.querySelectorAll('.tabs button')) {
    if (button === activeNav) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  workspaceNavigation.moveSelection(selectionOrigin, activeNav);
  const titleTab = $('#title-tab');
  titleTab.textContent = entry?.textContent.trim() || '';
  titleTab.hidden = !titleTab.textContent;
  $('#home').hidden = !home;
  localTools.hidden = mode !== 'home';
  if (home) {
    $('#home').setAttribute('aria-label', mode === 'drafts' ? '本地草稿' : '首页工作台');
    $('#home-heading').textContent = mode === 'drafts' ? '本地草稿' : '剪辑工作台';
    $('#draft-heading-label').textContent = mode === 'drafts' ? '全部草稿' : '最近草稿';
  }
  $('#editor-workspace').hidden = !editor;
  $('#project-workspace').hidden = !project;
  $('#scene-split-workspace').hidden = !scene;
  $('#script-workspace').hidden = !script;
  $('#workflow-workspace').hidden = !service;
  if (editor) $('#workflow-title').textContent = audio ? '音频提取' : '分镜混剪';
  const page = $('.work-area > main:not([hidden])');
  const heading = page.querySelector('h1');
  if (window.scrollY) window.scrollTo(0, 0);
  if (!focusDraft) {
    (returningTool ?? heading)?.focus({ preventScroll: true });
    returningTool?.scrollIntoView({ block: 'nearest' });
  }
  clearPreview();
  say('');
  if (home) {
    $('.home-content').append($('#recent-work'));
    if (mode === 'home') refreshHistory();
    if (savingDraft) {
      savingDraft.then((ok) => {
        if (mode !== 'home' && mode !== 'drafts') return;
        if (!ok) sayProject(`草稿保存失败，请返回编辑处理。${$('#draft-save-status').title}`);
        draftLibrary.refresh();
      });
    } else draftLibrary.refresh();
  }
  if (project) refreshProjects();
  if (scene) {
    renderSceneSplitInputs();
    updateSceneSplitControls();
    return;
  }
  if (!editor) return;
  $('#workflow-description').textContent = audio ? '从一条或多条视频中提取原声音轨。' : '每组分镜随机抽取一条候选，再拼接成片。';
  $('#workflow-eyebrow').hidden = !audio;
  $('#workflow-description').hidden = !audio;
  $('#workbench-project-label').hidden = audio;
  $('#workbench-actions').hidden = audio;
  $('#audio-toolbar').hidden = !audio;
  const exportActions = $('.export-actions');
  if (audio) $('.editor-output').prepend(exportActions);
  else $('#workbench-actions').append(exportActions);
  $('#import-materials').textContent = audio ? '导入视频' : '导入素材';
  $('#montage-pane').hidden = audio;
  $('#audio-pane').hidden = !audio;
  $('.editor-materials').hidden = audio;
  $('#montage-settings').hidden = audio;
  $('#inspector-tabs').hidden = audio;
  $('#audio-settings').hidden = !audio;
  $('#output-format').textContent = audio ? 'MP3' : 'MP4';
  $('#export-heading').textContent = audio ? '导出设置' : '混剪设置';
  panelLayout.sync();
  updateControls();
}

async function refreshProjects() {
  const status = $('#project-list-status');
  const list = $('#project-list');
  $('#project-continue').hidden = !(projectName || attachedScript || shots.length || music.length || narration || subtitles || extraWholeTracks.length);
  try {
    const projects = await api.projects();
    status.textContent = projects.length ? '' : '还没有本地项目。新建剪辑并保存工程后会出现在这里。';
    const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
    list.replaceChildren(...projects.map((project) => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      const name = document.createElement('strong');
      const date = document.createElement('time');
      button.type = 'button';
      button.className = 'project-reopen';
      const cover = new Image();
      cover.className = 'project-thumbnail';
      cover.loading = 'lazy';
      cover.alt = '';
      cover.addEventListener('error', () => { cover.src = 'assets/jiajian-logo.png'; }, { once: true });
      cover.src = 'sd-workbench://asset/project-cover/' + project.id;
      button.append(cover);
      button.disabled = Boolean(operation);
      button.addEventListener('click', () => openProject(project.id));
      name.textContent = project.name;
      date.dateTime = project.openedAt;
      date.textContent = formatter.format(new Date(project.openedAt));
      button.append(name, date);
      row.append(button);
      return row;
    }));
  } catch (error) {
    status.textContent = error.message;
  }
}

function showScript(model) {
  if (operation) return;
  scriptOrigin = { mode, opener: document.activeElement };
  scriptWorkspace ??= window.mountScriptWorkspace($('#script-workspace'), {
    onMontage: attachScript,
    onBack: () => {
      if (scriptOrigin.mode === 'montage') {
        if (!scriptWorkspace.applyToMontage()) return;
      } else setMode(scriptOrigin.mode);
      if (scriptOrigin.opener.matches('button:enabled') && scriptOrigin.opener.checkVisibility()) {
        scriptOrigin.opener.focus();
      }
    },
    onNarrate: openScriptSpeech,
  });
  const back = $('#script-back');
  back.title = '返回' + $('#title-tab').textContent;
  back.setAttribute('aria-label', back.title);
  if (model) scriptWorkspace.restore(model);
  setMode('script');
}

function renderScriptBrief() {
  const panel = $('#script-brief');
  panel.hidden = !attachedScript;
  const list = $('#script-brief-rows');
  list.replaceChildren();
  if (!attachedScript) return;
  const { title, mode: scriptMode, tab } = attachedScript;
  const rows = tab === 'textGroups' ? attachedScript.textGroups : attachedScript[scriptMode];
  $('#script-brief-title').textContent = title || '未命名创意';
  for (const [index, row] of rows.entries()) {
    if (!row.dialogue.trim() && !row.note.trim()) continue;
    const item = document.createElement('li');
    const label = document.createElement('strong');
    label.textContent = `${tab === 'textGroups' ? '文字组' : scriptMode === 'segmented' ? '分镜' : '脚本'} ${index + 1}`;
    const dialogue = document.createElement('p');
    dialogue.textContent = resolveScriptText(row.dialogue);
    const note = document.createElement('p');
    note.textContent = row.note;
    note.className = 'muted';
    item.append(label, dialogue, note);
    list.append(item);
  }
}

function attachScript(model) {
  attachedScript = model;
  if (model.tab === 'narration') $('#narration-mode').value = model.mode;
  if (model.tab === 'narration' && model.mode === 'segmented') {
    const count = model.segmented.findLastIndex(({ dialogue, note }) => dialogue.trim() || note.trim()) + 1;
    while (shots.length < Math.min(count, maxShots)) shots.push([]);
  }
  setMode('montage');
  renderScriptBrief();
  renderLists();
}

async function newProject() {
  if (operation || (cutEditor?.dirty() && !await cutEditor.confirmLeave())) return;
  operation = 'project';
  updateControls();
  try {
    if (!await flushCurrentDraft()) return;
    const proxyEnabled=await api.proxyDefault();
    await navigateWorkspace('montage', () => restoreProject({ name: '', assets: [], config: {
      proxyEnabled, narrationTrim:window.narrationTrim.smartDefaults, musicMix:window.musicMix.smartDefaults, shots: [], ratio: '16:9', resolution: 720, fps: 30, fit: 'fit', keepAudio: true, unordered: false,
      useOriginal: true, useMirrors: false, musicIds: [], musicVolume: 35, count: 1,
    } }));
  } finally {
    operation = '';
    updateControls();
  }
}

function renderSceneSplitInputs() {
  const summary = $('#scene-input-summary');
  const list = $('#scene-input-list');
  summary.textContent = sceneSplitInputs.length
    ? `已选择 ${sceneSplitInputs.length} 个视频。`
    : '尚未选择视频。';
  list.replaceChildren(...sceneSplitInputs.map((file) => {
    const item = document.createElement('li');
    item.textContent = file;
    item.title = file;
    return item;
  }));
  $('#scene-split-submit').disabled = Boolean(operation) || !sceneSplitInputs.length || !sceneSplitOutput;
}

function updateSceneSplitControls() {
  $('#scene-pick-files').disabled = Boolean(operation);
  $('#scene-pick-folder').disabled = Boolean(operation);
  $('#scene-pick-output').disabled = Boolean(operation);
  $('#scene-detector').disabled = Boolean(operation);
  $('#scene-threshold').disabled = Boolean(operation);
  $('#scene-min-length').disabled = Boolean(operation);
  $('#scene-split-submit').disabled = Boolean(operation) || !sceneSplitInputs.length || !sceneSplitOutput;
  $('#scene-split-cancel').hidden = operation !== 'scene-split';
}

async function pickSceneInputs(kind) {
  if (operation) return;
  try {
    const result = await api.pickSceneInput(kind);
    if (!result) return;
    sceneSplitInputs.splice(0, sceneSplitInputs.length, ...result.files);
    $('#scene-progress-status').textContent = `已载入「${result.label}」`;
    renderSceneSplitInputs();
  } catch (error) {
    $('#scene-progress-status').textContent = error.message;
  }
}

async function pickSceneOutput() {
  if (operation) return;
  try {
    const output = await api.pickSceneOutput();
    if (!output) return;
    sceneSplitOutput = output;
    $('#scene-output-path').textContent = output;
    $('#scene-output-path').title = output;
    renderSceneSplitInputs();
  } catch (error) {
    $('#scene-progress-status').textContent = error.message;
  }
}

function renderSceneResults(results) {
  const table = $('#scene-results');
  const empty = $('#scene-results-empty');
  const body = table.querySelector('tbody');
  body.replaceChildren(...results.map((result, index) => {
    const row = document.createElement('tr');
    row.innerHTML = `<td>${index + 1}</td><td></td><td>${result.scenes.length}</td><td></td><td>完成</td>`;
    row.children[1].textContent = result.input;
    row.children[3].textContent = result.outputDirectory;
    row.children[1].title = result.input;
    row.children[3].title = result.outputDirectory;
    return row;
  }));
  table.hidden = !results.length;
  empty.hidden = Boolean(results.length);
}

async function runSceneSplit() {
  if (operation || !sceneSplitInputs.length || !sceneSplitOutput) return;
  operation = 'scene-split';
  $('#scene-progress').value = 0;
  $('#scene-progress-status').textContent = `准备处理 ${sceneSplitInputs.length} 个视频…`;
  updateSceneSplitControls();
  updateControls();
  try {
    const results = await api.sceneSplit({
      inputs: [...sceneSplitInputs],
      outputDirectory: sceneSplitOutput,
      detector: $('#scene-detector').value,
      threshold: Number($('#scene-threshold').value),
      minSceneSeconds: Number($('#scene-min-length').value),
    });
    if (!results) return;
    renderSceneResults(results);
    $('#scene-progress').value = 1;
    $('#scene-progress-status').textContent = `完成，共输出 ${results.reduce((total, result) => total + result.scenes.length, 0)} 个场景。`;
  } catch (error) {
    $('#scene-progress-status').textContent = error.message;
  } finally {
    operation = '';
    updateSceneSplitControls();
    updateControls();
  }
}

async function showWorkflow(id) {
  if (cutEditor?.dirty() && !await cutEditor.confirmLeave()) return;
  if (operation) return;
  const request = ++navigationRequest;
  try {
    const creative = id === 'digital-avatar' || id === 'replicate';
    if (creative) {
      const settings = await api.creativeSettings();
      if (request !== navigationRequest || operation) return;
      if (settings.baseUrl) {
        await creativeWorkspace.open(id === 'replicate' ? 'replicate' : 'avatar');
        return;
      }
    }
    workflowManifest ??= await api.workflows();
    if (request !== navigationRequest || operation) return;
    const flow = workflowManifest.find((item) => item.id === id);
    if (!flow) return;
    $('#service-title').textContent = flow.title;
    $('#service-summary').textContent = flow.summary;
    $('#service-status').textContent = flow.status === 'partial' ? '本地部分可用' : flow.status === 'local' ? '本地可用' : '待接入 API';
    for (const [selector, labels] of [['#service-steps', flow.steps], ['#service-requirements', flow.requirements.map((item) => item.label)]]) {
      $(selector).replaceChildren(...labels.map((label) => {
        const item = document.createElement('li');
        item.textContent = label;
        return item;
      }));
    }
    $('#service-requirements-panel').hidden = !flow.requirements.length;
    $('#creative-workflow-settings')?.remove();
    if (creative) {
      const button = document.createElement('button');
      button.id = 'creative-workflow-settings'; button.type = 'button'; button.textContent = '设置云端创作服务';
      button.onclick = () => creativeWorkspace.settings();
      $('#service-requirements-panel').append(button);
    }
    const localActions = {
      'montage.open': () => setMode('project'),
      'montage.import': openEditorForImport,
      'script.edit': () => showScript(),
      'audio.open': () => setMode('audio'),
      'scene-split.open': () => setMode('scene-split'),
      'tasks.recent': () => {
        $('#recent-heading').focus({ preventScroll: true });
        $('#recent-work').scrollIntoView({ block: 'nearest' });
      },
    };
    $('#service-actions').replaceChildren(...flow.localActions.filter((action) => localActions[action.id]).map((action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'blue-button';
      button.textContent = action.label;
      button.addEventListener('click', localActions[action.id]);
      return button;
    }));
    if (id === 'tasks') {
      $('#service-history').append($('#recent-work'));
      refreshHistory();
    } else $('.home-content').append($('#recent-work'));
    navigateWorkspace('workflow', () => commitMode('workflow', { workflowId: id }));
  } catch (error) {
    if (request === navigationRequest) sayProject(error.message);
  }
}

async function refreshHistory() {
  const list = $('#history-list');
  const status = $('#history-status');
  try {
    const items = await api.history();
    $('#rename-outputs').disabled=true;
    status.textContent = items.length ? '' : '完成导出后，作品会出现在这里。';
    const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
    list.replaceChildren(...items.map((item) => {
      const row = document.createElement('li');
      const name = document.createElement('strong');
      const date = document.createElement('time');
      const reveal = document.createElement('button');
      const check=document.createElement('input');check.type='checkbox';check.value=item.path;check.setAttribute('aria-label','选择 '+item.name);
      check.onchange=()=>{$('#rename-outputs').disabled=!list.querySelector('input:checked');};
      name.textContent = item.name;
      name.title = item.name;
      date.dateTime = item.createdAt;
      date.textContent = formatter.format(new Date(item.createdAt));
      reveal.type = 'button';
      reveal.className = 'home-link';
      reveal.textContent = '在文件夹中显示';
      reveal.addEventListener('click', () => api.reveal(item.path).catch((error) => { status.textContent = error.message; }));
      row.append(check,name, date, reveal);
      return row;
    }));
  } catch (error) {
    status.textContent = error.message;
  }
}

async function pick(kind, limit, apply) {
  if (operation || limit < 1) return;
  operation = 'import';
  say('');
  updateControls();
  try {
    const reply = await api.pick(kind, limit);
    if (!reply) return;
    const warnings = [...reply.warnings];
    for (const asset of reply.assets) {if(materialAliases.has(asset.id))asset.name=materialAliases.get(asset.id).name;editAssets.set(asset.id, asset);}
    await apply(reply.assets,warnings);
    if (warnings.length > 0) say(warnings.slice(0, 4).join(' · ') + (warnings.length > 4 ? ` · 另有 ${warnings.length - 4} 条提示` : ''));
  } catch (error) {
    say(error.message);
  } finally {
    operation = '';
    renderLists();
  }
}

function importCandidates(shot) {
  return pick('visual', maxCandidates - shot.length, async (assets) => {
    if (!assets.length) return;
    const clips=assets.map(candidate);
    const voice=segmentVoiceMatchTarget(timelineState(),shots.indexOf(shot));
    const duration=voice?.seconds ?? shotProperties.get(shot)?.duration;
    if(duration) {
      const group=[...shot,...clips];
      for(const clip of clips) {
        if(clip.asset.kind!=='video') continue;
        const decision=await decideCandidateSpeed(clip,duration,group);
        if(!decision) return;
        window.voiceAlignment.matchCandidateDuration(clip,duration,decision);
      }
    }
    appendVideoClips(shot,clips);
    trackExpansion.get(shot)?.delete('body');
    if (!selected && shot.length) preview(shot[0]);
  });
}

function importMaterials() {
  if (mode === 'audio') {
    return pick('video', maxExports - audioTargets.length, (assets, warnings) => {
      for (const asset of assets) {
        if (!asset.hasAudio) warnings.push(`${asset.name} 没有可提取的音轨。`);
        else if (!audioTargets.some((clip) => clip.asset.id === asset.id)) audioTargets.push(candidate(asset));
      }
      if (!selected && audioTargets.length) preview(audioTargets[0]);
    });
  }
  return pick('visual', Math.min(maxExports, maxShots - shots.length), (assets) => {
    for (const asset of assets) currentMaterialBin().hidden.delete(asset.sourceKey);
    const imported = assets.map(asset=>{const shot=[]; appendVideoClips(shot,[candidate(asset)]); return shot;});
    shots.push(...imported);
    if (!selected && imported.length) preview(imported[0][0]);
  });
}

async function importLibraryFiles() {
  const current = currentLibraryFolder();
  if (operation) return;
  operation = 'import';
  updateControls();
  try {
    const picked = await api.pick('library', maxExports);
    if (!picked?.assets.length) return;
    const parent = await managedFolder(current);
    assignLibraryAssets(picked.assets, parent);
    if (!parent) {
      const visual = picked.assets.filter(asset => asset.kind !== 'audio');
      const added = visual.slice(0, maxShots - shots.length).map(asset => {
        const shot = [];
        appendVideoClips(shot, [candidate(asset)]);
        return shot;
      });
      shots.push(...added);
      if (!selected && added.length) preview(added[0][0]);
      if (added.length < visual.length) picked.warnings.push('分镜数已达上限，剩余素材已收入素材库。');
    }
    $('#material-search').value = '';
    materialMessage(picked.warnings.join(' · ') || '已导入「' + (parent?.name ?? '素材库') + '」。');
  } catch (error) { materialMessage(error.message); }
  finally { operation = ''; renderLists(); }
}

function renderMusic({ refreshControls = true } = {}) {
  music.forEach(musicMeasurement);
  syncMusicAnalysis();
  const list = $('#music-list');
  $('#music-summary').textContent = music.length===1 ? mixLabels.singleTrack : music.length ? `${music.length} 首 · 每条成片随机选一首` : '未添加';
  $('#music-volume-field').hidden = !music.length;
  $('#music-start-field').hidden = !music.length;
  list.hidden = !music.length;
  list.replaceChildren(...music.map((asset, index) => {
    const row = document.createElement('li');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除';
    remove.className = 'quiet';
    remove.addEventListener('click', () => { removeMusicTrack(asset); renderMusic(); });
    row.append(asset.name, remove);
    return row;
  }));
  if (refreshControls) updateControls();
}

function removeMusicTrack(asset) {
  const index=music.indexOf(asset);
  if(index<0 || laneControls['music'+index]?.locked) return;
  music.splice(index,1);
  shiftTrackControls('music',index);
}

function shiftTrackControls(prefix, removed) {
  const next={};
  for(const [key,flags] of Object.entries(laneControls)) {
    if(!key.startsWith(prefix)) {next[key]=flags;continue;}
    const index=Number(key.slice(prefix.length));
    if(index!==removed) next[index>removed ? prefix+(index-1) : key]=flags;
  }
  laneControls=next;
}

function renderMusicStart() {
  const control = $('#music-start-shot');
  const index = shots.indexOf(musicStartFrom);
  if (index < 0) musicStartFrom = null;
  control.replaceChildren(new Option('从成片开头', ''), ...shots.map((_, i) => new Option(`从分镜 ${i + 1} 开始`, String(i))));
  control.value = index < 0 ? '' : String(index);
}

function importMusic() {
  return pick('audio', maxCandidates - music.length, (assets, warnings) => {
    for (const asset of assets) {
      if (music.some((entry) => entry.id === asset.id)) warnings.push(`${asset.name} 已在配乐库。`);
      else music.push(asset);
    }
    renderMusic();
  });
}

function renderNarration() {
  const name = $('#narration-name');
  name.textContent = narration ? `${narration.name} · ${narration.duration.toFixed(2)} 秒` : '未添加';
  name.title = name.textContent;
  $('#pick-narration').textContent = narration ? '更换口播' : '添加口播';
  $('#remove-narration').hidden = !narration;
  $('#review-narration').hidden = !narration;
}

function openCloudTtsSettings({ showAppearance = false } = {}) {
  if (operation) return;
  cloudTtsSettingsDialog ??= window.mountCloudTtsSettings($('#cloud-tts-settings-workspace'), {
    load: api.cloudTtsSettings,
    save: api.saveCloudTtsSettings,
    performance: { load: api.performanceSettings, rendering: api.setRenderingMode, save: savePreviewSettings, folder: api.chooseProxyFolder, clear: api.clearProxyCache },
    verify: api.verifyBreezeAccess,
    openKeys: api.openBreezeKeys,
    openExportSettings: () => exportSettings.open(),
    onSaved: () => cloudTtsDialog?.refreshVoices(),
  });
  cloudTtsSettingsDialog.open({ showAppearance });
}

async function savePreviewSettings(patch) {
  const saved=await api.savePerformanceSettings(patch);
  if (patch.hdrMode) {
    hdrPolicy=await api.hdrPolicy();
    updateHdrNotice();
    if (previewBatch) discardPreviewBatch();
    updateControls();
  }
  if (patch.hdrMode || patch.optimization) refreshPreviewSources();
  return saved;
}

function refreshPreviewSources() {
  changePreviewQuality();
  window.dispatchEvent(new Event('previewsourcechange'));
}

function openCloudTts(options) {
  if (operation) return;
  cloudTtsDialog ??= window.mountCloudTtsDialog($('#cloud-tts-workspace'), {
    listVoices: api.cloudTtsVoices,
    sample: api.cloudTtsSample,
    openSettings: openCloudTtsSettings,
    cancel: api.cancel,
    synthesize: async (value) => {
      if (operation) throw new Error('请先完成当前操作。');
      operation = 'cloud-tts';
      updateControls();
      try {
        return await api.cloudTtsSynthesize(value);
      } finally {
        operation = '';
        updateControls();
      }
    },
  });
  cloudTtsDialog.open(options);
}

function keepCloudAudio({ asset }, { withCaptions }) {
  editAssets.set(asset.id, asset);
  if (withCaptions && asset.timedCaptions?.length) {
    narrationCaptions.set(asset.id, { name: '云端口播字幕', cues: asset.timedCaptions });
  } else if (withCaptions && asset.scriptText) narrationCaptions.set(asset.id, asset.scriptText);
  return asset;
}

function wholeRoom() {
  return maxExtraWholeTracks - extraWholeTracks.length
    + extraWholeTracks.filter((track) => !track.narration && !track.subtitles).length + Number(!narration && !subtitles);
}

function addWholeAudio(asset) {
  if (!narration && !subtitles) narration = asset;
  else {
    const empty = extraWholeTracks.find((track) => !track.narration && !track.subtitles);
    if (empty) empty.narration = asset;
    else extraWholeTracks.push({ narration: asset, subtitles: null });
  }
}

function refreshAppliedSpeech(count) {
  renderNarration();
  renderWholeTracks();
  renderLists();
  say(`已将 ${count} 条云端配音应用到口播轨。`);
}

function scriptSpeechItems(model, trackMode) {
  return model?.[trackMode].flatMap(({ dialogue }, index) => dialogue.trim() ? [{
    index, text: dialogue, label: `${trackMode === 'segmented' ? '分镜' : '脚本'} ${index + 1}`,
  }] : []) ?? [];
}

function openSpeechBatch(trackMode, items, model) {
  const segmented = trackMode === 'segmented';
  items=items.map((item)=>({...item,text:resolveScriptText(item.text)}));
  if(subprojects.active && items.some((item)=>/\{\{[^{}]+\}\}/.test(item.text))) {say('请先在子工程「口播变量」中填写脚本所用的变量。');return;}
  openCloudTts({
    items, segmented,
    onUse(results, settings) {
      if (!results.length) return;
      let slot;
      if (segmented) {
        if (results.some(({ index }) => index >= maxShots)) throw new Error('分段口播超出分镜上限。');
        slot = Array.from({ length: maxExtraWholeTracks+1 }, (_, index) => index).find((index) => results.every((result) =>
          !shots[result.index] || subprojects.inheritsVoice(shots[result.index]) || !segmentNarrations.get(shots[result.index])?.[index]));
        if (slot === undefined) throw new Error('这些分镜没有共同的空口播轨，请清理轨道后再应用。');
      } else if (results.length > (subprojects.inheritsVoice()?maxExtraWholeTracks+1:wholeRoom())) throw new Error('整段口播轨数量不足，请减少任务。');

      applyingEdit = true;
      try {
        if (model) attachScript({ ...model, mode: trackMode, tab: 'narration' });
        if(!segmented && subprojects.inheritsVoice()) {narration=null;subtitles=null;primaryVoiceFollow=null;extraWholeTracks.length=0;}
        for (const result of results) {
          const audio = keepCloudAudio(result, settings);
          if (segmented) {
            const shot = shots[result.index];
            const tracks = subprojects.inheritsVoice(shot)?[]:segmentNarrations.get(shot) ?? [];
            while (tracks.length <= slot) tracks.push(null);
            tracks[slot] = audio;
            segmentNarrations.set(shot, tracks);
          } else addWholeAudio(audio);
        }
      } finally {
        applyingEdit = false;
      }
      activateInspectorTab($('#inspector-tab-narration'));
      refreshAppliedSpeech(results.length);
    },
  });
}

function openMontageSpeech() {
  const trackMode = $('#narration-mode').value;
  const specific=subprojects.active?.scriptOverride;
  if(specific){
    const lines=trackMode==='whole'?[specific]:specific.split(/\r?\n/);
    const items=lines.map((text,index)=>({index,text,label:trackMode==='whole'?subprojects.active.name:shotLabel(index)})).filter(item=>item.text.trim());
    if(trackMode==='segmented' && items.some(item=>item.index>=shots.length)){say('专属台词的行数超过分镜数量。');return;}
    openSpeechBatch(trackMode,items);
    return;
  }
  const items = scriptSpeechItems(attachedScript, trackMode);
  if (items.length) {
    openSpeechBatch(trackMode, items, attachedScript);
  } else if (trackMode === 'whole') {
    openSpeechBatch(trackMode, [{ index: 0, text: '', label: '整段口播' }]);
  } else if (shots.length) {
    openSpeechBatch(trackMode, shots.map((_, index) => ({ index, text: '', label: `分镜 ${index + 1}` })));
  } else {
    say('请先导入分镜素材，或从脚本创作载入分段台词。');
  }
}

function openScriptSpeech(model) {
  const items = scriptSpeechItems(model, model.mode);
  if (items.length) openSpeechBatch(model.mode, items, model);
  else window.alert('请先填写需要朗读的台词。');
}

function openNarrationReview(asset, scriptText, hasSrt = false, shotName, speed=1) {
  if (operation || !asset) return;
  const dialog = $('#narration-review');
  if (dialog.open) return;
  reviewNarration = asset;
  $('#narration-review-name').textContent = [shotName, asset.name, `${(asset.duration/speed).toFixed(2)} 秒`, speed!==1 && `${speed} 倍`].filter(Boolean).join(' · ');
  const audio=$('#narration-review-audio');
  audio.defaultPlaybackRate=speed; audio.src=asset.url; audio.playbackRate=speed;
  reviewWaveform(asset);
  const existing = narrationCaptions.get(asset.id);
  const text = captionText(existing) ?? scriptText ?? '';
  reviewCaptionText = text.length <= 500 ? text : '';
  $('#narration-review-caption').value = reviewCaptionText;
  const notes = ['字幕按音频时长显示。需要精确的逐句时间码时，请在整段式口播导入 SRT。'];
  if (hasSrt) notes.push('当前轨的 SRT 优先显示。');
  if (existing?.cues) notes.push('当前台词含时间码。修改后将按音频时长显示。');
  if (text.length > 500) notes.push('该条脚本超过 500 字，请粘贴需要显示的部分。');
  $('#narration-review-note').textContent = notes.join(' ');
  dialog.showModal();
}

function manualNarrationCaption(id, text) {
  const asset = editAssets.get(id) ?? reviewNarration;
  return {name:'口播字幕', cues:[{start:0, end:Math.max(1, Math.round(asset.duration * 1000)), text, manual:true}]};
}

function applyNarrationCaption() {
  if (!reviewNarration) return;
  if (narrationCaptions.has(reviewNarration.id) && $('#narration-review-caption').value === reviewCaptionText) {
    $('#narration-review').close();
    return;
  }
  const text = $('#narration-review-caption').value.toWellFormed().replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, '').replace(/\n(?:[ \t]*\n)+/g, '\n').trim();
  if (text.length > 500) return;
  if (text) narrationCaptions.set(reviewNarration.id, manualNarrationCaption(reviewNarration.id, text));
  else narrationCaptions.delete(reviewNarration.id);
  for (const element of narrationTrackLane.querySelectorAll(`[data-caption-asset="${CSS.escape(reviewNarration.id)}"]`)) {
    showSegmentCaption(element, reviewNarration.id);
  }
  $('#narration-review').close();
  updateControls();
  say(text ? '已应用台词字幕。' : '已清除该口播的台词字幕。');
}

function importNarration() {
  return pick('narration', 1, ([asset]) => {
    if (!asset) return;
    narration = asset;
    renderNarration();
  });
}

async function splitNarrationWithSubs2srs(event) {
  if (operation || mode !== 'montage') return;
  const trigger = event?.currentTarget;
  const heldFocus = trigger && trigger === document.activeElement;
  let firstReview;
  operation = 'subs2srs';
  say('请选择 SRT 字幕和整段 MP3。');
  updateControls();
  try {
    const inputs = await api.pickSubs2srsInputs();
    if (!inputs) {
      say('');
      return;
    }
    say('正在按 SRT 时间码分割 MP3…');
    const result = await api.splitSubs2srs(inputs);
    const segments = Array.isArray(result?.segments) ? result.segments : [];
    if (!segments.length) throw new Error('没有生成可用的分段口播。');
    if (segments.length > maxShots) throw new Error(`分段数量超过工程容量 ${maxShots} 组。`);
    const targetShots = segments.map((_, index) => shots[index] ?? []);
    const slot = Array.from({ length: maxExtraWholeTracks + 1 }, (_, index) => index)
      .find((index) => targetShots.every((shot) => !(segmentNarrations.get(shot) ?? [])[index]));
    if (slot === undefined) throw new Error('这些分镜没有共同的空口播轨，请先清理已有轨道。');
    shots.push(...targetShots.slice(shots.length));
    for (const [index, segment] of segments.entries()) {
      const asset = segment;
      editAssets.set(asset.id, asset);
      const tracks = segmentNarrations.get(targetShots[index]) ?? [];
      while (tracks.length <= slot) tracks.push(null);
      tracks[slot] = asset;
      segmentNarrations.set(targetShots[index], tracks);
      narrationCaptions.set(asset.id, {
        name: result.subtitleName || '口播字幕',
        cues: [{ start: 0, end: Math.max(1, Math.round(asset.duration * 1000)), text: segment.text }],
      });
    }
    $('#narration-mode').value = 'segmented';
    $('#segment-narration-selection').value = 'ordered';
    trackExpansion.get(targetShots[0])?.delete('segments');
    trackExpansion.get(segmentNarrations.get(targetShots[0]))?.delete(slot);
    renderLists();
    activateTimelineTab($('#timeline-tracks-tab'));
    activateInspectorTab($('#inspector-tab-narration'));
    if ($('#timeline-view').value !== 'cards') {
      $('#timeline-view').value = 'cards';
      setTrackView();
    }
    firstReview = narrationTrackLane.querySelector(`[data-shot-index="0"] [data-track="${slot + 1}"] .review-segment-narration`);
    say(`已切分 ${segments.length} 段口播，依次放入各分镜的口播轨 ${slot + 1}。可在台词下试听或添加画面。`);
  } catch (error) {
    say(error.message);
  } finally {
    operation = '';
    updateControls();
    if (heldFocus && [document.body, trigger].includes(document.activeElement)) (firstReview ?? trigger).focus();
  }
}

function removeNarration() {
  if (operation) return;
  narration = null;
  renderNarration();
  updateControls();
}

function renderSubtitles() {
  const name = $('#subtitle-name');
  const count = $('#subtitle-count');
  name.textContent = subtitles?.name ?? '未添加';
  name.title = subtitles?.name ?? '';
  count.textContent = subtitles ? `${subtitles.cues.length} 条` : '';
  count.hidden = !subtitles;
  $('#pick-subtitles').textContent = subtitles ? '更换字幕' : '导入 SRT';
  $('#remove-subtitles').hidden = !subtitles;
}

async function chooseSubtitles(load, apply) {
  if (operation) return;
  operation = 'import';
  say('');
  updateControls();
  try {
    const reply = await load();
    if (reply) apply(reply);
  } catch (error) {
    say(error.message);
  } finally {
    operation = '';
    updateControls();
  }
}

function importSubtitles() {
  return chooseSubtitles(() => api.pickSubtitles(), (track) => {
    subtitles = track;
    renderSubtitles();
  });
}

function removeSubtitles() {
  if (operation) return;
  subtitles = null;
  renderSubtitles();
  updateControls();
}

function wholeTrackRow(track, index) {
  const row = template('#whole-track-template');
  const number = index + 2;
  row.dataset.track = number;
  row.querySelector('.whole-track-number').textContent = `整段口播轨 ${number}`;
  const voice = row.querySelector('.whole-track-narration-name');
  voice.textContent = track.narration ? `${track.narration.name} · ${track.narration.duration.toFixed(2)} 秒` : '未添加口播';
  voice.title = voice.textContent;
  const captions = row.querySelector('.whole-track-subtitle-name');
  captions.textContent = track.subtitles ? `${track.subtitles.name} · ${track.subtitles.cues.length} 条` : '未添加字幕';
  captions.title = captions.textContent;

  const pickNarration = row.querySelector('.whole-track-pick-narration');
  pickNarration.textContent = track.narration ? '更换口播' : '添加口播';
  pickNarration.addEventListener('click', () => pick('narration', 1, ([asset]) => {
    if (!asset) return;
    track.narration = asset;
    renderWholeTracks();
  }));
  const review = row.querySelector('.whole-track-review-narration');
  review.hidden = !track.narration;
  review.addEventListener('click', () => openNarrationReview(track.narration, attachedScript?.whole[index + 1]?.dialogue, Boolean(track.subtitles),undefined,voiceSpeed(track.narration,null,index+1)));
  const pickSubtitles = row.querySelector('.whole-track-pick-subtitles');
  pickSubtitles.textContent = track.subtitles ? '更换字幕' : '导入 SRT';
  pickSubtitles.addEventListener('click', () => chooseSubtitles(() => api.pickSubtitles(), (captions) => {
    track.subtitles = captions;
    renderWholeTracks();
  }));

  for (const [key, label] of [['narration', '口播'], ['subtitles', '字幕']]) {
    const remove = row.querySelector(`.whole-track-remove-${key}`);
    remove.hidden = !track[key];
    remove.setAttribute('aria-label', `移除第 ${number} 轨${label}`);
    remove.addEventListener('click', () => {
      if (operation) return;
      track[key] = null;
      renderWholeTracks();
      updateControls();
    });
  }
  const removeTrack = row.querySelector('.whole-track-remove');
  removeTrack.setAttribute('aria-label', `删除第 ${number} 条整段口播轨`);
  removeTrack.addEventListener('click', () => {
    if (operation) return;
    extraWholeTracks.splice(index, 1);
    shiftTrackControls('whole',index+1);
    shiftTrackControls('caption',index+1);
    renderWholeTracks();
    updateControls();
  });
  return row;
}

function renderWholeTracks() {
  $('#whole-track-list').replaceChildren(...extraWholeTracks.map(wholeTrackRow));
}

function addWholeTrack() {
  if (operation || extraWholeTracks.length >= maxExtraWholeTracks) return;
  extraWholeTracks.push({ narration: null, subtitles: null });
  renderWholeTracks();
  updateControls();
  $('#whole-track-list').lastElementChild.querySelector('.whole-track-pick-narration').focus();
}

function importSubtitleBatch() {
  const limit = subtitleBatchCapacity();
  if (limit < 1) return;
  return chooseSubtitles(() => api.pickSubtitleBatch(limit), ({ tracks, warnings }) => {
    let start = 0;
    if (!subtitles && tracks.length) {
      subtitles = tracks[0];
      start = 1;
      renderSubtitles();
    }
    extraWholeTracks.push(...tracks.slice(start).map((subtitles) => ({ narration: null, subtitles })));
    renderWholeTracks();
    const report = $('#subtitle-batch-report');
    report.hidden = warnings.length <= 4;
    report.open = false;
    $('#subtitle-batch-warnings').replaceChildren(...(report.hidden ? [] : warnings.map((warning) => {
      const item = document.createElement('li');
      item.textContent = warning;
      return item;
    })));
    say([`已导入 ${tracks.length} 个字幕文件。`, ...warnings.slice(0, 4),
      ...(warnings.length > 4 ? [`另有 ${warnings.length - 4} 条提示。`] : []),
    ].join(' · '));
  });
}

const {encoders:encoderLabels, fallback:fallbackLabels} = window.editorMessages.exportUi;

function renderResults({ results, failures }, complete, target = $('#results')) {
  const items = results.map((item) => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '在文件夹中显示';
    button.className = 'quiet';
    button.disabled = !complete;
    row.dataset.file=item.path;
    button.addEventListener('click', () => api.reveal(row.dataset.file).catch((error) => say(error.message)));
    row.append(item.name, button);
    if (encoderLabels[item.actualEncoder]) row.append(' · ' + encoderLabels[item.actualEncoder]);
    if (fallbackLabels[item.fallbackReason]) row.append(' · ' + fallbackLabels[item.fallbackReason]);
    if (item.retainedOutput) row.append(' · ' + window.editorMessages.exportUi.retainedOutput);
    if (item.normalizationNotice==='peak-only') row.append(' · '+mixLabels.peakOnly);
    return row;
  });
  for (const failure of failures) {
    const row = document.createElement('li');
    row.textContent = `第 ${failure.index + 1} 条失败：${failure.message}`;
    items.push(row);
  }
  target.replaceChildren(...items);
}

function serializeClip({ asset, batchPreference, sourceEdit, start, end, volume, sourceMuted, speed, speedMode, speedOverflow, autoFitSpeed, matchedDuration, enabled, ranges, layers, transform, videoSubtitles, look, videoLane, videoStart, videoDuration, videoFit, videoGaps, videoGroup, videoWindow, videoFollowsShot }) {
  return { id: asset.id, start, end, volume, ...(batchPreference && {batchPreference}), ...(speed !== undefined && {speed}), ...(speedMode && {speedMode}), ...(speedOverflow && {speedOverflow}),
    ...(matchedDuration!==undefined && {matchedDuration}), ...(enabled === false && { enabled: false }),
    ...(sourceMuted && {sourceMuted:true}), ...(videoGaps?.length && {videoGaps}), ...(videoGroup && {videoGroup}),
    ...(autoFitSpeed && {autoFitSpeed:true}), ...(videoWindow!==undefined && {videoWindow}),
    ...(videoLane !== undefined && {videoLane}), ...(videoStart !== undefined && {videoStart}),
    ...(videoStart !== undefined && videoFollowsShot !== undefined && {videoFollowsShot}),
    ...(videoDuration !== undefined && {videoDuration}), ...(videoFit && {videoFit}),
    ...(sourceEdit && {sourceEdit:{id:sourceEdit.asset.id,ranges:sourceEdit.ranges}}),
    ...(ranges && { ranges }), ...(layers?.length && { layers }), ...(transform && { transform }), ...(videoSubtitles && {videoSubtitles}), ...(look && {look}) };
}

function placementIn(slot) {
  return {videoStart:slot.start,videoDuration:slot.span,videoFit:'hold'};
}

function slotBelongsToShot(slot,index) {
  const start=slot?.starts?.[index], width=slot?.widths?.[index];
  return !slot?.gap && slot?.start>=start-1e-7 && slot.start<start+width-1e-7;
}

function candidatePlacementError(clip, target, source, targetClip, targetLane, videoStart, videoSlot) {
  if (videoLocked(source,clip) || laneControls['vis'+targetLane]?.locked || videoLocked(target,targetClip)) return '视频轨道已锁定，请先解锁。';
  if (!shots.includes(target) || (source && (!shots.includes(source) || !source.includes(clip)))
      || (targetClip && (!source || !target.includes(targetClip)))) return '片段位置已变化，请重新拖动。';
  if(videoSlot?.gap && (!target.includes(videoSlot.anchor) || !videoSlot.anchor.videoGaps?.includes(videoSlot.gap))) return '视频轨空位已发生变化。';
  if (targetLane !== undefined) {
    if (!Number.isInteger(targetLane) || targetLane < 0 || targetLane >= maxCandidates) return `最多可创建 ${maxCandidates} 条视频轨道。`;
    const lanes = window.candidateVideoLanes(target);
    const occupied=videoStart!==undefined && target.some((other,index)=>lanes[index]===targetLane && other!==clip && other.videoStart===videoStart);
    if (targetClip ? lanes[target.indexOf(targetClip)] !== targetLane : occupied) {
      return '片段位置已变化，请重新拖动。';
    }
  }
  if (videoStart !== undefined && (!Number.isFinite(videoStart) || videoStart < 0 || videoStart > Number.MAX_SAFE_INTEGER)) return '请在有效的时间轴范围内放置片段。';
  if (source === target) {
    if(clip===targetClip || (!targetClip && targetLane===undefined)) return '请选择另一个位置。';
    return '';
  }
  if (!targetClip && target.length >= maxCandidates) return `每个分镜最多可添加 ${maxCandidates} 条候选。`;
  if (!targetClip && videoStart===undefined) {
    try { availableVideoSlots(target,1,targetLane,videoSlot); } catch(error) { return error.message; }
  }
  return '';
}

function preserveShotWidths(displayedWidths,focus) {
  if (!displayedWidths) return;
  const state=timelineState();
  const widthsFor=clip=>window.draftTimeline.timing(state,window.candidatePlaybackSeconds,id=>editAssets.get(id),clip).widths;
  const selectedWidths=widthsFor(focus), defaultWidths=widthsFor(undefined);
  shots.forEach((shot,i)=>{
    const duration=displayedWidths[i];
    if(state.settings[i]?.duration != null || !(duration>=.1 && duration<=86400)) return;
    if(Math.abs(selectedWidths[i]-duration)>1e-7 || Math.abs(defaultWidths[i]-duration)>1e-7) {
      shotProperties.set(shot,{...state.settings[i],duration});
    }
  });
}

function reviveClip(data, assets) {
  const { id, sourceEdit, start, end, volume, sourceMuted, autoFitSpeed, matchedDuration, enabled, ranges, layers, transform, videoSubtitles, look, videoLane, videoStart, videoDuration, videoFit, videoGaps, videoGroup, videoWindow } = data;
  const asset = assets.get(id);
  const source = sourceEdit && assets.get(sourceEdit.id);
  if (!asset || (sourceEdit && !source)) throw new Error('打开的工程缺少画面素材。');
  return { asset:sourceEdit ? namedRender(asset, source) : asset,
    ...(data.batchPreference && data.batchPreference !== 'normal' && {batchPreference:data.batchPreference}),
    ...(data.speedMode && {speedMode:data.speedMode}), ...(data.speedOverflow && {speedOverflow:data.speedOverflow}),
    ...(data.videoFollowsShot!==undefined && {videoFollowsShot:data.videoFollowsShot}),
    ...(sourceEdit && {sourceEdit:{asset:source, ranges:structuredClone(sourceEdit.ranges)}}),
    ...(sourceMuted && {sourceMuted:true}), ...(videoGaps?.length && {videoGaps:structuredClone(videoGaps)}), ...(videoGroup && {videoGroup}),
    ...(autoFitSpeed && {autoFitSpeed:true}), ...(videoWindow!==undefined && {videoWindow}),
    start: start ?? NaN, end: end ?? NaN, volume: volume ?? 100, ...(matchedDuration!==undefined && {matchedDuration}),
    ...(videoLane !== undefined && {videoLane}), ...(videoStart !== undefined && {videoStart}),
    ...(videoDuration !== undefined && {videoDuration}), ...(videoFit && {videoFit}),
    ...(enabled === false && { enabled: false }), ...(ranges && { ranges: structuredClone(ranges) }),
    ...(layers?.length && { layers: structuredClone(layers) }), ...(transform && { transform: structuredClone(transform) }),
    ...(videoSubtitles && {videoSubtitles:structuredClone(videoSubtitles)}),
    ...(look && {look:structuredClone(look)}),
    ...((data.speed !== undefined || autoFitSpeed) && {speed:window.placedVideoSpeed(data)}) };
}

function montageConfig() {
  subprojects.syncVoices();
  const segments = shots.map((shot) => (segmentNarrations.get(shot) ?? []).map((asset) => asset?.id ?? null));
  const extras = extraWholeTracks.map(({ narration, subtitles },i) => ({ narrationId: narration?.id ?? null, subtitles,
    ...(voiceSpeed(narration,null,i+1)!==1 && {narrationSpeed:voiceSpeed(narration,null,i+1)}) }));
  const libraryFolders = [...folderTree.rows.values()];
  const linkedSources = new Set(libraryFolders.map(row => row.sourceKey));
  const folderKeys = [...new Set([...materialFolders.values()].filter(folder => folder.persistent).map(folder => folder.sourceKey)
    .concat([...folderTree.grants].filter(key => linkedSources.has(key))))];
  const captionIds = new Set([narration?.id, ...extras.map((track) => track.narrationId), ...segments.flat()]);
  return {
    proxyEnabled:projectProxyEnabled,
    ...(timelineMarkers.length && {timelineMarkers}),
    shots: shots.map((shot) => shot.map(serializeClip)),
    ...(folderKeys.length && { materialFolderKeys: folderKeys }),
    ...(libraryFolders.length && {libraryFolders:structuredClone(libraryFolders)}),
    ...([...materialBins.values()].some((bin)=>bin.ids.size || bin.hidden.size) && {
      materialBins:[...materialBins].filter(([,bin])=>bin.ids.size || bin.hidden.size).map(([scope,bin])=>({scope,ids:[...bin.ids],hidden:[...bin.hidden]})),
    }),
    ...(materialAliases.size && {assetAliases:[...materialAliases.values()]}),
    ...(volumeOverrides.length && {volumeOverrides:serializeLevels()}),
    ...(processedMaterials.length && {processedLibrary:processedMaterials.map(({id,kind})=>({id,kind}))}),
    ...(subprojects.projects.length && { subprojects: subprojects.pack() }),
    shotSettings: shots.map((shot) => shotProperties.get(shot) ?? null),
    wholeStartShots: [primaryVoiceFollow,...extraWholeTracks.map((track)=>track.follow)].map((shot)=>shots.includes(shot) ? shots.indexOf(shot) : null),
    voiceAlignment: $('#voice-alignment').value,
    ...(editCover && {cover:editCover}),
    filterLibrary:[...editAssets.values()].filter((a)=>a.kind==='lut').map((a)=>a.id),
    packaging: packaging.forShots(shots),
    sceneCuts,
    segmentVoiceCuts: shots.map((shot) => (segmentNarrations.get(shot) ?? []).map((asset, i) => {
      const edit = voiceEdits.get(shot)?.[i];
      return packVoiceCut(asset,edit);
    })),
    ...(mutedVideoTracks.size && { mutedVideoTracks: [...mutedVideoTracks].sort((a, b) => a - b) }),
    ...(Object.keys(laneControls).length && {trackControls:laneControls}),
    shotTransitions: shots.map((shot) => shotTransitions.get(shot) ?? null),
    ratio: $('#ratio').value,
    resolution: Number($('#resolution').value),
    fps: Number($('#fps').value),
    fit: $('#fit').value,
    backgroundColor: $('#background-color').value,
    keepAudio: $('#keep-audio').checked,
    unordered: $('#unordered').checked,
    useOriginal: $('#use-original').checked,
    useMirrors: $('#use-mirrors').checked,
    musicIds: music.map((asset) => asset.id),
    ...(music.some(a=>musicSpeeds.has(a.id)) && {musicSpeeds:music.map(a=>musicSpeeds.get(a.id) ?? 1)}),
    ...(voiceSpeed(narration,null,0)!==1 && {narrationSpeed:voiceSpeed(narration,null,0)}),
    musicStartShot: musicStartFrom ? shots.indexOf(musicStartFrom) : null,
    musicVolume: $('#music-volume').valueAsNumber,
    musicMix:musicMixSettings,
    batchRandom,
    ...(batchSubprojectScope && {batchSubprojectScope:true}),
    narrationId: narration?.id ?? null,
    narrationTrim:narrationTrimSettings,
    narrationVolume: $('#narration-volume').valueAsNumber,
    narrationMode: $('#narration-mode').value,
    segmentNarrationSelection: $('#segment-narration-selection').value,
    segmentNarrationIds: segments,
    extraWholeTracks: extras,
    ...(timelineCaptions.length && {timelineCaptions:{name:'时间轴字幕',cues:timelineCaptions}}),
    generatedCaptions: Object.fromEntries([...captionIds].filter((id) => narrationCaptions.has(id)).map((id) => [id, narrationCaptions.get(id)])),
    priority: $('#priority').value,
    subtitles,
    subtitleStyle: captionInspector.read(),
    script: attachedScript,
    count: countField.valueAsNumber,
  };
}

function discardPreviewBatch() {
  if (previewBatch?.current?.clip === selected && selected) clearPreview();
  const batchTab = $('#timeline-batch-tab');
  const batchPanel = $('#preview-batch');
  const returnFocus = document.activeElement === batchTab || batchPanel.contains(document.activeElement);
  previewBatch = undefined;
  $('#preview-batch-list').replaceChildren();
  batchTab.disabled = true;
  activateTimelineTab($('#timeline-tracks-tab'), returnFocus);
}

function previewFilter() {
  const project = $('#batch-project-filter').value;
  const query = $('#batch-search').value.trim().toLocaleLowerCase();
  const reuse = $('#batch-reuse-filter').value;
  return entry => {
    if (project && entry.subproject?.id !== project) return false;
    if (query && !entry.searchText.includes(query)) return false;
    const { percent, kind } = entry.reuse;
    switch (reuse) {
      case 'none': return kind === 'none';
      case 'low': return percent <= 70;
      case 'medium': return percent > 70 && percent < 95;
      case 'high': return percent >= 95 && percent < 100;
      case 'same': return kind === 'same';
      default: return true;
    }
  };
}

function filterPreviews() {
  if (!previewBatch) return;
  $('#batch-generation-summary').textContent = batchReport(previewBatch.batchSummary,$('#batch-project-filter').value);
  $('#preview-batch-list').scrollTop = 0;
  rebuildPreviewList();
  updateControls();
}
$('#batch-reuse-filter').addEventListener('change', filterPreviews);
$('#batch-project-filter').addEventListener('change', filterPreviews);
$('#batch-sort').addEventListener('change',filterPreviews);
$('#batch-search').addEventListener('input',filterPreviews);
$('#invert-preview-selection').addEventListener('click',()=>{
  if (!previewBatch || operation) return;
  for(const {index} of previewBatch.filtered) {
    if (previewBatch.selected.has(index)) previewBatch.selected.delete(index);
    else previewBatch.selected.add(index);
  }
  syncPreviewSelection();
});

function createPreviewRow(entry) {
    const batch = previewBatch;
    const segmented = $('#narration-mode').value === 'segmented';
    const row = template('#preview-batch-template');
    const number = entry.index + 1;
    row.dataset.index = entry.index;
    const checkbox = row.querySelector('.batch-select');
    checkbox.checked = batch.selected.has(entry.index);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) batch.selected.add(entry.index);
      else batch.selected.delete(entry.index);
      updateControls();
    });
    row.querySelector('.batch-title').textContent = `${entry.subproject ? entry.subproject.name + ' · ' : ''}第 ${number} 条`;
    row.querySelector('.batch-reuse').textContent = entry.reuse.kind === 'none' ? '素材重复估值 0%'
      : `${entry.reuse.kind === 'same' ? '画面素材完全相同' : '部分画面素材重合'} · ${entry.reuse.percent}% · 对比第 ${entry.reuse.peer + 1} 条`;
    row.querySelector('.batch-duration').textContent = `${entry.duration.toFixed(2)} 秒 · 约 ${(entry.estimatedBytes/1048576).toFixed(1)} MiB`;
    if (entry.wholeTrack) {
      const track = row.querySelector('.batch-whole-track');
      track.textContent = `整段口播轨 ${entry.wholeTrack}`;
      track.hidden = false;
    }
    row.querySelector('.batch-clips').textContent = entry.clips.map(({ name, mirror, narration, visuals }) => {
      const visual = (visuals ?? [{ name, mirror }]).map((clip) => clip.name
        + (clip.mirror ? '（镜像）' : '') + (clip.repeat > 1 ? ` ×${clip.repeat}` : '')).join(' + ');
      if (!segmented) return visual;
      return visual + (narration ? `（口播：${narration}）` : '（无口播）');
    }).join(' → ');
    row.querySelector('.batch-music').textContent = entry.music ? `配乐：${entry.music}` : '无配乐';
    if (entry.narration) {
      const narrationLabel = row.querySelector('.batch-narration');
      narrationLabel.textContent = `口播：${entry.narration}`;
      narrationLabel.hidden = false;
    }
    if (entry.subtitles || entry.captionWarnings?.length) {
      const subtitleLabel = row.querySelector('.batch-subtitles');
      subtitleLabel.textContent = [entry.subtitles && `字幕：${entry.subtitles}`,
        ...(entry.captionWarnings ?? []).map(code => window.editorMessages.captionLayout[code])].filter(Boolean).join(' · ');
      subtitleLabel.title = subtitleLabel.textContent;
      subtitleLabel.hidden = false;
    }
    const button = row.querySelector('.preview-composition');
    button.setAttribute('aria-label', `播放第 ${number} 条预览`);
    button.addEventListener('click', () => playComposition(entry.index));
    checkbox.disabled = button.disabled = Boolean(operation);
    row.querySelector('.batch-clips').title = row.querySelector('.batch-clips').textContent;
    return row;
}

const batchList = $('#preview-batch-list');
const virtualRowHeight = 144;
const previewSpacers = Array.from({length:2},()=>{
  const spacer=document.createElement('li');
  spacer.setAttribute('aria-hidden','true');
  return spacer;
});
function rebuildPreviewList() {
  const batch = previewBatch;
  const sort = $('#batch-sort').value;
  batch.filtered = batch.entries.filter(previewFilter());
  if (sort !== 'index') batch.filtered.sort((a,b) => (sort==='duration' ? a.duration-b.duration : a.reuse.percent-b.reuse.percent) || a.index-b.index);
  batch.virtual = batch.filtered.length>50;
  batchList.classList.toggle('virtual',batch.virtual);
  batchList.style.setProperty('--batch-row',virtualRowHeight+'px');
  batch.range = null;
  drawPreviewWindow();
}
function drawPreviewWindow() {
  const batch=previewBatch;
  if (!batch?.filtered) return;
  const scrollTop=batchList.scrollTop;
  const start = batch.virtual ? Math.max(0,Math.floor(scrollTop/virtualRowHeight)-3) : 0;
  const end = batch.virtual ? Math.min(batch.filtered.length,start+Math.ceil((batchList.clientHeight || 350)/virtualRowHeight)+7) : batch.filtered.length;
  if (batch.range===start+':'+end) return;
  batch.range=start+':'+end;
  const focused = document.activeElement;
  const focusIndex = focused?.closest('.batch-entry')?.dataset.index;
  const focusType = focused?.classList.contains('batch-select') ? '.batch-select' : '.preview-composition';
  const mounted=new Map([...batchList.querySelectorAll('.batch-entry')].map(row=>[Number(row.dataset.index),row]));
  const rows=batch.filtered.slice(start,end).map((entry,offset)=>{
    const row=mounted.get(entry.index) ?? createPreviewRow(entry);
    row.setAttribute('aria-posinset',String(start+offset+1));
    row.setAttribute('aria-setsize',String(batch.filtered.length));
    return row;
  });
  const windowNodes=rows;
  if(batch.virtual) {
    const [before,after]=previewSpacers;
    before.style.height=start*virtualRowHeight+'px';
    after.style.height=(batch.filtered.length-end)*virtualRowHeight+'px';
    windowNodes.unshift(before);
    windowNodes.push(after);
  }
  const keep=new Set(windowNodes);
  for(const child of [...batchList.children]) if(!keep.has(child)) child.remove();
  for(const [i,node] of windowNodes.entries()) {
    const current=batchList.children[i];
    if(current!==node) batchList.insertBefore(node,current ?? null);
  }
  if (focusIndex !== undefined && document.activeElement!==focused) {
    const target=batchList.querySelector('[data-index="'+focusIndex+'"] '+focusType);
    (target ?? batchList).focus({preventScroll:true});
    // Removing a focused row can clamp the scroll offset while the window is being updated.
    if(batch.virtual && batchList.scrollTop!==scrollTop) batchList.scrollTop=scrollTop;
  }
}
let listFrame=0;
batchList.addEventListener('scroll',()=>{
  if (listFrame || !previewBatch?.virtual) return;
  listFrame=requestAnimationFrame(()=>{ listFrame=0; drawPreviewWindow(); });
});
batchList.addEventListener('keydown',event=>{
  const batch=previewBatch;
  if(operation || !batch || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
  if(event.ctrlKey || event.metaKey) {
    if(event.key.toLowerCase()==='a') {
      event.preventDefault();
      if(batch.filtered.length) selectPreviews(true);
    }
    return;
  }
  if(event.key!=='ArrowDown' && event.key!=='ArrowUp') return;
  event.preventDefault();
  if(!batch.filtered.length) return;
  const down=event.key==='ArrowDown', active=event.target.closest('.batch-entry');
  let position;
  if(active) position=Number(active.getAttribute('aria-posinset'))-1+(down ? 1 : -1);
  else if(batch.virtual) position=down ? Math.floor(batchList.scrollTop/virtualRowHeight)
    : Math.ceil((batchList.scrollTop+batchList.clientHeight)/virtualRowHeight)-1;
  else {
    const bounds=batchList.getBoundingClientRect();
    const visible=[...batchList.children].filter(row=>{
      const rect=row.getBoundingClientRect();
      return rect.bottom>bounds.top && rect.top<bounds.bottom;
    });
    position=Number((down ? visible[0] : visible.at(-1))?.getAttribute('aria-posinset') ?? 1)-1;
  }
  position=Math.max(0,Math.min(batch.filtered.length-1,position));
  if(batch.virtual) {
    const top=position*virtualRowHeight;
    if(top<batchList.scrollTop) batchList.scrollTop=top;
    else if(top+virtualRowHeight>batchList.scrollTop+batchList.clientHeight)
      batchList.scrollTop=top+virtualRowHeight-batchList.clientHeight;
    drawPreviewWindow();
  }
  const row=batchList.querySelector('[data-index="'+batch.filtered[position].index+'"]');
  if(!batch.virtual) row.scrollIntoView({block:'nearest',inline:'nearest'});
  const control=event.target.matches('.preview-composition') ? '.preview-composition' : '.batch-select';
  row.querySelector(control).focus({preventScroll:true});
});
function renderPreviewBatch() {
  $('#batch-generation-summary').textContent = batchReport(previewBatch.batchSummary);
  rebuildPreviewList();
  const tab = $('#timeline-batch-tab');
  tab.disabled = false;
  activateTimelineTab(tab, document.activeElement === document.body);
}

function selectPreviews(selectAll) {
  if (operation || !previewBatch) return;
  previewBatch.selected = new Set(selectAll ? previewBatch.filtered.map(({ index }) => index) : []);
  syncPreviewSelection();
}
function syncPreviewSelection() {
  for (const row of batchList.querySelectorAll('.batch-entry')) row.querySelector('.batch-select').checked = previewBatch.selected.has(Number(row.dataset.index));
  updateControls();
}

function renderConfig({timelineMarkers: _markers, batchSubprojectScope: _scope, ...renderSettings}) {
  return renderSettings;
}

function planningConfig(config,range=window.videoSpeedControls.range) {
  return {...renderConfig(config),autoSpeedRange:range};
}

async function withSpeedChoices(settings,run) {
  let result=await run(settings);
  while(result?.speedChallenge) {
    const {token,items}=result.speedChallenge;
    const choices=await window.videoSpeedControls.collectChoices(items,settings.autoSpeedRange);
    if(!choices) return null;
    result=await run({...settings,speedResponse:{token,choices}});
  }
  return result;
}

function acceptPreviewBatch(result,config,autoSpeedRange,scope,projectUpdates) {
  if (!result.entries.length) {
    say(batchReport(result.batchSummary));
    return;
  }
  discardPreviewBatch();
  if (projectUpdates) for (const project of subprojects.projects) Object.assign(project,projectUpdates.get(project.id));
  showBatchSettings(config.batchRandom);
  batchSubprojectScope = Boolean(scope);
  $('#batch-reuse-filter').value = 'all';
  const projectFilter = $('#batch-project-filter');
  const projects = new Map(result.batchSummary.subprojects?.map(project => [project.id,project.name]));
  projectFilter.replaceChildren(new Option('全部子工程', ''), ...[...projects].map(([id, name]) => new Option(name, id)));
  projectFilter.hidden = !projects.size;
  $('#batch-search').value = '';
  $('#batch-sort').value = 'index';
  for (const entry of result.entries) {
    entry.searchText = [String(entry.index+1),`第 ${entry.index+1} 条`,entry.subproject?.name,entry.music,entry.narration,entry.subtitles,
      ...entry.clips.flatMap(clip=>[clip.name,clip.narration,...(clip.visuals??[]).map(part=>part.name)])].filter(Boolean).join(' ').toLocaleLowerCase();
  }
  previewBatch = {
    ...result,
    autoSpeedRange,
    scope,
    configKey: JSON.stringify(renderConfig(config)),
    selected: new Set(result.entries.filter(previewFilter()).map(({ index }) => index)),
  };
  renderPreviewBatch();
}

async function preparePreview(scope, fresh = false) {
  if (operation || (!scope && $('#prepare-preview').disabled)) return;
  const config = montageConfig();
  let projectUpdates;
  if (scope) {
    const counts = new Map(scope.map(item=>[item.id,item.count]));
    projectUpdates = new Map();
    config.subprojects.projects = config.subprojects.projects.map(({participates,count,...project})=>{
      const included = counts.has(project.id);
      const nextCount = included ? counts.get(project.id) : count;
      const update = {participates:included,...(nextCount !== undefined && {count:nextCount})};
      projectUpdates.set(project.id,update);
      return {...project,...update};
    });
  }
  if (fresh) config.batchRandom = {...batchRandom, seed:window.batchVariations.newSettings().seed};
  operation = 'prepare-preview';
  say('');
  const analyzeSeams = config.priority === 'voice' && config.narrationMode === 'segmented';
  $('#batch-job').hidden = false;
  $('#batch-job-status').textContent = analyzeSeams ? '正在检查口播接缝并生成预览组合…' : batchLabels.preparing;
  $('#batch-progress').removeAttribute('value');
  $('#cancel-preview').disabled = false;
  updateControls();
  try {
    const settings=planningConfig(config);
    const result = await withSpeedChoices(settings,next=>api.preparePreview(next,scope));
    if (!result) {
      say('已取消生成预览组合。');
      return;
    }
    acceptPreviewBatch(result,config,settings.autoSpeedRange,scope,projectUpdates);
  } catch (error) {
    say(error.message);
  } finally {
    $('#batch-job').hidden = true;
    operation = '';
    updateControls();
  }
}

function playRenderedClip(clip) {
  preview(clip, '成片预览');
  if (clip.asset.normalizationNotice==='peak-only') say(mixLabels.peakOnly);
  player.play().catch(() => {
    if (selected === clip && !player.error) say('成片预览已就绪，可以在播放器中点击播放。');
  });
}

async function playComposition(index) {
  if (operation || !previewBatch) return;
  timeline.stopDraftPlayback();
  const batch = previewBatch;
  if (batch.current?.index === index) {
    say('');
    playRenderedClip(batch.current.clip);
    return;
  }
  if (batch.current?.clip === selected && selected) clearPreview();
  batch.current = undefined;
  operation = 'preview';
  say('');
  $('#batch-job').hidden = false;
  $('#batch-job-status').textContent = `正在生成第 ${index + 1} 条成片预览…`;
  $('#batch-progress').value = 0;
  $('#cancel-preview').disabled = false;
  updateControls();
  try {
    const asset = await api.renderPreview({ id: batch.id, index, config:planningConfig(montageConfig(),batch.autoSpeedRange), exportOptions:exportSettings.options });
    if (!asset) {
      say('预览已取消。');
      return;
    }
    const clip = candidate(asset);
    batch.current = { index, clip };
    playRenderedClip(clip);
  } catch (error) {
    say(error.message);
  } finally {
    $('#batch-job').hidden = true;
    operation = '';
    updateControls();
  }
}

function sayProject(message) {
  if (mode === 'project') {
    $('#project-list-status').textContent = message;
    return;
  }
  if (mode !== 'home' && mode !== 'drafts') {
    say(message);
    return;
  }
  const status = $('#home-project-status');
  status.textContent = message;
  status.hidden = !message;
}

async function saveProject() {
  if (operation || mode !== 'montage') return;
  const config = montageConfig();
  operation = 'project';
  sayProject('');
  updateControls();
  try {
    const result = await api.saveProject(config);
    if (result) {
      projectName = result.name;
      projectToken = result.projectToken;
      sayProject([`工程已保存：${result.name}`, result.libraryWarning].filter(Boolean).join(' · '));
    }
  } catch (error) {
    sayProject(error.message);
  } finally {
    operation = '';
    updateControls();
  }
}

async function quickSaveProject() {
  if (operation || mode !== 'montage') return;
  const cutNote = cutEditor?.dirty() ? '当前片段需先应用裁剪。' : '';
  operation = 'quick-save';
  try {
    const config = montageConfig();
    updateControls();
    sayProject('正在快速保存…');
    draftAutosave.stage(draftTitle(), JSON.stringify(config), { ensureDraft: true });
    const draftSaved = await draftAutosave.flush();
    const draftError = draftSaved ? '' : '草稿保存失败：' + $('#draft-save-status').title;
    if (!projectToken) {
      sayProject(draftError || ['本地草稿已保存。', cutNote].filter(Boolean).join(' '));
      return;
    }
    try {
      await api.quickSaveProject(projectToken, config);
      sayProject([`工程已保存：${projectName}`, draftError, cutNote].filter(Boolean).join(' · '));
    } catch (error) {
      sayProject('工程文件保存失败：' + error.message + ' · ' + (draftError || '本地草稿已保存。'));
    }
  } catch (error) {
    sayProject('快速保存失败：' + error.message);
  } finally {
    operation = '';
    updateControls();
  }
}

function restoreProject({ name, config, assets = [], folders = [], projectToken: openedToken }, { retainHistory = false, draft } = {}) {
  projectProxyEnabled=config.proxyEnabled ?? true;
  timelineMarkers = structuredClone(config.timelineMarkers ?? []);
  const byId = retainHistory ? editAssets : new Map(assets.map((asset) => [asset.id, asset]));
  if(!retainHistory)sourceNames.clear();
  for(const [id,asset] of byId){if(!sourceNames.has(id))sourceNames.set(id,asset.name);asset.name=sourceNames.get(id);}
  materialAliases.clear();
  materialBins.clear();
  for (const {scope,ids,hidden} of config.materialBins ?? []) materialBins.set(scope,{ids:new Set(ids),hidden:new Set(hidden)});
  for(const item of config.assetAliases??[]){if(byId.has(item.id)){materialAliases.set(item.id,{...item});byId.get(item.id).name=(byId.get(item.id).missing?'缺失 · ':'')+item.name;}}
  const findAsset = (id) => {
    if (!byId.has(id)) throw new Error('打开的工程缺少素材。');
    return byId.get(id);
  };
  const restoredShots = config.shots.map((shot) => shot.map((clip) => reviveClip(clip, byId)));
  const restoredMusic = config.musicIds.map(findAsset);
  const restoredNarration = config.narrationId ? findAsset(config.narrationId) : null;
  const restoredTracks = restoredShots.map((_, index) =>
    (config.segmentNarrationIds?.[index] ?? []).map((id) => id === null ? null : findAsset(id)));
  const restoredWholeTracks = (config.extraWholeTracks ?? []).map(({ narrationId, subtitles }) => ({
    narration: narrationId == null ? null : findAsset(narrationId),
    subtitles: subtitles ?? null,
  }));
  discardPreviewBatch();
  clearPreview();
  if (!retainHistory) {
    audioTargets.length = 0;
    selectedMaterials.clear();
    materialBrowseRequest += 1;
    materialFolderPath = [];
    knownMaterialFolders.clear();
    materialFolders.clear();
    for (const folder of folders) rememberLibraryFolder(folder, true);
    materialMessage();
    editAssets.clear();
    for (const [id, asset] of byId) editAssets.set(id, asset);
  }
  folderTree.restore(config.libraryFolders ?? [], !retainHistory, folders, config.materialFolderKeys ?? []);
  const organizedKeys = new Set([...folderTree.rows.values()].map(row => row.sourceKey));
  for (const [id, folder] of materialFolders) if (folder.persistent) materialFolders.delete(id);
  for (const key of config.materialFolderKeys ?? []) {
    const folder = knownMaterialFolders.get(key);
    if (folder && !organizedKeys.has(key)) materialFolders.set(folder.id, folder);
  }
  if (materialFolderPath.length && !materialFolders.has(materialFolderPath[0].id)) {
    materialFolderPath = materialFolderPath.map(item => folderTree.rows.get(item.id));
    const missing = materialFolderPath.indexOf(undefined);
    if (missing >= 0) materialFolderPath.splice(missing);
  }
  applyingEdit = true;
  shots.splice(0, shots.length, ...restoredShots);
  processedMaterials.splice(0,processedMaterials.length,...(config.processedLibrary??[]).map(({id})=>findAsset(id)));
  subprojects.restore(config.subprojects);
  packaging.load(config.packaging, shots);
  sceneCuts = structuredClone(config.sceneCuts ?? []);
  editCover = config.cover && structuredClone(config.cover);
  cutEditor?.close();
  timeline?.reset(!retainHistory);
  mutedVideoTracks.clear();
  laneControls=window.trackControls.normalize(config.trackControls);
  for (const index of config.mutedVideoTracks ?? []) mutedVideoTracks.add(index);
  for (const [index, shot] of shots.entries()) {
    if (!retainHistory && shot.length && shot.every(validClip)) trackExpansion.set(shot, new Map([['body', false]]));
    segmentNarrations.set(shot, restoredTracks[index]);
    if (config.shotSettings?.[index]) shotProperties.set(shot, structuredClone(config.shotSettings[index]));
    voiceEdits.set(shot, (config.segmentVoiceCuts?.[index] ?? []).map((edit,j) => edit && restoredTracks[index][j] ?
      {id:restoredTracks[index][j].id,...structuredClone(edit)} : null));
    if (config.shotTransitions?.[index]) shotTransitions.set(shot, config.shotTransitions[index]);
  }
  music.splice(0, music.length, ...restoredMusic);
  musicSpeeds.clear();
  music.forEach((asset,i)=>{if(config.musicSpeeds?.[i] && config.musicSpeeds[i]!==1) musicSpeeds.set(asset.id,config.musicSpeeds[i]);});
  musicStartFrom = config.musicStartShot == null ? null : shots[config.musicStartShot] ?? null;
  narration = restoredNarration;
  narrationCaptions.clear();
  for (const [id, caption] of Object.entries(config.generatedCaptions ?? {})) narrationCaptions.set(id, caption);
  subtitles = config.subtitles ?? null;
  timelineCaptions.splice(0,timelineCaptions.length,...structuredClone(config.timelineCaptions?.cues ?? []));
  attachedScript = config.script ?? null;
  extraWholeTracks.splice(0, extraWholeTracks.length, ...restoredWholeTracks);
  primarySpeedEdit=undefined;
  if(narration) setVoiceSpeed(narration,null,0,config.narrationSpeed ?? 1);
  extraWholeTracks.forEach((t,i)=>{if(t.narration) setVoiceSpeed(t.narration,null,i+1,config.extraWholeTracks[i].narrationSpeed ?? 1);});
  volumeOverrides=(config.volumeOverrides??[]).map(row=>({...row,...(row.kind==='segment'&&{owner:shots[row.shot]}),...(row.kind==='whole'&&row.track>0&&{owner:extraWholeTracks[row.track-1]})}));
  primaryVoiceFollow=shots[config.wholeStartShots?.[0]] ?? null;
  extraWholeTracks.forEach((track,i)=>{track.follow=shots[config.wholeStartShots?.[i+1]] ?? null;});
  $('#ratio').value = config.ratio;
  $('#resolution').value = config.resolution;
  $('#fps').value = config.fps;
  $('#fit').value = config.fit;
  $('#background-color').value = config.backgroundColor ?? '#000000';
  $('#keep-audio').checked = config.keepAudio;
  $('#unordered').checked = config.unordered;
  $('#use-original').checked = config.useOriginal;
  $('#use-mirrors').checked = config.useMirrors;
  $('#music-volume').value = config.musicVolume;
  showMusicMix(window.musicMix.normalizeSettings(config.musicMix));
  showBatchSettings(window.batchVariations.normalizeSettings(config.batchRandom));
  batchSubprojectScope = config.batchSubprojectScope === true;
  showNarrationTrim(window.narrationTrim.normalizeSettings(config.narrationTrim));
  $('#narration-volume').value = config.narrationVolume === undefined ? 100 : config.narrationVolume;
  $('#narration-mode').value = config.narrationMode ?? 'whole';
  $('#segment-narration-selection').value = config.segmentNarrationSelection ?? 'ordered';
  $('#priority').value = config.priority ?? 'picture';
  $('#voice-alignment').value = config.voiceAlignment ?? 'fill';
  captionInspector.restore(config.subtitleStyle);
  countField.value = config.count;
  if (!retainHistory) {
    $('#output').hidden = true;
    $('#results').replaceChildren();
    $('#material-search').value = '';
  }
  projectName = name;
  if (!retainHistory) projectToken = openedToken;
  commitMode('montage', { focusDraft: Boolean(draft) });
  if (!retainHistory) activateInspectorTab($('#inspector-tab-visual'));
  renderNarration();
  renderSubtitles();
  renderWholeTracks();
  $('#subtitle-batch-report').hidden = true;
  renderMusic();
  renderScriptBrief();
  renderLists();
  if (!retainHistory) {
    editBaseline = structuredClone(montageConfig());
    workspaceToast.dismissUndo();
    draftAutosave.reset(draft && { id: draft.id, revision: draft.revision }, draftTitle(), JSON.stringify(editBaseline));
    editHistory.reset(editBaseline);
  }
  applyingEdit = false;
  showMissingMaterials();
  if (!retainHistory) updateControls();
}

function showMissingMaterials() {
  const missing=[...editAssets.values()].filter(asset=>asset.missing);
  const box=$('#missing-materials');
  box.hidden=mode!=='montage' || !missing.length;
  box.querySelector('summary').textContent=missing.length+' 项素材缺失';
  box.querySelector('ul').replaceChildren(...missing.map(asset=>{
    const li=document.createElement('li'); li.textContent=asset.name; return li;
  }));
}
$('#relink-materials').addEventListener('click',async()=>{
  if (operation || mode!=='montage') return;
  operation='relink'; updateControls();
  try {
    const items=await api.relinkMaterials(montageConfig());
    if (!items) return;
    for (const item of items) {
      const asset=editAssets.get(item.id);
      if (asset) {
        delete asset.missing;
        Object.assign(asset,item);
        sourceNames.set(item.id,item.name);
        if (materialAliases.has(item.id)) asset.name=materialAliases.get(item.id).name;
      }
    }
    if (items.length) {
      draftAutosave.invalidate();
      renderLists(); renderMusic(); renderNarration(); renderWholeTracks();
      draftAutosave.stage(draftTitle(),JSON.stringify(montageConfig()),{ensureDraft:true});
    }
    sayProject(items.length ? '已重新定位 '+items.length+' 项素材。' : '未找到可唯一确认的匹配，请选择更具体的目录。');
  } catch(error) {sayProject(error.message);}
  finally {operation='';showMissingMaterials();updateControls();}
});
async function openEditorProject(load, { fromDraft = false } = {}) {
  if (operation || (cutEditor?.dirty() && !await cutEditor.confirmLeave())) return;
  const opener = document.activeElement;
  operation = 'project';
  sayProject(fromDraft ? '正在打开草稿并检查素材…' : '正在打开工程并检查素材…');
  updateControls();
  try {
    if (!await flushCurrentDraft()) return;
    const result = await load();
    sayProject('');
    if (result) {
      const opened = await navigateWorkspace('montage', () => {
        restoreProject(result, { draft: fromDraft ? result : undefined });
        const firstShot = shots.findIndex((shot) => shot.length);
        if (firstShot >= 0 && !shots[firstShot][0].asset.missing) preview(shots[firstShot][0]);
        sayProject([`已打开${fromDraft ? '草稿' : '工程'}：${result.name}`,result.libraryWarning,
          result.retainedLegacyHdrEdits && window.editorMessages.hdr.legacyEdit].filter(Boolean).join(' · '));
      });
      if (opened && mode === 'montage') return result;
    }
  } catch (error) {
    sayProject(error.message);
  } finally {
    operation = '';
    updateControls();
    if (document.activeElement === document.body && opener !== document.body && opener.checkVisibility()) {
      opener.focus({ preventScroll: true });
    }
  }
}

function openProject(id) {
  return openEditorProject(() => api.openProject(id));
}

async function openDraft(id) {
  const result = await openEditorProject(() => api.openDraft(id), { fromDraft: true });
  if (!result || mode !== 'montage') return;
  const clip = selected?.asset;
  const cover = result.config.cover;
  const customCover = cover?.mode === 'library' && cover.items?.[cover.active ?? 0];
  const matchesCover = !customCover || (customCover.id === clip?.id && (clip.kind === 'image' || customCover.time === selected.start));
  const firstPoster = $('.shot-poster:not([hidden])');
  return {
    coverUrl: result.coverUrl,
    target: clip && matchesCover && (clip.kind === 'image' ? still : player),
    focusTarget: firstPoster?.checkVisibility() ? firstPoster : clip && $('#timeline-clock').checkVisibility() ? $('#timeline-clock') : $('#open-project'),
  };
}

let exportProgressStart;
function exportResultStatus(result) {
  const status = result.cancelled ? '已取消' : result.failures.length ? '导出结束' : '导出完成';
  return status + ' · 已保存 ' + result.results.length + ' 条' + (result.failures.length ? ' · 失败 ' + result.failures.length + ' 条' : '');
}

const exportSettings = window.mountExportSettings({
  api,
  projectFormat() {
    if (mode !== 'montage') return;
    const short = Number($('#resolution').value), long = short === 720 ? 1280 : 1920;
    const size = {'16:9':[long,short], '9:16':[short,long], '1:1':[short,short]}[$('#ratio').value];
    return {size, fps:Number($('#fps').value), loudness:musicMixSettings.normalizeLufs};
  },
  previewAvailable: () => previewBatch ? selectedMixIndex() !== undefined : !$('#prepare-preview').disabled,
  async preview() {
    if (!previewBatch) await preparePreview();
    const index = selectedMixIndex();
    if (index !== undefined) await playComposition(index);
  },
  formatChanged() {
    if (!previewBatch) return;
    if (previewBatch.current?.clip === selected && selected) clearPreview();
    previewBatch.current = undefined;
  },
  async resume(id) {
    if (operation) throw Error('请先完成当前操作。');
    operation = 'resume-export';
    exportProgressStart = undefined;
    updateControls();
    try {
      const result = await api.resumeExportQueue({id});
      exportSettings.message([exportResultStatus(result), result.historyWarning].filter(Boolean).join(' · '));
      if (!result.cancelled && !result.failures.length) exportSettings.progress.value = 1;
      renderResults(result, true, $('#export-resume-results'));
    } finally {
      operation = '';
      updateControls();
      void refreshHistory();
    }
  },
});
$('#copy-export-diagnostics').addEventListener('click', async () => {
  try {
    await api.copyExportDiagnostics();
    say('已复制本机诊断信息。');
  } catch (error) { say(error.message); }
});
async function startExport() {
  if (operation || $('#start-export').disabled) return;
  const config = mode === 'audio' ? audioTargets.map((clip) => clip.asset.id) : montageConfig();
  const selection = mode === 'montage' && previewBatch ? {
    id: previewBatch.id,
    indices: previewBatch.entries.map(({ index }) => index).filter((index) => previewBatch.selected.has(index)),
  } : null;
  operation = 'export';
  exportProgressStart = undefined;
  $('#copy-export-diagnostics').hidden = true;
  say('');
  $('#output').hidden = false;
  $('#output-status').textContent = !selection && config.priority === 'voice' && config.narrationMode === 'segmented'
    ? '正在检查口播接缝…' : '请选择输出目录。';
  $('#progress').value = 0;
  $('#results').replaceChildren();
  $('#cancel-export').disabled = false;
  updateControls();
  try {
    const result=mode==='audio' ? await api.export(mode,config,selection)
      : selection ? await api.export(mode,planningConfig(config,previewBatch.autoSpeedRange),selection,exportSettings.options)
      : await withSpeedChoices(planningConfig(config),next=>api.export(mode,next,selection,exportSettings.options));
    if (!result) {
      $('#output').hidden = true;
      return;
    }
    if (result.partialPreview) {
      $('#output').hidden = true;
      acceptPreviewBatch(result,config,window.videoSpeedControls.range);
      return;
    }
    if (!selection && result.batchSummary && result.results?.length && !result.cancelled) batchSubprojectScope = false;
    $('#copy-export-diagnostics').hidden = !result.failures.length;
    $('#output-status').textContent = exportResultStatus(result);
    if (result.cancelled && mode === 'montage') $('#output-status').textContent += ' · ' + window.editorMessages.exportUi.cancelledHint;
    if (!result.cancelled) $('#progress').value = 1;
    if (result.batchSummary && !selection) $('#output-status').textContent += ' · '+batchReport(result.batchSummary);
    renderResults(result, true);
    if (result.historyWarning) say(result.historyWarning);
  } catch (error) {
    $('#output-status').textContent = '无法开始导出。';
    $('#copy-export-diagnostics').hidden = false;
    say(error.message);
  } finally {
    operation = '';
    updateControls();
    void exportSettings.refreshQueue();
  }
}

api.onProgress((data) => {
  if (data.kind === 'foreground') {
    if (foregroundProgress) foregroundProgress.value = data.fraction;
    return;
  }
  if (data.kind === 'cloud-tts') {
    if (operation === 'cloud-tts') cloudTtsDialog?.onProgress(data);
    return;
  }
  if (data.kind === 'preview') {
    if (operation === 'preview' && Number.isFinite(data.fraction)) $('#batch-progress').value = data.fraction;
    return;
  }
  if (data.kind === 'scene-split') {
    if (operation === 'scene-split' && Number.isFinite(data.fraction)) {
      $('#scene-progress').value = (data.index + data.fraction) / data.count;
      $('#scene-progress-status').textContent = `正在处理第 ${data.index + 1} / ${data.count} 个视频…`;
    }
    return;
  }
  if (data.kind === 'subs2srs') {
    if (operation === 'subs2srs' && Number.isFinite(data.fraction)) {
      say(`正在分割口播… ${Math.round(data.fraction * 100)}%`);
    }
    return;
  }
  if (operation !== 'export' && operation !== 'resume-export') return;
  exportProgressStart ??= performance.now();
  const fraction = Math.max(0, Math.min(1, data.overallFraction ?? (data.index + data.fraction) / data.count));
  const elapsed = (performance.now() - exportProgressStart) / 1000;
  const remaining = fraction > 0 && elapsed >= 1 ? Math.ceil(elapsed * (1 - fraction) / fraction) : null;
  const eta = remaining === null ? '正在估算剩余时间' : `约剩 ${Math.floor(remaining/60)} 分 ${remaining%60} 秒`;
  const message = `总进度 ${Math.round(fraction*100)}% · 处理第 ${data.index + 1} / ${data.count} 条 · 已保存 ${data.results.length} 条 · ${eta}`;
  if (operation === 'resume-export') {
    exportSettings.progress.value = fraction;
    exportSettings.message(message);
    return;
  }
  $('#progress').value = fraction;
  $('#output-status').textContent = message;
  renderResults(data, false);
});

function showHome() {
  if (mode === 'home') window.scrollTo(0, 0);
  setMode('home');
}
const workspaceNavigation = (() => {
  const frame = $('.app-frame');
  const navigation = $('#workspace-navigation');
  const toggle = $('#nav-toggle');
  const highlight = navigation.querySelector('.nav-selection-travel');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  let motion;
  let collapsed = false;
  let drawerOpen = false;
  try { collapsed = localStorage.getItem('jiajian.sidebar.collapsed') === 'true'; } catch {}
  const isEditor = () => ['montage', 'script'].includes(frame.dataset.mode);

  function stopMotion() {
    if (motion) {
      motion.onfinish = null;
      motion.cancel();
    }
    motion = undefined;
    highlight.hidden = true;
  }
  function selectionBounds() {
    if (frame.dataset.navigation !== 'docked' || reduceMotion.matches) return;
    const current = motion ? highlight : navigation.querySelector('button[aria-current="page"]');
    if (current?.checkVisibility()) return current.getBoundingClientRect();
  }
  function moveSelection(from, target) {
    stopMotion();
    if (!from || !target?.checkVisibility() || frame.dataset.navigation !== 'docked' || reduceMotion.matches) return;
    const to = target.getBoundingClientRect();
    const dx = from.left - to.left, dy = from.top - to.top;
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    const shell = navigation.getBoundingClientRect();
    Object.assign(highlight.style, {
      top: (to.top - shell.top + navigation.scrollTop - navigation.clientTop) + 'px',
      left: (to.left - shell.left + navigation.scrollLeft - navigation.clientLeft) + 'px',
      width: to.width + 'px', height: to.height + 'px',
    });
    highlight.hidden = false;
    motion = highlight.animate([
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + from.width / to.width + ',' + from.height / to.height + ')' },
      { transform: 'none' },
    ], { duration: 300, easing: 'cubic-bezier(.22,.88,.28,1.05)' });
    motion.onfinish = stopMotion;
  }
  reduceMotion.addEventListener('change', stopMotion);
  window.addEventListener('resize', stopMotion);

  function sync() {
    const visible = isEditor() ? drawerOpen : !collapsed;
    if (!visible && navigation.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    navigation.inert = !visible;
    navigation.hidden = !visible;
    frame.dataset.navigation = visible ? (isEditor() ? 'floating' : 'docked') : 'closed';
    if (frame.dataset.navigation !== 'docked') stopMotion();
    toggle.setAttribute('aria-expanded', String(visible));
    presentEditorCommand(toggle,'nav-toggle');
  }

  function toggleNavigation() {
    if (isEditor()) {
      frame.classList.add('animate-floating-navigation');
      drawerOpen = !drawerOpen;
    } else {
      frame.classList.add('animate-docked-navigation');
      collapsed = !collapsed;
      try { localStorage.setItem('jiajian.sidebar.collapsed', String(collapsed)); } catch {}
    }
    sync();
    if (drawerOpen) {
      const first = navigation.querySelector('button[aria-current="page"]:enabled') ?? navigation.querySelector('button:enabled');
      first?.focus({ preventScroll: true });
    }
  }

  function closeDrawer() {
    drawerOpen = false;
    sync();
  }

  function changeMode() {
    if (isEditor()) frame.classList.remove('animate-docked-navigation');
    frame.classList.remove('animate-floating-navigation');
    closeDrawer();
  }

  commandRegistry.bind('nav-toggle',{
    titleFor:() => window.editorMessages.commandTitles[toggle.getAttribute('aria-expanded') === 'true' ? 'nav-collapse' : 'nav-expand'],
    when:() => !document.querySelector('dialog:modal'), run:toggleNavigation,
  });
  toggle.addEventListener('click', () => commandRegistry.execute('nav-toggle'));
  navigation.addEventListener('click', (event) => {
    if (drawerOpen && event.target.closest('button:enabled')) closeDrawer();
  });
  document.addEventListener('pointerdown', (event) => {
    if (drawerOpen && !navigation.contains(event.target) && !toggle.contains(event.target)) closeDrawer();
  });
  document.addEventListener('focusin', (event) => {
    if (drawerOpen && !navigation.contains(event.target) && event.target !== toggle) closeDrawer();
  });
  document.addEventListener('keydown', (event) => {
    if (document.querySelector('dialog[open]') || event.isComposing || event.repeat) return;
    if (event.key === 'Escape' && drawerOpen) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeDrawer();
      toggle.focus({ preventScroll: true });
    } else if (event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'Backslash') {
      event.preventDefault();
      commandRegistry.execute('nav-toggle');
    }
  }, true);
  sync();
  return { changeMode, selectionBounds, moveSelection };
})();
$('#tab-home').addEventListener('click', showHome);
$('#tab-drafts').addEventListener('click', async () => {
  await setMode('drafts');
  if (mode !== 'drafts') return;
  $('#draft-heading').focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
$('#home-create').addEventListener('click', newProject);
bindWorkbenchButton('title-home', showHome, () => true);
window.bindSoftwareUpdates(api);
const creativeWorkspace = window.createCreativeWorkspace({
  api,
  ratio: () => $('#ratio').value,
  selection: () => ({ visual: ['image', 'video'].includes(selected?.asset.kind) ? selected.asset : null, voice: narration }),
  pick: async (kind) => {
    let chosen;
    await pick(kind, 1, ([asset]) => { chosen = asset; });
    return chosen;
  },
  busy: (value) => { operation = value ? 'creative' : ''; updateControls(); },
  apply: (action, result) => {
    if (result.asset) editAssets.set(result.asset.id, result.asset);
    if (action === 'cover') {
      const items = [...(editCover?.items ?? [])];
      if (items.length >= 100) throw new Error('封面库已满，请移除一张后重试。');
      items.push({ id: result.asset.id, time: 0 });
      editCover = { mode: 'library', active: items.length - 1, items };
    } else if (action === 'avatar') {
      if (shots.length >= maxShots) throw new Error('分镜数量已达到工程上限。');
      shots.push([candidate(result.asset)]);
    } else {
      const asset = result.asset ?? editAssets.get(result.sourceId);
      if (!asset || shots.length + result.shots.length > maxShots) throw new Error('参考素材不存在或追加后分镜超过工程上限。');
      const begin = shots.length;
      const script = structuredClone(attachedScript ?? { title: result.title, mode: 'segmented', tab: 'narration', segmented: [], whole: [], textGroups: [] });
      while (script.segmented.length < begin) script.segmented.push({ dialogue: '', note: '' });
      for (const [i, item] of result.shots.entries()) {
        const row = [{ ...candidate(asset), start: item.start, end: item.end }];
        shotProperties.set(row, { name: item.name, description: item.description });
        shots.push(row);
        script.segmented[begin + i] = { dialogue: item.dialogue, note: item.description };
      }
      attachedScript = script;
    }
    setMode('montage'); renderLists(); renderScriptBrief();
    if (action === 'cover') coverEditor.open();
    else preview(shots.at(-1)[0], '轨道预览');
    say(action === 'cover' ? 'AI 封面已加入工程。' : action === 'avatar' ? '数字人口播视频已添加为新分镜。' : '已追加参考分镜和对应台词。');
  },
});
document.addEventListener('click', (event) => { if (event.target.closest('#creative-settings-entry')) creativeWorkspace.settings(); });
bindWorkbenchButton('creative-cover', () => { if (!operation) creativeWorkspace.open('cover'); });
$('#creative-avatar').addEventListener('click', () => { if (!operation) creativeWorkspace.open('avatar'); });
for (const [id, key] of [['home-montage','montage'], ['tab-montage','projects'], ['tab-scene-split','scene'], ['tab-script','script']]) {
  const button = $('#' + id);
  button.replaceChildren(button.querySelector('svg'), homeLabels[key]);
}
$('#home-montage').addEventListener('click', () => setMode('montage'));
$('#tab-montage').addEventListener('click', () => setMode('project'));
$('#tab-audio').addEventListener('click', () => setMode('audio'));
$('#tab-script').addEventListener('click', () => showScript());
$('#edit-attached-script').addEventListener('click', () => showScript(attachedScript));
$('#home-import').addEventListener('click', openEditorForImport);
$('#tab-scene-split').addEventListener('click', () => setMode('scene-split'));
$('#project-new').addEventListener('click', newProject);
$('#project-continue').addEventListener('click', () => setMode('montage'));
$('#scene-pick-files').addEventListener('click', () => pickSceneInputs('files'));
$('#scene-pick-folder').addEventListener('click', () => pickSceneInputs('folder'));
$('#scene-pick-output').addEventListener('click', pickSceneOutput);
$('#scene-split-submit').addEventListener('click', runSceneSplit);
$('#scene-split-cancel').addEventListener('click', () => api.cancel());
const importMenu = $('#material-import-menu');
const importTrigger = $('#material-import');
const fileChoice = $('#material-import-files');
const folderChoice = $('#material-import-directory');
importMenu.addEventListener('toggle', () => {
  if (importMenu.matches(':popover-open') && !importMenu.contains(document.activeElement)) {
    fileChoice.focus({preventScroll: true});
  }
});
importTrigger.addEventListener('keydown', event => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  importMenu.showPopover({source: importTrigger});
  (event.key === 'ArrowUp' ? folderChoice : fileChoice).focus({preventScroll: true});
});
importMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    importMenu.hidePopover();
    importTrigger.focus({preventScroll: true});
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const first = event.key === 'Home' || (event.key !== 'End' && document.activeElement === folderChoice);
  (first ? fileChoice : folderChoice).focus({preventScroll: true});
});
importMenu.addEventListener('click', event => {
  const choice = event.target.closest('[role=menuitem]');
  if (!choice || operation) return;
  importMenu.hidePopover();
  importTrigger.focus({preventScroll: true});
  commandRegistry.execute(choice.id);
});
$('#empty-import-visual').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const heldFocus = document.activeElement === button;
  await importMaterials();
  if (heldFocus && mode === 'montage' && [document.body, button].includes(document.activeElement)) {
    const next = $('#timeline-view').value === 'time' && shots.length ? $('#timeline-clock') : visualTrackLane.querySelector('.shot-toggle');
    (next ?? button).focus();
  }
});
$('#empty-split-narration').addEventListener('click', splitNarrationWithSubs2srs);
bindWorkbenchButton('material-folder-import', createMaterialFolder);
$('#material-search').addEventListener('input', renderMaterials);
document.addEventListener('keydown', handlePreviewKey);
const materialAudio = window.mountAudioTools({
  api,
  onBusy:(busy)=>{operation=busy?'audio-tools':'';updateControls();},
  onGenerated:(assets)=>{
    for (const asset of assets) {
      editAssets.set(asset.id,asset);processedMaterials.push(asset);
    }
    renderMaterials();
  },
});
async function openMaterialAudio(items) {
  if (operation) return;
  try {
    if (items.length) {
      const sources = await Promise.all(items.map((item)=>item.clip?.asset ?? api.loadMaterialFile(item.id)));
      materialAudio.open(sources);
    } else if (selected?.asset && selected.asset.hasAudio && $('#preview-heading').textContent!=='成片预览') {
      materialAudio.open([selected.asset]);
    } else await pick('audio-tools', maxCandidates, (assets) => {
      if (assets.length) materialAudio.open(assets);
    });
  } catch (error) {materialMessage(error.message);}
}
bindWorkbenchButton('material-audio-open', () => openMaterialAudio([...selectedMaterials.values()]));
$('#review-audio-tools').onclick=()=>{if(reviewNarration){$('#narration-review-audio').pause();materialAudio.open([reviewNarration]);}};
function placeAudioAsset(asset,role,shot,track) {
  if (role==='music') {
    if(music.some((a)=>a.id===asset.id)) return '该素材已在配乐轨。';
    if(music.length>=maxCandidates) return '配乐轨已满。';
    music.push(asset);
    return;
  }
  if($('#narration-mode').value==='segmented') {
    shot??=shots.find((s)=>s.includes(selected));
    if(!shot) return '请先选择目标分镜，或拖入对应的口播轨。';
    const tracks=segmentNarrations.get(shot)??[];
    const vacancy=track??tracks.findIndex((a)=>!a);
    if(vacancy>=0) {
      while(tracks.length<vacancy) tracks.push(null);
      tracks[vacancy]=asset;
    }
    else if(tracks.length<=maxExtraWholeTracks) tracks.push(asset);
    else return '分段口播轨道已满。';
    segmentNarrations.set(shot,tracks);
  } else if(track===0) narration=asset;
  else if(track>0 && extraWholeTracks[track-1]) extraWholeTracks[track-1].narration=asset;
  else if(wholeRoom()>0) addWholeAudio(asset);
  else return '整段口播轨道已满。';
}

function applyProcessedAudio(asset, role, shot, track) {
  const warning = placeAudioAsset(asset, role, shot, track);
  if (warning) { say(warning); return; }
  if (role === 'music') renderMusic();
  else { renderNarration(); renderWholeTracks(); }
  renderLists();
}
const processedAudioDrag = 'application/x-jiajian-processed-audio';
function processedDropTarget(target) {
  if(target.closest('[data-track-locked]')) return;
  return target.closest('[data-voice-row], .segment-narration-panel, #inspector-panel-narration, #inspector-tab-narration, .sequence-music, #inspector-panel-music, #inspector-tab-music');
}
function audioDropPlace(target) {
  const musicTarget = target.matches('.sequence-music, #inspector-panel-music, #inspector-tab-music');
  return { target, audioRole: musicTarget ? 'music' : 'voice', shot: shots[target.dataset.voiceShot ?? target.dataset.shotIndex],
    track: target.dataset.voiceRow === undefined ? undefined : Number(target.dataset.voiceRow) };
}
function inspectorFileDrop(event) {
  return !operation && mode === 'montage' && event.dataTransfer?.types.includes('Files') &&
    event.target.closest('#inspector-panel-narration, #inspector-tab-narration, #inspector-panel-music, #inspector-tab-music');
}
document.addEventListener('dragover',(event)=>{
  if(inspectorFileDrop(event) || (!operation && event.dataTransfer?.types.includes(processedAudioDrag) && processedDropTarget(event.target))) {
    event.preventDefault();event.dataTransfer.dropEffect='copy';
  }
});
document.addEventListener('drop',async (event)=>{
  const inspector = inspectorFileDrop(event);
  if (inspector) {
    event.preventDefault();
    importDroppedMaterials([...event.dataTransfer.files], audioDropPlace(inspector));
    return;
  }
  if(operation || !event.dataTransfer?.types.includes(processedAudioDrag)) return;
  const target=processedDropTarget(event.target);
  if (!target) return;
  const id = event.dataTransfer.getData(processedAudioDrag);
  event.preventDefault();
  const place = audioDropPlace(target);
  try {
    const asset = editAssets.get(id) ?? processedMaterials.find(item => item.id === id) ?? await api.loadMaterialFile(id);
    if (asset.kind !== 'audio') return;
    editAssets.set(asset.id, asset);
    applyProcessedAudio(asset, place.audioRole, place.shot, place.track);
  } catch (error) { materialMessage(error.message); }
});
let processedListKey;
function updateProcessedUsage(used) {
  for (const row of $('#processed-material-list').children) {
    const inUse = used.has(row.dataset.sourceKey);
    if (row.hasAttribute('data-used') === inUse) continue;
    row.toggleAttribute('data-used', inUse);
    if (inUse) {
      const badge = document.createElement('span');
      badge.className = 'processed-used';
      badge.textContent = '已用';
      row.firstElementChild.after(badge);
    } else row.querySelector('.processed-used')?.remove();
  }
}
function renderProcessedMaterials(usage, assigned) {
  const section=$('#processed-materials');
  const filter=$('#material-search').value.trim().toLocaleLowerCase();
  const matches=currentLibraryFolder() ? [] : processedMaterials.filter((asset)=>!assigned.has(asset.id) &&
    !currentMaterialBin().hidden.has(asset.sourceKey) && asset.name.toLocaleLowerCase().includes(filter));
  const key = JSON.stringify(matches.map((asset) => [asset.id, asset.name]));
  if (processedListKey === key) { updateProcessedUsage(usage); return; }
  processedListKey = key;
  libraryWaves.clear();
  section.hidden=!matches.length;
  $('#processed-material-list').replaceChildren(...matches.map((asset)=>{
    const li=document.createElement('li'), name=document.createElement('strong');
    name.textContent=asset.name;li.append(name);
    li.tabIndex=0;li.dataset.processedId=asset.id;
    li.dataset.sourceKey = asset.sourceKey ?? asset.id;
    const play = () => showLibraryPreview(asset, asset.id, true);
    li.addEventListener('click', event => {
      if (!operation && !event.target.closest('button')) play();
    });
    li.addEventListener('keydown', event => {
      if (!operation && event.target === li && event.key === 'Enter') {
        event.preventDefault();
        play();
      }
    });
    function action(label,fn) {
      const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=label;
      button.onclick=()=>{if(!operation)fn();};li.append(button);
    }
    if(asset.kind==='video') {
      action('预览',play);
      action('添加到分镜',()=>chooseMaterialTarget([{id:asset.id,kind:asset.kind,name:asset.name,clip:candidate(asset)}]));
    } else {
      action('试听',()=>{
        player.pause();
        timeline?.stopDraftPlayback();
        openNarrationReview(asset);
        $('#narration-review-audio').play().catch(error => {
          if (error.name !== 'AbortError') materialMessage('播放器未能播放此音频。');
        });
      });
      libraryWaves.add(li,asset);
      li.draggable=true;li.title='拖入口播轨或配乐面板';
      li.ondragstart=(event)=>{
        if(operation) {event.preventDefault();return;}
        event.dataTransfer.setData(processedAudioDrag,asset.id);
        event.dataTransfer.effectAllowed='copy';
        activateTimelineTab($('#timeline-tracks-tab'));
      };
      li.ondragend=clearMaterialDrag;
      action('加入口播',()=>applyProcessedAudio(asset,'voice'));
      action('加入配乐',()=>applyProcessedAudio(asset,'music'));
      action('音频处理',()=>materialAudio.open([asset]));
    }
    return li;
  }));
  updateProcessedUsage(usage);
}
materialPanel.addEventListener('pointerdown', startMaterialMarquee);
materialPanel.addEventListener('pointermove', moveMaterialMarquee);
materialPanel.addEventListener('pointerup', finishMaterialMarquee);
for (const type of ['pointercancel', 'lostpointercapture']) {
  materialPanel.addEventListener(type, (event) => {
    if (materialSelectionDrag?.pointerId === event.pointerId) cancelMaterialMarquee();
  });
}
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || !materialSelectionDrag) return;
  event.preventDefault();
  event.stopPropagation();
  cancelMaterialMarquee();
}, true);
materialPanel.addEventListener('scroll', () => {
  if (materialSelectionDrag) drawMaterialMarquee();
});
window.addEventListener('blur', cancelMaterialMarquee);
$('#material-add-selected').addEventListener('click', () => chooseMaterialTarget([...selectedMaterials.values()]));
$('#material-clear-selection').addEventListener('click', () => {
  selectedMaterials.clear();
  updateMaterialBatchControls();
});
$('#material-add-cancel').addEventListener('click', () => $('#material-add-dialog').close());
$('#material-add-dialog').addEventListener('close', (event) => { if (!event.target.open) materialToAdd = undefined; });
$('#material-add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const items = materialToAdd;
  const value = $('#material-add-target').value;
  $('#material-add-dialog').close();
  if (!items) return;
  if (value.startsWith('join:')) {
    const [, shotIdx, clipIdx, side] = value.split(':');
    const shot = shots[Number(shotIdx)];
    const anchor = shot?.[Number(clipIdx)];
    if (shot && anchor) {
      const lanes = window.candidateVideoLanes(shot);
      const lane = lanes[shot.indexOf(anchor)];
      const slot = shotVideoSlot(shot);
      addLibraryMaterials(items, shot, Number(shotIdx), lane, slot && { ...slot, joinClip: anchor, joinSide: side || 'after' }, true);
    }
    return;
  }
  const shot = value === 'new' ? undefined : shots[Number(value)];
  if (value === 'new' || shot) addLibraryMaterials(items, shot);
});
async function importDroppedMaterials(files, place) {
  if (operation || mode !== 'montage' || !files.length) return;
  operation = 'import';
  updateControls();
  const library = !place;
  const added = [];
  if (library) materialMessage('正在导入素材…');
  try {
    const destination = library ? 'library' : place.audioRole ? 'audio' : 'visual';
    const { assets, folders, warnings } = await api.importDroppedMaterials(files, destination);
    const parent = library && (assets.length || folders.length) && await managedFolder(currentLibraryFolder());
    for (const folder of folders) {
      const result = await attachSourceDirectory(folder, parent);
      warnings.push(...result.warnings);
    }
    if (library && (assets.length || folders.length)) {
      materialBrowseRequest++;
      $('#material-search').value = '';
    }
    const visualClips=new Map();
    const dropShot=place?.shot ?? (place?.videoSlot && shots[place.targetIndex]);
    const shotSlot=destination==='visual' && !place?.videoSlot && dropShot ? shotVideoSlot(dropShot) : undefined;
    let joinPlan;
    if(destination==='visual') {
      for(const asset of assets) if(asset.kind!=='audio') visualClips.set(asset,candidate(asset));
      if(place?.videoSlot?.joinClip && dropShot && visualClips.size) {
        if(dropShot.length+visualClips.size>maxCandidates) {
          warnings.push('已达到分镜或候选数量上限。');
          return;
        }
        joinPlan=await planJoinedBox(dropShot,[...visualClips.values()],place.targetLane,place.videoSlot);
        if(!joinPlan) return;
      } else if(!await fitDroppedClips([...visualClips.values()],dropShot,place.videoSlot ?? shotSlot)) return;
    }
    let audioTrack = place?.track;
    for (const asset of assets) {
      if (materialAliases.has(asset.id)) asset.name = materialAliases.get(asset.id).name;
      const shot = place?.shot ?? (place?.videoSlot && shots[place.targetIndex]);
      if (destination === 'visual' && !joinPlan && (shot ? shot.length >= maxCandidates : shots.length >= maxShots)) {
        warnings.push('已达到分镜或候选数量上限。');
        break;
      }
      editAssets.set(asset.id, asset);
      currentMaterialBin().hidden.delete(asset.sourceKey);
      if (parent) { assignLibraryAssets([asset], parent); continue; }
      if (asset.kind === 'audio') {
        if (place?.audioRole) {
          const warning = placeAudioAsset(asset, place.audioRole, shot, audioTrack);
          if (warning) { warnings.push(warning); continue; }
          audioTrack = undefined;
        }
        if (!processedMaterials.some((item) => item.id === asset.id)) processedMaterials.push(asset);
      } else {
        currentMaterialBin().ids.add(asset.id);
        if (!library) {
          const clip = visualClips.get(asset);
          if (joinPlan) {
            added.push(clip);
          } else if (shot) {
            trackExpansion.get(shot)?.delete('body');
            const slot=added.length && place.videoSlot?.gap ? {...place.videoSlot,gap:undefined,anchor:undefined} : place.videoSlot;
            appendVideoClips(shot, [clip], added.length ? undefined : place.targetLane,slot);
            if(shotSlot) preserveShotWidths(shotSlot.widths,clip);
          } else {
            const newShot = [];
            appendVideoClips(newShot, [clip], place.targetLane,place.videoSlot);
            while (shots.length < place.targetIndex && shots.length < maxShots - 1) shots.push([]);
            shots.push(newShot);
            if(place.videoSlot) preserveShotWidths(place.videoSlot.widths,clip);
          }
          added.push(clip);
        }
      }
    }
    if (joinPlan) {
      trackExpansion.get(dropShot)?.delete('body');
      commitJoinedBox(joinPlan);
    }
    if (place?.audioRole) { renderMusic(); renderNarration(); renderWholeTracks(); }
    if (added.length) preview(added[0], '轨道预览');
    const message = warnings.slice(0, 4).join(' · ');
    if (library) materialMessage(message || '已导入 ' + (assets.length + folders.length) + ' 项。');
    else say(message);
  } catch (error) {
    if (library) materialMessage(error.message);
    else say(error.message);
  } finally {
    operation = '';
    if (library) { renderMaterials(); updateControls(); }
    else renderLists();
  }
  if (added.length) focusPlacedClip(added[0]);
}

materialPanel.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files') || operation || mode !== 'montage') return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  highlightMaterialDrop(materialPanel);
});
materialPanel.addEventListener('dragleave', (event) => {
  if (!materialPanel.contains(event.relatedTarget)) highlightMaterialDrop(undefined);
});
materialPanel.addEventListener('drop', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  clearMaterialDrag();
  importDroppedMaterials([...event.dataTransfer.files]);
});
// Keep dropped files outside a valid destination from navigating the editor.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (event) => {
    if (event.dataTransfer.types.includes('Files') && !event.defaultPrevented) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    }
  });
}

const tracksPanel = $('#timeline-tracks-panel');
tracksPanel.addEventListener('dragover', (event) => {
  const place = materialDropAt(event);
  highlightMaterialDrop(place?.target,place?.highlight,place?.joinSide);
  timeline.previewLibrarySlot(place);
  if (!place) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
tracksPanel.addEventListener('dragleave', (event) => {
  if (!tracksPanel.contains(event.relatedTarget)) {
    highlightMaterialDrop(undefined);
    timeline.clearLibraryLane();
  }
});
window.addEventListener('keydown',event=>{
  if(event.key==='Escape' && materialDrag) clearMaterialDrag();
},true);
window.addEventListener('blur',()=>{if(materialDrag) clearMaterialDrag();});
tracksPanel.addEventListener('drop', (event) => {
  const place = materialDropAt(event);
  const drag = materialDrag;
  clearMaterialDrag();
  if (place && event.dataTransfer.types.includes('Files')) {
    event.preventDefault();
    importDroppedMaterials([...event.dataTransfer.files], place);
    return;
  }
  if (!place || !drag || event.dataTransfer.getData(materialDragType) !== drag.id) return;
  event.preventDefault();
  addLibraryMaterials(drag.items, place.shot,place.targetIndex,place.targetLane,place.videoSlot,true);
});
for (const button of document.querySelectorAll('[data-workflow]')) {
  button.addEventListener('click', () => showWorkflow(button.dataset.workflow));
}
bindWorkbenchButton('import-materials', importMaterials, () => mode === 'audio');
$('#pick-music').addEventListener('click', importMusic);
$('#music-start-shot').addEventListener('change', (event) => {
  musicStartFrom = event.target.value === '' ? null : shots[Number(event.target.value)] ?? null;
  updateControls();
});
$('#pick-narration').addEventListener('click', importNarration);
$('#cloud-narration').addEventListener('click', openMontageSpeech);
$('#subs2srs-split').addEventListener('click', splitNarrationWithSubs2srs);
$('#review-narration').addEventListener('click', () => openNarrationReview(narration, attachedScript?.whole[0]?.dialogue, Boolean(subtitles),undefined,voiceSpeed(narration,null,0)));
$('#narration-review-close').addEventListener('click', () => $('#narration-review').close());
$('#narration-review-save').addEventListener('click', applyNarrationCaption);
$('#narration-review').addEventListener('close', (event) => {
  if (event.target.open) return;
  const audio = $('#narration-review-audio');
  reviewWaveform();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  reviewNarration = undefined;
});
$('#remove-narration').addEventListener('click', removeNarration);
$('#pick-subtitles').addEventListener('click', importSubtitles);
$('#remove-subtitles').addEventListener('click', removeSubtitles);
$('#add-whole-track').addEventListener('click', addWholeTrack);
$('#pick-subtitle-batch').addEventListener('click', importSubtitleBatch);
window.addEventListener('keydown', event => {
  if (mode !== 'montage' || $('dialog[open]') || window.cutShortcuts.actionFor(event) !== 'quick-save') return;
  if (!(event.ctrlKey || event.metaKey || event.altKey)
      && (event.target.isContentEditable || event.target.closest?.('input, textarea, select, [role="textbox"]'))) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) commandRegistry.execute('quick-save');
}, true);
bindWorkbenchButton('prepare-preview', () => preparePreview());
$('#batch-same-seed').addEventListener('click', () => repeatPreview());
$('#batch-new-seed').addEventListener('click', () => repeatPreview(true));
$('#select-all-previews').addEventListener('click', () => selectPreviews(true));
$('#clear-preview-selection').addEventListener('click', () => selectPreviews(false));
bindWorkbenchButton('start-export', startExport, () => mode === 'montage' || mode === 'audio');
bindWorkbenchButton('track-reset', () => changeHistory('reset'));
bindWorkbenchButton('track-slice', sliceTrack);
$('#track-slice-interval').addEventListener('input', updateTrackSelection);
bindWorkbenchButton('track-clean', cleanEmptyShots);
$('#track-playhead').addEventListener('input', (event) => {
  if (selected) seekTimelineVideo(selected,trackPreviewClock?.sourceAt(event.target.valueAsNumber) ?? event.target.valueAsNumber);
});
$('#track-preview-axis').addEventListener('change', updateTrackSelection);
bindWorkbenchButton('tracks-expand-all', () => setAllTrackDisclosures(true));
bindWorkbenchButton('tracks-collapse-all', () => setAllTrackDisclosures(false));
$('#track-height').addEventListener('change', (event) => { $('#shots').dataset.height = event.target.value; });
const trackZoom = $('#track-zoom');
function showTrackZoom(level, maximum) {
  trackZoom.max = maximum;
  trackZoom.valueAsNumber = level;
}
function setCardZoom(level) {
  shotViewport.dataset.zoom = level;
  if ($('#timeline-view').value === 'cards') showTrackZoom(level, 5);
}
$('#track-volume').addEventListener('input', updateTrackSelection);
$('#track-volume-apply').addEventListener('click', applyTrackVolume);
window.addEventListener('keydown', (event) => {
  if (mode !== 'montage' || operation || event.defaultPrevented || event.isComposing
      || !(event.ctrlKey || event.metaKey) || event.altKey || $('dialog[open]')
      || event.target.isContentEditable || event.target.closest?.('input, textarea, select')) return;
  const chord = 'Ctrl+' + (event.shiftKey ? 'Shift+' : '') + event.key.toUpperCase();
  const action = ['project-undo','project-redo'].find(id => commandRegistry.keysFor(id).includes(chord));
  if (action) {
    event.preventDefault();
    commandRegistry.execute(action);
  }
});
for (const id of ['cancel-export', 'cancel-preview']) {
  $(`#${id}`).addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api.cancel();
    } catch (error) {
      say(error.message);
      if (operation) button.disabled = false;
    }
  });
}
$('#apply-narration-recommendation').addEventListener('click',()=>{
  $('#priority').value='voice';
  $('#voice-alignment').value='fill';
  if ($('#narration-mode').value==='segmented') $('#segment-narration-selection').value='ordered';
  $('#priority').dispatchEvent(new Event('change',{bubbles:true}));
  sayProject('已应用口播推荐设置。');
});
$('#montage-settings').addEventListener('input', (event) => {
  if(!event.target.closest('#voice-follow-settings,#narration-trim-settings,#music-mix-settings,#batch-random-settings')) updateControls(event.target.type === 'number' ? event.target : undefined, ['ratio','fps'].includes(event.target.id));
}, true);
$('#montage-settings').addEventListener('change', (event) => {
  if(!event.target.closest('#voice-follow-settings,#narration-trim-settings,#music-mix-settings,#batch-random-settings')) updateControls(undefined, ['ratio','fps'].includes(event.target.id));
  if (event.target.id==='fps') {
    timeline?.refreshMonitoring();
    refreshPreviewSources();
  }
}, true);
$('#montage-settings').addEventListener('focusout', () => updateControls());
function copyTimelineVoice({asset,shot,row,subtitles:imported}) {
  const pack=packaging.forShots(shots);
  return structuredClone({id:asset.id, segmented:Boolean(shot), row,
    cut:shot ? packVoiceCut(asset,voiceEdits.get(shot)?.[row]) : null,
    speed:voiceSpeed(asset,shot,row), gain:timelineState().voiceVolume(asset,shot,row),
    subtitles:imported, caption:narrationCaptions.get(asset.id),
    layers:(shot ? pack.segmentNarration[shots.indexOf(shot)]?.[row] : pack.wholeNarration[row]) ?? []});
}

function pasteTimelineVoice(data,shot,preferredRow) {
  const asset=editAssets.get(data.id), segmented=$('#narration-mode').value==='segmented';
  if (!asset || (segmented && !shot)) throw Error('请选择目标分镜。');
  if (data.segmented!==segmented) throw Error('请在复制口播时的口播模式中粘贴。');
  const pack=packaging.forShots(shots);
  const tracks=segmented ? segmentNarrations.get(shot) ?? [] : [{narration,subtitles},...extraWholeTracks];
  const occupied=(track)=>segmented ? Boolean(track) : Boolean(track?.narration || track?.subtitles);
  let row=preferredRow ?? data.row;
  if(occupied(tracks[row])) {
    const empty=tracks.findIndex(t=>!occupied(t));
    row=empty>=0 ? empty : tracks.length;
  }
  if(row>maxExtraWholeTracks) throw Error('目标口播轨已满。');
  if(laneControls[(segmented?'voice':'whole')+row]?.locked) throw Error('目标口播轨已锁定。');
  let owner,layers;
  if(segmented) {
    while(tracks.length<=row) tracks.push(null);
    tracks[row]=asset;
    segmentNarrations.set(shot,tracks);
    const edits=voiceEdits.get(shot) ?? [];
    edits[row]=data.cut ? {id:asset.id,...structuredClone(data.cut)} : null;
    voiceEdits.set(shot,edits);
    owner=shot;
    const index=shots.indexOf(shot);
    while(pack.segmentNarration.length<=index) pack.segmentNarration.push([]);
    layers=pack.segmentNarration[index];
  } else {
    if(row===0) {narration=asset; subtitles=structuredClone(data.subtitles ?? null); primaryVoiceFollow=shot ?? null;}
    else {
      while(extraWholeTracks.length<row) extraWholeTracks.push({narration:null,subtitles:null});
      owner=extraWholeTracks[row-1];
      Object.assign(owner,{narration:asset,subtitles:structuredClone(data.subtitles ?? null),follow:shot ?? null});
    }
    layers=pack.wholeNarration;
  }
  setVoiceSpeed(asset,segmented ? shot : null,row,data.speed);
  if(data.caption && !narrationCaptions.has(asset.id)) narrationCaptions.set(asset.id,structuredClone(data.caption));
  const kind=segmented?'segment':'whole';
  volumeOverrides=volumeOverrides.filter(r=>!(r.kind===kind && r.owner===owner && (kind==='whole' || r.track===row)));
  volumeOverrides.push({kind,id:asset.id,owner,track:row,value:data.gain});
  if(data.layers.length || layers[row]?.length) {
    while(layers.length<=row) layers.push([]);
    layers[row]=structuredClone(data.layers);
  }
  renderNarration();renderSubtitles();renderWholeTracks();renderLists();
  return row;
}

function openTimelineVoice(voice) {
  const {shot, row, asset} = voice;
  if (!asset) return;
  if (!shot) {
    openNarrationReview(asset, attachedScript?.whole[row]?.dialogue, Boolean(voice.subtitles),undefined,voiceSpeed(asset,null,row));
    return;
  }
  const existing = voiceEdits.get(shot)?.[row];
  cutEditor.openVoice(asset, existing?.id === asset.id ? existing.ranges : undefined, (ranges,offset=0) => {
    if (segmentNarrations.get(shot)?.[row]?.id !== asset.id) return;
    const edits = voiceEdits.get(shot) ?? [];
    edits[row] = {id:asset.id,ranges,offset,speed:voiceSpeed(asset,shot,row)};
    voiceEdits.set(shot, edits);
    renderLists();
  },existing?.id===asset.id ? existing.offset : 0, voiceSpeed(asset,shot,row));
}

function segmentVoiceMatchTarget(state,index) {
  if (!state.segmented) return;
  const row=state.segments[index]?.findIndex(Boolean) ?? -1;
  if (row<0) return;
  const seconds=state.voiceDuration(index,row)+state.voiceOffset(index,row);
  if (Number.isFinite(seconds) && seconds>0) return {row,seconds};
}

async function matchNarrationDuration(shot,clip) {
  if (operation || mode!=='montage') return;
  const state=timelineState();
  if (!state.segmented) {say('请先选择分段式口播。');return;}
  if (shot && (!shots.includes(shot) || (clip && !shot.includes(clip)))) return;
  let changed=0, matched=0, withoutVoice=0, empty=0, rejected=0, protectedCount=0, firstError;
  const pending=[], pendingGroups=[];
  const layout=window.draftTimeline.timing(state,window.candidatePlaybackSeconds,id=>editAssets.get(id),selected);
  const groupIndices=shot ? [shots.indexOf(shot)] : shots.keys();
  for (const index of groupIndices) {
    const group=shots[index], target=segmentVoiceMatchTarget(state,index);
    if (!group.length) {empty++;continue;}
    if (!target) {withoutVoice++;continue;}
    const lanes=window.candidateVideoLanes(group);
    const handledGroups=new Set();
    for (const candidate of clip ? [clip] : group) {
      if(videoLocked(group,candidate)) continue;
      const lane=lanes[group.indexOf(candidate)];
      const members=candidate.videoGroup ? window.laneBoxMembers(group,candidate,lane) : [];
      if(members.length>1) {
        const key=lane+'/'+candidate.videoGroup;
        if(handledGroups.has(key)) continue;
        handledGroups.add(key);
        try {
          if(members.every(m=>m.speedMode==='manual')) { protectedCount+=members.length; continue; }
          const joinPlan=await planJoinedBox(group,[],lane,{...layout,joinClip:members[0],boxStart:layout.starts[index],boxSpan:target.seconds},{explicit:true});
          if(joinPlan===null) {say(window.editorMessages.videoSpeed.cancelled);return;}
          pendingGroups.push({group,members,joinPlan});
        } catch(error) {
          rejected++;
          firstError ??= error.message;
        }
        continue;
      }
      try {
        if(candidate.speedMode==='manual') { protectedCount++; continue; }
        const decision=candidate.asset.kind==='image' ? undefined : await decideCandidateSpeed(candidate,target.seconds,group,{explicit:true});
        if(decision===null) {say(window.editorMessages.videoSpeed.cancelled);return;}
        pending.push({group,candidate,seconds:target.seconds,decision});
      } catch (error) {
        rejected++;
        firstError ??= error.message;
      }
    }
  }
  for(const {group,members,joinPlan} of pendingGroups) {
    if(!shots.includes(group) || members.some(m=>!group.includes(m)) || videoLocked(group,members[0])) continue;
    try {
      if(commitJoinedBox(joinPlan)) changed++;
      matched+=members.length;
    } catch(error) {rejected++;firstError ??= error.message;}
  }
  for(const {group,candidate,seconds,decision} of pending) {
    if(!shots.includes(group) || !group.includes(candidate) || videoLocked(group,candidate)) continue;
    try {
      if(window.voiceAlignment.matchCandidateDuration(candidate,seconds,decision)) changed++;
      matched++;
    } catch(error) {rejected++;firstError ??= error.message;}
  }
  if (changed) {
    if(selected && (pending.some(row=>row.candidate===selected) || pendingGroups.some(row=>row.members.includes(selected)))) preview(selected,'轨道预览');
    renderLists();
  }
  const target=shot && segmentVoiceMatchTarget(state,shots.indexOf(shot));
  const status=[`已匹配 ${matched} 条候选`];
  if (target) status.push(`口播轨 ${target.row+1} · 目标 ${target.seconds.toFixed(2)} 秒`);
  if (protectedCount) status.push(window.editorMessages.videoSpeed.protectedCount(protectedCount));
  if (withoutVoice) status.push(`${withoutVoice} 个分镜缺少口播`);
  if (empty) status.push(`跳过 ${empty} 个空分镜`);
  if (rejected) status.push(`${rejected} 条候选无法匹配，${firstError}`);
  say(status.join(' · '));
}

bindWorkbenchButton('match-all-voice-duration', ()=>matchNarrationDuration());
function currentCandidateActionTarget() {
  const clip = $('#timeline-view').value === 'time' ? timeline.selectedCandidate : selected;
  const shot = clip && shots.find(group => group.includes(clip));
  if (shot && !operation && !videoLocked(shot, clip)) return { shot, clip };
}
$('#track-more-options').addEventListener('beforetoggle', event => {
  if (event.newState === 'open') $('#clip-actions').disabled = !currentCandidateActionTarget();
});
bindWorkbenchButton('clip-actions', () => {
  const target = currentCandidateActionTarget();
  if (target) timeline.openCandidateActions(target.shot, target.clip);
}, () => mode === 'montage', () => Boolean(currentCandidateActionTarget()));
// Keep a secondary click from selecting or previewing a different picture.
function isPictureLane(event) {
  if (event.target.closest('.sequence-video,#visual-track-lane')) return true;
  if (!event.target.closest('.sequence-cursor')) return false;
  return document.elementsFromPoint(event.clientX,event.clientY).some(node=>node.closest('.sequence-video'));
}
tracksPanel.addEventListener('mousedown',event=>{
  if (event.button===2 && isPictureLane(event)) event.preventDefault();
});
visualTrackLane.addEventListener('contextmenu',event=>{
  event.preventDefault();
},true);
visualTrackLane.addEventListener('keydown',event=>{
  if (event.key!=='ContextMenu' && !(event.key==='F10' && event.shiftKey)) return;
  if (operation || $('#narration-mode').value!=='segmented' || event.target.closest('input,select,textarea')) return;
  const card=event.target.closest('.shot');
  if (!card) return;
  event.preventDefault();
  const shot=shots[Number(card.dataset.shotIndex)], row=event.target.closest('.asset');
  const clip=row && shot.find(candidate=>clipRows.get(candidate)===row);
  timeline.openCardMatchMenu(shot,clip);
});
function timelineState() {
  const segments = shots.map((shot) => segmentNarrations.get(shot) ?? []);
  const whole = [{asset:narration,subtitles,follow:shots.indexOf(primaryVoiceFollow)}, ...extraWholeTracks.map((t)=>({asset:t.narration,subtitles:t.subtitles,follow:shots.indexOf(t.follow)}))];
  const segmented = $('#narration-mode').value === 'segmented';
  const captionTracks=[];
  function collectCaptionTrack(asset, imported, row, shot) {
    const entry=imported ?? narrationCaptions.get(asset?.id);
    if (!entry) return;
    const open=()=>asset ? openNarrationReview(asset,undefined,Boolean(imported),undefined,voiceSpeed(asset,shots[shot],row)) : activateInspectorTab($('#inspector-tab-subtitles'));
    function remove(original) {
      if (original) {
        const index=entry.cues.indexOf(original);
        if(index>=0) entry.cues.splice(index,1);
        if(entry.cues.length) return;
      }
      if(!imported) narrationCaptions.delete(asset.id);
      else if(row===0) subtitles=null;
      else if(extraWholeTracks[row-1]) extraWholeTracks[row-1].subtitles=null;
    }
    captionTracks.push({shot,row,entry,open,remove});
  }
  if(segmented) segments.forEach((tracks,i)=>tracks.forEach((asset,j)=>collectCaptionTrack(asset,null,j,i)));
  else whole.forEach((track,j)=>collectCaptionTrack(track.asset,track.subtitles,j,null));
  return {shots, segments, whole, ratio:$('#ratio').value, autoSpeedRange:window.videoSpeedControls.range, timelineMarkers, timelineCaptions, music, maxCandidates, musicAt:shots.indexOf(musicStartFrom), segmented, captionTracks, subtitleStyle:captionInspector.read(),
    narrationTrim:narrationTrimSettings, measuredNarration, musicMix:musicMixSettings, musicMeasurement, musicPcm,
    voiceCaption:(asset,shot,row)=>(shot==null ? whole[row]?.subtitles : null) ?? narrationCaptions.get(asset?.id),
    segmentNarrationSelection:$('#segment-narration-selection').value,
    trackControls:monitoredTrackControls(),
    keepAudio:$('#keep-audio').checked,
    voiceSpeed, musicSpeed:(asset)=>musicSpeeds.get(asset?.id) ?? 1,
    musicVolume:(asset)=>volumeOverrides.find((r)=>r.kind==='music' && r.id===asset.id)?.value ?? $('#music-volume').valueAsNumber,
    voiceVolume:(asset,shot,row)=>{
      const override=volumeOverrides.find((r)=>r.id===asset.id && (shot ? r.kind==='segment' && r.owner===shot && r.track===row
        : r.kind==='whole' && r.owner===(row ? extraWholeTracks[row-1] : undefined)));
      return override?.value ?? $('#narration-volume').valueAsNumber;
    },
    voiceRanges:(shot,row)=>{const edit=voiceEdits.get(shot)?.[row];return edit?.id===segmentNarrations.get(shot)?.[row]?.id ? edit?.ranges : undefined;},
    voiceAlignment:$('#voice-alignment').value, fps:Number($('#fps').value),
    settings:shots.map((shot)=>shotProperties.get(shot)), muted:mutedVideoTracks, priority:$('#priority').value, selected, pack:packaging.forShots(shots),
    voiceOffset:(i,j)=>{const e=voiceEdits.get(shots[i])?.[j];return e && e.id===segments[i]?.[j]?.id ? e.offset || 0 : 0;},
    voiceDuration:(i,j)=>{const asset=segments[i]?.[j];const edit=voiceEdits.get(shots[i])?.[j];const length=asset && edit?.id===asset.id && edit.ranges ? edit.ranges.reduce((sum,r)=>sum+r.end-r.start,0) : asset?.duration;
      return asset ? length/voiceSpeed(asset,shots[i],j) : undefined;}};
}
function appearanceOptions(asset) {
  return {asset,ratio:$('#ratio').value,assetFor:(id)=>editAssets.get(id),
    luts:()=>[...editAssets.values()].filter((a)=>a.kind==='lut'),
    pickLut:async()=>{const item=await api.pickLut();if(item)editAssets.set(item.id,item);return item;},
    pickBackground:(done)=>pick('visual',maxCandidates,(assets)=>done(assets)),
    generateBackground:async(prompt,reference)=>{const result=await api.runCreative({action:'cover',prompt,ratio:$('#ratio').value,...(reference&&{imageId:reference})});if(result.asset)editAssets.set(result.asset.id,result.asset);return result.asset;}};
}
function serializeLevels(){
  return volumeOverrides.flatMap(({owner,kind,id,track,value})=>{
    if(kind==='music')return music.some(a=>a.id===id)?[{kind,id,value}]:[];
    if(kind==='segment'){
      const shot=shots.indexOf(owner);
      return shot>=0&&segmentNarrations.get(owner)?.[track]?.id===id?[{kind,id,track,shot,value}]:[];
    }
    const index=owner?extraWholeTracks.indexOf(owner)+1:0;
    const asset=owner?owner.narration:narration;
    return (!owner||index>0)&&asset?.id===id?[{kind,id,track:index,value}]:[];
  });
}
function batchLevelRows(kind){
  const rows=[];
  const audioRow=(category,owner,track,asset,shot,lane,title,base)=>{
    if(!asset)return;
    const matches=r=>r.kind===category&&r.id===asset.id&&r.owner===owner&&(category!=='segment'||r.track===track);
    rows.push({title:title+' · '+asset.name,lane,shot,value:volumeOverrides.find(matches)?.value??base,
      set(value){volumeOverrides=volumeOverrides.filter(r=>!matches(r));volumeOverrides.push({kind:category,id:asset.id,owner,track,value});}});
  };
  if(kind==='video')shots.forEach((shot,i)=>{
    const lanes=window.candidateVideoLanes(shot);
    shot.forEach((clip,j)=>{if(clip.asset.kind==='video'&&clip.asset.hasAudio)rows.push({title:shotLabel(i)+' · '+clip.asset.name,lane:'video'+lanes[j],shot,active:clip===selected,value:clip.volume??100,set:v=>{clip.volume=v;}});});
  });
  if(kind==='music')music.forEach((asset,i)=>audioRow('music',undefined,undefined,asset,null,'music'+i,'音乐 '+(i+1),$('#music-volume').valueAsNumber));
  if(kind==='voice'){
    const base=$('#narration-volume').valueAsNumber;
    if($('#narration-mode').value==='segmented')shots.forEach((shot,i)=>(segmentNarrations.get(shot)??[]).forEach((asset,j)=>audioRow('segment',shot,j,asset,shot,'voice'+j,shotLabel(i)+' / 口播 '+(j+1),base)));
    else [undefined,...extraWholeTracks].forEach((track,i)=>audioRow('whole',track,i,track?track.narration:narration,null,'voice'+i,'整段口播 '+(i+1),base));
  }
  if(kind==='sound'){
    const pack=packaging.forShots(shots);
    function visit(items,title,shot){
      (items??[]).forEach((item,i)=>{
        if(Array.isArray(item)){visit(item,title+' '+(i+1),shot);return;}
        if(item?.kind==='sound')rows.push({title:title+' · '+(editAssets.get(item.id)?.name??'音效'),shot,lane:title+' / '+(item.laneId??i),value:item.volume??100,set:v=>{item.volume=v;}});
      });
    }
    visit(pack.global,'全局');visit(pack.composites,'复合');visit(pack.wholeNarration,'整段口播');
    shots.forEach((shot,i)=>{visit(pack.segmentNarration[i],shotLabel(i)+' / 口播',shot);shot.forEach((clip,j)=>visit(clip.layers,shotLabel(i)+' / 候选 '+(j+1),shot));});
  }
  return rows;
}
const batchEditor = window.mountBatchEdit({
  material:$('#rename-materials'),outputs:$('#rename-outputs'),warn:materialMessage,changed:renderLists,levels:batchLevelRows,
  async materials(){
    if(operation)return [];const items=[...selectedMaterials.values()];
    const assets=await Promise.all(items.map(item=>item.clip?.asset??api.loadMaterialFile(item.id)));
    for(const [i,asset] of assets.entries()){
      if(!sourceNames.has(asset.id))sourceNames.set(asset.id,asset.name);
      if(!editAssets.has(asset.id))editAssets.set(asset.id,asset);
      for(const folder of materialFolderPath){const file=(folder.files ?? folderTree.files.get(folder.id))?.find(f=>f.id===items[i].id);if(file)file.assetId=asset.id;}
    }
    return [...new Set(assets.map(a=>a.id))].map(id=>editAssets.get(id));
  },
  alias(items,names){
    items.forEach((asset,i)=>{asset.name=names[i];materialAliases.set(asset.id,{id:asset.id,kind:asset.kind,name:asset.name});});
    renderLists();
  },
  works:()=>[...$('#history-list').querySelectorAll('input:checked')].map(check=>({path:check.value,name:check.parentElement.querySelector('strong').textContent})),
  async renameWorks(items,prefix){
    const result=await api.renameOutputs(items.map(i=>i.path),prefix);
    await refreshHistory();
    for(const change of result.changes)for(const li of document.querySelectorAll('#results li'))if(li.dataset.file===change.from){
      li.dataset.file=change.to;li.firstChild.textContent=change.name;
    }
    if(result.retained.length)$('#history-status').textContent='新名称已保存，部分旧文件正在使用，仍保留在原目录。';
  },
});
$('#music-volume').addEventListener('input',()=>{volumeOverrides=volumeOverrides.filter(r=>r.kind!=='music');updateControls();});
$('#narration-volume').addEventListener('input',()=>{volumeOverrides=volumeOverrides.filter(r=>r.kind==='music');updateControls();});
function editAppearance(clip) {
  if(!clip || operation)return;
  const shot=shots.find((row)=>row.includes(clip)); if(!shot)return;
  window.editVisualStyle({...appearanceOptions(clip.asset),initial:clip.look??{},start:clip.start,end:clip.end,
    trim:clip.asset.kind==='video',scopes:{clip:'当前片段',shot:'当前分镜',all:'全部分镜'},
    apply:async(style,scope,keys)=>{
      const targets=scope==='clip'?[clip]:scope==='shot'?shot:shots.flat();
      const updates=targets.map((item)=>{
        const next={...(item.look??{})};
        for(const key of keys){
          if((key==='head'||key==='tail') && item.asset.kind!=='video')continue;
          if(style[key]===undefined)delete next[key];else next[key]=structuredClone(style[key]);
        }
        if(next.background?.kind==='media' && !next.background.ids.length)throw Error('请选择至少一个背景素材。');
        if(next.effects?.some((e)=>e.end!==null && e.end<=e.start))throw Error('特效出点须晚于入点。');
        const seconds=item.ranges?.reduce((s,r)=>s+r.end-r.start,0)??item.end-item.start;
        if((next.head??0)+(next.tail??0)>seconds-.1+1e-7)throw Error(item.asset.name+' 去除片头片尾后不足 0.1 秒。');
        return next;
      });
      const decisions=[];
      for(const [i,item] of targets.entries()) {
        if(item.look?.head===updates[i].head && item.look?.tail===updates[i].tail) continue;
        const span=item.matchedDuration ?? item.videoWindow ?? item.videoDuration;
        if(span && (item.autoFitSpeed || item.speedMode==='auto')) {
          const owner=shots.find(group=>group.includes(item));
          const decision=await decideCandidateSpeed({...item,look:updates[i]},span,owner,{reuse:true});
          if(!decision) return false;
          decisions[i]=decision;
        }
      }
      targets.forEach((item,i)=>{
        item.look=updates[i];
        if(decisions[i]) window.applyVideoSpeedDecision(item,decisions[i]);
      });
      renderLists();
    }});
}
bindWorkbenchButton('timeline-appearance', ()=>{const clip=shots.find((s)=>s.includes(selected)) ? selected : shots[0]?.[0];if(clip)editAppearance(clip);else say('请先在轨道中添加视频或图片。');});
const coverEditor = window.createCoverEditor({
  get:()=>editCover, set:(value)=>{editCover=value;renderLists();}, assetFor:(id)=>editAssets.get(id),
  selection:()=>{
    const clip = selected && editAssets.has(selected.asset.id) ? selected : shots[0]?.[0];
    return clip ? {asset:clip.asset,time:clip===selected && Number.isFinite(player.currentTime) ? player.currentTime : clip.start} : null;
  },
  detect:(id)=>api.detectSceneCuts(id),
  pickImage:(onPick)=>pick('image',1,([asset])=>{if(asset){editAssets.set(asset.id,asset);onPick(asset);}}),
});
bindWorkbenchButton('timeline-cover', ()=>{if(!operation)coverEditor.open();});

// The rendered file cuts on whole frames. Keep these boundaries in sync with
// source-edit.cjs when translating inspector trims or asset-bound captions.
function sourceEditSpans(edit) {
  const fps = edit.asset.fps > 0 ? Number(edit.asset.fps.toFixed(8)) : 30;
  let elapsed = 0, to = 0;
  return edit.ranges.map((range,index) => {
    const from = to;
    elapsed += range.end - range.start;
    let frames = Math.round(elapsed * fps);
    if (index === edit.ranges.length-1) frames = Math.max(frames,Math.ceil(.1*fps-1e-8));
    to = frames / fps;
    return { range, from, to };
  });
}

function transferCutInterval(start, end, span, toOriginal) {
  const {range, from, to} = span;
  const a = toOriginal ? from : range.start, b = toOriginal ? to : range.end;
  const c = toOriginal ? range.start : from, d = toOriginal ? range.end : to;
  const left = Math.max(start, a), right = Math.min(end, b);
  if (right - left < 1e-8 || b <= a || d <= c) return;
  const project = t => range.reverse ? d - (t-a)/(b-a)*(d-c) : c + (t-a)/(b-a)*(d-c);
  const one = project(left), two = project(right);
  return {start:Math.min(one,two), end:Math.max(one,two), skipped:left-start};
}

function sourceRangesForClip(clip) {
  const parts = clip.ranges ?? [{start:clip.start,end:clip.end}];
  if (!clip.sourceEdit) return parts;
  const spans = sourceEditSpans(clip.sourceEdit);
  const fullEnd = spans.at(-1).to;
  if (parts.length === 1 && parts[0].start === 0 && parts[0].end >= Math.min(clip.asset.duration, fullEnd) - 1e-7)
    return clip.sourceEdit.ranges;
  const pieces = [];
  for (const part of parts) {
    for (const span of spans) {
      const interval = transferCutInterval(part.start, part.end, span, true);
      if (!interval) continue;
      if (pieces.length >= 2000) throw Error('主轨选区与原始剪点交叠后超过 2000 段，请先缩小主轨选区。');
      pieces.push({...span.range,start:interval.start,end:interval.end});
    }
  }
  return pieces;
}

function remapCutItems(items, edit, toOriginal, limit) {
  if (!edit) return items;
  const result = [];
  for (const span of sourceEditSpans(edit)) {
    for (const item of items) {
      const interval = transferCutInterval(item.start, item.end, span, toOriginal);
      if (!interval) continue;
      if (result.length >= limit) throw Error('裁剪后的字幕或包装条目超过工程容量。');
      const {start,end,skipped} = interval;
      const next = {...item,start,end};
      if (item.words) {
        next.words = item.words.flatMap(word => {
          const clock = transferCutInterval(word.start/1000, word.end/1000, span, toOriginal);
          if (!clock) return [];
          const from = Math.round(clock.start*1000), until = Math.round(clock.end*1000);
          return until > from ? [{...word,start:from,end:until}] : [];
        }).sort((a,b)=>a.start-b.start);
      }
      if (skipped && (item.kind === 'pip' || item.kind === 'sound')) next.mediaOffset = (item.mediaOffset ?? 0) + skipped*(item.speed ?? 1);
      result.push(next);
    }
  }
  return result.sort((a,b)=>a.start-b.start);
}

function sourceEditAnnotations(clip, nextEdit, nextStart) {
  const oldRanges = clip.sourceEdit?.ranges, nextRanges = nextEdit?.ranges;
  if (nextStart === clip.start && oldRanges?.length === nextRanges?.length &&
      (!oldRanges || oldRanges.every((r,i) => r.start===nextRanges[i].start && r.end===nextRanges[i].end && Boolean(r.reverse)===Boolean(nextRanges[i].reverse))))
    return {};
  const map = (items,limit) => remapCutItems(remapCutItems(items,clip.sourceEdit,true,limit),nextEdit,false,limit);
  const updates = {};
  if (clip.videoSubtitles && (clip.sourceEdit || nextEdit)) {
    const source = clip.videoSubtitles.cues.map(c => ({...c,start:c.start/1000,end:c.end/1000}));
    const cues = map(source,2000).map(c => ({...c,start:Math.round(c.start*1000),end:Math.round(c.end*1000)})).filter(c => c.end>c.start);
    updates.videoSubtitles = cues.length ? {...clip.videoSubtitles,cues} : undefined;
  }
  if (clip.layers?.length) {
    const absolute = clip.layers.map(item => ({...item,start:(item.start ?? 0)+clip.start,end:item.end==null ? Infinity : item.end+clip.start}));
    updates.layers = map(absolute,1000).filter(item => item.end>nextStart).map(item => ({
      ...item, start:Math.max(0,item.start-nextStart), end:Number.isFinite(item.end) ? item.end-nextStart : null,
    }));
  }
  return updates;
}

function createSourceCommit(clip, sessionActive) {
  const owner = shots.find(shot => shot.includes(clip));
  const scope = subprojects.active;
  const original = JSON.stringify(serializeClip(clip));
  function check() {
    if (!sessionActive() || mode !== 'montage' || operation || !owner || !shots.includes(owner) || !owner.includes(clip) ||
        scope !== subprojects.active || videoLocked(owner,clip) || !$('#timeline-cut-editor').checkVisibility() ||
        JSON.stringify(serializeClip(clip)) !== original)
      throw Error('片段、轨道或工程状态已变化，请重新打开片段剪辑。');
  }
  return async (ranges, speed = clip.speed ?? 1, autoFitSpeed = false, signal) => {
    check();
    if (!Number.isFinite(speed) || speed < window.minVideoSpeed || speed > Number.MAX_SAFE_INTEGER)
      throw Error('片段播放速度无效，请重新选择倍速。');
    const sameRanges=window.sameEditSnapshot(ranges,sourceRangesForClip(clip));
    const slot=clip.videoWindow ?? (clip.videoFit==='hold' ? clip.videoDuration : undefined);
    const target=clip.matchedDuration ?? slot;
    const originalAuto=Boolean(target && clip.speedMode!=='legacy' && clip.speedMode!=='manual' && (clip.autoFitSpeed || clip.speedMode==='auto'));
    const speedChanged=speed!==(clip.speed ?? 1) || autoFitSpeed!==originalAuto;
    let decision;
    if(autoFitSpeed && target) {
      const view={...clip,ranges,speedMode:'auto'};
      decision=await decideCandidateSpeed(view,target,owner,{reuse:originalAuto});
      signal?.throwIfAborted(); check();
      if(!decision) return null;
    }
    function applyRate() {
      if(decision) {
        clip.speedMode='auto';
        window.applyVideoSpeedDecision(clip,decision);
        if(slot && !clip.matchedDuration) clip.autoFitSpeed=true;
      } else if(speedChanged) lockCandidateSpeed(clip,speed);
      else if(!sameRanges) delete clip.matchedDuration;
    }
    // A rate-only edit can reuse even a trimmed reverse/crop render and its source mapping.
    if (sameRanges) {
      if (speedChanged || (decision && decision.strategy!==clip.speedOverflow)) {
        applyRate();
        preview(clip,'轨道预览'); renderLists();
      }
      return true;
    }
    const source = originalMaterial(clip);
    // A subsequent inspector trim can leave a sub-0.1s edge of an earlier cut.
    // The ordinary candidate format cannot represent that edge; the source recipe can.
    const render = ranges.some(r => r.reverse || r.mirror || r.rotation || r.crop || r.end-r.start < .1-1e-7);
    const nextEdit = render ? {asset:source, ranges} : undefined;
    const prepared = render ? await api.prepareSourceEdit(source.id,ranges) : undefined;
    // A cancelled apply can finish while the same editor already has a new draft.
    signal?.throwIfAborted();
    check();
    const start = render ? 0 : Math.min(...ranges.map(r => r.start));
    const end = render ? Math.min(prepared.duration,sourceEditSpans(nextEdit).at(-1).to) : Math.max(...ranges.map(r => r.end));
    const annotations = sourceEditAnnotations(clip,nextEdit,start);
    if (render) editAssets.set(prepared.id,prepared);
    Object.assign(clip,annotations,{start,end,asset:render ? namedRender(prepared,source) : source});
    if (render) { clip.sourceEdit=nextEdit; delete clip.ranges; }
    else { clip.ranges=ranges; delete clip.sourceEdit; }
    const lanes = window.candidateVideoLanes(owner), lane = lanes[owner.indexOf(clip)];
    const boxMembers = autoFitSpeed && clip.videoGroup ? window.laneBoxMembers(owner, clip, lane) : [];
    if (boxMembers.length > 1) {
      const boxSlot = shotVideoSlot(owner);
      const joinPlan = boxSlot && await planJoinedBox(owner, [], lane, { ...boxSlot, joinClip: clip });
      if (joinPlan) commitJoinedBox(joinPlan);
      else applyRate();
    } else {
      applyRate();
    }
    preview(clip,'轨道预览'); renderLists();
    return true;
  };
}

cutEditor = window.createCutTrackEditor({
  container: $('#timeline-cut-editor'), getSceneCuts:()=>sceneCuts, getShots:()=>shots.map((_,i)=>({name:shotLabel(i)})),
  mountMonitor: playerTools.mountCutMonitor,
  getEditSnap:clip=>timeline.editControls.sourceSnap(clip),
  previewProxy:asset=>previewProxy(asset,usePreviewProxy(asset,true)),
  retimedPreview:async(asset,rate)=>{
    const original=!usePreviewProxy(asset,true);
    const url=await api.retimedPreview(asset.id,{rate,fps:Number($('#fps').value),original});
    return url ? {url,rate,original} : null;
  },
  setSceneCuts:(records)=>{sceneCuts=records;renderLists();},
  sourceRanges:sourceRangesForClip,
  prepareSourceEdit:(asset,ranges)=>api.prepareSourceEdit(asset.id,ranges),
  createCommit:createSourceCommit,
  addCandidate:async(index,asset,range,targetLane,videoSlot,dropped)=>{
    if(operation || (index<0 || !shots[index] ? shots.length>=maxShots : shots[index].length>=maxCandidates)) return false;
    const shot=shots[index] ?? [];
    const clip={...candidate(asset),...range};
    if(dropped) {
      if(videoSlot?.joinClip && shots[index]) {
        const joinPlan=await planJoinedBox(shot,[clip],targetLane,videoSlot);
        if(!joinPlan) return false;
        editAssets.set(asset.id,asset);
        commitJoinedBox(joinPlan);
        return true;
      }
      const slot=videoSlot ?? shotVideoSlot(shot);
      if(!await fitDroppedClips([clip],shot,slot)) return false;
      if(slot && !videoSlot) {
        appendVideoClips(shot,[clip],targetLane);
        preserveShotWidths(slot.widths,clip);
      } else appendVideoClips(shot,[clip],targetLane,videoSlot);
    } else appendVideoClips(shot,[clip],targetLane,videoSlot);
    if(!shots[index]) shots.push(shot);
    editAssets.set(asset.id,asset);
    return true;
  },
});
timeline = window.mountEditTimeline($('#timeline-clock'), {
  musicBus:playerTools.musicBus,
  previewHandoff, previewSource:timelinePreviewSource,
  draftPlaybackChanged:()=>{syncTimelinePlayButton(); playerTools.sync();},
  draftTick:()=>playerTools.updatePosition(),
  toggleTrackControl,
  toggleClipMute(clip) {
    if (clip.sourceMuted) delete clip.sourceMuted;
    else clip.sourceMuted = true;
    updateTrackMonitoring();
  },
  removeClip:removeTrackCandidate,removeMusic:removeMusicTrack,
  selectionChanged:(count)=>{
    const summary=$('#timeline-selection-count');
    summary.hidden=!count;summary.textContent=count ? `已选 ${count} 项` : '';
    const shot=trackShot();
    $('#track-delete').disabled=Boolean(operation) || (!count && (!shot || videoLocked(shot,selected)));
  },
  removeVoice:({asset,shot,row})=>{
    if(shot) {
      const tracks=segmentNarrations.get(shot);
      if(tracks?.[row]===asset) tracks[row]=null;
      const edits=voiceEdits.get(shot);
      if(edits) delete edits[row];
    } else if(row===0 && narration===asset) narration=null;
    else if(extraWholeTracks[row-1]?.narration===asset) extraWholeTracks[row-1].narration=null;
  },
  afterRemove:finishTrackRemoval,
  pause:playerTools.pause, seekPending:()=>Boolean(pendingTimelineSeek || proxyResume || player.seeking),
  isMonitoringTimeline:()=>!playerTools.monitoringCut && (!selected || trackShot() || timeline?.draftState() || selected===previewBatch?.current?.clip),
  isComposition:(clip)=>Boolean(clip && previewBatch?.current?.clip===clip),
  seekComposition:(time)=>{
    if(!selected || selected!==previewBatch?.current?.clip) return false;
    seekTimelineVideo(selected,time);
    return true;
  },
  appearance:editAppearance,layerAppearance:(asset,look,apply)=>window.editVisualStyle({...appearanceOptions(asset),initial:look??{},apply}),
  captureCover:(clip)=>coverEditor.capture(clip.asset,selected===clip && Number.isFinite(player.currentTime)?player.currentTime:clip.start),
  firstCover:()=>coverEditor.firstShot(),
  recognize:(asset)=>api.recognizeSpeech(asset.id),importSrt:()=>api.pickSubtitles(),cancelRecognition:()=>api.cancel(),
  captions:editVideoCaptions,slices:(asset)=>cutEditor.openSlices(asset),
  playbackStatus:message=>{ $('#timeline-playback-status').textContent=message; },
  state:timelineState, busy:()=>Boolean(operation), thumbnail:(id,time)=>api.clipThumbnail(id,time), asset:(id)=>editAssets.get(id),
  getTimelineMarkers:()=>timelineMarkers,
  setTimelineMarkers(next) {
    if (operation) return false;
    try { timelineMarkers = window.normalizeTimelineMarkers(next, window.editorMessages.timelineMarkerErrors); }
    catch (error) { say(error.message); return false; }
    updateControls(undefined, true);
    return true;
  },
  change:renderLists, scroll:updateTrackScrollbar, zoomScroll:zoomTrackScrollbar, showZoom:showTrackZoom, setCardZoom,
  showAxis:()=>$('#track-preview-axis').checked,
  shotSettings:async(shot,value)=>{
    const slot=shotVideoSlot(shot);
    if(value.duration && value.duration!==shotProperties.get(shot)?.duration) {
      const updates=[];
      for(const clip of shot) {
        if(clip.asset.kind!=='video' || videoLocked(shot,clip) || ['manual','legacy'].includes(clip.speedMode)) continue;
        if(clip.videoDuration!==undefined && (!clip.videoFollowsShot || Math.abs(clip.videoDuration-slot.span)>1e-7)) continue;
        const decision=await decideCandidateSpeed(clip,value.duration,shot,{reuse:true});
        if(!decision) return false;
        updates.push({clip,decision});
      }
      for(const {clip,decision} of updates) {
        if(clip.videoFollowsShot) {
          clip.videoDuration=value.duration;
          if(clip.videoWindow!==undefined) clip.videoWindow=value.duration;
          clip.autoFitSpeed=true;
          delete clip.matchedDuration;
          window.applyVideoSpeedDecision(clip,decision);
        } else window.voiceAlignment.matchCandidateDuration(clip,value.duration,decision);
      }
    }
    shotProperties.set(shot,value);
  }, newShot:()=>$('#add-shot').click(),
  createAt:(i)=>{if(!operation && i>=0 && i<maxShots){while(shots.length<=i) shots.push([]);renderLists();}},
  move:moveShot, insertShot, insertShotError, notify:say, segmentVoiceMatchTarget, matchNarrationDuration,
  copyClip:(clip)=>{
    const copy=structuredClone(serializeClip(clip));
    delete copy.videoGroup;
    delete copy.autoFitSpeed;
    delete copy.videoWindow;
    delete copy.videoGaps;
    delete copy.videoLane;
    delete copy.videoStart;
    delete copy.videoFollowsShot;
    if(copy.videoFit) {
      delete copy.videoDuration;
      delete copy.videoFit;
    }
    return copy;
  }, pasteClip:(data)=>reviveClip(data,editAssets),
  candidatePlacementError,
  async placeCandidate(clip, target, source, targetClip, targetLane, videoStart, videoDuration, displayedWidths, videoSlot) {
    if (operation) return false;
    const error = candidatePlacementError(clip, target, source, targetClip, targetLane, videoStart, videoSlot);
    if (error) throw Error(error);
    const sameBoxReorder = source === target && targetClip && clip.videoGroup && clip.videoGroup === targetClip.videoGroup;
    const decisions=[];
    if (!sameBoxReorder) for(const [item,owner,destination] of [[clip,target,targetClip],[targetClip,source,clip]]) {
      if(!item || item.asset.kind!=='video' || item.speedMode==='manual' || item.speedMode==='legacy') continue;
      const width=displayedWidths?.[shots.indexOf(owner)];
      const span=destination ? destination.videoWindow ?? destination.videoDuration ?? width : videoDuration ?? videoSlot?.span ?? width;
      if(!(span>0) || (!item.autoFitSpeed && !videoSlot && videoDuration===undefined)) continue;
      const pool=owner.filter(other=>other!==destination || source===target);
      const decision=await decideCandidateSpeed(item,span,pool,{reuse:true});
      if(!decision) return false;
      decisions.push({item,owner,decision});
    }
    const stale=candidatePlacementError(clip,target,source,targetClip,targetLane,videoStart,videoSlot);
    if(stale) throw Error(stale);
    if (source === target) window.pinCandidateLanes(source);
    if (sameBoxReorder) {
      const lanes = window.candidateVideoLanes(source);
      const lane = lanes[source.indexOf(clip)];
      const members = window.laneBoxMembers(source, clip, lane);
      const prefOwner = window.candidatePreferenceOwner(source, clip);
      const groupPref = prefOwner?.batchPreference;
      const a = members.indexOf(clip), b = members.indexOf(targetClip);
      if (a >= 0 && b >= 0) {
        let cursor = members[0].videoStart ?? displayedWidths?.slice(0, shots.indexOf(source)).reduce((s, w) => s + w, 0) ?? 0;
        [members[a], members[b]] = [members[b], members[a]];
        for (const member of members) {
          member.videoStart = cursor;
          cursor += window.pictureSpan(member, displayedWidths?.[shots.indexOf(source)] ?? member.videoDuration ?? 0);
          delete member.batchPreference;
        }
        if (groupPref && groupPref !== 'normal') members[0].batchPreference = groupPref;
      }
      const sa = source.indexOf(clip), sb = source.indexOf(targetClip);
      [source[sa], source[sb]] = [source[sb], source[sa]];
      timeline.refresh();
    } else if (targetClip) {
      [clip.videoStart, targetClip.videoStart] = [targetClip.videoStart, clip.videoStart];
      [clip.videoFollowsShot, targetClip.videoFollowsShot] = [targetClip.videoFollowsShot, clip.videoFollowsShot];
      [clip.videoDuration, targetClip.videoDuration] = [targetClip.videoDuration, clip.videoDuration];
      [clip.videoFit, targetClip.videoFit] = [targetClip.videoFit, clip.videoFit];
      [clip.videoGroup, targetClip.videoGroup] = [targetClip.videoGroup, clip.videoGroup];
      [clip.videoGaps, targetClip.videoGaps] = [targetClip.videoGaps, clip.videoGaps];
      [clip.videoWindow, targetClip.videoWindow] = [targetClip.videoWindow, clip.videoWindow];
    }
    if (source === target) {
      if (!sameBoxReorder && targetClip) [clip.videoLane, targetClip.videoLane] = [targetClip.videoLane, clip.videoLane];
      else if (!sameBoxReorder) {
        if(clip.videoLane!==targetLane) delete clip.videoGroup;
        clip.videoLane = targetLane;
        if(videoSlot?.gap) fillVideoGap(videoSlot.anchor,videoSlot.gap,clip);
        if (videoStart !== undefined) {
          clip.videoStart = videoStart;
          if (clip.autoFitSpeed || clip.videoFollowsShot!==undefined) {
            const index=shots.indexOf(target);
            const start=displayedWidths?.slice(0,index).reduce((sum,width)=>sum+width,0);
            clip.videoFollowsShot=!videoSlot?.gap && videoStart>=start-1e-7 && videoStart<start+displayedWidths?.[index]-1e-7;
          }
          if (videoDuration !== undefined) {
            delete clip.videoWindow;
            clip.videoDuration = videoDuration;
            clip.videoFit = 'hold';
          }
        }
      }
      if (source.every((item, index) => item.videoLane === index)) {
        for (const item of source) delete item.videoLane;
      }
    } else if (targetClip) {
      const from = source.indexOf(clip);
      const to = target.indexOf(targetClip);
      // Keep the lane assignments at their slots, including implicit slots in legacy projects.
      [clip.videoLane, targetClip.videoLane] = [targetClip.videoLane, clip.videoLane];
      source[from] = targetClip;
      target[to] = clip;
      // Equal serialized candidates still exchange the objects bound to the timeline cells.
      timeline.refresh();
    } else {
      if (source) {
        window.pinCandidateLanes(source);
        subprojects.removeCandidate(source, clip);
      }
      delete clip.videoLane;
      delete clip.videoGroup;
      delete clip.videoWindow;
      delete clip.videoStart;
      delete clip.videoFollowsShot;
      if (clip.videoFit) {
        delete clip.videoDuration;
        delete clip.videoFit;
      }
      appendVideoClips(target, [clip], targetLane,videoSlot);
    }
    for(const {item,owner,decision} of decisions) {
      item.autoFitSpeed=true;
      delete item.matchedDuration;
      if(item.videoFit!=='hold' && item.videoWindow===undefined) {
        const i=shots.indexOf(owner);
        const start=displayedWidths?.slice(0,i).reduce((sum,width)=>sum+width,0) ?? videoSlot?.start;
        Object.assign(item,placementIn({start:item.videoStart ?? start,span:decision.target}));
      }
      window.applyVideoSpeedDecision(item,decision);
    }
    if (videoStart !== undefined || (targetClip && (clip.videoGroup || targetClip.videoGroup || clip.autoFitSpeed || targetClip.autoFitSpeed))) preserveShotWidths(displayedWidths,clip);
    trackExpansion.get(target)?.delete('body');
    renderLists();
    return true;
  },
  copyVoice:copyTimelineVoice, pasteVoice:pasteTimelineVoice,
  joinBesideClip:(shot,clip,side='after')=>{
    if(operation || !shots.includes(shot) || !shot.includes(clip) || videoLocked(shot,clip)) return;
    const lanes=window.candidateVideoLanes(shot);
    const lane=lanes[shot.indexOf(clip)];
    const shotIndex=shots.indexOf(shot);
    const slot=shotVideoSlot(shot);
    const joinSlot=slot ? {...slot,joinClip:clip,joinSide:side} : undefined;
    if(!joinSlot) return;
    if(selectedMaterials.size) {
      addLibraryMaterials([...selectedMaterials.values()],shot,shotIndex,lane,joinSlot,true);
      return;
    }
    const remaining=maxCandidates-shot.length;
    if(remaining<=0) {say('该分镜候选数量已达上限。');return;}
    pick('visual',remaining,(assets)=>{
      if(!assets.length) return;
      const items=assets.map(asset=>({id:asset.id,kind:asset.kind,name:asset.name,clip:candidate(asset)}));
      addLibraryMaterials(items,shot,shotIndex,lane,joinSlot,true);
    });
  },
  importShot:(shot,i)=>shot ? importCandidates(shot) : pick('visual',maxCandidates,(assets)=>{
    if(!assets.length) return;
    while(shots.length<=i) shots.push([]);
    shots[i].push(...assets.map(candidate));preview(shots[i][0],'轨道预览');
  }), preview:(clip)=>preview(clip,'轨道预览'),
  cut:openCandidateCut, scenes:(asset)=>cutEditor.openScenes(asset), dropScene:(event,i,lane,slot)=>cutEditor.dropScene(event,shots[i] ? i : -1,lane,slot),
  mute:setVisualTrackMuted, toggleClip:(clip)=>setCandidateEnabled(clip,clip.enabled===false),
  setBatchPreference:(shot,clip,value)=>{
    if (operation || !shot.includes(clip) || videoLocked(shot,clip)) return;
    if (window.batchVariations.normalizePreference(value)==='normal') delete clip.batchPreference;
    else clip.batchPreference=value;
    renderLists();
  },
  clear:()=>{clearPreview();activateInspectorTab($('#inspector-tab-visual'));},
  pick:(kind,done)=>pick(kind,1,([asset])=>{if(asset) done(asset);}),
  cutout:cutoutAsset, cutoutCandidate, editCandidateMotion,
  voice:(voice)=>{activateInspectorTab($('#inspector-tab-narration'));if(!voice.shot){$('#voice-follow-track').value=String(voice.row);syncVoiceFollow();}}, editVoice:openTimelineVoice,
  music:()=>activateInspectorTab($('#inspector-tab-music')),
  setVoiceSpeed, setMusicSpeed:(asset,speed)=>{if(speed===1) musicSpeeds.delete(asset.id);else musicSpeeds.set(asset.id,speed);},
  seek:(clip,time)=>{
    if(selected!==clip || $('#preview-heading').textContent!=='轨道预览') preview(clip,'轨道预览');
    if(clip.asset.kind==='video') seekTimelineVideo(clip,trackPreviewClock?.sourceAt(time) ?? clip.start);
    else playerTools.seek(clip.start+(clip.look?.head ?? 0)+time*(clip.speed || 1));
  },
});
function setTrackView() {
  if ($('#timeline-view').value === 'cards') showTrackZoom(Number(shotViewport.dataset.zoom || 3), 5);
  if($('#timeline-view').value!=='time') timeline.clearSelection();
  $('#timeline-tracks-panel').dataset.view=$('#timeline-view').value;
  $('#timeline-clock').hidden=$('#timeline-view').value!=='time';
  timeline.refresh();updateTrackScrollbar();
}
$('#timeline-view').addEventListener('change',setTrackView);
document.addEventListener('pointerdown',(event)=>{
  if(timeline.selectionCount && !event.target.closest('#timeline-clock,.track-toolbar,#timeline-view-actions,#command-palette-entry,dialog:modal,#video-track-menu')) timeline.clearSelection();
},true);
$('#shots').addEventListener('keydown',(event)=>{
  if (event.key !== 'Delete' || operation || event.target.closest('input,select,textarea,[contenteditable="true"]')) return;
  const row=event.target.closest('.asset,.segment-narration-track');
  const remove=row?.querySelector('.remove-asset,.remove-segment-narration');
  if(remove && !remove.hidden && !remove.disabled) {event.preventDefault();remove.click();}
});
function syncTimelinePlayButton() {
  const button=$('#timeline-play');
  const playing=Boolean(timeline?.isDraftPlaying());
  const draft=timeline?.draftState(), status=$('#timeline-shuttle-status');
  status.hidden=!draft?.shuttling;
  status.textContent=draft?.shuttling ? window.editorMessages.shuttleStatus(draft.rate) : '';
  if (button.ariaPressed !== String(playing)) {
    button.ariaPressed = String(playing);
    document.body.toggleAttribute('data-timeline-playing', playing);
  }
  const title=playing ? window.editorMessages.commandTitles['pause-timeline'] : commandRegistry.get('play-timeline').title;
  presentEditorCommand(button,'play-timeline',{title});
}
function toggleTimelinePlayback(direction) {
  if(operation || mode!=='montage') return;
  if (playerTools.monitoringCut) { say('请先应用或取消片段剪辑，再播放时间线。'); return; }
  materialPreviewRequest++;
  if(proxyResume) proxyResume.playing=false;
  playerTools.pause();
  return timeline.toggleDraftPlayback(direction);
}

player.addEventListener('play',()=>{if(!player.paused) timeline?.stopDraftPlayback();syncTimelinePlayButton();});
player.addEventListener('pause',syncTimelinePlayButton);
const editorWorkspace = $('#editor-workspace');
let pointerActivatedControl = false, playbackSpaceHeld = false;
// Track the input method because a track command can rebuild and refocus its button.
document.addEventListener('pointerdown', ({target, button}) => {
  const control = target.closest('label')?.control ?? target.closest('button, input, [role="tab"]');
  pointerActivatedControl = button === 0 && editorWorkspace.contains(control)
    && control.matches('button, input[type="checkbox"], input[type="radio"], [role="tab"]');
}, true);
document.addEventListener('keydown', event => {
  if (event.key !== ' ') pointerActivatedControl = false;
}, true);
document.addEventListener('keydown', event => {
  const target = event.target;
  if (event.key !== ' ' || mode !== 'montage' || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || (target !== document.body && !editorWorkspace.contains(target)) || target.isContentEditable
    || target.closest('textarea, select, [role="textbox"], input:not([type="checkbox"]):not([type="radio"])')
    || (!pointerActivatedControl && target.closest('button, input, [role="tab"]') && !target.closest('#timeline-clock .sequence-block'))
    || target.closest('a, [role="separator"], dialog, audio[controls], video[controls], .material-tile')
    || document.querySelector('dialog[open], :popover-open:not(#player-pane):not(#player-more-menu), .app-frame[data-navigation="floating"]')) return;
  event.preventDefault();
  playbackSpaceHeld = true;
  if (event.repeat || operation) return;
  if (target.closest('#timeline-cut-editor') && cutEditor.toggleLocalPlayback()) return;
  if (!playerTools.monitoringCut && target.closest('#timeline-tracks-panel, .track-toolbar, #timeline-view-actions')) commandRegistry.execute('play-timeline');
  else void playerTools.togglePlay();
});
document.addEventListener('keyup', event => {
  if (event.key !== ' ' || !playbackSpaceHeld) return;
  playbackSpaceHeld = false;
  event.preventDefault();
});
window.addEventListener('blur', () => { pointerActivatedControl = false; playbackSpaceHeld = false; });
$('#timeline-clock').addEventListener('pointerdown',(event)=>{
  if(event.button===0 && !event.target.closest('button,input,select,textarea')) $('#timeline-clock').focus({preventScroll:true});
},true);
$('#timeline-more-menu').addEventListener('click',(event)=>{if(event.target.closest('button') && $('#timeline-more-menu').matches(':popover-open')) $('#timeline-more-menu').hidePopover();});
bindWorkbenchButton('timeline-text-groups', ()=>timeline.textSettings());
bindWorkbenchButton('timeline-scenes', ()=>{
  if (selected?.asset.kind==='video' && $('#preview-heading').textContent!=='成片预览') {
    editAssets.set(selected.asset.id,selected.asset);cutEditor.openScenes(selected.asset);
  } else pick('video',1,([asset])=>{if(asset) cutEditor.openScenes(asset);});
});
trackZoom.addEventListener('input', () => {
  if ($('#timeline-view').value === 'time') timeline.zoom(trackZoom.valueAsNumber);
  else timeline.zoomFromCards(trackZoom.valueAsNumber);
  updateTrackScrollbar();
});
for (const viewport of [$('#timeline-clock'), shotViewport]) {
  bindWheelZoom(viewport, (levelAfter, event) => {
    const level = levelAfter(trackZoom.valueAsNumber,Number(trackZoom.min),Number(trackZoom.max));
    if (level === trackZoom.valueAsNumber) return;
    const cards = viewport === shotViewport;
    let anchorCard, anchorX, fraction;
    if (cards && visualTrackLane.children.length > 1) {
      const columns = visualTrackLane.children;
      const first = columns[1].getBoundingClientRect();
      const stride = columns[2] ? columns[2].getBoundingClientRect().left - first.left : first.width;
      anchorX = Math.max(event.clientX, columns[0].getBoundingClientRect().right);
      const index = Math.max(0, Math.min(columns.length - 2, Math.floor((anchorX - first.left) / stride)));
      anchorCard = columns[index + 1];
      const box = anchorCard.getBoundingClientRect();
      fraction = (anchorX - box.left) / box.width;
    }
    trackZoom.valueAsNumber = level;
    if (cards) timeline.zoomFromCards(level);
    else timeline.zoom(level, event.clientX,true);
    if (anchorCard) {
      const box = anchorCard.getBoundingClientRect();
      viewport.scrollLeft += box.left + fraction * box.width - anchorX;
    }
    if (cards) updateTrackScrollbar();
  });
}
function resolveTimelinePanViewport(event) {
  const cut = event.target?.closest?.('#timeline-cut-editor');
  if (cut && !cut.hidden) {
    let node = event.target;
    while (node && node !== cut.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'hidden') return node;
      node = node.parentElement;
    }
  }
  return activeTrackViewport();
}
bindWheelPan($('#timeline-tracks-panel'), resolveTimelinePanViewport, (viewport) => {
  if (viewport === activeTrackViewport()) updateTrackScrollbar();
});
bindWheelPan(trackScrollbar, () => activeTrackViewport(), updateTrackScrollbar);
bindWorkbenchButton('timeline-fit', () => timeline.fit());
$('#track-height').addEventListener('change',()=>timeline.setHeight($('#track-height').value));
$('#track-preview-axis').addEventListener('change',()=>timeline.refresh());
player.addEventListener('timeupdate',()=>{if(selected?.asset.kind!=='image') timeline.syncPlayer(selected,player.currentTime);});
setTrackView();
function bringScriptTextGroups() {
  const pack=packaging.forShots(shots);
  let count=0;
  const signatures=new Set(pack.textGroups.map((group)=>JSON.stringify((group[0] ?? []).map((layer)=>layer.text))));
  for(const row of attachedScript?.textGroups ?? []) {
    const lines=row.dialogue.split(/\r?\n/).map((line)=>line.trim()).filter(Boolean);
    for(let i=0;i<lines.length && pack.textGroups.length<250;i+=8) {
      const group=lines.slice(i,i+8),key=JSON.stringify(group);
      if(signatures.has(key)) continue;
      signatures.add(key);count++;
      pack.textGroups.push([group.map((text,j)=>({kind:'text',text,start:0,end:null,x:.5,y:.28+.55*(j+1)/(group.length+1),scale:1,fontSize:48,color:'#ffffff'}))]);
    }
  }
  if(count) renderLists();
  return count;
}
const editorTextTools=window.mountEditorTextTools({
  busy:()=>Boolean(operation),editingScript:()=>mode==='script',getConfig:()=>mode==='script' ? {script:scriptWorkspace.getModel()} : montageConfig(),
  currentShotIndex:()=>shots.indexOf(trackShot()), manualNarrationCaption,
  apply:(config)=>{if(mode==='script') scriptWorkspace.restore(config.script);else {restoreProject({name:projectName,config},{retainHistory:true});updateControls();}},
  importGroups:bringScriptTextGroups,
});
bindWorkbenchButton('timeline-text-tools', editorTextTools.open, () => ['script','montage'].includes(mode));
window.addEventListener('keydown',(e)=>{if(!e.defaultPrevented && !document.querySelector('dialog:modal') && (e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='f' && ['script','montage'].includes(mode)){e.preventDefault();commandRegistry.execute('timeline-text-tools');}});
function syncVoiceFollow() {
  const current=$('#voice-follow-track'),target=$('#voice-follow-shot');
  const row=Math.min(extraWholeTracks.length,Math.max(0,Number(current.value)||0));
  current.replaceChildren(...Array.from({length:extraWholeTracks.length+1},(_,i)=>new Option('整段口播 '+(i+1),i)));
  current.value=String(row);
  target.replaceChildren(new Option('从片头开始',''),...shots.map((_,i)=>new Option(shotLabel(i),i)));
  const shot=row>0 ? extraWholeTracks[row-1].follow : primaryVoiceFollow;
  const index=shots.indexOf(shot);target.value=index===-1 ? '' : String(index);
}
$('#voice-follow-track').addEventListener('change',syncVoiceFollow);
$('#voice-follow-shot').addEventListener('change',(event)=>{
  const index=Number($('#voice-follow-track').value),shot=event.target.value==='' ? null : shots[Number(event.target.value)];
  if(index>0) extraWholeTracks[index-1].follow=shot;else primaryVoiceFollow=shot;
  updateControls();
});
const trackOrganizer = window.mountTrackOrganizer({getConfig:montageConfig,getAsset:(id)=>editAssets.get(id),
  apply:(config)=>{restoreProject({name:projectName,config},{retainHistory:true});updateControls();},busy:()=>Boolean(operation),notify:say});
async function editVideoCaptions(clip) {
  if(operation || clip?.asset.kind!=='video') return;
  const track=await timeline.editCaptions(clip.asset,clip.videoSubtitles);
  if(track!==undefined && shots.some((shot)=>shot.includes(clip))) {
    if(track) clip.videoSubtitles=track;else delete clip.videoSubtitles;
    renderLists();
  }
}
$('#recognize-voice-captions').addEventListener('click',async()=>{
  const asset=reviewNarration;
  if(!asset) return;
  const existing=narrationCaptions.get(asset.id);
  const track=await timeline.editCaptions(asset,typeof existing==='string' ? {cues:[{start:0,end:Math.round(asset.duration*1000),text:existing}]} : existing);
  if(track!==undefined) {
    if(track) narrationCaptions.set(asset.id,track);else narrationCaptions.delete(asset.id);
    $('#narration-review').close();renderLists();
  }
});

function mountEditorCommands() {
  const titles = window.editorMessages.commandTitles;
  commandRegistry.bind('prepare-preview',{titleFor:() => operation === 'prepare-preview' ? titles['preview-generating'] :
    previewBatch ? titles['preview-regenerate'] : titles['prepare-preview']});
  commandRegistry.bind('start-export',{titleFor:() => mode === 'audio' ? titles['extract-audio'] :
    previewBatch ? titles['export-selected'] : titles['start-export']});
  bindWorkbenchButton('batch-levels', batchEditor.openVolume);
  bindWorkbenchButton('organize-tracks', trackOrganizer.open);
  const available = () => !operation;
  const montage = () => mode === 'montage' && available();
  const editingTimeline = context => montage() && (context?.source !== 'palette' || $('#timeline-cut-editor').hidden);
  const palette = window.mountCommandPalette({
    getRecentProjects: () => api.projects(),
    openRecentProject: project => openProject(project.id),
    getContext: target => ({target, source:'palette'}),
    onError: error => sayProject(error.message),
  });
  commandRegistry.bind('palette', {palette:false, when:() => !document.querySelector('dialog:modal'), run:() => palette.open()});
  commandRegistry.bind('settings.appearance', {when:available, run:() => openCloudTtsSettings({showAppearance:true})});
  commandRegistry.bind('settings.export', {when:available, run:() => exportSettings.open({editor:mode==='montage'})});
  commandRegistry.bind('settings.shortcuts', {run:context => window.cutShortcuts.openSettings(context?.target ?? $('#cut-shortcuts-entry'))});
  commandRegistry.bind('open-project', {when:available, run:() => openProject()});
  commandRegistry.bind('save-project-as', {when:() => montage() && !$('#save-project').disabled, run:saveProject});
  commandRegistry.bind('add-shot', {when:context => editingTimeline(context) && !insertShotError(shots.length), run:() => {
    if (insertShot(shots.length)) visualTrackLane.lastElementChild.querySelector('.add-candidate').focus();
  }});
  commandRegistry.bind('quick-save', {when:montage, run:quickSaveProject});
  commandRegistry.bind('play-timeline', {when:context => editingTimeline(context) && !$('#timeline-play').disabled, run:()=>toggleTimelinePlayback()});
  const mainTimeline = () => montage() && $('#timeline-cut-editor').hidden &&
    !$('#timeline-tracks-panel').hidden && $('#timeline-view').value === 'time';
  for (const [id,direction] of [['timeline-reverse',-1],['timeline-pause',0],['timeline-forward',1]]) {
    commandRegistry.bind(id,{when:() => mainTimeline() && (direction===0 ? timeline.isDraftPlaying() : timeline.canPlayDraft()),
      run:() => toggleTimelinePlayback(direction)});
  }
  for (const command of commandRegistry.list().filter(command => command.customizable && command.scope === 'timeline' &&
    !['timeline-reverse','timeline-pause','timeline-forward'].includes(command.id))) {
    const {id}=command;
    commandRegistry.bind(id,{when:() => (mainTimeline() || (id==='timeline-snap' && montage() && playerTools.monitoringCut)) &&
      timeline.editControls.can(id), run:context => timeline.editControls.run(id,context)});
  }
  document.addEventListener('keydown', event => {
    const id=window.cutShortcuts.actionFor(event), command=commandRegistry.get(id);
    if (command?.scope !== 'timeline' || !window.cutShortcuts.onMainTimeline(event) || !command.when()) return;
    event.preventDefault();
    if (!event.repeat) commandRegistry.execute(id,{target:event.target});
  });
  for (const action of ['undo', 'redo']) {
    const availableHistory = () => action === 'undo' ? editHistory?.canUndo() : editHistory?.canRedo();
    commandRegistry.bind('project-' + action, {when:context => editingTimeline(context) && availableHistory(), run:() => changeHistory(action)});
  }
  for (const id of ['undo','redo','split','trim-left','trim-right','reverse','mirror','crop','rotate',
    'frame-back','frame-forward','frames-back','frames-forward']) {
    commandRegistry.bind(id, {when:() => montage() && cutEditor.canExecute(id), run:() => cutEditor.execute(id)});
  }

  // Menu clicks carry their exact clip; palette commands recheck the live selection.
  function candidateFor(context) {
    if (!editingTimeline(context)) return;
    const target = context?.slot ?? currentCandidateActionTarget();
    if (target && shots.includes(target.shot) && target.shot.includes(target.clip) && !videoLocked(target.shot,target.clip)) return target;
  }
  function bindVideo(id, priority, execute, supports = () => true) {
    commandRegistry.bind(id, {priority, when:context => {
      const target = candidateFor(context);
      return target?.clip.asset.kind === 'video' && supports(target.clip);
    }, run:context => execute(candidateFor(context))});
  }
  bindVideo('add-text', 104, ({shot, clip}) => timeline.addCandidateLayer(shot,clip,'text'));
  bindVideo('add-sticker', 103, ({shot, clip}) => timeline.addCandidateLayer(shot,clip,'sticker'));
  bindVideo('mute-video', 102, ({clip}) => timeline.toggleCandidateMute(clip), clip => clip.asset.hasAudio);
  commandRegistry.bind('mute-video',{titleFor:context => candidateFor(context)?.clip.sourceMuted ?
    window.editorMessages.commandTitles['unmute-video'] : commandRegistry.get('mute-video').title});
  commandRegistry.bind('play-timeline',{titleFor:() => timeline.isDraftPlaying() ?
    window.editorMessages.commandTitles['pause-timeline'] : commandRegistry.get('play-timeline').title});
  bindVideo('video-speed', 101, ({clip}) => {
    if (selected !== clip) preview(clip,'轨道预览');
    activateInspectorTab($('#inspector-tab-visual'));
    $('#track-speed').focus();
    $('#track-speed').select();
  });
  commandRegistry.bind('edit-clip', {when:context => candidateFor(context)?.clip.asset.kind === 'video',
    run:context => openCandidateCut(candidateFor(context).clip)});
  commandRegistry.bind('delete-selection', {
    when:context => editingTimeline(context) && (context?.slot ? Boolean(candidateFor(context)) :
      timeline.selectionCount > 0 || (!context?.timelineSelection && (context?.source === 'palette' ? Boolean(candidateFor(context)) : !$('#track-delete').disabled))),
    run:context => {
      if (context?.slot) {
        const {shot,clip} = candidateFor(context);
        removeTrackCandidate(shot,clip);
        finishTrackRemoval();
      } else if (context?.timelineSelection) return timeline.removeSelected();
      else removeSelectedTrack();
      return true;
    },
  });
  for (const [id, offset] of [['insert-shot-left',0],['insert-shot-right',1]]) {
    const indexFor = context => {
      const target = candidateFor(context);
      return target ? shots.indexOf(target.shot) + offset : -1;
    };
    commandRegistry.bind(id, {when:context => !insertShotError(indexFor(context)), run:context => {
      const index = indexFor(context);
      if ($('#timeline-view').value === 'time') timeline.insertBesideCandidate(index);
      else insertShot(index);
    }});
  }
  for (const [id, direction] of [['move-shot-left',-1],['move-shot-right',1]]) {
    const target = context => context?.shot ?? timeline.selectedShot;
    commandRegistry.bind(id, {when:context => {
      const index = shots.indexOf(target(context));
      return editingTimeline(context) && !laneControls['shot-strip']?.locked && index >= 0 && Boolean(shots[index + direction]);
    }, run:context => {
      const shot = target(context);
      return moveShot(shot,shots.indexOf(shot) + direction);
    }});
  }
  for (const [id, selector] of [['material-import','#material-import'], ['track-more','#track-more'], ['timeline-more','#timeline-more'],
    ['layout-controls','button[popovertarget="accessible-layout-controls"]']]) {
    const buttons = [...document.querySelectorAll(selector)];
    for (const item of buttons) presentEditorCommand(item,id,{visible:true});
    const button = buttons[0];
    // The button already toggles its native popover and restores focus on Escape.
    commandRegistry.bind(id,{palette:id !== 'layout-controls', when:() => montage() && !button.disabled, run:() => button.click()});
  }
  for (const [id, action] of [['material-import-files',importLibraryFiles],['material-import-directory',addMaterialFolder]]) {
    commandRegistry.bind(id,{when:montage,run:action});
    presentEditorCommand($('#'+id),id,{visible:true});
  }
  for (const [id, action] of [['material-context-remove', removeLibraryItems],
    ['material-context-rename', target => renameLibraryFolder(target.items[0])],
    ['material-context-audio', target => openMaterialAudio(target.items)]]) {
    const button = $('#'+id);
    commandRegistry.bind(id,{palette:false, when:context => montage() && !!context?.libraryTarget, run:context => action(context.libraryTarget)});
    presentEditorCommand(button,id,{visible:true});
    const key = button.querySelector('kbd');
    if (key) key.textContent = commandRegistry.labelFor(id);
  }
  commandRegistry.bind('material-context-remove',{titleFor:context => context?.libraryTarget?.items.length > 1 ?
    window.editorMessages.commandMaterialRemoveCount(context.libraryTarget.items.length) : commandRegistry.get('material-context-remove').title});
  const controls = [
    ['command-palette-entry','palette'], ['app-settings','settings.appearance'], ['cut-shortcuts-entry','settings.shortcuts'],
    ['home-open-project','open-project'], ['project-open-file','open-project'], ['open-project','open-project'],
    ['add-shot','add-shot'], ['save-project','save-project-as'], ['track-undo','project-undo'], ['track-redo','project-redo'], ['timeline-play','play-timeline'], ['track-delete','delete-selection'],
  ];
  for (const [element, id] of controls) {
    const button = $('#' + element);
    presentEditorCommand(button,id,{visible:true});
    button.addEventListener('click', () => commandRegistry.execute(id, {target:button}));
  }
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || !commandRegistry.keysFor('palette').includes(window.cutShortcuts.chordFor(event)) ||
        window.cutShortcuts.ownsPaletteKey(event) || !commandRegistry.get('palette').when()) return;
    event.preventDefault();
    event.stopPropagation();
    commandRegistry.execute('palette', {target:event.target});
  }, true);
}
mountEditorCommands();

editBaseline = structuredClone(montageConfig());
editHistory = window.createEditHistory(editBaseline);
draftAutosave.reset(undefined, draftTitle(), JSON.stringify(editBaseline));
bindTrackDisclosure($('.script-brief-toggle'), $('#script-brief-rows'), $('#script-brief'), 'script', '脚本摘要');
api.proxyDefault().then(enabled=>{if (!projectName && !shots.length && mode !== 'montage') projectProxyEnabled=enabled;}).catch(()=>{});
renderLists();
refreshHistory();
void exportSettings.refreshQueue();
draftLibrary.refresh();

'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/** @typedef {'project'|'portrait1080'|'landscape1080'|'landscape4k'|'square1080'} ExportPreset */
/** @typedef {'libx264'|'h264_nvenc'|'h264_qsv'|'h264_amf'} ExportEncoder */
/** @typedef {{preset:ExportPreset, encoder:ExportEncoder}} ExportOptions */
/** @typedef {ExportOptions & {concurrency:number}} ExportSettings */
/** @typedef {{id:string, count:number, completed:number, remaining:number, createdAt:number}} ExportQueueSummary */

async function invoke(channel, value) {
  const response = await ipcRenderer.invoke(channel, value);
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

let draftCloseListener;
function onBeforeDraftClose(callback) {
  if (typeof callback !== 'function' || draftCloseListener) throw new Error('草稿关窗回调无效。');
  const listener = async (_event, token, purpose) => {
    let result;
    let reason;
    try { result = await callback(purpose, () => invoke('workbench:await-cut-close-decision', token)); } catch (error) { reason = error?.message; }
    const returnedHome = result === 'home';
    await invoke('workbench:complete-draft-close', { token, ok: result === true || returnedHome, returnedHome, reason }).catch(() => {});
  };
  draftCloseListener = listener;
  ipcRenderer.on('workbench:before-draft-close', listener);
  return invoke('workbench:draft-close-ready').catch((error) => {
    ipcRenderer.removeListener('workbench:before-draft-close', listener);
    draftCloseListener = undefined;
    throw error;
  });
}

contextBridge.exposeInMainWorld('workbench', {
  getLicenseStatus: () => invoke('license:status'),
  importLicense: () => invoke('license:import'),
  getUpdate: () => invoke('workbench:get-update'),
  checkUpdate: () => invoke('workbench:check-update'),
  downloadUpdate: () => invoke('workbench:download-update'),
  installUpdate: () => invoke('workbench:install-update'),
  openUpdatePage: () => invoke('workbench:open-update-page'),
  setUpdatePreferences: preferences => invoke('workbench:set-update-preferences', preferences),
  openInstalledApps: () => invoke('workbench:open-installed-apps'),
  onUpdate: (callback) => {
    ipcRenderer.on('workbench:update-state', (_event, state) => callback(state));
  },
  setWindowAppearance: (theme) => invoke('workbench:window-appearance', theme),
  softwareRenderingActive: process.argv.includes('--jiajian-software-rendering'),
  performanceSettings: () => invoke('workbench:performance-settings'),
  relinkMaterials: config => invoke('workbench:relink-materials',config),
  setRenderingMode: (value) => invoke('workbench:rendering-mode', value),
  diagnosticSummary: () => invoke('workbench:diagnostic-summary'),
  copyExportDiagnostics: () => invoke('workbench:copy-export-diagnostics'),
  exportDiagnostics: () => invoke('workbench:export-diagnostics'),
  savePerformanceSettings: (patch) => invoke('workbench:performance-save', patch),
  chooseProxyFolder: () => invoke('workbench:performance-folder'),
  clearProxyCache: () => invoke('workbench:performance-clear'),
  history: () => invoke('workbench:history'),
  renameOutputs: (files,prefix) => invoke('workbench:rename-outputs',{files,prefix}),
  workflows: () => invoke('workbench:workflows'),
  creativeSettings: () => invoke('workbench:creative-settings'),
  saveCreativeSettings: (value) => invoke('workbench:save-creative-settings', value),
  runCreative: (value) => invoke('workbench:creative-run', value),
  projects: () => invoke('workbench:projects'),
  listDrafts: () => invoke('workbench:list-drafts'),
  deleteDraft: (value) => invoke('workbench:delete-draft', value),
  createDraft: (value) => invoke('workbench:create-draft', value),
  saveDraft: (value) => invoke('workbench:save-draft', value),
  openDraft: (id) => invoke('workbench:open-draft', id),
  onBeforeDraftClose,
  cloudTtsVoices: (options) => invoke('workbench:cloud-tts-voices', options),
  cloudTtsSettings: () => invoke('workbench:cloud-tts-settings'),
  verifyBreezeAccess: (key) => invoke('workbench:verify-breeze-access', key),
  openBreezeKeys: () => invoke('workbench:open-breeze-keys'),
  saveCloudTtsSettings: (value) => invoke('workbench:cloud-tts-save-settings', value),
  cloudTtsSample: (voiceId) => invoke('workbench:cloud-tts-sample', voiceId),
  cloudTtsSynthesize: (value) => invoke('workbench:cloud-tts-synthesize', value),
  pick: (kind, limit) => invoke('workbench:pick', { kind, limit }),
  pickSceneInput: (kind) => invoke('workbench:pick-scene-input', kind),
  pickSceneOutput: () => invoke('workbench:pick-scene-output'),
  sceneSplit: (value) => invoke('workbench:scene-split', value),
  detectSceneCuts: (assetId, options) => invoke('workbench:detect-scene-cuts', { assetId, options }),
  pickLut: () => invoke('workbench:pick-lut'),
  previewLook: (value) => invoke('workbench:preview-look',value),
  importDroppedMaterials: (files, destination) => {
    if (!Array.isArray(files)) throw new Error('拖入的文件无效。');
    const paths = Array.prototype.map.call(files, file => webUtils.getPathForFile(file));
    return invoke('workbench:drop-materials', {paths, destination});
  },
  materialTilePreview: (id) => invoke('workbench:material-tile-preview', id),
  pickMaterialFolder: () => invoke('workbench:pick-material-folder'),
  browseMaterialFolder: (folderId) => invoke('workbench:browse-material-folder', folderId),
  loadMaterialFile: (fileId) => invoke('workbench:load-material-file', fileId),
  videoThumbnail: (assetId) => invoke('workbench:video-thumbnail', assetId),
  clipThumbnail: (id,time)=>invoke('workbench:clip-thumbnail',{id,time}),
  prepareSourceEdit: (id,ranges)=>invoke('workbench:prepare-source-edit',{id,ranges}),
  shortMusicPcm: (id,speed)=>invoke('workbench:short-music-pcm',{id,speed}),
  musicLoudness: (id)=>invoke('workbench:music-loudness',id),
  audioWaveform: (id,range)=>invoke('workbench:audio-waveform',{id,range}),
  narrationPauses: ({id,thresholdDb,minSilenceMs})=>invoke('workbench:narration-pauses',{id,thresholdDb,minSilenceMs}),
  createForeground: (assetId) => invoke('workbench:foreground', assetId),
  detectPauses: (request) => invoke('workbench:detect-pauses',request),
  processAudio: (request) => invoke('workbench:process-audio',request),
  trackProxy: (id,fps,original) => invoke('workbench:track-proxy',{id,fps,original}),
  playbackProxy: (id,fps) => invoke('workbench:playback-proxy',{id,fps}),
  hdrPolicy: () => invoke('workbench:hdr-policy'),
  retimedPreview: (id, options) => invoke('workbench:retimed-preview',{id,options}),
  warmTrackPreview: (id, fps, original, rate) => invoke('workbench:warm-track-preview',{id,fps,original,rate}),
  cancelTrackPreload: () => invoke('workbench:cancel-track-preload'),
  proxyDefault: () => invoke('workbench:proxy-default'),
  pickSubtitles: () => invoke('workbench:pick-subtitles'),
  recognizeSpeech: (id) => invoke('workbench:recognize-speech',id),
  pickSubtitleBatch: (limit) => invoke('workbench:pick-subtitles', { limit }),
  pickSubs2srsInputs: () => invoke('workbench:pick-subs2srs-inputs'),
  splitSubs2srs: (value) => invoke('workbench:split-subs2srs', value),
  preparePreview: (config, scope) => invoke('workbench:prepare-preview', scope === undefined ? config : { config, scope }),
  renderPreview: (value) => invoke('workbench:render-preview', value),
  /** @param {string} mode @param {object} config @param {object|null} selection @param {ExportOptions} [exportOptions] */
  chooseExportDirectory: () => invoke('workbench:choose-export-directory'),
  export: (mode, config, selection, exportOptions, outputGrant) => invoke('workbench:export', { mode, config, selection, exportOptions, outputGrant }),
  /** @returns {Promise<{batches:ExportQueueSummary[], unreadable:number}>} */
  getExportQueue: () => invoke('workbench:get-export-queue'),
  resumeExportQueue: ({ id }) => invoke('workbench:resume-export-queue', { id }),
  /** @returns {Promise<ExportSettings>} */
  getExportSettings: () => invoke('workbench:get-export-settings'),
  /** @param {ExportSettings} settings @returns {Promise<ExportSettings>} */
  saveExportSettings: settings => invoke('workbench:save-export-settings', settings),
  saveProject: (config) => invoke('workbench:save-project', config),
  quickSaveProject: (token, config) => invoke('workbench:quick-save-project', { token, config }),
  openProject: (id) => invoke('workbench:open-project', id),
  cancel: () => invoke('workbench:cancel'),
  reveal: (file) => invoke('workbench:reveal', file),
  onProgress: (callback) => {
    ipcRenderer.on('workbench:progress', (_event, data) => callback(data));
  },
});

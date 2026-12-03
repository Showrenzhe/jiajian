'use strict';

window.mountStartupProjectSettings = function ({ panel, canRemember, requestedCount, notify }) {
  const storageKey = 'jiajian.startup-project-settings.v1';
  const controls = new Map();
  const ids = [
    'ratio', 'resolution', 'fps', 'fit', 'background-color', 'keep-audio',
    'narration-mode', 'segment-narration-selection', 'priority', 'voice-alignment', 'narration-volume', 'narration-trim-mode',
    'caption-enabled', 'caption-layout-mode', 'caption-layout-columns', 'caption-layout-safe',
    'caption-font', 'caption-bold', 'caption-underline', 'caption-italic', 'caption-size', 'caption-spacing',
    'caption-color', 'caption-outline', 'caption-outline-width', 'caption-position', 'caption-margin', 'caption-x', 'caption-y',
    'music-volume', 'unordered', 'use-original', 'use-mirrors', 'count', 'batch-min-shots', 'batch-avoid-opening',
  ];
  for (const id of ids) controls.set(id, panel.querySelector('#' + id));
  for (const field of panel.querySelectorAll('[data-trim-field], [data-mix-field]')) {
    const key = field.dataset.trimField ? 'trim.' + field.dataset.trimField : 'mix.' + field.dataset.mixField;
    controls.set(key, field);
  }
  const alignments = [...panel.querySelectorAll('input[name="caption-align"]')];
  controls.set('caption-align', alignments[0]);
  const keysByField = new Map([...controls].map(([key, field]) => [field, key]));
  for (const radio of alignments) keysByField.set(radio, 'caption-align');
  keysByField.set(panel.querySelector('#caption-size-slider'), 'caption-size');

  function read(key) {
    const field = controls.get(key);
    if (key === 'count') return String(requestedCount());
    if (key === 'caption-align') return alignments.find(radio => radio.checked)?.value;
    return field.type === 'checkbox' ? field.checked : field.value;
  }
  function valid(key, value) {
    const field = controls.get(key);
    if (field.type === 'checkbox') return typeof value === 'boolean';
    if (typeof value !== 'string') return false;
    if (key === 'caption-align') return alignments.some(radio => radio.value === value);
    if (field.options) return [...field.options].some(option => option.value === value);
    if (field.type === 'color') return /^#[a-f0-9]{6}$/i.test(value);
    const probe = field.cloneNode();
    probe.disabled = false;
    if (key === 'count') probe.max = '1000';
    probe.value = value;
    return probe.value !== '' && probe.validity.valid;
  }
  let saved = {};
  try {
    const values = JSON.parse(localStorage.getItem(storageKey));
    if (values) for (const key of controls.keys()) {
      if (valid(key, values[key])) saved[key] = values[key];
    }
  } catch { /* A new profile starts with the factory settings. */ }

  function remember(keys, confirm = false) {
    if (!canRemember()) return;
    const next = {...saved};
    for (const key of keys) {
      const value = read(key);
      if (valid(key, value)) next[key] = value;
    }
    try {
      if (JSON.stringify(next) !== JSON.stringify(saved)) localStorage.setItem(storageKey, JSON.stringify(next));
      saved = next;
      if (confirm) notify('已将当前工程设置保存为启动默认设置。');
    } catch { notify('启动设置保存失败，请检查本地存储空间后重试。'); }
  }
  let pendingNumber;
  panel.addEventListener('input', ({target}) => {
    if (target.type === 'number' && canRemember() && keysByField.has(target)) pendingNumber = target;
  });
  panel.addEventListener('change', event => {
    if (event.target === pendingNumber) pendingNumber = undefined;
    const key = keysByField.get(event.target);
    if (event.target.type === 'number' && (!event.target.value || !event.target.validity.valid)) return;
    if (key === 'caption-layout-mode') remember([key, 'caption-layout-columns', 'caption-layout-safe']);
    else if (key) remember([key]);
  }, true);
  panel.addEventListener('click', event => {
    const preset = event.target.closest('#caption-presets button, #caption-personal-presets button');
    if (!preset) return;
    const fieldNames = {textColor:'color', outlineColor:'outline', outlineWidth:'outline-width'};
    const keys = [];
    for (const property of Object.keys(preset.captionStyle)) {
      if (property === 'layout') keys.push('caption-layout-mode', 'caption-layout-columns', 'caption-layout-safe');
      else {
        const key = 'caption-' + (fieldNames[property] ?? property);
        if (controls.has(key)) keys.push(key);
      }
    }
    remember(keys);
  });
  panel.querySelector('#save-startup-settings').addEventListener('click', () => remember(controls.keys(), true));
  return {
    remember,
    discardPending() { pendingNumber = undefined; },
    commitPending() {
      if (pendingNumber?.value && pendingNumber.validity.valid && canRemember()) {
        // A native title-bar close can arrive while the last numeric edit still has focus.
        pendingNumber.dispatchEvent(new Event('change', {bubbles: true}));
      }
    },
    apply() {
      for (const [key, value] of Object.entries(saved)) {
        const field = controls.get(key);
        if (key === 'caption-align') alignments.find(radio => radio.value === value).checked = true;
        else if (field.type === 'checkbox') field.checked = value;
        else field.value = value;
      }
      return saved;
    },
  };
};

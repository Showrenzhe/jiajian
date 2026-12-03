'use strict';

window.mountExportSettings = ({ api, projectFormat, previewAvailable, preview, formatChanged, resume }) => {
  const $ = (selector) => document.querySelector(selector);
  const labels = window.editorMessages.exportUi;
  const dialog = $('#export-settings-dialog');
  const fields = $('#export-preferences');
  const preset = $('#export-preset'),
    encoder = $('#export-encoder');
  const concurrency = $('#export-concurrency');
  const save = $('#export-settings-save'),
    play = $('#export-settings-preview');
  const close = $('#export-settings-close'),
    stop = $('#export-resume-cancel');
  const progress = $('#export-resume-progress');
  const status = $('#export-settings-status');
  const queueList = $('#export-queue-list');
  const homeEntry = $('#export-recovery-entry');
  for (const [key, { label, fps }] of Object.entries(window.exportFormats)) {
    preset.add(new Option(`${label} · ${labels.frameRate(fps)}`, key));
  }
  let settings,
    working = false,
    generation = 0,
    queueRequest = 0;

  function message(value) {
    status.textContent = value;
    status.hidden = !value;
  }

  function describe() {
    const project = projectFormat();
    const format = window.exportFormats[preset.value];
    if (!format?.size && !project) {
      $('#export-output-format').textContent = labels.project;
      return;
    }
    const [width, height] = format.size ?? project.size;
    const fps = format.fps ?? project.fps;
    const loudness = format.size ? -14 : project.loudness;
    const audio = loudness ? loudness + ' LUFS · ' + labels.peak : labels.originalMix;
    const bitrate = format.bitrate ?? Math.max(4, Math.round((width * height * fps) / 8000000));
    const quality = encoder.value === 'libx264' ? 'CRF 20' : bitrate + ' Mb/s';
    $('#export-output-format').textContent = [width + ' × ' + height, labels.frameRate(fps), quality, audio].join(' · ');
  }

  function setBusy(value) {
    working = value;
    fields.disabled = value || !settings;
    save.disabled = play.disabled = fields.disabled;
    close.disabled = value;
    for (const button of queueList.querySelectorAll('button')) button.disabled = value;
  }

  async function refreshQueue() {
    const request = ++queueRequest;
    try {
      const { batches, unreadable } = await api.getExportQueue();
      if (request !== queueRequest) return;
      homeEntry.hidden = !batches.length && !unreadable;
      homeEntry.textContent = batches.length ? labels.pending(batches.length) : labels.queue;
      $('#export-recovery').hidden = homeEntry.hidden;
      queueList.replaceChildren(
        ...batches.map((batch, index) => {
          const row = document.createElement('li'),
            label = document.createElement('span');
          label.textContent = labels.batch(index + 1, batch.completed, batch.count);
          if (Number.isFinite(batch.createdAt)) {
            const time = document.createElement('time');
            time.dateTime = new Date(batch.createdAt).toISOString();
            time.textContent = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(
              batch.createdAt,
            );
            label.prepend(time);
          }
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = labels.resume;
          button.setAttribute('aria-label', label.textContent + '，' + labels.resume);
          button.disabled = working;
          button.addEventListener('click', () => resumeBatch(batch));
          row.append(label, button);
          return row;
        }),
      );
      if (unreadable) {
        const row = document.createElement('li');
        row.textContent = labels.unreadable(unreadable);
        queueList.append(row);
      }
    } catch (error) {
      if (request !== queueRequest) return;
      homeEntry.hidden = false;
      homeEntry.textContent = labels.queue;
      queueList.replaceChildren();
      $('#export-recovery').hidden = false;
      const row = document.createElement('li');
      row.textContent = labels.readFailed + error.message;
      queueList.append(row);
    }
  }

  async function open({ editor = false } = {}) {
    if (dialog.open) return;
    const request = ++generation;
    settings = undefined;
    // Rows belong to the previous read. A click must target the current batch list.
    ++queueRequest;
    queueList.replaceChildren();
    $('#export-recovery').hidden = true;
    stop.hidden = progress.hidden = true;
    $('#export-resume-results').replaceChildren();
    play.hidden = !editor || !previewAvailable();
    setBusy(false);
    message('');
    $('#export-output-format').textContent = labels.loading;
    dialog.showModal();
    void refreshQueue();
    try {
      const saved = await api.getExportSettings();
      if (generation !== request || !dialog.open) return;
      settings = saved;
      preset.value = saved.preset;
      encoder.value = saved.encoder;
      concurrency.value = saved.concurrency;
      concurrency.max = Math.max(256, saved.concurrency);
      describe();
      setBusy(working);
    } catch (error) {
      if (generation === request && dialog.open) $('#export-output-format').textContent = error.message;
    }
  }

  async function apply(thenPreview) {
    if (working || !settings || !concurrency.reportValidity()) return;
    setBusy(true);
    try {
      const next = await api.saveExportSettings({
        preset: preset.value,
        encoder: encoder.value,
        concurrency: concurrency.valueAsNumber,
      });
      if (settings.preset !== next.preset || settings.encoder !== next.encoder) formatChanged();
      settings = next;
      dialog.close();
      if (thenPreview) await preview();
    } catch (error) {
      message(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function resumeBatch(batch) {
    if (working) return;
    setBusy(true);
    stop.hidden = progress.hidden = false;
    stop.disabled = false;
    progress.value = batch.count ? batch.completed / batch.count : 0;
    $('#export-resume-results').replaceChildren();
    message(labels.checking);
    try {
      await resume(batch.id);
    } catch (error) {
      message(error.message);
    } finally {
      stop.hidden = true;
      setBusy(false);
      await refreshQueue();
      close.focus({ preventScroll: true });
    }
  }

  stop.addEventListener('click', async () => {
    stop.disabled = true;
    message(labels.stopping);
    try {
      await api.cancel();
    } catch (error) {
      message(error.message);
      stop.disabled = false;
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (working) event.preventDefault();
  });
  close.addEventListener('click', () => dialog.close());
  save.addEventListener('click', () => apply(false));
  play.addEventListener('click', () => apply(true));
  preset.addEventListener('change', describe);
  encoder.addEventListener('change', describe);
  homeEntry.addEventListener('click', () => open());
  $('#export-settings-entry').addEventListener('click', () => open({ editor: true }));
  return {
    open,
    refreshQueue,
    message,
    progress,
    async loadOptions() {
      settings=await api.getExportSettings();
      return settings;
    },
    async changeOptions(patch) {
      const current=settings ?? await api.getExportSettings();
      const next=await api.saveExportSettings({...current,...patch});
      settings=next;
      if(current.preset!==next.preset || current.encoder!==next.encoder) formatChanged();
      return next;
    },
    get options() {
      return settings && { preset: settings.preset, encoder: settings.encoder };
    },
  };
};

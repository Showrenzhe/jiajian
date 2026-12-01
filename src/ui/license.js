'use strict';

(() => {
  const messages = window.editorMessages.license;
  document.title = messages.title;
  for (const node of document.querySelectorAll('[data-license-text]')) {
    node.textContent = messages[node.dataset.licenseText];
  }
  const code = document.getElementById('license-machine-code');
  const copy = document.getElementById('license-copy');
  const load = document.getElementById('license-refresh');
  const pick = document.getElementById('license-import');
  const status = document.getElementById('license-status');

  async function refresh() {
    load.disabled = true;
    try {
      const result = await window.license.getStatus();
      code.value = result.machineCode || '';
      status.textContent = result.ok || result.reason === 'missing' ? '' : messages.reasons[result.reason];
    } catch {
      code.value = '';
      status.textContent = messages.reasons['storage-error'];
    } finally {
      copy.disabled = !code.value;
      load.disabled = false;
      load.hidden = Boolean(code.value);
      pick.disabled = !code.value;
      if (load.hidden && document.activeElement === load) pick.focus();
      else if (document.activeElement === document.body) (code.value ? pick : load).focus();
    }
  }

  load.onclick = refresh;
  copy.onclick = async () => {
    try {
      await window.license.copyMachineCode();
      status.textContent = messages.copied;
    } catch {
      code.select();
      status.textContent = messages.copyFailed;
    }
  };
  pick.onclick = async () => {
    pick.disabled = true;
    try {
      const result = await window.license.importFile();
      if (result) status.textContent = result.ok ? '' : messages.reasons[result.reason];
    } catch {
      status.textContent = messages.reasons['storage-error'];
    } finally {
      pick.disabled = false;
      pick.focus();
    }
  };
  void refresh();
})();

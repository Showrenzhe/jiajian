'use strict';

const {contextBridge, ipcRenderer} = require('electron');

async function invoke(channel) {
  const response = await ipcRenderer.invoke(channel);
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

contextBridge.exposeInMainWorld('license', {
  getStatus: () => invoke('license:status'),
  copyMachineCode: () => invoke('license:copy-machine-code'),
  importFile: () => invoke('license:import'),
});

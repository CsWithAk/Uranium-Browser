const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('uraniumPrivate', {
  navigate: value => ipcRenderer.invoke('uranium:private-navigate', value),
  action: value => ipcRenderer.invoke('uranium:private-action', value),
  onState: callback => ipcRenderer.on('uranium:private-state', (_event, state) => callback(state))
});

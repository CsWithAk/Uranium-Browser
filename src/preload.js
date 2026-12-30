const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('uraniumDashboard', {
  openURL:url=>ipcRenderer.invoke('uranium:navigate',url),openNewTab:url=>ipcRenderer.invoke('uranium:create-tab',url||'newtab'),
  openPanel:type=>ipcRenderer.invoke('uranium:open-panel',type),getState:()=>ipcRenderer.invoke('uranium:get-state'),onState:callback=>ipcRenderer.on('uranium:state',(_event,state)=>callback(state))
});

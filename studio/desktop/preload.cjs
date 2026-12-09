// What the desktop app adds to the page (window.reelStudio, see src/api.ts `desktop`): a native folder picker
// for the welcome page (a browser on another machine doesn't get it and types the path instead), and starting
// the server again when the page lost it (src/ServerDown.tsx).
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('reelStudio', {
  pickFolder: (defaultPath) => ipcRenderer.invoke('pick-folder', defaultPath),
  restartServer: () => ipcRenderer.invoke('restart-server'),
});

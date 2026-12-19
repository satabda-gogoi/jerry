const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jerryDesktop', {
  isDesktop: true,
  openOAuth: (authUrl) => ipcRenderer.invoke('jerry:open-oauth', authUrl),
  setTheme: (mode) => ipcRenderer.invoke('jerry:set-theme', mode),
  onOAuthComplete: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jerry:oauth-complete', handler);
    return () => ipcRenderer.removeListener('jerry:oauth-complete', handler);
  },
});

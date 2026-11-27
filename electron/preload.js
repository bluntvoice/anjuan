const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('anjianOnboarding', {
    chooseDir: () => ipcRenderer.invoke('onboarding:chooseDir'),
    context: () => ipcRenderer.invoke('onboarding:context'),
    complete: config => ipcRenderer.invoke('onboarding:complete', config),
  });
} else if (location.hostname === '127.0.0.1' && location.pathname === '/profile.html') {
  contextBridge.exposeInMainWorld('anjianWorkspace', {
    chooseDirectory: () => ipcRenderer.invoke('workspace:choose-directory'),
  });
}

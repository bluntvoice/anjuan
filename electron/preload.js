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

if (location.hostname === '127.0.0.1') {
  const status = {
    getState: () => ipcRenderer.invoke('updater:state'),
    onState(callback) {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('updater:state-changed', listener);
      return () => ipcRenderer.removeListener('updater:state-changed', listener);
    },
  };
  contextBridge.exposeInMainWorld('anjianUpdaterStatus', status);
  if (location.pathname === '/about.html') {
    contextBridge.exposeInMainWorld('anjianUpdater', {
      ...status,
      check: () => ipcRenderer.invoke('updater:check'),
      download: () => ipcRenderer.invoke('updater:download'),
      cancel: () => ipcRenderer.invoke('updater:cancel'),
      install: () => ipcRenderer.invoke('updater:install'),
      openReleasePage: () => ipcRenderer.invoke('updater:open-release'),
    });
  }
}

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Dialogs
  saveDialog: (defaultName) => ipcRenderer.invoke('dialog:save', defaultName),
  saveExportDialog: (defaultName, format) => ipcRenderer.invoke('dialog:saveExport', defaultName, format),
  openFileDialog: (filters) => ipcRenderer.invoke('dialog:openFile', filters),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),

  // File operations
  writeBlob: (filePath, arrayBuffer) => ipcRenderer.invoke('file:writeBlob', filePath, arrayBuffer),
  writeTemp: (filename, arrayBuffer) => ipcRenderer.invoke('file:writeTemp', filename, arrayBuffer),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),

  // FFmpeg & Hardware GPU / Offline Export
  detectEncoders: () => ipcRenderer.invoke('ffmpeg:detectEncoders'),
  convertToMp4: (webmPath, mp4Path, quality, encoder) => ipcRenderer.invoke('ffmpeg:convert', webmPath, mp4Path, quality, encoder),
  getTempDir: () => ipcRenderer.invoke('app:getTempDir'),
  offlineExportDecodeAudio: (opts) => ipcRenderer.invoke('offlineExport:decodeAudioPcm', opts),
  offlineExportProbeDuration: (filePath) => ipcRenderer.invoke('offlineExport:probeDuration', filePath),
  offlineExportOpenVideo: (opts) => ipcRenderer.invoke('offlineExport:openVideo', opts),
  offlineExportReadVideoFrame: (id) => ipcRenderer.invoke('offlineExport:readVideoFrame', id),
  offlineExportCloseVideos: () => ipcRenderer.invoke('offlineExport:closeVideos'),
  offlineExportStart: (options) => ipcRenderer.invoke('offlineExport:start', options),
  offlineExportWriteFrame: (arrayBuffer) => ipcRenderer.invoke('offlineExport:writeFrame', arrayBuffer),
  offlineExportFinish: () => ipcRenderer.invoke('offlineExport:finish'),
  offlineExportCancel: () => ipcRenderer.invoke('offlineExport:cancel'),

  // Projects
  saveProject: (data, defaultName) => ipcRenderer.invoke('project:save', data, defaultName),
  loadProject: () => ipcRenderer.invoke('project:load'),
  getRecentProjects: () => ipcRenderer.invoke('project:getRecent'),
  loadProjectFromPath: (path) => ipcRenderer.invoke('project:loadFromPath', path),

  // API proxy (runs in main process to avoid CORS)
  searchGame: (query, clientId, clientSecret) => ipcRenderer.invoke('api:searchGame', query, clientId, clientSecret),
  fetchImageDataUrl: (imageUrl) => ipcRenderer.invoke('api:fetchImageDataUrl', imageUrl),

  // Thumbnail (accepts raw ArrayBuffer or { arrayBuffer, defaultName, format })
  saveThumbnail: (payload) => ipcRenderer.invoke('thumbnail:save', payload),

  // Upload metadata (.txt)
  saveMetadataText: (content, defaultName) => ipcRenderer.invoke('metadata:save', content, defaultName),

  // Auto-save / crash recovery
  autosaveProject: (data) => ipcRenderer.invoke('autosave:write', data),
  checkRecovery: () => ipcRenderer.invoke('autosave:checkRecovery'),
  clearAutosave: () => ipcRenderer.invoke('autosave:clear'),

  // Shell
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),

  // Check if running in Electron
  isElectron: true,
});

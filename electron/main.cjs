const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const https = require('https');
const { execFile } = require('child_process');

// Fix Windows GPU cache lock errors
app.commandLine.appendSwitch('disk-cache-dir', path.join(app.getPath('temp'), 'vgm-vinyl-cache'));
app.commandLine.appendSwitch('gpu-cache-dir', path.join(app.getPath('temp'), 'vgm-vinyl-gpu-cache'));

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 720,
    height: 1340,
    minWidth: 540,
    minHeight: 960,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    backgroundColor: '#0a0a0f',
    title: 'VGM Vinyl Creator v1.1.0',
    autoHideMenuBar: true,
  });

  // Clear HTTP cache only (not storage, to preserve saved credentials)
  mainWindow.webContents.session.clearCache();

  // Dev or production
  const isDev = !app.isPackaged;
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // Log any renderer crashes
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[Main] Renderer process gone:', details.reason, details.exitCode);
  });
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('[Main] Page failed to load:', errorCode, errorDescription);
  });
}

// ─── Auto-save / crash recovery ───
// A session lock file is written on startup and removed on clean shutdown.
// If it's still there next launch, the app didn't exit cleanly last time
// (crash, force-kill, power loss) — offer to restore the last autosave.
const AUTOSAVE_FILE = path.join(app.getPath('userData'), 'autosave.json');
const SESSION_LOCK_FILE = path.join(app.getPath('userData'), 'session.lock');
let crashedLastSession = false;

app.whenReady().then(() => {
  crashedLastSession = fs.existsSync(SESSION_LOCK_FILE);
  try { fs.writeFileSync(SESSION_LOCK_FILE, String(Date.now())); } catch (e) {}
  createWindow();
});

app.on('before-quit', () => {
  try { fs.unlinkSync(SESSION_LOCK_FILE); } catch (e) {}
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle('autosave:write', async (event, data) => {
  try {
    await fsp.writeFile(AUTOSAVE_FILE, JSON.stringify(data), 'utf-8');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('autosave:checkRecovery', async () => {
  if (!crashedLastSession) return { hasRecovery: false };
  try {
    const raw = await fsp.readFile(AUTOSAVE_FILE, 'utf-8');
    return { hasRecovery: true, data: JSON.parse(raw) };
  } catch (e) {
    return { hasRecovery: false };
  }
});

ipcMain.handle('autosave:clear', async () => {
  try { await fsp.unlink(AUTOSAVE_FILE); } catch (e) {}
  return { success: true };
});

// ─── IPC: Pick an output folder (used by the batch export queue) ───
ipcMain.handle('dialog:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choisir le dossier de sortie',
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.filePaths[0] || null;
});

// ─── IPC: Save dialog for export ───
ipcMain.handle('dialog:save', async (event, defaultName) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Video',
    defaultPath: defaultName || 'vgm-vinyl-export.webm',
    filters: [
      { name: 'WebM Video', extensions: ['webm'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  return result.filePath || null;
});

// ─── IPC: Write blob to file (async to avoid blocking main process) ───
ipcMain.handle('file:writeBlob', async (event, filePath, arrayBuffer) => {
  try {
    const buffer = Buffer.from(arrayBuffer);
    await fsp.writeFile(filePath, buffer);
    return { success: true, path: filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── IPC: Open file dialog for media ───
ipcMain.handle('dialog:openFile', async (event, filters) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select File',
    filters: filters || [
      { name: 'Media', extensions: ['mp3', 'wav', 'ogg', 'flac', 'mp4', 'webm', 'jpg', 'jpeg', 'png', 'webp'] },
    ],
    properties: ['openFile'],
  });
  return result.filePaths[0] || null;
});

// ─── IPC: Read file as buffer (async) ───
ipcMain.handle('file:read', async (event, filePath) => {
  try {
    const buffer = await fsp.readFile(filePath);
    return { success: true, data: buffer, name: path.basename(filePath) };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── IPC: Save dialog with format choice ───
ipcMain.handle('dialog:saveExport', async (event, defaultName, format) => {
  const filters = format === 'mp4'
    ? [{ name: 'MP4 Video', extensions: ['mp4'] }]
    : [{ name: 'WebM Video', extensions: ['webm'] }];

  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Video',
    defaultPath: defaultName,
    filters,
  });
  return result.filePath || null;
});

// ─── FFmpeg quality presets ───
const FFMPEG_QUALITY = {
  high:   { crf: '17', preset: 'medium',   audioBitrate: '256k' },
  medium: { crf: '20', preset: 'fast',     audioBitrate: '192k' },
  draft:  { crf: '24', preset: 'veryfast', audioBitrate: '128k' },
};

// ─── IPC: Convert WebM to MP4 via FFmpeg ───
ipcMain.handle('ffmpeg:convert', async (event, webmPath, mp4Path, quality = 'high') => {
  try {
    let ffmpegPath;
    if (app.isPackaged) {
      ffmpegPath = path.join(process.resourcesPath, 'ffmpeg.exe');
    } else {
      ffmpegPath = require('ffmpeg-static');
    }

    const q = FFMPEG_QUALITY[quality] || FFMPEG_QUALITY.high;
    console.log(`FFmpeg convert (${quality}: crf=${q.crf}, preset=${q.preset}):`, ffmpegPath);

    return await new Promise((resolve) => {
      let settled = false;
      const done = async (payload) => {
        if (settled) return;
        settled = true;
        // Always clean up temp WebM whether FFmpeg succeeded or failed
        try { await fsp.unlink(webmPath); } catch (e) {}
        resolve(payload);
      };

      const args = [
        '-y',                        // overwrite
        '-i', webmPath,              // input
        '-c:v', 'libx264',           // H.264 video codec
        '-preset', q.preset,         // speed/quality tradeoff from preset
        '-crf', q.crf,               // constant rate factor from preset
        '-pix_fmt', 'yuv420p',       // compatibility with all players
        '-r', '60',                  // force constant 60fps output
        '-fps_mode', 'cfr',          // constant frame rate (FFmpeg 6+)
        '-c:a', 'aac',               // AAC audio codec
        '-b:a', q.audioBitrate,      // audio bitrate
        '-movflags', '+faststart',   // web-optimized MP4
        mp4Path,                     // output
      ];

      const proc = execFile(ffmpegPath, args, { timeout: 300000 }, (err) => {
        if (err) {
          done({ success: false, error: err.message });
        } else {
          done({ success: true, path: mp4Path });
        }
      });

      proc.on('error', (err) => {
        done({ success: false, error: err.message });
      });
    });
  } catch (err) {
    try { await fsp.unlink(webmPath); } catch (e) {}
    return { success: false, error: err.message };
  }
});

// ─── IPC: Get temp dir path ───
ipcMain.handle('app:getTempDir', async () => {
  return app.getPath('temp');
});

// ─── IPC: Save thumbnail (PNG) ───
ipcMain.handle('thumbnail:save', async (event, arrayBuffer) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Thumbnail',
    defaultPath: 'vgm-thumbnail.png',
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) return { success: false };
  try {
    await fsp.writeFile(result.filePath, Buffer.from(arrayBuffer));
    return { success: true, path: result.filePath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ─── IPC: Save upload metadata (.txt) ───
ipcMain.handle('metadata:save', async (event, content, defaultName) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Metadata',
    defaultPath: defaultName || 'vgm-metadata.txt',
    filters: [{ name: 'Text File', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return { success: false };
  try {
    await fsp.writeFile(result.filePath, content, 'utf-8');
    return { success: true, path: result.filePath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ─── IPC: Save project (.json) ───
ipcMain.handle('project:save', async (event, projectData) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Project',
    defaultPath: 'vgm-project.json',
    filters: [{ name: 'VGM Project', extensions: ['json'] }],
  });
  if (!result.filePath) return { success: false, error: 'Cancelled' };
  try {
    await fsp.writeFile(result.filePath, JSON.stringify(projectData, null, 2), 'utf-8');
    await saveRecentProject(result.filePath, projectData.config?.trackTitle || 'Untitled');
    return { success: true, path: result.filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── IPC: Load project (.json) ───
ipcMain.handle('project:load', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Load Project',
    filters: [{ name: 'VGM Project', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (!result.filePaths[0]) return { success: false, error: 'Cancelled' };
  try {
    const raw = await fsp.readFile(result.filePaths[0], 'utf-8');
    const data = JSON.parse(raw);
    await saveRecentProject(result.filePaths[0], data.config?.trackTitle || 'Untitled');
    return { success: true, data, path: result.filePaths[0] };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Recent projects management ───
const RECENT_FILE = path.join(app.getPath('userData'), 'recent-projects.json');

async function loadRecentProjects() {
  try {
    const raw = await fsp.readFile(RECENT_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
}

async function saveRecentProject(filePath, title) {
  let recent = await loadRecentProjects();
  recent = recent.filter(r => r.path !== filePath);
  recent.unshift({ path: filePath, title, date: new Date().toISOString() });
  recent = recent.slice(0, 10);
  try { await fsp.writeFile(RECENT_FILE, JSON.stringify(recent), 'utf-8'); } catch (e) {}
}

ipcMain.handle('project:getRecent', async () => {
  return loadRecentProjects();
});

ipcMain.handle('project:loadFromPath', async (event, filePath) => {
  try {
    const raw = await fsp.readFile(filePath, 'utf-8');
    return { success: true, data: JSON.parse(raw), path: filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ═══════════════════════════════════════════
// API PROXY — runs in main process to avoid CORS
// ═══════════════════════════════════════════

let igdbToken = null;
let igdbTokenExpiry = 0;
let igdbTokenCredKey = '';

// ─── IGDB: Get OAuth token ───
async function getIgdbToken(clientId, clientSecret) {
  const now = Date.now();
  const credKey = `${clientId}:${clientSecret}`;
  if (igdbToken && igdbTokenCredKey === credKey && now < igdbTokenExpiry) {
    return igdbToken;
  }

  return new Promise((resolve, reject) => {
    const url = `https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}&grant_type=client_credentials`;
    const req = https.request(url, { method: 'POST' }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode >= 400 || !json.access_token) {
            return reject(new Error(json.message || `Twitch OAuth refusé (HTTP ${res.statusCode}) — vérifie Client ID / Secret.`));
          }
          igdbToken = json.access_token;
          igdbTokenCredKey = credKey;
          igdbTokenExpiry = now + Math.max(60, (json.expires_in || 3600) - 60) * 1000;
          resolve(igdbToken);
        } catch (e) {
          reject(new Error(`Réponse Twitch invalide (HTTP ${res.statusCode})`));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ─── IGDB: Search games ───
ipcMain.handle('api:searchGame', async (event, query, clientId, clientSecret) => {
  try {
    const cid = (clientId || '').trim();
    const secret = (clientSecret || '').trim();
    const safeQuery = String(query || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
    if (!safeQuery) return { success: true, data: [] };

    const token = await getIgdbToken(cid, secret);

    return await new Promise((resolve) => {
      const body = `search "${safeQuery}"; fields name,first_release_date,involved_companies.company.name,involved_companies.developer,cover.image_id,platforms.abbreviation,genres.name; limit 20;`;

      const req = https.request('https://api.igdb.com/v4/games', {
        method: 'POST',
        headers: {
          'Client-ID': cid,
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'text/plain',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if (res.statusCode === 401) {
            igdbToken = null;
            return resolve({ success: false, error: 'Token IGDB expiré ou invalide — réessaie.' });
          }
          if (res.statusCode >= 400) {
            return resolve({ success: false, error: `Erreur IGDB (HTTP ${res.statusCode})` });
          }
          try {
            resolve({ success: true, data: JSON.parse(data) });
          } catch (e) {
            resolve({ success: false, error: 'Parse error: ' + e.message });
          }
        });
      });
      req.on('error', (e) => resolve({ success: false, error: e.message }));
      req.write(body);
      req.end();
    });
  } catch (e) {
    igdbToken = null;
    igdbTokenCredKey = '';
    return { success: false, error: e.message };
  }
});

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const https = require('https');
const { execFile, spawn } = require('child_process');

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
    title: 'VGM Vinyl Creator v1.2.0 [Offline + GPU]',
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
  if (offlineSession?.proc && !offlineSession.proc.killed) {
    try { offlineSession.proc.kill('SIGKILL'); } catch (e) {}
  }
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

// ─── IPC: Write temp file in OS temp dir (for TTS / audio without local path) ───
ipcMain.handle('file:writeTemp', async (event, filename, arrayBuffer) => {
  try {
    const safeName = String(filename || 'temp.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
    const tempPath = path.join(app.getPath('temp'), `vgm-vinyl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${safeName}`);
    await fsp.writeFile(tempPath, Buffer.from(arrayBuffer));
    return { success: true, path: tempPath };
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

// ═══════════════════════════════════════════
// FFMPEG: GPU DETECTION, CLASSIC CONVERT & OFFLINE PIPE EXPORT
// ═══════════════════════════════════════════

function getFfmpegPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'ffmpeg.exe');
  }
  return require('ffmpeg-static');
}

const ENCODER_LABELS = {
  h264_nvenc: 'NVIDIA NVENC (GPU)',
  h264_amf:   'AMD AMF (GPU)',
  h264_qsv:   'Intel QuickSync (GPU)',
  libx264:    'CPU (libx264)',
};

let detectedEncodersCache = null;

function probeEncoder(ffmpegPath, codec) {
  return new Promise((resolve) => {
    const args = [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.05',
      '-c:v', codec, '-f', 'null', '-',
    ];
    const proc = execFile(ffmpegPath, args, { timeout: 6000 }, (err) => {
      resolve(!err);
    });
    proc.on('error', () => resolve(false));
  });
}

async function detectEncoders() {
  if (detectedEncodersCache) return detectedEncodersCache;
  const ffmpegPath = getFfmpegPath();
  const candidates = ['h264_nvenc', 'h264_amf', 'h264_qsv'];
  const results = await Promise.all(candidates.map(c => probeEncoder(ffmpegPath, c)));
  const available = candidates.filter((_, i) => results[i]);
  available.push('libx264');
  const recommended = available[0];
  detectedEncodersCache = { available, recommended, labels: ENCODER_LABELS };
  console.log('[FFmpeg] Detected encoders:', available, '| recommended:', recommended);
  return detectedEncodersCache;
}

ipcMain.handle('ffmpeg:detectEncoders', async () => {
  return detectEncoders();
});

async function resolveH264Encoder(requested) {
  const info = await detectEncoders();
  if (!requested || requested === 'auto') return info.recommended;
  if (info.available.includes(requested)) return requested;
  return info.recommended;
}

const AUDIO_BITRATES = { high: '256k', medium: '192k', draft: '128k' };

function buildVideoCodecArgs(format, encoder, quality = 'high') {
  const q = ['high', 'medium', 'draft'].includes(quality) ? quality : 'high';
  if (format === 'webm') {
    const vp9 = {
      high:   ['-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-deadline', 'good',     '-cpu-used', '2', '-row-mt', '1'],
      medium: ['-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'good',     '-cpu-used', '4', '-row-mt', '1'],
      draft:  ['-c:v', 'libvpx-vp9', '-crf', '36', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '6', '-row-mt', '1'],
    };
    return vp9[q];
  }

  switch (encoder) {
    case 'h264_nvenc': {
      const map = {
        high:   ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0'],
        medium: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '22', '-b:v', '0'],
        draft:  ['-c:v', 'h264_nvenc', '-preset', 'p2', '-rc', 'vbr', '-cq', '26', '-b:v', '0'],
      };
      return map[q];
    }
    case 'h264_amf': {
      const map = {
        high:   ['-c:v', 'h264_amf', '-quality', 'quality',  '-rc', 'cqp', '-qp_i', '18', '-qp_p', '18'],
        medium: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '21', '-qp_p', '21'],
        draft:  ['-c:v', 'h264_amf', '-quality', 'speed',    '-rc', 'cqp', '-qp_i', '25', '-qp_p', '25'],
      };
      return map[q];
    }
    case 'h264_qsv': {
      const map = {
        high:   ['-c:v', 'h264_qsv', '-preset', 'medium',   '-global_quality', '19'],
        medium: ['-c:v', 'h264_qsv', '-preset', 'fast',     '-global_quality', '22'],
        draft:  ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '26'],
      };
      return map[q];
    }
    default: {
      const map = {
        high:   ['-c:v', 'libx264', '-preset', 'medium',   '-crf', '17'],
        medium: ['-c:v', 'libx264', '-preset', 'fast',     '-crf', '20'],
        draft:  ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24'],
      };
      return map[q];
    }
  }
}

// ─── IPC: Convert WebM to MP4 via FFmpeg (classic mode, GPU-accelerated) ───
ipcMain.handle('ffmpeg:convert', async (event, webmPath, mp4Path, quality = 'high', requestedEncoder = 'auto') => {
  try {
    const ffmpegPath = getFfmpegPath();
    const encoder = await resolveH264Encoder(requestedEncoder);
    const vArgs = buildVideoCodecArgs('mp4', encoder, quality);
    const audioBitrate = AUDIO_BITRATES[quality] || '256k';
    console.log(`[FFmpeg] Classic convert (${quality}, ${encoder}):`, mp4Path);

    return await new Promise((resolve) => {
      let settled = false;
      const done = async (payload) => {
        if (settled) return;
        settled = true;
        try { await fsp.unlink(webmPath); } catch (e) {}
        resolve(payload);
      };

      const args = [
        '-y',
        '-i', webmPath,
        ...vArgs,
        '-pix_fmt', 'yuv420p',
        '-r', '60',
        '-fps_mode', 'cfr',
        '-c:a', 'aac',
        '-b:a', audioBitrate,
        '-movflags', '+faststart',
        mp4Path,
      ];

      const proc = execFile(ffmpegPath, args, { timeout: 300000 }, (err) => {
        if (err) done({ success: false, error: err.message });
        else done({ success: true, path: mp4Path, encoderUsed: encoder });
      });

      proc.on('error', (err) => done({ success: false, error: err.message }));
    });
  } catch (err) {
    try { await fsp.unlink(webmPath); } catch (e) {}
    return { success: false, error: err.message };
  }
});

// ─── IPC: Offline frame-by-frame streaming export directly to FFmpeg ───
let offlineSession = null;

async function cleanupTempFiles(paths) {
  for (const p of (paths || [])) {
    if (p) { try { await fsp.unlink(p); } catch (e) {} }
  }
}

ipcMain.handle('offlineExport:start', async (event, opts) => {
  try {
    if (offlineSession) {
      try { offlineSession.proc.kill('SIGKILL'); } catch (e) {}
      await cleanupTempFiles(offlineSession.tempFiles);
      offlineSession = null;
    }

    const {
      outputPath,
      format = 'mp4',
      quality = 'high',
      encoder: requestedEncoder = 'auto',
      fps = 60,
      audioPath,
      audioStart = 0,
      duration = 30,
      normGain = 1,
      fadeIn = 0,
      fadeOut = 0,
      ttsPath = null,
      ttsDuration = 0,
      tempFilesToClean = [],
    } = opts || {};

    if (!outputPath) return { success: false, error: 'Missing outputPath' };

    const ffmpegPath = getFfmpegPath();
    const encoder = format === 'mp4' ? await resolveH264Encoder(requestedEncoder) : 'libvpx-vp9';
    const vArgs = buildVideoCodecArgs(format, encoder, quality);
    const audioBitrate = AUDIO_BITRATES[quality] || '256k';

    const args = [
      '-y',
      '-f', 'image2pipe',
      '-framerate', String(fps),
      '-c:v', 'mjpeg',
      '-i', 'pipe:0',
    ];

    const hasAudio = Boolean(audioPath);
    const hasTts = Boolean(ttsPath && ttsDuration > 0);

    if (hasAudio) {
      args.push('-ss', String(Math.max(0, audioStart)), '-t', String(duration), '-i', audioPath);
    }
    if (hasTts) {
      args.push('-i', ttsPath);
    }

    if (hasAudio) {
      // Build exact sample-accurate audio filtergraph (norm + fades + smooth TTS ducking)
      const musicFilters = ['aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'];
      if (normGain && Math.abs(normGain - 1) > 0.001) {
        musicFilters.push(`volume=${Number(normGain).toFixed(4)}`);
      }
      if (fadeIn > 0) {
        musicFilters.push(`afade=t=in:st=0:d=${Number(fadeIn).toFixed(3)}`);
      }
      if (fadeOut > 0 && duration > fadeOut) {
        musicFilters.push(`afade=t=out:st=${Math.max(0, duration - fadeOut).toFixed(3)}:d=${Number(fadeOut).toFixed(3)}`);
      }

      if (hasTts) {
        const ramp = 0.3;
        const dEnd = Number(ttsDuration).toFixed(3);
        const dRestoreEnd = Number(ttsDuration + ramp).toFixed(3);
        // Smooth 0.3s duck down to 0.15 during TTS, then 0.3s ramp back to 1.0
        musicFilters.push(
          `volume='if(lt(t,${ramp}),1-0.85*(t/${ramp}),if(lt(t,${dEnd}),0.15,if(lt(t,${dRestoreEnd}),0.15+0.85*((t-${dEnd})/${ramp}),1)))':eval=frame`
        );
        const fc = `[1:a]${musicFilters.join(',')}[music];[2:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[tts];[music][tts]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`;
        args.push('-filter_complex', fc, '-map', '0:v:0', '-map', '[aout]');
      } else {
        const fc = `[1:a]${musicFilters.join(',')}[aout]`;
        args.push('-filter_complex', fc, '-map', '0:v:0', '-map', '[aout]');
      }
    } else {
      args.push('-map', '0:v:0');
    }

    args.push(...vArgs, '-pix_fmt', 'yuv420p', '-r', String(fps));

    if (hasAudio) {
      if (format === 'mp4') {
        args.push('-c:a', 'aac', '-b:a', audioBitrate);
      } else {
        args.push('-c:a', 'libopus', '-b:a', '192k');
      }
      args.push('-shortest');
    }

    if (format === 'mp4') {
      args.push('-movflags', '+faststart');
    }

    args.push(outputPath);

    console.log(`[OfflineExport] Spawning FFmpeg (${format}, ${quality}, ${encoder}):`, outputPath);
    const proc = spawn(ffmpegPath, args, { stdio: ['pipe', 'ignore', 'pipe'] });

    const session = {
      proc,
      outputPath,
      encoder,
      tempFiles: [...tempFilesToClean],
      stderrTail: '',
      exited: false,
      exitCode: null,
      error: null,
      cancelled: false,
      finishedPromise: null,
    };

    proc.stderr.on('data', (chunk) => {
      session.stderrTail = (session.stderrTail + chunk.toString()).slice(-2000);
    });

    proc.stdin.on('error', (err) => {
      // EPIPE can occur if FFmpeg exits early; handled via exited/error state
      if (!session.error) session.error = err.message;
    });

    session.finishedPromise = new Promise((resolve) => {
      proc.on('error', (err) => {
        session.exited = true;
        session.error = err.message;
        resolve({ code: -1, error: err.message });
      });
      proc.on('close', (code) => {
        session.exited = true;
        session.exitCode = code;
        resolve({ code, error: code === 0 ? null : (session.stderrTail.trim() || `FFmpeg exited with code ${code}`) });
      });
    });

    offlineSession = session;
    return { success: true, encoderUsed: encoder };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('offlineExport:writeFrame', async (event, arrayBuffer) => {
  const session = offlineSession;
  if (!session || session.cancelled) return { success: false, error: 'Cancelled' };
  if (session.exited) {
    return { success: false, error: session.stderrTail.trim() || session.error || 'FFmpeg terminated early' };
  }

  return new Promise((resolve) => {
    try {
      const buf = Buffer.from(arrayBuffer);
      const ok = session.proc.stdin.write(buf);
      if (ok) {
        resolve({ success: true });
      } else {
        const onDrain = () => { cleanup(); resolve({ success: true }); };
        const onClose = () => { cleanup(); resolve({ success: false, error: session.stderrTail.trim() || 'FFmpeg pipe closed' }); };
        const cleanup = () => {
          session.proc.stdin.off('drain', onDrain);
          session.proc.off('close', onClose);
        };
        session.proc.stdin.once('drain', onDrain);
        session.proc.once('close', onClose);
      }
    } catch (err) {
      resolve({ success: false, error: err.message });
    }
  });
});

ipcMain.handle('offlineExport:finish', async () => {
  const session = offlineSession;
  if (!session) return { success: false, error: 'No active export session' };

  try {
    if (!session.exited) {
      session.proc.stdin.end();
    }
    const res = await session.finishedPromise;
    await cleanupTempFiles(session.tempFiles);
    offlineSession = null;

    if (session.cancelled) {
      try { await fsp.unlink(session.outputPath); } catch (e) {}
      return { success: false, error: 'Cancelled' };
    }
    if (res.code === 0) {
      console.log(`✅ [OfflineExport] Complete (${session.encoder}):`, session.outputPath);
      return { success: true, path: session.outputPath, encoderUsed: session.encoder };
    }
    try { await fsp.unlink(session.outputPath); } catch (e) {}
    return { success: false, error: res.error || `FFmpeg exited with code ${res.code}` };
  } catch (err) {
    await cleanupTempFiles(session.tempFiles);
    offlineSession = null;
    return { success: false, error: err.message };
  }
});

ipcMain.handle('offlineExport:cancel', async () => {
  const session = offlineSession;
  if (!session) return { success: true };
  session.cancelled = true;
  try { session.proc.stdin.destroy(); } catch (e) {}
  try { session.proc.kill('SIGTERM'); } catch (e) {}
  setTimeout(() => {
    if (!session.exited) {
      try { session.proc.kill('SIGKILL'); } catch (e) {}
    }
  }, 1500);
  await session.finishedPromise;
  try { await fsp.unlink(session.outputPath); } catch (e) {}
  await cleanupTempFiles(session.tempFiles);
  offlineSession = null;
  return { success: true };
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

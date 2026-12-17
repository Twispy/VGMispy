const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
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
    title: 'VGM Vinyl Creator v2.1.4',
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

  // Log any renderer crashes and alert user instead of leaving a silent black screen
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    const msg = `[Main] Renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`;
    console.error(msg);
    logExport(msg);
    dialog.showErrorBox(
      'VGM Vinyl Creator — Erreur de rendu',
      `Le moteur d'affichage s'est arrêté (${details.reason}).\nLa fenêtre va être rechargée.\n\nConsulte export.log dans AppData\\Roaming\\vgm-vinyl-creator si le problème persiste.`
    );
    try { mainWindow.reload(); } catch (_) {}
  });
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('[Main] Page failed to load:', errorCode, errorDescription);
  });
}

// ─── Export & crash log helper ───
const EXPORT_LOG_FILE = path.join(app.getPath('userData'), 'export.log');
function logExport(line) {
  try {
    fs.appendFileSync(EXPORT_LOG_FILE, `[${new Date().toISOString()}] ${line}\n`, 'utf-8');
  } catch (_) {}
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
  closeAllVideoReaders();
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

// ─── IPC: Offline Audio PCM decode via FFmpeg (zero renderer OfflineAudioContext / OOM) ───
ipcMain.handle('offlineExport:decodeAudioPcm', async (event, opts) => {
  try {
    const { audioPath, startTime = 0, duration = 30 } = opts || {};
    if (!audioPath) return { success: false, error: 'Missing audioPath' };
    const ffmpegPath = getFfmpegPath();
    const sampleRate = 22050;
    const args = [
      '-ss', String(Math.max(0, startTime)),
      '-t', String(Math.max(0.1, duration)),
      '-i', audioPath,
      '-vn',
      '-ac', '1',
      '-ar', String(sampleRate),
      '-f', 'f32le',
      'pipe:1',
    ];
    logExport(`decodeAudioPcm start: ${path.basename(audioPath)} [${startTime}s, dur=${duration}s]`);
    return await new Promise((resolve) => {
      const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = [];
      let stderr = '';
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.stderr.on('data', (c) => { stderr = (stderr + c.toString()).slice(-1000); });
      proc.on('error', (err) => resolve({ success: false, error: err.message }));
      proc.on('close', (code) => {
        if (code !== 0) {
          logExport(`decodeAudioPcm error (${code}): ${stderr.trim()}`);
          return resolve({ success: false, error: stderr.trim() || `Audio decode failed (${code})` });
        }
        const raw = Buffer.concat(chunks);
        const count = Math.floor(raw.byteLength / 4);
        const f32 = new Float32Array(raw.buffer, raw.byteOffset, count);
        let peak = 0;
        const int16 = new Int16Array(count);
        for (let i = 0; i < count; i++) {
          const s = f32[i];
          const a = Math.abs(s);
          if (a > peak) peak = a;
          const c = s > 1 ? 1 : s < -1 ? -1 : s;
          int16[i] = Math.round(c * 32767);
        }
        logExport(`decodeAudioPcm ok: ${count} samples, peak=${peak.toFixed(4)}`);
        resolve({
          success: true,
          sampleRate,
          peak,
          durationSec: count / sampleRate,
          pcmInt16: Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength),
        });
      });
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── IPC: Probe audio duration via FFmpeg (for ElevenLabs TTS mp3) ───
ipcMain.handle('offlineExport:probeDuration', async (event, filePath) => {
  try {
    const ffmpegPath = getFfmpegPath();
    const sampleRate = 8000;
    return await new Promise((resolve) => {
      const proc = spawn(ffmpegPath, ['-i', filePath, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let totalBytes = 0;
      proc.stdout.on('data', (c) => { totalBytes += c.length; });
      proc.on('error', () => resolve({ success: false, duration: 0 }));
      proc.on('close', () => resolve({ success: true, duration: (totalBytes / 2) / sampleRate }));
    });
  } catch (err) {
    return { success: false, duration: 0 };
  }
});

// ─── Sequential FFmpeg video frame readers (replaces slow/crashing <video> random seeking) ───
const videoReaders = new Map();

function spawnVideoReaderProcess(reader) {
  const ffmpegPath = getFfmpegPath();
  const { videoPath, trimStart, trimEnd, width, height, fps } = reader;
  const args = ['-ss', String(Math.max(0, trimStart || 0))];
  if (trimEnd && trimEnd > (trimStart || 0)) {
    args.push('-t', String(trimEnd - (trimStart || 0)));
  }
  args.push(
    '-i', videoPath,
    '-an',
    '-vf', `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    'pipe:1'
  );

  const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'ignore'] });
  reader.proc = proc;
  reader.partial = Buffer.alloc(0);

  proc.stdout.on('data', (chunk) => {
    if (reader.closed) return;
    reader.partial = reader.partial.length ? Buffer.concat([reader.partial, chunk]) : chunk;
    while (reader.partial.length >= reader.frameBytes) {
      const frame = reader.partial.subarray(0, reader.frameBytes);
      // Copy frame slice so reader.partial can be GC'd cleanly
      const copy = Buffer.from(frame);
      reader.partial = reader.partial.subarray(reader.frameBytes);
      reader.framesProducedInLoop++;
      if (reader.waiters.length > 0) {
        const w = reader.waiters.shift();
        w(copy);
      } else {
        reader.queue.push(copy);
        if (reader.queue.length >= 8 && proc.stdout && !proc.stdout.isPaused()) {
          proc.stdout.pause();
        }
      }
    }
  });

  proc.on('close', () => {
    if (reader.closed) return;
    // Seamless loop: if this pass yielded at least 1 frame, restart at trimStart
    if (reader.framesProducedInLoop > 0) {
      reader.framesProducedInLoop = 0;
      spawnVideoReaderProcess(reader);
    } else {
      // Video unreadable — resolve any pending waiters with null
      reader.failed = true;
      while (reader.waiters.length > 0) {
        reader.waiters.shift()(null);
      }
    }
  });

  proc.on('error', () => {
    reader.failed = true;
    while (reader.waiters.length > 0) {
      reader.waiters.shift()(null);
    }
  });
}

function closeAllVideoReaders() {
  for (const [, reader] of videoReaders) {
    reader.closed = true;
    try { if (reader.proc && !reader.proc.killed) reader.proc.kill('SIGKILL'); } catch (_) {}
    while (reader.waiters.length > 0) reader.waiters.shift()(null);
    reader.queue = [];
  }
  videoReaders.clear();
}

ipcMain.handle('offlineExport:openVideo', async (event, opts) => {
  try {
    const { id, videoPath, trimStart = 0, trimEnd = 0, width = 480, height = 270, fps = 30 } = opts || {};
    if (!id || !videoPath) return { success: false, error: 'Missing id or videoPath' };

    if (videoReaders.has(id)) {
      const old = videoReaders.get(id);
      old.closed = true;
      try { if (old.proc && !old.proc.killed) old.proc.kill('SIGKILL'); } catch (_) {}
      videoReaders.delete(id);
    }

    const reader = {
      id,
      videoPath,
      trimStart,
      trimEnd,
      width,
      height,
      fps,
      frameBytes: width * height * 4,
      queue: [],
      waiters: [],
      partial: Buffer.alloc(0),
      framesProducedInLoop: 0,
      closed: false,
      failed: false,
      proc: null,
    };
    videoReaders.set(id, reader);
    spawnVideoReaderProcess(reader);
    logExport(`openVideo [${id}]: ${path.basename(videoPath)} (${width}x${height} @ ${fps}fps)`);
    return { success: true, width, height };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('offlineExport:readVideoFrame', async (event, id) => {
  const reader = videoReaders.get(id);
  if (!reader || reader.closed || reader.failed) return null;
  if (reader.queue.length > 0) {
    const frame = reader.queue.shift();
    if (reader.queue.length < 4 && reader.proc?.stdout?.isPaused()) {
      reader.proc.stdout.resume();
    }
    return frame;
  }
  return new Promise((resolve) => {
    reader.waiters.push(resolve);
  });
});

ipcMain.handle('offlineExport:closeVideos', async () => {
  closeAllVideoReaders();
  return { success: true };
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
      ttsDelaySec = 0,
      autoDucking = true,
      duckingDb = -14,
      voiceVolume = 1.4,
      voiceBoost = true,
      tempFilesToClean = [],
    } = opts || {};

    if (!outputPath) return { success: false, error: 'Missing outputPath' };

    const ffmpegPath = getFfmpegPath();
    const encoder = format === 'mp4' ? await resolveH264Encoder(requestedEncoder) : 'libvpx-vp9';
    const vArgs = buildVideoCodecArgs(format, encoder, quality);
    const audioBitrate = AUDIO_BITRATES[quality] || '256k';

    const args = [
      '-y',
      '-thread_queue_size', '64',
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
      // Build exact sample-accurate audio filtergraph (norm + fades + dynamic sidechaincompress auto-ducking)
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
      musicFilters.push(`apad=whole_dur=${Number(duration).toFixed(3)}`, `atrim=0:${Number(duration).toFixed(3)}`);

      if (hasTts) {
        const delayMs = Math.max(0, Math.round((ttsDelaySec || 0) * 1000));
        const clampedVoiceVol = Math.max(0.2, Math.min(3.5, Number(voiceVolume) || 1.0));
        const ttsFilters = ['aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'];
        if (voiceBoost !== false) {
          // Clean broadcast vocal presence: remove low rumble + level quiet syllables
          ttsFilters.push('highpass=f=85');
          ttsFilters.push('acompressor=threshold=-20dB:ratio=3.5:attack=10:release=140:makeup=2');
        }
        if (Math.abs(clampedVoiceVol - 1) > 0.005) {
          ttsFilters.push(`volume=${clampedVoiceVol.toFixed(3)}`);
        }
        ttsFilters.push('alimiter=limit=0.95:attack=3:release=50');
        if (delayMs > 0) {
          ttsFilters.push(`adelay=${delayMs}|${delayMs}`);
        }
        ttsFilters.push(`apad=whole_dur=${Number(duration).toFixed(3)}`, `atrim=0:${Number(duration).toFixed(3)}`);

        if (autoDucking !== false) {
          // Dynamic sidechain auto-ducking (-6 to -24 dB while voice speaks,
          // smooth 300ms recovery back to 0 dB during pauses, drops & outro)
          const absDb = Math.max(6, Math.min(24, Math.abs(duckingDb || 14)));
          const ratio = Math.max(2.5, Math.min(20, Number((absDb * 0.8).toFixed(1))));
          const fc = [
            `[1:a]${musicFilters.join(',')}[music]`,
            `[2:a]${ttsFilters.join(',')}[tts_full]`,
            `[tts_full]asplit=2[tts_mix][tts_sc]`,
            `[music][tts_sc]sidechaincompress=threshold=0.015:ratio=${ratio}:attack=15:release=300:knee=4:detection=rms:link=average:level_sc=2.2:makeup=1[music_ducked]`,
            `[music_ducked][tts_mix]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:attack=5:release=50[aout]`,
          ].join(';');
          args.push('-filter_complex', fc, '-map', '0:v:0', '-map', '[aout]');
        } else {
          const fc = [
            `[1:a]${musicFilters.join(',')}[music]`,
            `[2:a]${ttsFilters.join(',')}[tts_mix]`,
            `[music][tts_mix]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:attack=5:release=50[aout]`,
          ].join(';');
          args.push('-filter_complex', fc, '-map', '0:v:0', '-map', '[aout]');
        }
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
    logExport(`offlineExport:start (${format}, ${quality}, ${encoder}) dur=${duration}s -> ${outputPath}`);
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
    closeAllVideoReaders();
    await cleanupTempFiles(session.tempFiles);
    offlineSession = null;

    if (session.cancelled) {
      try { await fsp.unlink(session.outputPath); } catch (e) {}
      logExport('offlineExport:finish cancelled');
      return { success: false, error: 'Cancelled' };
    }
    if (res.code === 0) {
      console.log(`✅ [OfflineExport] Complete (${session.encoder}):`, session.outputPath);
      logExport(`offlineExport:finish SUCCESS (${session.encoder}) -> ${session.outputPath}`);
      return { success: true, path: session.outputPath, encoderUsed: session.encoder };
    }
    try { await fsp.unlink(session.outputPath); } catch (e) {}
    logExport(`offlineExport:finish FAILED code=${res.code}: ${res.error}`);
    return { success: false, error: res.error || `FFmpeg exited with code ${res.code}` };
  } catch (err) {
    await cleanupTempFiles(session.tempFiles);
    offlineSession = null;
    return { success: false, error: err.message };
  }
});

ipcMain.handle('offlineExport:cancel', async () => {
  closeAllVideoReaders();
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

// ─── IPC: Reveal exported file in Explorer ───
ipcMain.handle('shell:showInFolder', async (event, filePath) => {
  if (filePath) shell.showItemInFolder(filePath);
  return { success: true };
});

// ─── IPC: Save thumbnail (JPG / PNG) ───
ipcMain.handle('thumbnail:save', async (event, payload) => {
  // Backward-compatible: accept either raw ArrayBuffer or { arrayBuffer, defaultName, format }
  const isObj = payload && typeof payload === 'object' && !(payload instanceof ArrayBuffer) && !ArrayBuffer.isView(payload);
  const arrayBuffer = isObj ? payload.arrayBuffer : payload;
  const format = isObj && payload.format === 'jpg' ? 'jpg' : 'png';
  const defaultName = (isObj && payload.defaultName) ? payload.defaultName : `vgm-thumbnail.${format}`;
  const filters = format === 'jpg'
    ? [{ name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }, { name: 'All Files', extensions: ['*'] }]
    : [{ name: 'PNG Image', extensions: ['png'] }, { name: 'All Files', extensions: ['*'] }];

  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Exporter la miniature',
    defaultPath: defaultName,
    filters,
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
ipcMain.handle('project:save', async (event, projectData, defaultName) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Project',
    defaultPath: defaultName || 'vgm-project.json',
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

// ─── IGDB: Fetch remote cover image as data URL (avoids canvas CORS taint for palette & export) ───
ipcMain.handle('api:fetchImageDataUrl', async (event, imageUrl) => {
  try {
    if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
      return { success: false, error: 'Invalid URL' };
    }
    return await new Promise((resolve) => {
      const req = https.get(imageUrl, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          https.get(res.headers.location, (r2) => {
            const chunks = [];
            r2.on('data', c => chunks.push(c));
            r2.on('end', () => {
              const mime = r2.headers['content-type'] || 'image/jpeg';
              const b64 = Buffer.concat(chunks).toString('base64');
              resolve({ success: true, dataUrl: `data:${mime};base64,${b64}` });
            });
          }).on('error', e => resolve({ success: false, error: e.message }));
          return;
        }
        if (res.statusCode >= 400) {
          return resolve({ success: false, error: `HTTP ${res.statusCode}` });
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const mime = res.headers['content-type'] || 'image/jpeg';
          const b64 = Buffer.concat(chunks).toString('base64');
          resolve({ success: true, dataUrl: `data:${mime};base64,${b64}` });
        });
      });
      req.on('error', e => resolve({ success: false, error: e.message }));
    });
  } catch (e) {
    return { success: false, error: e.message };
  }
});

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

'use strict';
/*
 * Server-side video conversion, started by an operator ("Convert for iPad") for a video's current draft file.
 * Uploads themselves are stored unchanged.
 *
 * Conversions run in a background queue (one file at a time) and produce an MP4 that plays on iPads
 * (H.264 8-bit 4:2:0, long side ≤ MAX_LONG_SIDE px, ≤ MAX_FPS fps, AAC, "faststart" = index at the front), changing
 * as little as possible:
 *   copy     – already compatible: streams are copied bit for bit, only repackaged (no quality or bitrate change);
 *   audio    – compatible video, other audio codec: video copied, audio converted to AAC;
 *   reencode – otherwise, or when forced ("Re-encode anyway"): video re-encoded at near-lossless quality (CRF 17, no bitrate cap).
 * The draft keeps its current file until the conversion has finished, then it is switched to the converted file (and its
 * duration). Failed conversions keep the current file.
 *
 * ffmpeg: FFMPEG_PATH, else the binary bundled by the `ffmpeg-static` package, else `ffmpeg` on the PATH.
 * VIDEO_CONVERSION=off turns the feature off.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { db, now, DATA_DIR, UPLOAD_DIR } = require('./db');

const MAX_LONG_SIDE = 2560;
const MAX_FPS = 60;
const H264_PROFILES = ['High', 'Main', 'Baseline', 'Constrained Baseline'];
const JOB_TIMEOUT_MS = 60 * 60e3;

// Copies of the files to convert wait here (outside the publicly served uploads folder).
const INCOMING_DIR = path.join(DATA_DIR, 'incoming');
fs.mkdirSync(INCOMING_DIR, { recursive: true });
const VIDEO_DIR = path.join(UPLOAD_DIR, 'videos');

function findFfmpeg() {
  const candidates = [];
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  else {
    try { const p = require('ffmpeg-static'); if (p && fs.existsSync(p)) candidates.push(p); } catch { /* not installed */ }
    candidates.push('ffmpeg');
  }
  for (const bin of candidates) {
    const r = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 15e3 });
    if (r.status === 0 && /libx264/.test(r.stdout)) return { bin };
    if (r.status === 0) return { bin: null, reason: `ffmpeg (${bin}) has no H.264 encoder (libx264).` };
  }
  return { bin: null, reason: 'ffmpeg was not found. Run "npm install" (installs ffmpeg-static) or set FFMPEG_PATH.' };
}

let FFMPEG = null;
let disabledReason = null;
if (/^(off|0|false|no)$/i.test(process.env.VIDEO_CONVERSION || '')) disabledReason = 'Turned off (VIDEO_CONVERSION=off).';
else {
  const f = findFfmpeg();
  FFMPEG = f.bin; disabledReason = f.reason || null;
  if (!FFMPEG) console.warn(`[video conversion] not available: ${disabledReason}`);
}

const info = () => ({ enabled: !!FFMPEG, reason: disabledReason, maxLongSide: MAX_LONG_SIDE, maxFps: MAX_FPS });
const PENDING = ['queued', 'running'];
let paused = false;
let running = null; // { jobId, videoId, child }

const rm = (p) => p && fs.rm(p, { force: true }, () => {});
const getJob = (id) => db.prepare('SELECT * FROM video_jobs WHERE id = ?').get(id);
const setJob = (id, fields) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE video_jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
};
function auditJob(job, action, details) {
  db.prepare('INSERT INTO audit_log (at, staff_id, username, role, action, entity, entity_id, details) VALUES (?,?,?,?,?,?,?,?)')
    .run(now(), job.staff_id, job.username, job.role, action, 'video', String(job.video_id), JSON.stringify(details));
}

/** Latest conversion job of a video, in the shape the operator UI uses (null if none). */
function latestJob(videoId) {
  const j = db.prepare('SELECT * FROM video_jobs WHERE video_id = ? ORDER BY id DESC LIMIT 1').get(videoId);
  if (!j) return null;
  let mode = null; try { mode = JSON.parse(j.info || '{}').mode || null; } catch { /* ignore */ }
  return { id: j.id, status: j.status, progress: j.progress, error: j.error, output: j.output, originalName: j.original_name, mode,
    createdAt: j.created_at, startedAt: j.started_at, finishedAt: j.finished_at };
}
// Videos whose file is being copied for a conversion (before the job row exists): videoId -> { cancelled }.
const preparing = new Map();
const isPending = (videoId) => preparing.has(videoId)
  || !!db.prepare(`SELECT 1 FROM video_jobs WHERE video_id = ? AND status IN ('queued','running')`).get(videoId);

/** Cancels queued/running conversions of a video (new upload, discarded draft, deleted video). */
function cancel(videoId) {
  const prep = preparing.get(videoId);
  if (prep) { prep.cancelled = true; preparing.delete(videoId); }
  for (const j of db.prepare(`SELECT * FROM video_jobs WHERE video_id = ? AND status IN ('queued','running')`).all(videoId)) {
    setJob(j.id, { status: 'cancelled', finished_at: now() });
    if (j.status === 'queued') rm(path.join(INCOMING_DIR, j.source));
  }
  if (running && running.videoId === videoId) running.child?.kill('SIGKILL'); // its close handler cleans up
}

/**
 * Queues the conversion of a stored video file (a copy is converted; the original stays in place).
 * Replaces any pending conversion of the same video. staff: { id, username, role } (for the change log).
 * The copy is asynchronous (files can be 1 GB; a synchronous copy would stall every other request).
 * Resolves with the job id, or null if the conversion was cancelled while the file was being copied.
 */
async function enqueue(videoId, file, originalName, staff, { force = false } = {}) {
  cancel(videoId);
  const prep = { cancelled: false };
  preparing.set(videoId, prep);
  const src = path.join(INCOMING_DIR, crypto.randomBytes(12).toString('hex') + (path.extname(file) || '.mp4'));
  try {
    await fs.promises.copyFile(path.join(VIDEO_DIR, path.basename(file)), src);
  } catch (e) {
    if (preparing.get(videoId) === prep) preparing.delete(videoId);
    rm(src);
    throw e;
  }
  if (prep.cancelled) { rm(src); return null; }
  preparing.delete(videoId);
  const id = db.prepare(`INSERT INTO video_jobs (video_id, source, original_name, status, progress, force, staff_id, username, role, created_at)
    VALUES (?,?,?, 'queued', 0, ?, ?,?,?,?)`).run(videoId, path.basename(src), originalName || null, force ? 1 : 0,
    staff?.id ?? null, staff?.username ?? null, staff?.role ?? null, now()).lastInsertRowid;
  setImmediate(kick);
  return id;
}

function kick() {
  if (running || paused || !FFMPEG) return;
  const job = db.prepare("SELECT * FROM video_jobs WHERE status = 'queued' ORDER BY id LIMIT 1").get();
  if (!job) return;
  running = { jobId: job.id, videoId: job.video_id, child: null };
  convert(job)
    .catch((e) => console.error('[video conversion]', e))
    .finally(() => { running = null; setImmediate(kick); });
}

/** Runs ffmpeg; resolves with { code, stderr }. onStdout receives stdout chunks (progress). */
function ffmpeg(args, onStdout) {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (running) running.child = child;
    try { os.setPriority(child.pid, 10); } catch { /* keep the web server responsive while converting */ }
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-200e3); });
    child.stdout.on('data', (d) => onStdout && onStdout(String(d)));
    const timer = setTimeout(() => child.kill('SIGKILL'), JOB_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stderr: String(e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
}

const hms = (m) => (m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null);
/** Reads basic stream facts from ffmpeg's header output. */
function parseProbe(text) {
  const line = (text.match(/Stream #\d+:\d+[^\n]*?: Video: [^\n]*/) || [''])[0];
  // e.g. "Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 4736x3456, 46419 kb/s, 24 fps"
  const head = line.match(/Video: ([\w-]+)(?: \(([^)]*)\))?[^,]*, (\w+)/);
  const dims = line.match(/, (\d{2,5})x(\d{2,5})/);
  const fps = line.match(/, ([\d.]+) fps/);
  const audio = text.match(/Stream #\d+:\d+[^\n]*?: Audio: ([\w-]+)/);
  return {
    duration: hms(text.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/)),
    codec: head ? head[1] : null, profile: head ? head[2] || null : null, pixFmt: head ? head[3] : null,
    width: dims ? Number(dims[1]) : null, height: dims ? Number(dims[2]) : null,
    fps: fps ? Number(fps[1]) : null, audio: audio ? audio[1] : null,
  };
}
/** What has to change for iPad playback (see the header comment). */
function planFor(input) {
  const videoOk = input.codec === 'h264' && H264_PROFILES.includes(input.profile) && input.pixFmt === 'yuv420p'
    && input.width && Math.max(input.width, input.height) <= MAX_LONG_SIDE && (!input.fps || input.fps <= MAX_FPS + 0.5);
  if (!videoOk) return 'reencode';
  return !input.audio || input.audio === 'aac' ? 'copy' : 'audio';
}
function ffmpegError(stderr) {
  const lines = stderr.split('\n').map((l) => l.replace(/^(\[[^\]]*\]\s*)+/, '').trim())
    .filter((l) => l && !/^(Input #|Output #|Stream #|Metadata:|Duration:|Side data:|frame=|Press |\w+\s+: )/.test(l));
  return (lines.slice(-2).join(' ') || 'ffmpeg failed.').slice(0, 300);
}

async function convert(job) {
  const src = path.join(INCOMING_DIR, job.source);
  const outName = crypto.randomBytes(12).toString('hex') + '.mp4';
  const part = path.join(INCOMING_DIR, outName + '.part');
  setJob(job.id, { status: 'running', started_at: now(), progress: 0 });
  const stillWanted = () => getJob(job.id)?.status === 'running';
  const fail = (error, details = {}) => {
    rm(src); rm(part);
    if (!stillWanted()) return;
    setJob(job.id, { status: 'failed', error, finished_at: now() });
    auditJob(job, 'video_conversion_failed', { jobId: job.id, originalName: job.original_name, error, ...details });
  };

  if (!fs.existsSync(src)) return fail('The uploaded file is missing on the server. Please upload it again.');
  // ffmpeg -i without an output only prints the input's description (and exits with an error, which is expected).
  const probe = await ffmpeg(['-i', src]);
  const input = parseProbe(probe.stderr);
  if (!stillWanted()) { rm(src); return; }
  if (!input.codec) return fail('The file does not contain a readable video stream (is it a video file?).');

  const mode = job.force ? 'reencode' : planFor(input);
  const videoArgs = mode !== 'reencode' ? ['-c:v', 'copy'] : [
    // Long side ≤ MAX_LONG_SIDE (works for landscape and portrait; ffmpeg applies rotation metadata first), even dimensions.
    '-vf', `scale=w='if(gte(iw,ih),min(${MAX_LONG_SIDE},trunc(iw/2)*2),-2)':h='if(gte(iw,ih),-2,min(${MAX_LONG_SIDE},trunc(ih/2)*2))'`,
    ...(input.fps && input.fps > MAX_FPS + 0.5 ? ['-r', String(MAX_FPS)] : []),
    // Near-lossless quality, no bitrate cap.
    '-c:v', 'libx264', '-preset', 'medium', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-crf', '17'];
  const audioArgs = mode === 'copy' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '256k', '-ac', '2'];
  const args = ['-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', ...videoArgs, ...audioArgs,
    '-sn', '-dn', '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', '-f', 'mp4', part];
  let outTime = 0; let lastWrite = 0;
  const res = await ffmpeg(args, (chunk) => {
    for (const m of chunk.matchAll(/out_time_us=(\d+)/g)) outTime = Math.max(outTime, Number(m[1]) / 1e6);
    if (input.duration && Date.now() - lastWrite > 1000 && stillWanted()) {
      lastWrite = Date.now();
      setJob(job.id, { progress: Math.min(0.99, outTime / input.duration) });
    }
  });
  if (!stillWanted()) { rm(src); rm(part); return; }
  if (res.code !== 0) return fail(ffmpegError(res.stderr), { input, mode });

  const output = parseProbe(res.stderr.slice(res.stderr.indexOf('Output #0')));
  const duration = Math.round((outTime || input.duration || 0) * 100) / 100 || null;
  const target = path.join(VIDEO_DIR, outName);
  try { fs.renameSync(part, target); } catch { fs.copyFileSync(part, target); rm(part); }
  const details = { jobId: job.id, originalName: job.original_name, file: outName, duration, mode, forced: !!job.force,
    input: { codec: input.codec, profile: input.profile, pixFmt: input.pixFmt, width: input.width, height: input.height, fps: input.fps, audio: input.audio, bytes: fs.statSync(src).size },
    output: { width: output.width, height: output.height, bytes: fs.statSync(target).size } };
  rm(src);

  // Switch the draft to the converted file, unless the job was superseded meanwhile or the video is gone.
  const applied = db.transaction(() => {
    if (!stillWanted()) return false;
    const v = db.prepare('SELECT * FROM videos WHERE id = ? AND deleted_at IS NULL').get(job.video_id);
    if (!v) { setJob(job.id, { status: 'cancelled', finished_at: now() }); return false; }
    const draft = JSON.parse(v.draft);
    Object.assign(draft, { file: outName, originalName: job.original_name || draft.originalName || null, duration });
    db.prepare('UPDATE videos SET draft = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(draft), now(), v.id);
    setJob(job.id, { status: 'done', progress: 1, output: outName, duration, info: JSON.stringify(details), finished_at: now() });
    return true;
  })();
  if (applied) auditJob(job, 'video_converted', details); else rm(target);
}

// Conversions interrupted by a server restart start again.
db.prepare("UPDATE video_jobs SET status = 'queued', progress = 0 WHERE status = 'running'").run();
setImmediate(kick);

/** Holds the queue (jobs stay queued). Used by the test suite; also handy for maintenance. */
function setPaused(p) { paused = !!p; if (!paused) setImmediate(kick); }

module.exports = { parseProbe, planFor, info, enqueue, cancel, latestJob, isPending, setPaused, INCOMING_DIR, VIDEO_DIR, PENDING, FFMPEG: () => FFMPEG };

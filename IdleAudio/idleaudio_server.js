// Idle Audio (server part)
// -------------------------
// FM-DX encodes the audio stream with FFmpeg 24/7, even when nobody is listening,
// which wastes CPU (and, on a Pi, heat/throttle). This plugin pauses just the FFmpeg
// audio encoder when the audio stream has no listeners, and resumes it the instant
// someone connects. Tuner control, RDS and the website are NOT affected — only the
// MP3 audio encoder is paused.
//
// How it pauses: SIGSTOP / SIGCONT on the FFmpeg process. The arecord capture (which
// holds the sound card) is left running, so the device is never released and resume is
// instant and glitch-free. FM-DX's "frozen FFmpeg" watchdog is driven by FFmpeg's own
// stderr, and a stopped process emits none, so pausing never trips it.
//
// Leak guard: while the encoder is stopped it does not read its stdin, but FM-DX keeps
// feeding it captured PCM. On a server whose audio pipeline does not bound that write,
// the PCM queues in memory without limit over a long idle period (a real ~1 GB/h leak).
// So on load we wrap each audio provider's PCM-write to DROP samples whenever the
// encoder's stdin is not draining (its write backlog passes a small cap) or is gone.
// Nobody is listening while paused, so nothing audible is lost, and writes resume the
// instant the encoder drains after SIGCONT. The guard is idempotent and never touches
// the capture, so the glitch-free-resume guarantee above is unaffected.
//
// Fail-safe by design:
//   - Linux only (uses POSIX stop/continue signals). On any other OS it stays dormant.
//   - It only acts if it can positively identify EXACTLY ONE FM-DX audio FFmpeg among
//     this server's own child processes. If unsure, it does nothing.
//   - If it can't read the live listener count, it never pauses.
//   - It always resumes the encoder on shutdown, and clears any left-over stopped
//     encoder on startup, so it can never leave audio silenced.
//
// Admin:  GET /idleaudio/admin , POST /idleaudio/toggle , POST /idleaudio/idle?seconds=N
//
// Idle Audio by konvlachos.
'use strict';
const fs = require('fs');
const path = require('path');
const router = require('../../server/endpoints');
const { logInfo, logWarn } = require('../../server/console');
// the same 3las audio-server singleton FM-DX uses -> gives us the live listener count
const audioServer = (() => { try { return require('../../server/stream/3las.server'); } catch (_) { return null; } })();

const TITLE = '[Idle Audio]';
const DATA = path.join(__dirname, '../../plugins_configs/idleaudio.json');

let cfg = { enabled: true, idleSeconds: 30, pollMs: 2000 };
try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(DATA, 'utf8')) }; } catch (_) { /* first run */ }
function clampCfg() {
  cfg.enabled = cfg.enabled !== false;
  cfg.idleSeconds = Math.min(3600, Math.max(0, Math.round(Number(cfg.idleSeconds) || 0)));
  cfg.pollMs = Math.min(60000, Math.max(500, Math.round(Number(cfg.pollMs) || 2000)));
}
clampCfg();
function save() { try { fs.writeFileSync(DATA, JSON.stringify(cfg, null, 2)); } catch (e) { logWarn(`${TITLE} could not save config: ${e.message}`); } }

const isLinux = process.platform === 'linux';
let paused = false;      // is OUR ffmpeg currently SIGSTOPped
let ffPid = null;        // the audio ffmpeg pid we manage
let idleSince = null;    // when listeners last became 0
let warnedUnsupported = false;
let hooked = false;

// ---------- live audio-listener count ----------
function listeners() {
  try {
    const S = audioServer && audioServer.Server;
    if (!S || !S.Clients) return null;                 // unknown -> fail-safe (never pause)
    let n = S.Clients.size;
    if (S.FallbackClients) {
      if (S.FallbackClients.mp3) n += S.FallbackClients.mp3.size;
      if (S.FallbackClients.wav) n += S.FallbackClients.wav.size;
    }
    return n;
  } catch (_) { return null; }
}

// ---------- leak guard: bound the PCM queue into the encoder ----------
// Wrap each fallback provider's InsertData so it drops PCM while the encoder is not
// draining its stdin (i.e. we stopped it, or a pipe stalled). Idempotent; re-applied
// each tick so it also covers providers created/recreated after we loaded.
const PCM_QUEUE_CAP = 1 << 20; // 1 MB ~= 5 s of 48 kHz / 16-bit / stereo PCM
let guardedCount = 0;
function guardProviders() {
  try {
    const S = audioServer && audioServer.Server;
    if (!S || !S.FallbackProvider) return;
    for (const fmt of Object.keys(S.FallbackProvider)) {
      const prov = S.FallbackProvider[fmt];
      if (!prov || prov.__idleAudioGuarded || typeof prov.InsertData !== 'function') continue;
      const orig = prov.InsertData.bind(prov);
      prov.InsertData = function (buffer) {
        const stdin = prov.Process && prov.Process.stdin;
        if (!stdin || stdin.destroyed || stdin.writable === false) return;
        if (stdin.writableLength > PCM_QUEUE_CAP) return; // encoder not draining -> drop
        try { return orig(buffer); } catch (_) { /* EPIPE: encoder gone, ignore */ }
      };
      prov.__idleAudioGuarded = true;
      guardedCount++;
      logInfo(`${TITLE} leak guard installed on the ${fmt} audio feed.`);
    }
  } catch (_) { /* never break the server over this */ }
}

// ---------- find the FM-DX audio ffmpeg among OUR descendants (/proc) ----------
function rf(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } }
function cmdline(pid) { const c = rf(`/proc/${pid}/cmdline`); return c ? c.replace(/\0/g, ' ').trim() : ''; }
function procState(pid) { const st = rf(`/proc/${pid}/stat`); if (!st) return ''; const i = st.lastIndexOf(')'); return (st.slice(i + 2).split(' ')[0] || ''); }
function isAudioFfmpeg(cmd) {
  // FM-DX's audio encoder: ffmpeg taking raw PCM from a pipe and writing MP3 to a pipe
  return /(^|\/|\s)ffmpeg(\s|$)/i.test(cmd) && /pipe:0/.test(cmd) && /pipe:1/.test(cmd) && /(libmp3lame|-f\s+mp3|-c:a)/.test(cmd);
}
function allPids() { try { return fs.readdirSync('/proc').filter(x => /^\d+$/.test(x)).map(Number); } catch (_) { return []; } }
function descendantPids() {
  const kids = {};
  for (const pid of allPids()) {
    const st = rf(`/proc/${pid}/stat`); if (!st) continue;
    const i = st.lastIndexOf(')'); const parts = st.slice(i + 2).split(' ');
    const ppid = Number(parts[1]);                     // after comm: state=[0], ppid=[1]
    (kids[ppid] = kids[ppid] || []).push(pid);
  }
  const out = new Set(); const q = [process.pid];
  while (q.length) { const p = q.shift(); for (const c of (kids[p] || [])) if (!out.has(c)) { out.add(c); q.push(c); } }
  return out;
}
function findFfmpeg() {
  const found = [];
  for (const pid of descendantPids()) if (isAudioFfmpeg(cmdline(pid))) found.push(pid);
  return found.length === 1 ? found[0] : null;         // exactly one, else fail-safe
}
function aliveFf(pid) { return pid && procState(pid) !== '' && isAudioFfmpeg(cmdline(pid)); }

// ---------- pause / resume ----------
function resume(reason) {
  if (!paused) return;
  paused = false;
  if (ffPid) { try { process.kill(ffPid, 'SIGCONT'); logInfo(`${TITLE} resumed audio encoder (${reason})`); } catch (e) { logWarn(`${TITLE} resume failed: ${e.message}`); } }
}
function pause() {
  const pid = findFfmpeg();
  if (!pid) return;                                    // can't positively identify -> do nothing
  ffPid = pid;
  try { process.kill(ffPid, 'SIGSTOP'); paused = true; logInfo(`${TITLE} no listeners; paused audio encoder (pid ${ffPid})`); }
  catch (e) { logWarn(`${TITLE} pause failed: ${e.message}`); paused = false; }
}

// resume the instant a listener connects: wrap the client Set's add()
function hookConnect() {
  if (hooked) return true;
  try {
    const S = audioServer && audioServer.Server;
    if (!S || !S.Clients || typeof S.Clients.add !== 'function') return false;
    const set = S.Clients; const origAdd = set.add.bind(set);
    set.add = function (v) { try { idleSince = null; resume('listener connecting'); } catch (_) {} return origAdd(v); };
    hooked = true; return true;
  } catch (_) { return false; }
}

function tick() {
  if (!isLinux) { if (!warnedUnsupported) { logWarn(`${TITLE} only works on Linux; staying dormant on ${process.platform}.`); warnedUnsupported = true; } return; }
  if (!hooked) hookConnect();
  guardProviders();   // keep the PCM-drop guard installed (covers (re)created providers)
  if (!cfg.enabled) { resume('plugin disabled'); return; }
  const n = listeners();
  if (n === null) { resume('listener count unavailable'); return; }   // fail-safe
  if (paused && !aliveFf(ffPid)) { paused = false; ffPid = null; }     // our ffmpeg was replaced
  if (n > 0) { idleSince = null; resume('listener present'); return; }
  if (idleSince === null) idleSince = Date.now();
  if (!paused && Date.now() - idleSince >= cfg.idleSeconds * 1000) pause();
}

let timer = null;
function start() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => { try { tick(); } catch (e) { logWarn(`${TITLE} tick error: ${e.message}`); } }, cfg.pollMs);
  if (timer.unref) timer.unref();
}

// ---------- safety: recover on startup, resume on shutdown ----------
function recoverStoppedOrphans() {
  // a previous unclean stop may have left a stopped audio ffmpeg: continue it so it can exit
  if (!isLinux) return;
  try { for (const pid of allPids()) if (procState(pid) === 'T' && isAudioFfmpeg(cmdline(pid))) { try { process.kill(pid, 'SIGCONT'); logInfo(`${TITLE} continued a left-over stopped audio encoder (pid ${pid})`); } catch (_) {} } } catch (_) {}
}
function cleanup() { try { if (paused && ffPid) process.kill(ffPid, 'SIGCONT'); } catch (_) {} }
process.on('exit', cleanup);
process.on('SIGTERM', () => { cleanup(); process.exit(0); });   // FM-DX itself has no SIGTERM handler (systemd uses it)

// ---------- admin endpoints ----------
function isAdmin(req) { return !!(req && req.session && req.session.isAdminAuthenticated === true); }
router.get('/idleaudio/admin', (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  res.json({
    settings: cfg,
    state: { paused, listeners: listeners(), ffmpegPid: ffPid, platform: process.platform },
    supported: isLinux && !!(audioServer && audioServer.Server && audioServer.Server.Clients)
  });
});
router.post('/idleaudio/toggle', (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  cfg.enabled = !cfg.enabled; save();
  if (!cfg.enabled) resume('disabled via admin');
  res.json({ ok: true, settings: cfg });
});
router.post('/idleaudio/idle', (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'admin only' });
  const v = Number((req.query && req.query.seconds) ?? (req.body && req.body.seconds));
  if (!(v >= 0)) return res.status(400).json({ error: 'seconds must be a number >= 0' });
  cfg.idleSeconds = Math.min(3600, Math.max(0, Math.round(v))); save();
  res.json({ ok: true, settings: cfg });
});

recoverStoppedOrphans();
start();
logInfo(`${TITLE} active (idle ${cfg.idleSeconds}s${isLinux ? '' : `, dormant on ${process.platform}`}); audio pauses when no one is listening.`);

module.exports = { listeners, findFfmpeg, isAudioFfmpeg, _cfg: () => cfg };

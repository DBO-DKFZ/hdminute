'use strict';
/* JOKE (temporary, remove before going live): back link and sound for the BEAST MODE page.
   The sound is beast-mode.mp3 ("Beast Mode – NBHD Nick", from myinstants.com). It plays for SHOW_MS and fades out
   over the last FADE_S seconds; the show (animations in beast.css) starts with it and comes to rest when it ends.
   The clip is played through the Web Audio API, because iPad Safari ignores the volume of a plain <audio> element,
   so a fade would not work there otherwise. */
(function () {
  // "← zurück" returns to the page the visitor came from; without history it follows its href ("/").
  document.getElementById('back').addEventListener('click', (e) => {
    if (history.length > 1 && document.referrer.startsWith(location.origin)) { e.preventDefault(); history.back(); }
  });

  // ---------- The show ends with the fade: animations come to rest (body.done, see beast.css) ----------
  const SHOW_MS = 10000; // the clip is cut here
  const FADE_S = 1.5;    // fade-out before the cut
  let endTimer = null;
  const onEnd = []; // extra end-of-show steps (sound)
  function endShow() { document.body.classList.add('done'); onEnd.forEach((f) => f()); }
  /** (Re)starts every CSS animation from the beginning and restarts the show clock. */
  function restartShow() {
    clearTimeout(endTimer);
    document.body.classList.remove('done');
    document.body.classList.add('reset'); void document.body.offsetWidth; document.body.classList.remove('reset');
    endTimer = setTimeout(endShow, SHOW_MS);
  }
  endTimer = setTimeout(endShow, SHOW_MS); // the silent show that starts on page load ends as well

  const AC = window.AudioContext || window.webkitAudioContext;
  const btn = document.getElementById('sound');
  if (!AC || !window.fetch) return; // no Web Audio: the page stays silent and the button stays hidden

  // ---------- Sound ----------
  const ctx = new AC();
  const master = ctx.createGain(); master.connect(ctx.destination); // mute switch
  let muted = false; let source = null;
  let phase = 'idle'; // idle (no sound yet) → playing → ended

  // Load and decode the clip once (callback form of decodeAudioData for older iPads).
  const clip = fetch('/beast/beast-mode.mp3')
    .then((r) => { if (!r.ok) throw new Error('clip ' + r.status); return r.arrayBuffer(); })
    .then((data) => new Promise((resolve, reject) => ctx.decodeAudioData(data, resolve, reject)));
  clip.catch(() => { btn.hidden = true; }); // no clip: stay silent

  function stopClip() { if (source) { try { source.stop(); } catch { /* already stopped */ } source = null; } }
  /** Starts the clip from the beginning with its fade-out, and restarts the animations at the same moment. */
  function startClip(buffer) {
    stopClip();
    const t = ctx.currentTime + 0.05; const end = t + SHOW_MS / 1000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(1, t); g.gain.setValueAtTime(1, end - FADE_S); g.gain.linearRampToValueAtTime(0.0001, end);
    source = ctx.createBufferSource(); source.buffer = buffer;
    source.connect(g); g.connect(master);
    source.start(t); source.stop(end + 0.05);
    restartShow(); phase = 'playing'; showMute();
  }
  /** Plays the show with sound. On iPads this must be called inside a tap (it unlocks the audio). */
  function play() {
    const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume();
    return Promise.all([resumed, clip]).then(([, buffer]) => {
      if (ctx.state !== 'running') return false;
      startClip(buffer); return true;
    }).catch(() => false);
  }

  function showMute() {
    btn.hidden = false; btn.classList.remove('ask');
    btn.textContent = muted ? '🔇 Ton aus' : '🔊 Ton an';
    btn.setAttribute('aria-pressed', String(!muted)); btn.setAttribute('aria-label', muted ? 'Ton einschalten' : 'Ton ausschalten');
  }
  function showAsk(text, label) {
    btn.hidden = false; btn.classList.add('ask'); btn.textContent = text;
    btn.removeAttribute('aria-pressed'); btn.setAttribute('aria-label', label);
  }
  function setMuted(m) { muted = m; master.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, 0.03); }
  onEnd.push(() => {
    if (phase !== 'playing') return; // a silent show just ends; the "Mit Ton!" button stays
    phase = 'ended'; stopClip();
    showAsk('🔁 Nochmal!', 'Nochmal abspielen');
  });

  // Start straight away where the browser allows sound without a tap; otherwise ask for a tap anywhere.
  // Browsers unlock sound on the *end* of a touch (pointerup/touchend) or a mouse click, not on touch start.
  let ignoreClick = false; // the tap that turns the sound on must not also toggle mute
  const EVENTS = ['pointerup', 'touchend', 'click'];
  const listen = (on) => EVENTS.forEach((ev) => (on ? document.addEventListener : document.removeEventListener).call(document, ev, onFirstTap, true));
  function onFirstTap(e) {
    if (e.target.closest && e.target.closest('#back')) return; // leaving the page: no sound
    listen(false);
    if (e.type !== 'click' && e.target.closest && e.target.closest('#sound')) ignoreClick = true;
    play().then((ok) => { if (!ok) { ignoreClick = false; listen(true); } });
  }
  if (ctx.state === 'running') play();
  else { showAsk('🔊 Mit Ton!', 'Mit Ton abspielen'); listen(true); }

  btn.addEventListener('click', () => {
    if (ignoreClick) { ignoreClick = false; return; }
    if (phase === 'idle') return; // not started yet: the first tap is handled above
    if (phase === 'ended') { setMuted(false); play(); return; } // "Nochmal!"
    setMuted(!muted); showMute();
  });

  // Pause while the page is hidden, stop when it is left.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ctx.suspend(); else if (phase === 'playing') ctx.resume().catch(() => {});
  });
  window.addEventListener('pagehide', () => { clearTimeout(endTimer); stopClip(); ctx.close(); });
})();

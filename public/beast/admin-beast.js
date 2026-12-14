'use strict';
/* JOKE (temporary, remove before going live): BEAST MODE switch for the operator area.
   The sidebar button turns the whole operator UI into the flashy theme in admin-beast.css (class "beast" on <html>)
   and back. The choice is remembered in this browser (localStorage), so it survives reloads and page changes.
   Switching it on plays a short intro (photo and title slam in, flash, falling bling) and the first seconds of beast-mode.mp3.
   While it is on, the sidebar logo shows the photo too (beast.jpg): it wears an accessory per page, reacts to saves,
   publishes and errors, and says the short motivation lines in a speech bubble. Tapping it shows a player card,
   holding it shows the beast big in the middle of the screen.
   Loaded in <head> (not deferred) so the theme is applied before the first paint. */
(function () {
  const KEY = 'hdm-beast';
  const CLIP_S = 10;     // seconds of the sound clip played when switching on (the file is ~18.7 s)
  const FADE_S = 1.5;    // fade-out at its end
  const INTRO_MS = 3200; // how long the intro overlay stays in the page (fades out from 2.6 s, see admin-beast.css)
  // Two-line label: small first line, big second line (.beast-wrap .beast-mode .big in admin.css).
  const LABEL_OFF = '<span>🔥 tap to enter</span> <span class="big">BEAST MODE 🔥</span>';
  const LABEL_ON = '<span>😴 back to</span> <span class="big">BORING MODE</span>';
  const BLING = ['🔥', '💎', '💯', '⚡', '✨', '💸', '👑', '🏆'];
  // Random pop-ups while beast mode is on (see sprinkle below).
  const POPS = [...BLING, '🚀', '😎', '🤑', '🎉', '💪', '🥇', '🌟', '💥', '🦁', '🎯'];
  const POP_EVERY_MS = [500, 1100]; // random gap between two pop-ups
  const POP_MAX = 6;                // at most this many on screen at once
  // Cringe motivation lines (grindset, gym bro, beast/alpha – all pro-prevention), one at a time.
  const HYPE = [
    'ONE MINUTE A DAY. ZERO VAPES A LIFETIME. THAT\'S THE GRIND.',
    'WHILE THEY WERE VAPING, I WAS QUIZZING',
    'MY LUNGS DON\'T TAKE DAYS OFF. NEITHER DO I.',
    'RISE. PREVENT. REPEAT.',
    'DO YOU EVEN PREVENT, BRO?',
    'EVERY DAY IS LUNG DAY 🫁💪',
    'DON\'T SKIP LUNG DAY',
    'THE ONLY THING I\'M HITTING IS MY DAILY PREVENTION MINUTE',
    'NO SHOTS. ONLY QUIZ POINTS.',
    'LIONS DON\'T VAPE. 🦁',
    'ALPHAS DON\'T DRINK. THEY HYDRATE. 💧',
    // short ones (3–4 words)
    'VAPES ARE FOR QUITTERS',
    'LUNGS OF STEEL 💪',
    'PREVENTION IS MY CARDIO',
    'NO VAPE, NO PROBLEM',
    'BREATHE LIKE A BEAST 🦁',
    'SOBER AND UNSTOPPABLE 💯',
    'GRIND. QUIZ. REPEAT.',
    'FRESH AIR ONLY 🌬️',
  ];
  const HYPE_EVERY_MS = [2000, 4000]; // random pause after one line's speech bubble before the next (each bubble stays 3–5 s, see bubbleMs)
  const POP_FRONT = 2 / 3;               // share of emoji pop-ups shown in front of the page (small, see-through); the rest float behind it
  const TICKER = '💯 BEAST MODE ACTIVATED 💯 · 🔥 PREVENTION MINUTE GOES HARD 🔥 · 👑 ADMIN ON DUTY 👑 · 💎 NO DAYS OFF 💎 · '
    + '📊 DATA EXPORT? MORE LIKE DATA FLEX 📊 · 💧 STAY HYDRATED 💧 · ⚡ ZERO BUGS, ALL VIBES ⚡ · ';

  const root = document.documentElement;
  let on = false;
  try { on = localStorage.getItem(KEY) === '1'; } catch { /* storage blocked: starts off */ }
  root.classList.toggle('beast', on);

  const reducedMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- Sound (Web Audio, so the fade-out also works on iPad Safari) ----------
  let ctx = null; let clip = null; let source = null;
  function stopClip() { if (source) { try { source.stop(); } catch { /* already stopped */ } source = null; } }
  /** Must run inside the click (unlocks audio on iPads). Silently does nothing if audio is unavailable. */
  function playClip() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !window.fetch) return;
    if (!ctx) ctx = new AC();
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    if (!clip) {
      clip = fetch('/beast/beast-mode.mp3')
        .then((r) => { if (!r.ok) throw new Error('clip ' + r.status); return r.arrayBuffer(); })
        .then((data) => new Promise((resolve, reject) => ctx.decodeAudioData(data, resolve, reject)));
      clip.catch(() => { clip = null; });
    }
    clip.then((buffer) => {
      if (!on) return; // switched off again while loading
      stopClip();
      const t = ctx.currentTime + 0.02; const end = t + CLIP_S;
      const g = ctx.createGain();
      g.gain.setValueAtTime(1, t); g.gain.setValueAtTime(1, end - FADE_S); g.gain.linearRampToValueAtTime(0.0001, end);
      source = ctx.createBufferSource(); source.buffer = buffer;
      source.connect(g); g.connect(ctx.destination);
      source.start(t); source.stop(end + 0.05);
    }).catch(() => {});
  }

  // ---------- Intro overlay ----------
  function intro() {
    if (reducedMotion()) return;
    const el = document.createElement('div');
    el.className = 'beast-intro';
    el.setAttribute('aria-hidden', 'true');
    const rnd = (a, b) => a + Math.random() * (b - a);
    const bling = Array.from({ length: 22 }, () => `<span style="--x:${rnd(0, 96).toFixed(1)}%;--s:${rnd(28, 64).toFixed(0)}px;`
      + `--d:${rnd(1.3, 2.1).toFixed(2)}s;--w:${rnd(0.2, 0.6).toFixed(2)}s;--r:${rnd(-200, 200).toFixed(0)}deg">`
      + `${BLING[Math.floor(Math.random() * BLING.length)]}</span>`).join('');
    el.innerHTML = `<div class="beast-intro-flash"></div><div class="beast-intro-bling">${bling}</div>
      <div class="beast-intro-stage"><div class="beast-intro-frame"><div class="beast-intro-ring"></div><img src="/beast/beast.jpg" alt=""></div>
      <div class="beast-intro-title"><span>BEAST MODE</span><span class="sub">ACTIVATED</span></div></div>`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), INTRO_MS);
  }

  // ---------- Random emoji pop-ups while beast mode is on ----------
  let popTimer = null;
  function popOne() {
    if (document.hidden || document.querySelectorAll('.beast-pop').length >= POP_MAX) return;
    const el = document.createElement('span');
    const front = Math.random() < POP_FRONT;
    el.className = front ? 'beast-pop front' : 'beast-pop';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = POPS[Math.floor(Math.random() * POPS.length)];
    const rnd = (a, b) => a + Math.random() * (b - a);
    const size = front ? rnd(22, 36) : rnd(30, 64);
    el.style.cssText = `left:${rnd(3, 93).toFixed(1)}vw;top:${rnd(6, 84).toFixed(1)}vh;--s:${size.toFixed(0)}px;`
      + `--r:${rnd(-30, 30).toFixed(0)}deg;--dx:${rnd(-40, 40).toFixed(0)}px;--d:${rnd(1.8, 2.8).toFixed(2)}s`;
    el.addEventListener('animationend', () => el.remove());
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4000); // in case animationend never fires
  }
  // ---------- The sidebar photo: page accessories, reactions, speech bubbles ----------
  // Page → look: [hat on the head ('' = none), sunglasses on the eyes]. Only cap, graduation hat, crown and sunglasses.
  const ACCESSORY = {
    dashboard: ['🧢', false], schools: ['🎓', false], participants: ['🧢', true], videos: ['', true],
    pools: ['👑', false], calendar: ['🧢', false], questionnaires: ['🎓', false], ranking: ['👑', false],
    export: ['', true], audit: ['🧢', true], users: ['👑', true],
  };
  const SAY_SAVE = ['LIGHT WORK 💪', 'THAT’S A REP 💯', 'EASY GAINS', 'LOCKED IN 🔒'];
  const SAY_ERROR = ['TOOK AN L 💀', 'PAIN IS WEAKNESS LEAVING 😤', 'SHAKE IT OFF, CHAMP'];
  const LONG_LINE = 30; // longer lines get a smaller font in the speech bubble, so they stay clear of the button below
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const avatar = () => document.querySelector('.beast-avatar');
  const avatarVisible = () => { const av = avatar(); return on && av && av.offsetParent !== null; };

  function makeAvatar() {
    const brand = document.querySelector('.side .brand');
    if (!brand || avatar()) return;
    // <div>s, not <span>s: admin.css styles every span in the brand (".side .brand span"), which would override these.
    const av = document.createElement('div');
    av.className = 'beast-avatar';
    av.innerHTML = '<div class="beast-avatar-in" aria-hidden="true"><div class="beast-face"></div><div class="beast-shades"></div>'
      + '<div class="beast-acc"></div></div><div class="beast-badge" aria-hidden="true"></div><div class="beast-bubble" aria-hidden="true"></div>';
    brand.prepend(av);
    wireAvatar(av);
    dressUp();
  }
  /** Puts on the accessory of the current page (from the #/page part of the address). */
  function dressUp() {
    const av = avatar(); if (!av) return;
    const name = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'dashboard';
    const key = ACCESSORY[name] ? name : Object.keys(ACCESSORY).find((k) => name.startsWith(k.slice(0, -1)));
    const [hat, shades] = ACCESSORY[key] || ['', false];
    const acc = av.querySelector('.beast-acc');
    if (acc.textContent !== hat) {
      acc.textContent = hat;
      acc.classList.remove('pop'); void acc.offsetWidth; acc.classList.add('pop'); // little pop when it changes
    }
    av.classList.toggle('shades-page', shades);
  }
  /** Speech bubble from the photo; false if the photo is not on screen (e.g. on the login page). */
  /** How long a bubble stays: 3 s, a little longer for long lines (max. 5 s). */
  const bubbleMs = (text) => Math.round(Math.min(5000, Math.max(3000, text.length * 85)));
  function say(text) {
    if (!avatarVisible()) return false;
    const b = avatar().querySelector('.beast-bubble');
    b.textContent = text;
    b.classList.toggle('long', text.length > LONG_LINE);
    b.style.setProperty('--bd', bubbleMs(text) + 'ms');
    b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
    return true;
  }
  let reactTimer = null; let shadesTimer = null;
  /** The photo reacts to a request: 'save' (bounce + 💪), 'error' (shake + 😤) or 'publish' (sunglasses + DEAL WITH IT). */
  function react(kind) {
    if (!avatarVisible()) return;
    if (kind !== 'error') addRep();
    const av = avatar();
    av.querySelector('.beast-badge').textContent = { save: '💪', publish: '🔥', error: '😤' }[kind];
    av.classList.remove('react-save', 'react-error'); void av.offsetWidth;
    av.classList.add(kind === 'error' ? 'react-error' : 'react-save');
    clearTimeout(reactTimer); reactTimer = setTimeout(() => av.classList.remove('react-save', 'react-error'), 1400);
    if (kind === 'publish') {
      av.classList.add('shades-react');
      clearTimeout(shadesTimer); shadesTimer = setTimeout(() => av.classList.remove('shades-react'), 4500);
      say('DEAL WITH IT 😎');
    } else if (kind === 'error') say(pick(SAY_ERROR));
    else if (Math.random() < 0.4) say(pick(SAY_SAVE));
  }
  // Watch the operator area's own API requests (all go through fetch('/api/a/…') in core.js) without changing them:
  // a successful change is a 'save' (or 'publish'), a failed one an 'error'. Reads, log in/out and previews are ignored.
  const SKIP = /^\/api\/a\/(login|logout|preview|questionnaires\/score-preview)\b/;
  if (window.fetch) {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = String(typeof input === 'string' ? input : (input && input.url) || '');
        const method = String((init && init.method) || 'GET').toUpperCase();
        if (on && url.startsWith('/api/a/') && method !== 'GET' && !SKIP.test(url)) {
          const publish = /\/publish$/.test(url.split('?')[0]);
          p.then((res) => { if (res.ok) react(publish ? 'publish' : 'save'); else if (res.status !== 401) react('error'); }, () => react('error'));
        }
      } catch { /* never get in the way of a request */ }
      return p;
    };
  }

  // ---------- Tap the photo: player card; hold it: the beast, unleashed ----------
  const HOLD_MS = 450; // press this long for "unleashed" instead of the card
  // Player stats grow with total reps: each starts at `base`, gains `per` points per rep and stops at `max`
  // (the bar shows value / max). VAPES never grows: it stays 0 however many reps.
  const CARD_STATS = [ // [label, base, per rep, max, suffix]
    ['STAMINA', 60, 1, 99, ''], ['VAPES', 0, 0, 0, ''], ['HYDRATION', 50, 2, 100, '%'],
    ['QUIZ IQ', 100, 1, 140, ''], ['LUNG POWER', 60, 1, 98, ''], ['NAP SKILLS', 1, 0.25, 12, ''],
  ];
  function cardStats(reps) {
    return CARD_STATS.map(([label, base, per, max, suffix]) => {
      const v = Math.min(max, Math.floor(base + per * reps));
      return [label, v + suffix, max ? Math.round(v / max * 100) : 0];
    });
  }
  // "Total reps": successful saves and publishes in beast mode, counted in this browser for all time (never reset).
  // Stored as {"n": count}; an older {"day": …, "n": count} entry from the per-day version keeps its count.
  function totalReps() {
    try { const n = Number(JSON.parse(localStorage.getItem(KEY + '-reps') || '{}').n); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; }
  }
  function addRep() { try { localStorage.setItem(KEY + '-reps', JSON.stringify({ n: totalReps() + 1 })); } catch { /* not counted */ } }

  let card = null;
  function openCard() {
    if (card || !avatarVisible()) return;
    card = document.createElement('div');
    card.className = 'beast-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Player card: The Beast (tap to close)');
    const reps = totalReps();
    const rows = cardStats(reps).map(([l, v, bar]) => `<li><span>${l}</span><i style="--v:${bar}%"></i><b>${v}</b></li>`).join('');
    card.innerHTML = `<div class="beast-card-in">
      <div class="beast-card-face beast-card-front">
        <div class="beast-card-rating"><b>99</b><span>BST</span></div>
        <div class="beast-card-photo"></div>
        <div class="beast-card-name">THE BEAST</div>
        <div class="beast-card-icons">🚭 🫁 💧 💪</div>
      </div>
      <div class="beast-card-face beast-card-back">
        <div class="beast-card-title">PLAYER STATS</div>
        <ul>${rows}</ul>
        <div class="beast-card-reps">TOTAL REPS: <b>${reps.toLocaleString('en-US')}</b> 💪</div>
        <div class="beast-card-rank">RANK: BEAST 👑</div>
        <div class="beast-card-hint">tap to flip back</div>
      </div></div>`;
    card.addEventListener('click', closeCard);
    document.body.appendChild(card);
    avatar().setAttribute('aria-expanded', 'true');
    const c = card;
    requestAnimationFrame(() => { c.classList.add('open'); setTimeout(() => { if (card === c) c.classList.add('flipped'); }, 380); });
  }
  /** Flips back to the photo side, then shrinks back into the sidebar photo. */
  function closeCard() {
    if (!card) return;
    const c = card; card = null;
    const av = avatar(); if (av) av.setAttribute('aria-expanded', 'false');
    const flippedBack = c.classList.contains('flipped');
    c.classList.remove('flipped');
    setTimeout(() => { c.classList.remove('open'); setTimeout(() => c.remove(), 400); }, flippedBack ? 560 : 0);
  }
  // Tap/click elsewhere or Escape closes the card.
  document.addEventListener('pointerdown', (e) => {
    if (card && !card.contains(e.target) && !(avatar() && avatar().contains(e.target))) closeCard();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCard(); });

  let unleashed = null;
  /** Holding the photo: it grows big in the middle of the screen with flames; letting go snaps it back. */
  function unleash(show) {
    if (show) {
      if (unleashed) unleashed.remove();
      closeCard();
      const el = document.createElement('div');
      el.className = 'beast-unleash';
      el.setAttribute('aria-hidden', 'true');
      const r = avatar().getBoundingClientRect(); // shrinks back towards the sidebar photo
      el.style.transformOrigin = `${(r.left + r.width / 2).toFixed(0)}px ${(r.top + r.height / 2).toFixed(0)}px`;
      const N = 14;
      const flames = Array.from({ length: N }, (_, i) => `<span style="--a:${(i * 360 / N).toFixed(1)}deg;--fd:${(Math.random() * 0.5).toFixed(2)}s">🔥</span>`).join('');
      el.innerHTML = `<div class="beast-unleash-stage"><div class="beast-unleash-ring"></div><div class="beast-unleash-photo"></div>
        <div class="beast-unleash-flames">${flames}</div></div><div class="beast-unleash-title">BEAST UNLEASHED</div>`;
      document.body.appendChild(el);
      unleashed = el;
    } else if (unleashed) {
      const el = unleashed; unleashed = null;
      el.classList.add('out');
      setTimeout(() => el.remove(), 320);
    }
  }

  /** The sidebar photo is a button: tap/click/Enter → player card, press and hold → unleashed. */
  function wireAvatar(av) {
    av.setAttribute('role', 'button');
    av.tabIndex = 0;
    av.setAttribute('aria-label', 'The beast – tap for the player card, hold to unleash');
    av.setAttribute('aria-expanded', 'false');
    let holdTimer = null; let held = false;
    av.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      held = false;
      try { av.setPointerCapture(e.pointerId); } catch { /* fine without */ }
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { held = true; unleash(true); }, HOLD_MS);
    });
    av.addEventListener('pointerup', () => { clearTimeout(holdTimer); if (held) unleash(false); });
    av.addEventListener('pointercancel', () => { clearTimeout(holdTimer); if (held) unleash(false); held = false; });
    av.addEventListener('click', () => {
      if (held) { held = false; return; } // the release of a hold is not a tap
      if (card) closeCard(); else openCard();
    });
    av.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (card) closeCard(); else openCard(); }
    });
    av.addEventListener('contextmenu', (e) => e.preventDefault()); // long-press must not open a menu
  }

  // ---------- Random motivation lines: said by the sidebar photo in its speech bubble ----------
  let hypeTimer = null; let bag = []; let lastLine = null;
  /** Next line from a shuffled bag, so every line comes once before any repeats (and never twice in a row). */
  function nextLine() {
    if (!bag.length) bag = HYPE.map((t, i) => i).filter((i) => HYPE[i] !== lastLine).sort(() => Math.random() - 0.5);
    lastLine = HYPE[bag.pop()];
    return lastLine;
  }
  /** Says the next line from the photo; returns how long its bubble stays (0 if the photo is not on screen). */
  function hypeOne() {
    if (document.hidden) return 0;
    const line = nextLine();
    return say(line) ? bubbleMs(line) : 0;
  }

  // ---------- Peek: now and then the head pops up from behind the bottom ticker, looks around and ducks away ----------
  // It says nothing, unless tapped: then it roasts whoever tapped it and ducks away.
  const PEEK_TAPPED = [
    'DON’T YOU HAVE WORK TO DO? 🙄',
    'IMAGINE HAVING THIS MUCH FREE TIME 💅',
    'SKILL ISSUE 💀',
    'NOT YOU AGAIN 🙄',
  ];
  const PEEK_UP_MS = 3500;    // how long it stays up when not tapped
  const PEEK_TAPPED_MS = 2500; // how long it stays after a tap (time to read the line)
  const PEEK_FIRST_MS = [10000, 15000]; // first peek after switching on (random in this range)
  const PEEK_EVERY_MS = [10000, 15000]; // then one every …
  const PEEK_W = 84;                    // head size in px (matches admin-beast.css)
  let peekTimer = null; let tappedBag = [];
  const nextTappedLine = () => {
    if (!tappedBag.length) tappedBag = PEEK_TAPPED.slice().sort(() => Math.random() - 0.5);
    return tappedBag.pop();
  };
  function peekOne() {
    if (document.hidden || card || unleashed || document.querySelector('.beast-intro, .beast-peek')) return;
    // Somewhere along the bottom of the page area (in landscape not over the sidebar), the bubble towards the middle.
    const side = document.querySelector('.side');
    const min = innerWidth > 860 && side ? side.getBoundingClientRect().right + 16 : 16;
    const x = min + Math.random() * Math.max(0, innerWidth - PEEK_W - 16 - min);
    const av = avatar(); const hat = av ? av.querySelector('.beast-acc').textContent : ''; // wears the page's hat too
    const el = document.createElement('div');
    el.className = 'beast-peek';
    el.setAttribute('aria-hidden', 'true');
    el.style.left = x.toFixed(0) + 'px';
    el.style.setProperty('--tilt', (Math.random() * 24 - 12).toFixed(1) + 'deg');
    el.innerHTML = `<div class="beast-peek-head"><div class="beast-peek-face"></div><div class="beast-peek-acc">${hat}</div></div>`
      + `<div class="beast-peek-bubble${x + PEEK_W / 2 > innerWidth / 2 ? ' r' : ''}"></div>`;
    const bubble = el.querySelector('.beast-peek-bubble');
    document.body.appendChild(el);
    void el.offsetWidth; el.classList.add('up');
    const duck = () => { el.classList.remove('up'); el.classList.add('down'); setTimeout(() => el.remove(), 400); };
    let t = setTimeout(duck, PEEK_UP_MS);
    // Tapped: shakes its head, says a line and ducks away.
    el.querySelector('.beast-peek-head').addEventListener('click', () => {
      if (!el.classList.contains('up')) return; // already ducking
      clearTimeout(t); bubble.textContent = nextTappedLine(); el.classList.add('caught'); t = setTimeout(duck, PEEK_TAPPED_MS);
    }, { once: true });
  }

  const gap = ([a, b]) => a + Math.random() * (b - a);
  /** Starts (after `delay` ms) or stops the emoji pop-ups and the motivation lines. */
  function sprinkle(start, delay = 0) {
    clearTimeout(popTimer); popTimer = null; clearTimeout(hypeTimer); hypeTimer = null; clearTimeout(peekTimer); peekTimer = null;
    if (!start) { document.querySelectorAll('.beast-pop, .beast-peek').forEach((el) => el.remove()); return; }
    if (reducedMotion()) return;
    const nextPop = (ms) => { popTimer = setTimeout(() => { popOne(); nextPop(gap(POP_EVERY_MS)); }, ms); };
    // The pause counts from the end of a bubble, so no line is cut off by the next one.
    const nextHype = (ms) => { hypeTimer = setTimeout(() => { nextHype(hypeOne() + gap(HYPE_EVERY_MS)); }, ms); };
    const nextPeek = (ms) => { peekTimer = setTimeout(() => { peekOne(); nextPeek(gap(PEEK_EVERY_MS)); }, ms); };
    nextPop(delay); nextHype(delay + 1200); nextPeek(delay + gap(PEEK_FIRST_MS));
  }

  // ---------- Class ranking: 🥇🥈🥉 for the top 3, crown + fire glow for #1 ----------
  // Decorates the rank tables that data.js renders (first column "Rank"), without changing data.js. The added bits are
  // hidden unless beast mode is on (admin-beast.css), so switching needs no re-run. Tied ranks get the same medal;
  // classes without points get none (at the start everyone is tied at #1 with 0 points).
  const MEDALS = { 1: '🥇', 2: '🥈', 3: '🥉' };
  function medalRanks() {
    if (!/^#\/ranking\b/.test(location.hash)) return;
    document.querySelectorAll('#view table.t').forEach((t) => {
      const th = t.querySelector('thead th');
      if (!th || th.textContent.trim() !== 'Rank') return;
      t.querySelectorAll('tbody tr:not(.beast-ranked)').forEach((tr) => {
        tr.classList.add('beast-ranked');
        const m = tr.cells.length > 2 && tr.cells[0].textContent.match(/^\s*(\d+)/);
        const rank = m ? Number(m[1]) : 0;
        if (!MEDALS[rank] || !(parseFloat(tr.cells[3].textContent) > 0)) return; // cells: rank, school, class, raw points, …
        tr.classList.add('beast-top', 'beast-top-' + rank);
        tr.cells[0].insertAdjacentHTML('afterbegin', `<span class="beast-medal" aria-hidden="true">${MEDALS[rank]}</span>`);
        if (rank === 1) {
          tr.cells[2].insertAdjacentHTML('afterbegin', '<span class="beast-crown" aria-hidden="true">👑</span>');
          tr.cells[2].insertAdjacentHTML('beforeend', '<span class="beast-fire" aria-hidden="true">🔥</span>');
        }
      });
    });
  }

  // ---------- Switch ----------
  function syncButton(btn) {
    btn.innerHTML = on ? LABEL_ON : LABEL_OFF;
    btn.setAttribute('aria-pressed', String(on));
  }
  function set(v, btn) {
    on = v;
    root.classList.toggle('beast', v);
    try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* not remembered */ }
    syncButton(btn);
    if (v) { playClip(); intro(); sprinkle(true, INTRO_MS); } else { stopClip(); sprinkle(false); closeCard(); unleash(false); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    new Image().src = '/beast/beast.jpg'; // preload, so the photo is there the moment the intro starts
    new Image().src = '/beast/peek.webp'; // the peeking head
    // Scrolling ticker along the bottom (only visible in beast mode, see admin-beast.css).
    const ticker = document.createElement('div');
    ticker.className = 'beast-ticker';
    ticker.setAttribute('aria-hidden', 'true');
    ticker.innerHTML = `<span class="beast-ticker-text">${TICKER.repeat(2)}</span>`;
    document.body.appendChild(ticker);

    makeAvatar();
    window.addEventListener('hashchange', dressUp);
    const view = document.getElementById('view'); // every page is rendered into #view
    if (view) new MutationObserver(medalRanks).observe(view, { childList: true });

    const btn = document.getElementById('beast-toggle');
    if (!btn) return;
    syncButton(btn);
    btn.addEventListener('click', () => set(!on, btn));
    if (on) sprinkle(true, 800); // beast mode remembered from an earlier visit
  });
  window.addEventListener('pagehide', stopClip);
})();

/* Web-side SRT Subtitle Overlay Engine (hw-srt.js)
 * Syncs local cues JSON to YouTube IFrame API player.getCurrentTime() for BOTH Chinese dub & original English YouTube video.
 * Modes: off (無字) | zh (中字) | bi (雙語), persisted in localStorage 'hw_srt_mode_v2' (default off / 無字).
 * GB-94: never revert to the idle "press play" prompt once playback has started; hold the previous cue through gaps.
 */
(function () {
  var D = window.EP;
  if (!D) return;
  var cues = Array.isArray(window.HW_SRT_CUES) ? window.HW_SRT_CUES : [];
  var mode = 'off';
  try {
    var saved = localStorage.getItem('hw_srt_mode_v2');
    if (saved === 'off' || saved === 'zh' || saved === 'bi') mode = saved;
  } catch (e) {}

  var box = document.getElementById('hwSrtBox');
  var pills = Array.prototype.slice.call(document.querySelectorAll('.hw-srt-pill'));
  if (!box) return;

  var IDLE_HTML = '<span class="hw-srt-idle">▶ 播放影片或點擊下方段落喇叭，外掛字幕將同步顯示</span>';

  function setStick() {
    var sh = document.getElementById('playerShell');
    if (sh) document.documentElement.style.setProperty('--stick', sh.offsetHeight + 'px');
  }

  function getPlayer() {
    try {
      if (window.__hwPlayer && typeof window.__hwPlayer.getCurrentTime === 'function') return window.__hwPlayer;
    } catch (e) {}
    try {
      var p = (window.YT && typeof YT.get === 'function') ? YT.get('player') : null;
      if (p && typeof p.getCurrentTime === 'function') return p;
    } catch (e) {}
    return null;
  }

  // Index of the last cue whose start <= t (-1 if t is before the first cue)
  function lastStarted(t) {
    var lo = 0, hi = cues.length - 1, ans = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (cues[mid].s <= t) { ans = mid; lo = mid + 1; }
      else { hi = mid - 1; }
    }
    return ans;
  }

  var hasPlayed = false;     // playback has started at least once on this page
  var cueShown = false;      // a real cue (or preview) has been rendered
  var previewUntil = 0;      // manual preview (speaker button click) respected briefly
  var lastKey = '';

  function setSoft(soft) {
    box.style.opacity = soft ? '0.72' : '';
  }

  function showIdle() {
    var key = mode + '|idle';
    if (key === lastKey) return;
    lastKey = key;
    setSoft(false);
    box.innerHTML = IDLE_HTML;
  }
  function showDots() {
    var key = mode + '|dots';
    if (key === lastKey) return;
    lastKey = key;
    setSoft(true);
    box.innerHTML = '<span class="hw-srt-idle">…</span>';
  }
  function showCue(c, soft) {
    cueShown = true;
    var key = mode + '|' + c.s + (soft ? '|soft' : '');
    if (key === lastKey) return;
    lastKey = key;
    setSoft(soft);
    if (mode === 'zh') {
      box.innerHTML = '<div class="hw-srt-zh"></div>';
      box.firstChild.textContent = c.zh || '';
    } else {
      box.innerHTML = '<div class="hw-srt-en"></div><div class="hw-srt-zh"></div>';
      box.children[0].textContent = c.en || '';
      box.children[1].textContent = c.zh || '';
    }
  }

  // opts.preview = true when called from a transcript speaker/timestamp click
  function renderTime(t, opts) {
    if (mode === 'off') {
      box.hidden = true;
      setTimeout(setStick, 30);
      return;
    }
    box.hidden = false;
    t = +t || 0;
    var preview = !!(opts && opts.preview);
    var st = -1;
    var p = getPlayer();
    try { if (p && typeof p.getPlayerState === 'function') st = p.getPlayerState(); } catch (e) { st = -1; }
    if (st === 1 || st === 2 || st === 3 || t > 0.5) hasPlayed = true;
    if (preview) previewUntil = Date.now() + 1500;
    var inPreview = preview || Date.now() < previewUntil;

    // Idle prompt ONLY before anything has played, near 0s, and before any cue was shown.
    var mayIdle = !hasPlayed && t < 0.5 && !cueShown && !inPreview;

    if (!cues.length) {
      if (mayIdle) showIdle();
      return;
    }

    var ans = lastStarted(t);
    if (ans < 0) {
      // Before the first cue starts
      if (cues[0].s - t <= 1) { showCue(cues[0], false); return; }
      if (mayIdle) { showIdle(); return; }
      if (!cueShown) showDots();
      return;
    }
    var c = cues[ans];
    var inCue = t <= c.e + 0.35;
    if (inCue || inPreview) { showCue(c, false); return; }
    // Gap after cue ans (before the next cue)
    if (mayIdle) { showIdle(); return; }
    // Playback active (or paused mid-video): hold the previous cue; soften only for long gaps (> 8s)
    showCue(c, (t - c.e) > 8);
  }

  function applyMode(m) {
    mode = m;
    lastKey = '';
    try { localStorage.setItem('hw_srt_mode_v2', m); } catch (e) {}
    pills.forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-srt') === m); });
    var t = 0;
    try {
      var p = getPlayer();
      if (p) t = p.getCurrentTime() || 0;
    } catch (e) {}
    renderTime(t);
    setTimeout(setStick, 30);
  }

  pills.forEach(function (b) {
    b.addEventListener('click', function () { applyMode(b.getAttribute('data-srt')); });
  });

  // Preview cue immediately when user clicks any transcript speaker/timestamp button
  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-start]') : null;
    if (btn) {
      var st = parseFloat(btn.getAttribute('data-start') || '0');
      if (!isNaN(st)) renderTime(st + 0.05, { preview: true });
    }
  });

  // Load cues JSON if not already inline
  if (!cues.length && D.cuesUrl) {
    fetch(D.cuesUrl).then(function (r) { return r.ok ? r.json() : []; }).then(function (arr) {
      if (Array.isArray(arr)) { cues = arr; applyMode(mode); }
    }).catch(function () {});
  } else {
    applyMode(mode);
  }

  // Poll YouTube player every 150ms (any state once playback has started, so gaps/odd states keep syncing)
  var lastPollT = null;
  setInterval(function () {
    if (mode === 'off' || !cues.length) return;
    try {
      var p = getPlayer();
      if (!p) return;
      var st = p.getPlayerState ? p.getPlayerState() : -1;
      var t = p.getCurrentTime() || 0;
      if (lastPollT !== null && t - lastPollT > 0.05 && st !== 2 && st !== 0) hasPlayed = true;
      lastPollT = t;
      if (st === 1 || st === 2 || st === 3 || hasPlayed || t > 0) {
        renderTime(t);
      }
    } catch (e) {}
  }, 150);

  // Expose helper for testing/debugging
  window.__hwSrt = { renderTime: renderTime, applyMode: applyMode, getCuesCount: function () { return cues.length; } };
})();

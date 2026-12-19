/* Web-side SRT Subtitle Overlay Engine (hw-srt.js)
 * Syncs local cues JSON to YouTube IFrame API player.getCurrentTime() for BOTH Chinese dub & original English YouTube video.
 * Modes: off (無字) | zh (中字) | bi (雙語), persisted in localStorage 'hw_srt_mode'.
 */
(function () {
  var D = window.EP;
  if (!D) return;
  var cues = Array.isArray(window.HW_SRT_CUES) ? window.HW_SRT_CUES : [];
  var mode = 'zh';
  try {
    var saved = localStorage.getItem('hw_srt_mode');
    if (saved === 'off' || saved === 'zh' || saved === 'bi') mode = saved;
  } catch (e) {}

  var box = document.getElementById('hwSrtBox');
  var pills = Array.prototype.slice.call(document.querySelectorAll('.hw-srt-pill'));
  if (!box) return;

  function setStick() {
    var sh = document.getElementById('playerShell');
    if (sh) document.documentElement.style.setProperty('--stick', sh.offsetHeight + 'px');
  }

  function findCue(t) {
    var lo = 0, hi = cues.length - 1, ans = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (cues[mid].s <= t) { ans = mid; lo = mid + 1; }
      else { hi = mid - 1; }
    }
    if (ans >= 0 && t <= cues[ans].e + 0.35) return cues[ans];
    return null;
  }

  var lastIdxKey = '';
  function renderTime(t) {
    if (mode === 'off') {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    var c = findCue(t);
    var key = mode + '|' + (c ? c.s : 'idle');
    if (key === lastIdxKey) return;
    lastIdxKey = key;
    if (!c) {
      box.innerHTML = '<span class="hw-srt-idle">▶ 播放影片或點擊下方段落喇叭，外掛字幕將同步顯示</span>';
      return;
    }
    if (mode === 'zh') {
      box.innerHTML = '<div class="hw-srt-zh"></div>';
      box.firstChild.textContent = c.zh || '';
    } else {
      box.innerHTML = '<div class="hw-srt-en"></div><div class="hw-srt-zh"></div>';
      box.children[0].textContent = c.en || '';
      box.children[1].textContent = c.zh || '';
    }
  }

  function applyMode(m) {
    mode = m;
    lastIdxKey = '';
    try { localStorage.setItem('hw_srt_mode', m); } catch (e) {}
    pills.forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-srt') === m); });
    var t = 0;
    try {
      var p = window.YT && YT.get ? YT.get('player') : null;
      if (p && typeof p.getCurrentTime === 'function') t = p.getCurrentTime() || 0;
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
      if (!isNaN(st)) renderTime(st + 0.05);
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

  // Poll YouTube player every 150ms
  setInterval(function () {
    if (mode === 'off' || !cues.length) return;
    try {
      var p = window.YT && YT.get ? YT.get('player') : null;
      if (p && typeof p.getCurrentTime === 'function') {
        var st = p.getPlayerState ? p.getPlayerState() : -1;
        if (st === 1 || st === 2 || st === 3) {
          renderTime(p.getCurrentTime() || 0);
        }
      }
    } catch (e) {}
  }, 150);

  // Expose helper for testing/debugging
  window.__hwSrt = { renderTime: renderTime, applyMode: applyMode, getCuesCount: function () { return cues.length; } };
})();

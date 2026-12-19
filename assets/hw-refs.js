/* Standalone 參考資料總整理 互動引擎 (hw-refs.js)
 * - Sticky YouTube IFrame API player
 * - Enlarge / shrink video toggle (for reading slides/charts)
 * - Multi-version switcher (配音版本：中文無字/CC雙語｜中文中字｜中文雙語｜英文原聲) preserving timestamp + localStorage hw_ver
 * - Clickable timestamp buttons on each reference item
 * - Font size A-/A+ (shared hw_fs)
 */
(function () {
  var D = window.REFS_EP;
  if (!D) return;

  var VER_ORDER = [
    { key: 'nosub', label: '中文無字/CC雙語' },
    { key: 'zh',    label: '中文中字' },
    { key: 'bi',    label: '中文雙語' },
    { key: 'en',    label: '英文原聲' }
  ];

  var player = null;
  var ready = false;
  var pendingSeek = null;
  var activeJumpBtn = null;

  function ls(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, String(v));
    } catch (e) {}
    return null;
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var mm = (h > 0 && m < 10 ? '0' : '') + m;
    var ss = (s < 10 ? '0' : '') + s;
    return h > 0 ? (h + ':' + mm + ':' + ss) : (mm + ':' + ss);
  }

  function setStick() {
    var sh = document.getElementById('playerShell');
    if (sh) {
      document.documentElement.style.setProperty('--stick', sh.offsetHeight + 'px');
    }
  }
  window.addEventListener('resize', setStick);

  // Font size (shared hw_fs)
  var fs = parseInt(ls('hw_fs') || '18', 10);
  if (isNaN(fs) || fs < 14 || fs > 26) fs = 18;
  function applyFs() {
    document.documentElement.style.setProperty('--fs', fs + 'px');
    setStick();
  }
  applyFs();
  var fsMinus = document.getElementById('fsMinus');
  var fsPlus = document.getElementById('fsPlus');
  if (fsMinus) fsMinus.onclick = function () { fs = Math.max(14, fs - 1); ls('hw_fs', fs); applyFs(); };
  if (fsPlus) fsPlus.onclick = function () { fs = Math.min(26, fs + 1); ls('hw_fs', fs); applyFs(); };

  // Enlarge / shrink video toggle
  var isLarge = ls('hw_refs_large') === '1';
  var enlargeBtn = document.getElementById('enlargeBtn');
  function applyLarge() {
    document.body.classList.toggle('video-large', isLarge);
    if (enlargeBtn) {
      enlargeBtn.classList.toggle('on', isLarge);
      enlargeBtn.textContent = isLarge ? '🔍 縮小影片' : '🔍 放大影片（看簡報）';
      enlargeBtn.setAttribute('aria-pressed', isLarge ? 'true' : 'false');
    }
    setTimeout(setStick, 220);
    setStick();
  }
  applyLarge();
  if (enlargeBtn) {
    enlargeBtn.onclick = function () {
      isLarge = !isLarge;
      ls('hw_refs_large', isLarge ? '1' : '0');
      applyLarge();
    };
  }

  // Determine initial video ID (respecting hw_ver if versions exist)
  var versions = D.versions || {};
  var verKeys = VER_ORDER.filter(function (v) { return !!versions[v.key]; });
  var curVerKey = null;
  var curVid = D.vid;
  if (verKeys.length > 1) {
    var savedVer = ls('hw_ver');
    if (savedVer && versions[savedVer]) {
      curVerKey = savedVer;
      curVid = versions[savedVer];
    } else {
      curVerKey = verKeys[0].key;
      curVid = versions[curVerKey];
    }
  }

  // Render version switcher bar
  var verBar = document.getElementById('verBar');
  function renderVerBar() {
    if (!verBar) return;
    if (verKeys.length <= 1) {
      verBar.hidden = true;
      return;
    }
    verBar.hidden = false;
    verBar.innerHTML = '<span class="ver-lbl">配音版本：</span>';
    verKeys.forEach(function (v) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ver-pill' + (v.key === curVerKey ? ' on' : '');
      btn.textContent = v.label;
      btn.setAttribute('data-ver', v.key);
      btn.onclick = function () {
        if (v.key === curVerKey) return;
        curVerKey = v.key;
        curVid = versions[v.key];
        ls('hw_ver', v.key);
        renderVerBar();
        var ytLink = document.getElementById('ytOrigLink');
        if (ytLink) ytLink.href = 'https://youtu.be/' + curVid;
        if (ready && player) {
          var t = 0;
          var wasPlaying = false;
          try {
            t = player.getCurrentTime() || 0;
            wasPlaying = player.getPlayerState() === 1;
          } catch (e) {}
          if (wasPlaying) {
            player.loadVideoById({ videoId: curVid, startSeconds: t });
          } else {
            player.cueVideoById({ videoId: curVid, startSeconds: t });
          }
        }
      };
      verBar.appendChild(btn);
    });
    setStick();
  }
  renderVerBar();

  // Seek helper
  function jumpTo(sec, btnEl) {
    sec = Math.max(0, Number(sec) || 0);
    if (activeJumpBtn) activeJumpBtn.classList.remove('playing');
    document.querySelectorAll('.ref.active-ref').forEach(function (r) { r.classList.remove('active-ref'); });
    if (btnEl) {
      activeJumpBtn = btnEl;
      btnEl.classList.add('playing');
      var refCard = btnEl.closest('.ref');
      if (refCard) refCard.classList.add('active-ref');
    }
    var statusEl = document.getElementById('nowStatus');
    if (statusEl) statusEl.textContent = '目前：' + fmt(sec);
    if (ready && player) {
      try {
        player.seekTo(sec, true);
        player.playVideo();
      } catch (e) {}
    } else {
      pendingSeek = sec;
    }
  }

  // Bind all .ts-jump buttons
  document.querySelectorAll('.ts-jump').forEach(function (btn) {
    btn.addEventListener('click', function () {
      jumpTo(btn.getAttribute('data-start'), btn);
    });
  });

  // Load YouTube IFrame API
  window.onYouTubeIframeAPIReady = function () {
    if (!document.getElementById('ytplayer')) return;
    player = new YT.Player('ytplayer', {
      videoId: curVid,
      playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
      events: {
        onReady: function () {
          ready = true;
          if (pendingSeek !== null) {
            var s = pendingSeek;
            pendingSeek = null;
            player.seekTo(s, true);
            player.playVideo();
          }
        }
      }
    });
  };

  // Poll current time display every 1s
  setInterval(function () {
    if (!ready || !player) return;
    try {
      if (player.getPlayerState && player.getPlayerState() === 1) {
        var t = player.getCurrentTime();
        var statusEl = document.getElementById('nowStatus');
        if (statusEl) statusEl.textContent = '播放中：' + fmt(t);
      }
    } catch (e) {}
  }, 1000);

  if (!window.YT || !window.YT.Player) {
    var tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
  } else {
    window.onYouTubeIframeAPIReady();
  }

  setStick();
})();

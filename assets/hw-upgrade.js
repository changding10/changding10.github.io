/* Shared 整理稿互動播放器引擎 (hw-upgrade.js)
 * Features:
 * 1. Step-by-step static auto-follow (aligns Chinese first line below sticky player; pauses on manual scroll; resumes on jump)
 * 2. Bilingual 「只看中文／英中對照」 toggle (localStorage persisted)
 * 3. Same-page series continuous playback (▶ 系列連續播放 via series_manifest.json + history.pushState + player.loadVideoById)
 * 4. In-player version switcher (配音版本：中文無字/CC雙語｜中文中字｜中文雙語｜英文原聲; preserves timestamp + play state + localStorage)
 */
(function () {
  var D = window.EP;
  if (!D) return;

  var VER_ORDER = [
    { key: 'nosub', label: '中文無字/CC雙語' },
    { key: 'zh',    label: '中文中字' },
    { key: 'bi',    label: '中文雙語' },
    { key: 'en',    label: '英文原聲' }
  ];

  var player = null, ready = false, pending = null;
  var mode = 'cont';
  var stopAt = null, activeBtn = null, curPara = null, curChap = null;
  var isPlaying = false;
  var autoFollow = true;
  var autoFollowPaused = false;
  var programmaticScrollUntil = 0;
  var zhOnly = false;
  var seriesCont = false;
  var activeVerKey = null;
  var manifest = null;
  var switchingEpisode = false;

  var shell = document.querySelector('.player-shell');
  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function ls(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, String(v));
    } catch (e) { return null; }
  }
  function fmt(t) {
    t = Math.max(0, Math.floor(t || 0));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return (h ? h + ':' + ('0' + m).slice(-2) : ('0' + m).slice(-2)) + ':' + ('0' + s).slice(-2);
  }
  function currentSlug() {
    if (D && D.slug) return D.slug;
    var p = location.pathname.split('/').pop() || '';
    return p.replace(/\.html$/i, '');
  }

  // Sticky height -> CSS variable --stick
  function setStick() {
    if (shell) document.documentElement.style.setProperty('--stick', shell.offsetHeight + 'px');
  }
  window.addEventListener('resize', setStick);

  // Font size (hw_fs)
  var fs = parseInt(ls('hw_fs') || '18', 10);
  if (isNaN(fs)) fs = 18;
  function applyFs() {
    document.documentElement.style.setProperty('--fs', fs + 'px');
    setStick();
  }
  function bindFsButtons() {
    var minus = $('#fsMinus'), plus = $('#fsPlus');
    if (minus) minus.onclick = function () { fs = Math.max(14, fs - 1); ls('hw_fs', fs); applyFs(); };
    if (plus) plus.onclick = function () { fs = Math.min(26, fs + 1); ls('hw_fs', fs); applyFs(); };
  }
  applyFs();
  bindFsButtons();

  // Mini / large screen toggle (hw_size)
  function applySize(sz) {
    if (!shell) return;
    shell.classList.toggle('mini', sz === 'mini');
    var st = $('#sizeToggle');
    if (st) st.textContent = sz === 'mini' ? '🔲 大畫面' : '🔳 小畫面';
    ls('hw_size', sz);
    setTimeout(setStick, 40);
  }
  applySize(ls('hw_size') || (window.innerWidth < 800 ? 'mini' : 'large'));
  var sizeBtn = $('#sizeToggle');
  if (sizeBtn) {
    sizeBtn.onclick = function () {
      applySize(shell.classList.contains('mini') ? 'large' : 'mini');
    };
  }

  // LINE/FB browser tip (hw_tip)
  var tip = $('#tip');
  if (tip && ls('hw_tip') === '0') tip.style.display = 'none';
  var tipClose = $('#tipClose');
  if (tipClose && tip) {
    tipClose.onclick = function () { tip.style.display = 'none'; ls('hw_tip', '0'); setStick(); };
  }

  // Play mode (hw_mode)
  mode = ls('hw_mode') || 'cont';
  function applyMode() {
    $all('.seg [data-mode]').forEach(function (b) {
      var on = b.getAttribute('data-mode') === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  applyMode();
  $all('.seg [data-mode]').forEach(function (b) {
    b.onclick = function () {
      mode = b.getAttribute('data-mode');
      ls('hw_mode', mode);
      applyMode();
      if (mode === 'stop' && activeBtn) stopAt = endFor(activeBtn);
      else if (mode === 'cont') stopAt = null;
      updateNow();
    };
  });

  // Ensure jump-to-current button exists on ALL episode pages
  var controls = $('.controls');
  var jumpBtn = $('#jumpNow') || $('#jumpCur');
  if (!jumpBtn && controls) {
    jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.id = 'jumpNow';
    jumpBtn.className = 'jumpbtn';
    jumpBtn.title = '捲動到影片目前播放的段落並恢復自動跟讀';
    jumpBtn.textContent = '📍 跳到目前段落';
    var stBtn = $('#sizeToggle');
    if (stBtn && stBtn.parentNode === controls) controls.insertBefore(jumpBtn, stBtn);
    else controls.appendChild(jumpBtn);
  }

  // Feature 1A: Step-by-step static auto-follow button
  autoFollow = ls('hw_autofollow') !== '0';
  var autoFollowBtn = null;
  if (controls) {
    autoFollowBtn = document.createElement('button');
    autoFollowBtn.type = 'button';
    autoFollowBtn.id = 'autoFollowBtn';
    autoFollowBtn.className = 'hw-btn';
    autoFollowBtn.title = '隨影片播放逐段捲動對齊目前中文段落（手動捲動會自動暫停）';
    controls.appendChild(autoFollowBtn);
  }
  function renderAutoFollowBtn() {
    if (!autoFollowBtn) return;
    if (!autoFollow) {
      autoFollowBtn.textContent = '📜 跟讀：關';
      autoFollowBtn.classList.remove('on', 'paused');
      autoFollowBtn.setAttribute('aria-pressed', 'false');
    } else if (autoFollowPaused) {
      autoFollowBtn.textContent = '📜 跟讀：已暫停';
      autoFollowBtn.classList.remove('on');
      autoFollowBtn.classList.add('paused');
      autoFollowBtn.setAttribute('aria-pressed', 'false');
    } else {
      autoFollowBtn.textContent = '📜 跟讀：開';
      autoFollowBtn.classList.remove('paused');
      autoFollowBtn.classList.add('on');
      autoFollowBtn.setAttribute('aria-pressed', 'true');
    }
  }
  renderAutoFollowBtn();
  if (autoFollowBtn) {
    autoFollowBtn.onclick = function () {
      if (autoFollow && autoFollowPaused) {
        autoFollowPaused = false;
        renderAutoFollowBtn();
        jumpToCurrent(false);
      } else {
        autoFollow = !autoFollow;
        autoFollowPaused = false;
        ls('hw_autofollow', autoFollow ? '1' : '0');
        renderAutoFollowBtn();
        if (autoFollow) jumpToCurrent(false);
      }
    };
  }

  // Pause auto-follow immediately when user manually scrolls
  function onManualScrollIntent() {
    if (!autoFollow || autoFollowPaused) return;
    if (Date.now() <= programmaticScrollUntil) return;
    autoFollowPaused = true;
    renderAutoFollowBtn();
  }
  window.addEventListener('wheel', onManualScrollIntent, { passive: true });
  // Only a real vertical finger swipe (> 18px) counts as manual scrolling; tiny taps/jitter while holding the phone are ignored
  var touchStartY = null;
  window.addEventListener('touchstart', function (ev) {
    touchStartY = (ev.touches && ev.touches[0]) ? ev.touches[0].clientY : null;
  }, { passive: true });
  window.addEventListener('touchmove', function (ev) {
    if (touchStartY === null || !ev.touches || !ev.touches[0]) return;
    if (Math.abs(ev.touches[0].clientY - touchStartY) > 18) onManualScrollIntent();
  }, { passive: true });
  window.addEventListener('touchend', function () { touchStartY = null; }, { passive: true });
  window.addEventListener('touchcancel', function () { touchStartY = null; }, { passive: true });
  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'PageDown' || ev.key === 'PageUp' || ev.key === ' ') {
      onManualScrollIntent();
    }
  });

  // Feature 1B: Bilingual 「只看中文／英中對照」 toggle
  zhOnly = ls('hw_zh_only') === '1';
  var langBtn = null;
  function ensureLangToggle() {
    var hasEn = !!document.querySelector('.para .en');
    if (hasEn) {
      if (!langBtn && controls) {
        langBtn = document.createElement('button');
        langBtn.type = 'button';
        langBtn.id = 'langToggle';
        langBtn.className = 'hw-btn';
        langBtn.title = '切換只顯示中文逐字稿或英中對照';
        langBtn.onclick = function () {
          zhOnly = !zhOnly;
          ls('hw_zh_only', zhOnly ? '1' : '0');
          applyLangToggle();
        };
        controls.appendChild(langBtn);
      }
      if (langBtn) langBtn.hidden = false;
      applyLangToggle();
    } else {
      if (langBtn) langBtn.hidden = true;
      document.body.classList.remove('zh-only');
    }
  }
  function applyLangToggle() {
    document.body.classList.toggle('zh-only', zhOnly);
    if (langBtn) {
      langBtn.textContent = zhOnly ? '🔤 英中對照' : '🈶 只看中文';
      langBtn.classList.toggle('on', zhOnly);
      langBtn.setAttribute('aria-pressed', zhOnly ? 'true' : 'false');
    }
    setTimeout(setStick, 30);
  }
  ensureLangToggle();

  // Feature 2: Same-page series continuous playback (▶ 系列連續播放)
  seriesCont = ls('hw_series_cont') === '1';
  try { if (new URLSearchParams(location.search).get('series') === '1') { seriesCont = true; ls('hw_series_cont', '1'); } } catch (e) {}
  var seriesBtn = null;
  if (controls) {
    seriesBtn = document.createElement('button');
    seriesBtn.type = 'button';
    seriesBtn.id = 'seriesContBtn';
    seriesBtn.className = 'hw-btn';
    seriesBtn.title = '播完本集後不重新載入頁面，自動無縫續播本系列下一集';
    controls.appendChild(seriesBtn);
  }
  function renderSeriesBtn() {
    if (!seriesBtn) return;
    var hasSeries = hasMultipleInSeries();
    seriesBtn.hidden = !hasSeries;
    seriesBtn.textContent = seriesCont ? '系列播放：開' : '系列播放';
    seriesBtn.classList.toggle('on', seriesCont);
    seriesBtn.setAttribute('aria-pressed', seriesCont ? 'true' : 'false');
    var chk = $('#autoNext');
    if (chk) chk.checked = seriesCont;
  }
  function hasMultipleInSeries() {
    var list = getSeriesEpisodes();
    if (list && list.length > 1) return true;
    return !!(D && D.next);
  }
  function getSeriesEpisodes() {
    if (!manifest || !manifest.series) return null;
    var slug = currentSlug();
    for (var i = 0; i < manifest.series.length; i++) {
      var s = manifest.series[i];
      if (!s.episodes) continue;
      for (var j = 0; j < s.episodes.length; j++) {
        if (s.episodes[j].slug === slug) return s.episodes;
      }
    }
    return null;
  }
  function getNeighborSlug(delta) {
    var list = getSeriesEpisodes();
    var slug = currentSlug();
    if (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].slug === slug) {
          var target = list[i + delta];
          return target ? target.slug : null;
        }
      }
    }
    if (delta === 1 && D && D.next) return D.next.replace(/\.html$/i, '');
    return null;
  }
  if (seriesBtn) {
    seriesBtn.onclick = function () {
      seriesCont = !seriesCont;
      ls('hw_series_cont', seriesCont ? '1' : '0');
      renderSeriesBtn();
      setTimeout(setStick, 20);
    };
  }
  function bindAutoNextCheckbox() {
    var chk = $('#autoNext');
    if (!chk) return;
    chk.checked = seriesCont;
    chk.onchange = function () {
      seriesCont = !!chk.checked;
      ls('hw_series_cont', seriesCont ? '1' : '0');
      renderSeriesBtn();
    };
  }
  bindAutoNextCheckbox();
  renderSeriesBtn();

  // Fetch ./series_manifest.json asynchronously
  fetch('series_manifest.json')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (data) {
        manifest = data;
        renderSeriesBtn();
        setTimeout(setStick, 20);
      }
    })
    .catch(function () {});

  // Feature 3: In-player version switcher (配音版本：中文無字/CC雙語｜中文中字｜中文雙語｜英文原聲)
  var verBar = null;
  function ensureVerBar() {
    if (!verBar) {
      verBar = document.createElement('div');
      verBar.className = 'ver-bar';
      verBar.id = 'verBar';
      verBar.setAttribute('role', 'group');
      verBar.setAttribute('aria-label', '切換影片版本');
      var stage = $('.stage');
      if (stage && stage.parentNode) {
        stage.parentNode.insertBefore(verBar, stage.nextSibling);
      }
    }
    return verBar;
  }
  function availableVersions(ep) {
    var v = (ep && ep.versions) ? ep.versions : {};
    var out = [];
    for (var i = 0; i < VER_ORDER.length; i++) {
      var item = VER_ORDER[i];
      if (v[item.key]) out.push({ key: item.key, label: item.label, vid: v[item.key] });
    }
    return out;
  }
  function pickInitialVersion(ep) {
    var list = availableVersions(ep);
    if (!list.length) return { key: null, vid: ep.vid };
    var saved = ls('hw_ver');
    if (saved) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].key === saved) return list[i];
      }
    }
    for (var j = 0; j < list.length; j++) {
      if (list[j].vid === ep.vid) return list[j];
    }
    return list[0];
  }
  function updateUtilityYoutubeLink(vid) {
    var util = $('.utility');
    if (!util || !vid) return;
    var links = $all('a', util);
    for (var i = 0; i < links.length; i++) {
      if (/youtu\.be\/|youtube\.com\/watch/.test(links[i].href)) {
        links[i].href = 'https://youtu.be/' + vid;
        break;
      }
    }
  }
  function renderVerBar() {
    var bar = ensureVerBar();
    var list = availableVersions(D);
    if (list.length <= 1) {
      bar.hidden = true;
      bar.innerHTML = '';
      setTimeout(setStick, 20);
      return;
    }
    bar.hidden = false;
    var html = '<span class="ver-lbl">配音版本：</span>';
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var on = it.key === activeVerKey;
      html += '<button type="button" class="ver-pill' + (on ? ' on' : '') + '" data-ver="' + it.key + '" data-vid="' + it.vid + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + it.label + '</button>';
    }
    bar.innerHTML = html;
    $all('.ver-pill', bar).forEach(function (btn) {
      btn.onclick = function () {
        var key = btn.getAttribute('data-ver');
        var vid = btn.getAttribute('data-vid');
        if (!vid || key === activeVerKey) return;
        activeVerKey = key;
        ls('hw_ver', key);
        updateUtilityYoutubeLink(vid);
        renderVerBar();
        if (ready && player) {
          var t = 0;
          try { t = player.getCurrentTime() || 0; } catch (e) {}
          var state = -1;
          try { state = player.getPlayerState(); } catch (e) {}
          var wasPlaying = (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING || isPlaying);
          if (wasPlaying) player.loadVideoById({ videoId: vid, startSeconds: t });
          else player.cueVideoById({ videoId: vid, startSeconds: t });
          // Keep the follow ticker alive across the version switch and re-sync highlight once the new video is in
          startPoll();
          lastTickTime = null;
          [600, 1500].forEach(function (ms) {
            setTimeout(function () {
              if (!ready || !player) return;
              startPoll();
              var nt = t;
              try { nt = player.getCurrentTime() || 0; } catch (e) {}
              highlight(nt, true);
              updateNow();
            }, ms);
          });
        }
      };
    });
    setTimeout(setStick, 20);
  }

  var initialPick = pickInitialVersion(D);
  activeVerKey = initialPick.key;
  updateUtilityYoutubeLink(initialPick.vid);
  renderVerBar();

  // Paragraph / chapter helpers
  // Two data schemas: episode pages use {id, start, end}; original-interview pages use {i, s, e} with <p id="pN">
  // and chapter headings <h3 id="chN"> (N = chapter sec) without an id in the data.
  function pStart(p) { return (p && p.start != null) ? p.start : (p ? p.s : undefined); }
  function pEnd(p) { return (p && p.end != null) ? p.end : (p ? p.e : undefined); }
  function pId(p) {
    if (!p) return null;
    if (p.id) return p.id;
    return (p.i != null) ? 'p' + p.i : null;
  }
  function chId(ch) {
    if (!ch) return null;
    if (ch.id) return ch.id;
    return (ch.sec != null) ? 'ch' + ch.sec : null;
  }
  function endFor(btn) {
    if (btn.hasAttribute('data-end')) return parseFloat(btn.getAttribute('data-end'));
    var st = parseFloat(btn.getAttribute('data-start'));
    var nxt = null;
    D.paras.forEach(function (p) { var ps = pStart(p); if (ps > st + 0.5 && (nxt === null || ps < nxt)) nxt = ps; });
    return nxt;
  }
  function chapOf(t) {
    var c = null;
    D.chapters.forEach(function (ch) { if (t + 0.75 >= ch.start || ch.sec === 1) c = ch; });
    return c;
  }
  function paraOf(t) {
    var c = null;
    D.paras.forEach(function (p) { if (t + 0.75 >= pStart(p)) c = p; });
    return c;
  }


  // GB-95: long-paragraph static page-flip (device/font adaptive; discrete jumps, never marquee)
  var curParaPage = 0;
  var curParaPageId = null;
  function visibleBox(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.height > 0 || r.width > 0;
  }
  function readAnchor(pe) {
    var z = pe.querySelector('.zh') || pe.querySelector('.p-zh');
    return (z && visibleBox(z)) ? z : pe;
  }
  function pageMetrics(pe) {
    var anchor = readAnchor(pe);
    var stickH = shell ? shell.offsetHeight : 0;
    var viewH = Math.max(120, window.innerHeight - stickH - 16);
    // Height of the active reading block: from the Chinese text top (bilingual pages) or paragraph top down to the paragraph bottom
    var paraH = (anchor === pe) ? pe.offsetHeight : (pe.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top);
    var cs = getComputedStyle(anchor);
    var lineH = parseFloat(cs.lineHeight);
    if (!(lineH > 0)) lineH = (parseFloat(cs.fontSize) || 18) * 1.7;
    var overlap = Math.min(48, Math.round(lineH * 1.15));
    var stepH = Math.max(80, viewH - overlap);
    var pages = 1;
    if (paraH > viewH + 24) pages = Math.max(1, Math.ceil((paraH - overlap) / stepH));
    return { anchor: anchor, stickH: stickH, viewH: viewH, paraH: paraH, stepH: stepH, pages: pages };
  }
  function paraEndTime(p, idx) {
    var next = (idx >= 0 && idx + 1 < D.paras.length) ? D.paras[idx + 1] : null;
    if (next) {
      var ns = pStart(next);
      if (ns != null) return ns;
    }
    var dur = 0;
    try { dur = (player && typeof player.getDuration === 'function') ? (player.getDuration() || 0) : 0; } catch (e) { dur = 0; }
    if (!(dur > 0)) dur = D.duration || 0;
    var ps = pStart(p) || 0;
    return dur > ps ? dur : ps + 60;
  }
  // Returns {idx, pages} for paragraph p at time t, measured live
  function computeParaPage(pe, p, t) {
    var m = pageMetrics(pe);
    if (m.pages <= 1) return { idx: 0, pages: 1, m: m };
    var idx = D.paras.indexOf(p);
    var ps = pStart(p);
    if (ps == null) ps = 0;
    var pe2 = paraEndTime(p, idx);
    if (!(pe2 > ps + 2)) return { idx: 0, pages: 1, m: m };
    var prog = Math.max(0, Math.min(0.9999, (t - ps) / (pe2 - ps)));
    return { idx: Math.min(m.pages - 1, Math.floor(prog * m.pages)), pages: m.pages, m: m };
  }
  function scrollToParaPage(pe, pageIdx, m) {
    if (!pe) return;
    if (!pageIdx) { scrollToPara(pe); curParaPageId = pe.id; return; }
    m = m || pageMetrics(pe);
    var baseTop = m.anchor.getBoundingClientRect().top + window.pageYOffset - m.stickH - 10;
    var maxOffset = Math.max(0, m.paraH - m.viewH + 16);
    var off = Math.min(maxOffset, pageIdx * m.stepH);
    // Avoid leaving a text line half-hidden under the sticky player: if the line at the top edge is cut,
    // start this page at that line's top (slightly less scroll, a bit more overlap).
    var target = Math.max(0, baseTop + off);
    var stickBottom = shell ? shell.getBoundingClientRect().bottom : 0;
    var anchorDocTop = m.anchor.getBoundingClientRect().top + window.pageYOffset;
    try {
      var walker = document.createTreeWalker(pe, NodeFilter.SHOW_TEXT);
      var node, best = null;
      while ((node = walker.nextNode())) {
        var par = node.parentElement;
        if (!par || (par.closest && (par.closest('details') || par.closest('button') || par.closest('svg')))) continue;
        var txt = node.textContent;
        for (var i = 0; i < txt.length; i++) {
          if (!txt.charAt(i).trim()) continue;
          var rg = document.createRange();
          rg.setStart(node, i);
          rg.setEnd(node, i + 1);
          var r = rg.getBoundingClientRect();
          if (!r.height) continue;
          var lt = r.top + window.pageYOffset, lb = r.bottom + window.pageYOffset;
          if (lt < anchorDocTop - 2) continue; // bilingual: ignore English lines above the Chinese block
          // line straddles the top edge of the reading area after scrolling to `target`
          if (lt < target + stickBottom - 1 && lb > target + stickBottom + 1) {
            if (best === null || lt < best) best = lt;
          }
        }
      }
      if (best !== null) target = Math.max(0, best - stickBottom - 6);
    } catch (e) {}
    programmaticScrollUntil = Date.now() + 850;
    window.scrollTo({ top: target, behavior: 'smooth' });
    curParaPageId = pe.id;
  }

  function scrollToEl(el) {
    if (!el) return;
    programmaticScrollUntil = Date.now() + 850;
    var top = el.getBoundingClientRect().top + window.pageYOffset - (shell ? shell.offsetHeight : 0) - 10;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
  function scrollToPara(pe) {
    if (!pe) return;
    var zhEl = pe.querySelector('.zh');
    scrollToEl(zhEl || pe);
  }

  function highlight(t, allowFollow) {
    var p = paraOf(t), c = chapOf(t);
    var pe = p ? document.getElementById(pId(p)) : null;
    var paraChanged = (pe !== curPara);
    if (paraChanged) {
      if (curPara) curPara.classList.remove('playing');
      if (pe) pe.classList.add('playing');
      curPara = pe;
      curParaPage = 0;
    }
    if (allowFollow && pe && autoFollow && !autoFollowPaused && isPlaying) {
      // Long paragraph: flip to the next static page when playback progress crosses a page boundary
      var pp = computeParaPage(pe, p, t);
      if (paraChanged) {
        curParaPage = pp.idx;
        scrollToParaPage(pe, pp.idx, pp.m); // pageIdx 0 == scrollToPara (same as before)
      } else if (pp.pages > 1 && (curParaPageId !== pe.id || pp.idx !== curParaPage)) {
        curParaPage = pp.idx;
        scrollToParaPage(pe, pp.idx, pp.m);
      }
    }
    var ce = c ? document.getElementById(chId(c)) : null;
    if (ce !== curChap) {
      if (curChap) curChap.classList.remove('playing');
      if (ce) ce.classList.add('playing');
      curChap = ce;
    }
    var ms = $('#miniChap');
    if (ms && c) ms.textContent = '第 ' + c.sec + ' 段：' + c.title;
  }

  function updateNow(msg) {
    var el = $('#now');
    if (!el) return;
    if (msg) { el.innerHTML = msg; return; }
    var t = (ready && player && player.getCurrentTime) ? player.getCurrentTime() : 0;
    var c = chapOf(t);
    var m = mode === 'stop' ? '播完本段停' : '連續播放到影片結束';
    el.innerHTML = '<span class="nowjump" role="button" tabindex="0" title="跳到目前段落">' +
      (c ? '目前：<b>第 ' + c.sec + ' 段</b>　' : '目前：') + fmt(t) +
      '</span>　｜　模式：' + m + (mode === 'stop' && stopAt ? '（到 ' + fmt(stopAt) + ' 停）' : '');
  }

  function doSeek(sec, play) {
    if (!ready) { pending = { sec: sec, play: play }; return; }
    player.seekTo(sec, true);
    if (play) player.playVideo();
  }
  function playFrom(btn) {
    var st = parseFloat(btn.getAttribute('data-start')) || 0;
    activeBtn = btn;
    stopAt = (mode === 'stop') ? endFor(btn) : null;
    var ed = $('#ended');
    if (ed) ed.classList.remove('show');
    autoFollowPaused = false;
    renderAutoFollowBtn();
    doSeek(st, true);
    highlight(st, false);
    updateNow();
  }

  function jumpToCurrent(resumeFollow) {
    if (resumeFollow !== false) {
      autoFollow = true;
      autoFollowPaused = false;
      ls('hw_autofollow', '1');
      renderAutoFollowBtn();
    }
    var t = (ready && player && typeof player.getCurrentTime === 'function') ? player.getCurrentTime() : 0;
    var p = paraOf(t) || (D.paras && D.paras[0]);
    if (!p) return;
    highlight(t, false);
    var el = document.getElementById(pId(p));
    if (el) {
      var jp = computeParaPage(el, p, t);
      curParaPage = jp.idx;
      scrollToParaPage(el, jp.idx, jp.m);
      el.classList.remove('jump-flash');
      void el.offsetWidth;
      el.classList.add('jump-flash');
      setTimeout(function () { el.classList.remove('jump-flash'); }, 1600);
    }
  }

  if (jumpBtn) jumpBtn.onclick = function () { jumpToCurrent(true); };
  var nowEl = $('#now');
  if (nowEl) {
    nowEl.style.cursor = 'pointer';
    nowEl.title = '點此跳到目前播放的段落並恢復自動跟讀';
    nowEl.onclick = function () { jumpToCurrent(true); };
  }

  // Click delegation for speaker/timestamp buttons + in-page prev/next links
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button[data-start]') : null;
    if (b) {
      e.preventDefault();
      playFrom(b);
      return;
    }
    var a = e.target.closest ? e.target.closest('.controls a[href], #ended a[href]') : null;
    if (a && ready && player && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      var href = a.getAttribute('href') || '';
      var m = href.match(/^(s\d+e\d+)\.html$/i);
      if (m) {
        e.preventDefault();
        loadEpisodeInPage(m[1], true, true);
      }
    }
  });

  // Same-page episode loader (preserves existing YouTube player for seamless mobile autoplay!)
  function extractEpFromDoc(doc) {
    var scripts = doc.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var txt = scripts[i].textContent || '';
      var m = txt.match(/window\.EP\s*=\s*(\{[\s\S]*?\})\s*;?/);
      if (m) {
        try { return JSON.parse(m[1]); } catch (e) {}
      }
    }
    return null;
  }

  function loadEpisodeInPage(slug, autoplay, pushHistory) {
    if (switchingEpisode) return;
    switchingEpisode = true;
    updateNow('正在切換至 ' + slug + ' …');
    fetch(slug + '.html')
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (html) {
        var parser = new DOMParser();
        var doc = parser.parseFromString(html, 'text/html');
        var newEP = extractEpFromDoc(doc);
        var newMain = doc.querySelector('main.wrap');
        if (!newEP || !newMain) throw new Error('Missing EP/main');

        var curMain = $('main.wrap');
        if (curMain) curMain.innerHTML = newMain.innerHTML;

        var newUtil = doc.querySelector('.utility');
        var curUtil = $('.utility');
        if (newUtil && curUtil) {
          curUtil.innerHTML = newUtil.innerHTML;
          bindFsButtons();
        }

        var newMt = doc.querySelector('.mini-info .mt');
        var curMt = $('.mini-info .mt');
        if (newMt && curMt) curMt.textContent = newMt.textContent;

        var newControls = doc.querySelector('.controls');
        if (newControls && controls) {
          $all('a, span.dis, span[style*="opacity"]', controls).forEach(function (el) {
            if (el.parentNode === controls) controls.removeChild(el);
          });
          var anchor = $('#autoFollowBtn') || null;
          Array.prototype.slice.call(newControls.children).forEach(function (ch) {
            if (ch.tagName === 'A' || (ch.tagName === 'SPAN' && (ch.classList.contains('dis') || (ch.getAttribute('style') || '').indexOf('opacity') !== -1))) {
              var clone = ch.cloneNode(true);
              if (anchor && anchor.parentNode === controls) controls.insertBefore(clone, anchor);
              else controls.appendChild(clone);
            }
          });
        }

        var newEnded = doc.querySelector('#ended');
        var curEnded = $('#ended');
        if (newEnded && curEnded) {
          curEnded.innerHTML = newEnded.innerHTML;
          curEnded.classList.remove('show');
          bindAutoNextCheckbox();
        }

        document.title = doc.title || document.title;
        if (!newEP.slug) newEP.slug = slug;
        D = window.EP = newEP;
        curPara = null;
        curChap = null;
        stopAt = null;
        activeBtn = null;
        autoFollowPaused = false;
        renderAutoFollowBtn();
        ensureLangToggle();
        renderSeriesBtn();

        if (pushHistory) {
          try { history.pushState({ slug: slug }, '', slug + '.html'); } catch (e) {}
        }

        var pick = pickInitialVersion(D);
        activeVerKey = pick.key;
        updateUtilityYoutubeLink(pick.vid);
        renderVerBar();

        programmaticScrollUntil = Date.now() + 800;
        window.scrollTo({ top: 0, behavior: 'smooth' });
        setTimeout(setStick, 40);

        if (ready && player) {
          if (autoplay) player.loadVideoById({ videoId: pick.vid, startSeconds: 0 });
          else player.cueVideoById({ videoId: pick.vid, startSeconds: 0 });
        }
        highlight(0, false);
        updateNow();
        switchingEpisode = false;
      })
      .catch(function () {
        switchingEpisode = false;
        location.href = slug + '.html';
      });
  }

  window.addEventListener('popstate', function (ev) {
    var slug = (ev.state && ev.state.slug) || currentSlug();
    if (slug && ready && player) {
      loadEpisodeInPage(slug, false, false);
    }
  });

  // Poll timer
  var timer = null;
  var inTick = false;
  function tick() {
    if (!ready || inTick) return;
    inTick = true;
    try { tickBody(); } finally { inTick = false; }
  }
  var lastTickTime = null;
  function tickBody() {
    if (!ready || !player || typeof player.getCurrentTime !== 'function') return;
    var st = -1;
    try { st = player.getPlayerState ? player.getPlayerState() : -1; } catch (e) { st = -1; }
    var t = 0;
    try { t = player.getCurrentTime() || 0; } catch (e) { t = 0; }
    // Derive playing state from the live player state (mobile onStateChange can be missed/delayed after buffering/seek/loadVideoById)
    if (st === 1) isPlaying = true;
    else if (st === 2 || st === 0) isPlaying = false;
    // Playback progress also proves playback, even if YouTube mobile briefly reports an odd state
    if (lastTickTime !== null && (t - lastTickTime) > 0.05 && st !== 2 && st !== 0) isPlaying = true;
    lastTickTime = t;
    highlight(t, true);
    if (mode === 'stop' && stopAt !== null && t >= stopAt - 0.15) {
      var at = stopAt;
      stopAt = null;
      player.pauseVideo();
      updateNow('本段播完，已在 <b>' + fmt(at) + '</b> 暫停。點下一段的 🔊 繼續，或切換為「連續播放到影片結束」。');
      return;
    }
    updateNow();
  }
  function startPoll() { if (!timer) timer = setInterval(tick, 250); }
  // GB-94: never stop the ticker on BUFFERING/CUED/odd states; it is lightweight and re-checks state itself
  function stopPoll() { if (!inTick) tick(); }

  function onEnded() {
    // GB-98: ignore premature ENDED reports (e.g. iPad Safari) while playback is far from the end
    try {
      var durE = player.getDuration() || 0, tE = player.getCurrentTime() || 0;
      if (durE > 0 && tE < durE - 3) return;
    } catch (e) {}
    var box = $('#ended');
    if (box) box.classList.add('show');
    var nextSlug = getNeighborSlug(1);
    if (seriesCont && nextSlug) {
      loadEpisodeInPage(nextSlug, true, true);
    }
  }

  // YouTube IFrame API bootstrap
  window.onYouTubeIframeAPIReady = function () {
    var startVid = initialPick.vid || D.vid;
    player = new YT.Player('player', {
      videoId: startVid,
      width: '100%',
      height: '100%',
      playerVars: {
        playsinline: 1,
        cc_load_policy: 0,
        rel: 0,
        modestbranding: 1,
        origin: (location.origin && location.origin !== 'null') ? location.origin : undefined
      },
      events: {
        onReady: function () {
          ready = true;
          window.__hwPlayer = player;
          startPoll();
          setStick();
          handleParams();
          if (pending) { doSeek(pending.sec, pending.play); pending = null; }
          updateNow();
        },
        onStateChange: function (ev) {
          if (ev.data === YT.PlayerState.PLAYING) isPlaying = true;
          else if (ev.data === YT.PlayerState.PAUSED || ev.data === YT.PlayerState.ENDED) isPlaying = false;
          // BUFFERING (3) / CUED (5) / UNSTARTED (-1): leave isPlaying as-is; tickBody() re-derives it
          if (ready) startPoll();
          if (!inTick) tick();
          if (ev.data === YT.PlayerState.ENDED) onEnded();
        },
        onError: function (ev) {
          updateNow('影片暫時無法在這裡播放（代碼 ' + ev.data + '），可點上方「▶ YouTube 影片」觀看。');
        }
      }
    });
    window.__hwPlayer = player;
  };

  if (window.YT && window.YT.Player) {
    window.onYouTubeIframeAPIReady();
  } else {
    var tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
  }
  setTimeout(function () {
    if (!ready) updateNow('播放器載入中…若一直沒有出現，請確認網路，或改用 Chrome／Safari 開啟。');
  }, 8000);

  // Query param deep-linking (?sec=N, ?t=SS)
  var paramsHandled = false;
  function handleParams() {
    if (paramsHandled) return;
    paramsHandled = true;
    var q = new URLSearchParams(location.search);
    var hash = location.hash || '';
    var sec = q.get('sec'), t = q.get('t');
    var m = hash.match(/^#sec=?(\d+)$/); if (!sec && m) sec = m[1];
    m = hash.match(/^#t=?(\d+)$/); if (t === null && m) t = m[1];
    if (sec !== null && sec !== undefined && sec !== '') {
      var n = parseInt(sec, 10);
      var ch = D.chapters.filter(function (c) { return c.sec === n; })[0];
      if (ch) {
        var el = document.getElementById(chId(ch));
        setTimeout(function () { scrollToEl(el); }, 60);
        highlight(ch.start, false);
        var btn = el ? el.querySelector('button.spk-ch') : null;
        activeBtn = btn;
        stopAt = (mode === 'stop' && btn) ? endFor(btn) : null;
        doSeek(ch.start, q.get('play') !== '0');
      }
    } else if (t !== null && t !== undefined && t !== '') {
      var ts = parseFloat(t) || 0;
      highlight(ts, false);
      var p = paraOf(ts);
      setTimeout(function () { scrollToPara(p ? document.getElementById(pId(p)) : null); }, 60);
      doSeek(ts, q.get('play') !== '0');
    }
  }

  // Leaving fullscreen (e.g. iPad/iPhone video fullscreen): re-align to the paragraph being played
  var wasFullscreen = false;
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || null; }
  function onFullscreenChange() {
    var fsNow = !!fsElement();
    var exited = wasFullscreen && !fsNow;
    wasFullscreen = fsNow;
    if (!exited) return;
    setStick();
    setTimeout(function () {
      setStick();
      if (!ready || !player || typeof player.getCurrentTime !== 'function') return;
      var t = 0;
      try { t = player.getCurrentTime() || 0; } catch (e) { t = 0; }
      if (!(isPlaying || t > 0)) return;
      var p = paraOf(t);
      var el = p ? document.getElementById(pId(p)) : null;
      if (!el) return;
      highlight(t, false);
      if (autoFollow) { autoFollowPaused = false; renderAutoFollowBtn(); }
      scrollToPara(el);
    }, 150);
  }
  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange'].forEach(function (evt) {
    document.addEventListener(evt, onFullscreenChange);
  });
  wasFullscreen = !!fsElement();
  // iOS Safari plays video in native fullscreen; leaving it fires webkitendfullscreen on the <video>
  document.addEventListener('webkitendfullscreen', function () { wasFullscreen = true; onFullscreenChange(); }, true);

  window.addEventListener('load', setStick);
  setStick();
})();

/* GB-98: external player control bar + built-in CC suppression + ended-banner guard */
(function () {
  var RATES = [0.75, 1, 1.25, 1.5, 2];
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function P() { var p = window.__hwPlayer; return (p && typeof p.getPlayerState === 'function') ? p : null; }
  function rateLabel(r) { return (r === 1 ? '1' : String(r)) + 'x'; }
  var savedRate = parseFloat(lsGet('hw_rate'));
  var curRate = RATES.indexOf(savedRate) >= 0 ? savedRate : 1;

  // ---- ended banner guard ----
  function endedGuard() {
    var box = document.getElementById('ended');
    var p = P();
    if (!box || !p || !box.classList.contains('show')) return;
    var st = -1, t = 0, d = 0;
    try { st = p.getPlayerState(); } catch (e) {}
    try { t = p.getCurrentTime() || 0; } catch (e) {}
    try { d = p.getDuration() || 0; } catch (e) {}
    if (st !== 0 || (d > 0 && t < d - 3)) box.classList.remove('show');
  }

  function applyRate() {
    var p = P();
    if (!p || !p.setPlaybackRate) return;
    try { if (!p.getPlaybackRate || Math.abs(p.getPlaybackRate() - curRate) > 0.001) p.setPlaybackRate(curRate); } catch (e) {}
  }

  // ---- control bar ----
  var bar = null, btnPlay = null, selRate = null;
  function mkBtn(id, text, label) {
    var b = document.createElement('button');
    b.type = 'button'; b.id = id; b.className = 'hw-ctl-btn'; b.textContent = text;
    if (label) b.setAttribute('aria-label', label);
    return b;
  }
  function buildBar() {
    if (bar || !document.getElementById('player')) return;
    var stage = document.querySelector('.stage');
    if (!stage || !stage.parentNode) return;
    bar = document.createElement('div');
    bar.className = 'hw-ctl';
    bar.id = 'hwCtl';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '影片播放控制');
    var back = mkBtn('hwCtlBack', '⏪ 10秒', '倒退 10 秒');
    btnPlay = mkBtn('hwCtlPlay', '▶ 播放', '播放');
    btnPlay.classList.add('hw-ctl-play');
    var fwd = mkBtn('hwCtlFwd', '⏩ 10秒', '快轉 10 秒');
    var rateWrap = document.createElement('label');
    rateWrap.className = 'hw-ctl-rate';
    rateWrap.innerHTML = '<span>倍速</span>';
    selRate = document.createElement('select');
    selRate.id = 'hwCtlRate';
    selRate.setAttribute('aria-label', '播放倍速');
    RATES.forEach(function (r) {
      var o = document.createElement('option');
      o.value = String(r); o.textContent = rateLabel(r);
      if (r === curRate) o.selected = true;
      selRate.appendChild(o);
    });
    rateWrap.appendChild(selRate);
    var fs = mkBtn('hwCtlFs', '⛶ 全螢幕', '全螢幕');
    bar.appendChild(back); bar.appendChild(btnPlay); bar.appendChild(fwd); bar.appendChild(rateWrap); bar.appendChild(fs);
    stage.parentNode.insertBefore(bar, stage.nextSibling);

    function seekBy(delta) {
      var p = P(); if (!p) return;
      var t = 0, d = 0;
      try { t = p.getCurrentTime() || 0; } catch (e) {}
      try { d = p.getDuration() || 0; } catch (e) {}
      var nt = Math.max(0, t + delta);
      if (d > 0 && nt > d - 0.5) nt = Math.max(0, d - 0.5);
      try { p.seekTo(nt, true); } catch (e) {}
      setTimeout(syncUI, 150);
    }
    back.onclick = function () { seekBy(-10); };
    fwd.onclick = function () { seekBy(10); };
    btnPlay.onclick = function () {
      var p = P(); if (!p) return;
      var st = -1;
      try { st = p.getPlayerState(); } catch (e) {}
      try {
        if (st === 1 || st === 3) p.pauseVideo();
        else { if (st === 0) { var d = 0; try { d = p.getDuration() || 0; } catch (e) {} var t = 0; try { t = p.getCurrentTime() || 0; } catch (e) {} if (d > 0 && t >= d - 1) p.seekTo(0, true); } p.playVideo(); }
      } catch (e) {}
      setTimeout(syncUI, 150);
    };
    selRate.onchange = function () {
      var r = parseFloat(selRate.value);
      if (RATES.indexOf(r) < 0) r = 1;
      curRate = r;
      lsSet('hw_rate', String(r));
      applyRate();
    };
    fs.onclick = function () {
      var doc = document;
      var fsEl = doc.fullscreenElement || doc.webkitFullscreenElement || null;
      if (fsEl) {
        try { (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc); } catch (e) {}
        return;
      }
      var box = document.querySelector('.video-box') || document.getElementById('player');
      var ifr = document.querySelector('#player iframe');
      var target = box;
      var req = target && (target.requestFullscreen || target.webkitRequestFullscreen);
      var isIOS = /iP(hone|od|ad)/.test(navigator.platform || '') || /iPhone|iPad|iPod/.test(navigator.userAgent || '') ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      function fallbackLarge() {
        try {
          var shell = document.querySelector('.player-shell');
          if (shell && shell.classList.contains('mini')) {
            var st = document.getElementById('sizeToggle');
            if (st) st.click();
          }
          if (shell && shell.scrollIntoView) shell.scrollIntoView({ block: 'start', behavior: 'smooth' });
        } catch (e) {}
      }
      if (!isIOS && req) {
        try {
          var rv = req.call(target);
          if (rv && rv.catch) rv.catch(function () {
            var r2 = ifr && (ifr.requestFullscreen || ifr.webkitRequestFullscreen);
            if (r2) { try { var v2 = r2.call(ifr); if (v2 && v2.catch) v2.catch(fallbackLarge); } catch (e2) { fallbackLarge(); } }
            else fallbackLarge();
          });
        } catch (e) { fallbackLarge(); }
        return;
      }
      // iOS (or no Fullscreen API): enlarge to large view; native fullscreen stays on YouTube's own button
      fallbackLarge();
    };
  }

  var lastVid = null;
  function syncUI() {
    endedGuard();
    if (!btnPlay) return;
    var p = P();
    var st = -1;
    if (p) { try { st = p.getPlayerState(); } catch (e) {} }
    var playing = (st === 1 || st === 3);
    var txt = playing ? '⏸ 暫停' : '▶ 播放';
    if (btnPlay.textContent !== txt) {
      btnPlay.textContent = txt;
      btnPlay.setAttribute('aria-label', playing ? '暫停' : '播放');
      btnPlay.classList.toggle('on', playing);
    }
    if (p && p.getVideoData) {
      // keep saved rate after version/episode switches (video id change), without fighting manual changes
      var vid = null;
      try { vid = (p.getVideoData() || {}).video_id || null; } catch (e) {}
      if (vid && vid !== lastVid) { lastVid = vid; setTimeout(applyRate, 400); }
    }
  }

  function init() {
    buildBar();
    var tries = 0;
    var wait = setInterval(function () {
      tries++;
      var p = P();
      if (p && p.getPlayerState) {
        clearInterval(wait);
        applyRate();
        try {
          var ifr = document.querySelector('#player iframe');
          if (ifr && !ifr.getAttribute('allowfullscreen')) ifr.setAttribute('allowfullscreen', '');
        } catch (e) {}
      } else if (tries > 80) clearInterval(wait);
    }, 250);
    setInterval(syncUI, 300);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // GB-101 helpers (this block lives in the GB-98 control-bar scope)
  function q(sel, r) { return (r || document).querySelector(sel); }
  function qa(sel, r) { return Array.prototype.slice.call((r || document).querySelectorAll(sel)); }
  function lsSet2(k, v) { if (v === undefined) return lsGet(k); lsSet(k, v); }
  var shell = document.querySelector('.player-shell');
  var controls = q('.controls');
  function setStick() { if (shell) document.documentElement.style.setProperty('--stick', shell.offsetHeight + 'px'); }
  var gb101Started = false;
  // ---- GB-101: font label, merged control bar, collapse/expand ----
  function addFsLabel() {
    var minus = q('#fsMinus');
    if (!minus || !minus.parentNode) return;
    var fsEl = minus.parentNode;
    if (fsEl.querySelector('.hw-fs-lbl')) return;
    var lb = document.createElement('span');
    lb.className = 'hw-fs-lbl';
    lb.textContent = '可調文字大小 👉';
    fsEl.insertBefore(lb, fsEl.firstChild);
  }
  addFsLabel();

  var hwBar = null, foldRow = null, foldBtn = null, foldPlay = null;
  function isPrev(el) { return /上一[期支]/.test(el.textContent || ''); }
  function isNext(el) { return /下一[期支]/.test(el.textContent || ''); }
  function relabelControls() {
    if (!controls) return;
    qa('.seg [data-mode]', controls).forEach(function (b) {
      var m = b.getAttribute('data-mode');
      if (m === 'stop' && b.textContent !== '只播這一段') b.textContent = '只播這一段';
      if (m === 'cont' && b.textContent !== '播放到影片結束') b.textContent = '播放到影片結束';
    });
    qa('a, span.dis, span[style*="opacity"]', controls).forEach(function (el) {
      var t = (el.textContent || '').trim();
      if (/^下一期\s*⏭$/.test(t)) el.textContent = '⏭ 下一期';
    });
  }
  function ensureFold() {
    if (foldRow || !hwBar || !hwBar.parentNode) return;
    foldRow = document.createElement('div');
    foldRow.className = 'hw-fold';
    foldRow.id = 'hwFold';
    foldPlay = document.createElement('button');
    foldPlay.type = 'button'; foldPlay.className = 'hw-fold-btn hw-fold-play'; foldPlay.textContent = '▶';
    foldPlay.setAttribute('aria-label', '播放／暫停');
    foldPlay.onclick = function () { var b = q('#hwCtlPlay'); if (b) b.click(); };
    foldBtn = document.createElement('button');
    foldBtn.type = 'button'; foldBtn.className = 'hw-fold-btn'; foldBtn.id = 'hwFoldBtn';
    foldBtn.onclick = function () { applyCollapsed(!document.body.classList.contains('hw-collapsed')); };
    foldRow.appendChild(foldPlay); foldRow.appendChild(foldBtn);
    hwBar.parentNode.insertBefore(foldRow, hwBar);
    applyCollapsed(lsSet2('hw_ctl_collapsed') === '1');
    setInterval(function () {
      var b = q('#hwCtlPlay');
      if (b && foldPlay) { var t = /暫停/.test(b.textContent) ? '⏸' : '▶'; if (foldPlay.textContent !== t) foldPlay.textContent = t; }
    }, 400);
  }
  function applyCollapsed(c) {
    document.body.classList.toggle('hw-collapsed', !!c);
    if (foldBtn) {
      foldBtn.textContent = c ? '▼ 展開控制' : '▲ 收合控制';
      foldBtn.setAttribute('aria-expanded', c ? 'false' : 'true');
    }
    lsSet2('hw_ctl_collapsed', c ? '1' : '0');
    setStick();
    setTimeout(setStick, 60);
  }
  function layoutControls() {
    var hwCtl = q('#hwCtl');
    if (!shell) return;
    if (!hwBar) {
      hwBar = document.createElement('div');
      hwBar.id = 'hwBar';
      var anchorEl = hwCtl || controls;
      if (anchorEl && anchorEl.parentNode) anchorEl.parentNode.insertBefore(hwBar, anchorEl);
      else return;
    }
    if (hwCtl && hwCtl.parentNode !== hwBar) hwBar.appendChild(hwCtl);
    if (controls && controls.parentNode !== hwBar) hwBar.appendChild(controls);
    relabelControls();
    var seq = [];
    function push(el) { if (el && seq.indexOf(el) < 0) seq.push(el); }
    push(q('#hwCtlBack')); push(q('#hwCtlPlay')); push(q('#hwCtlFwd'));
    if (hwCtl) push(q('.hw-ctl-rate'));
    push(q('#sizeToggle'));
    push(q('#hwCtlFs'));
    push(q('#jumpNow') || q('#jumpCur'));
    push(q('#autoFollowBtn'));
    qa('#hwBar button').forEach(function (b) {
      if (/只看中文|英中對照/.test(b.textContent || '') && b.id !== 'autoFollowBtn') push(b);
    });
    qa('[data-mode]').forEach(push);
    push(q('#seriesContBtn'));
    var navs = qa('#hwBar a, #hwBar span.dis, #hwBar span[style*="opacity"]').filter(function (el) { return isPrev(el) || isNext(el); });
    navs.filter(isPrev).forEach(push);
    navs.filter(function (el) { return !isPrev(el); }).forEach(push);
    // keep any unexpected leftovers at the end, in their current order
    Array.prototype.slice.call(hwBar.children).forEach(function (ch) {
      if (ch === hwCtl || ch === controls) {
        Array.prototype.slice.call(ch.children).forEach(function (g) { if (g.classList.contains('seg')) Array.prototype.slice.call(g.children).forEach(push); else push(g); });
      } else if (ch.classList.contains('seg')) Array.prototype.slice.call(ch.children).forEach(push);
      else push(ch);
    });
    seq.forEach(function (el) { hwBar.appendChild(el); });
    if (hwCtl) hwBar.insertBefore(hwCtl, hwBar.firstChild);
    if (controls) hwBar.insertBefore(controls, hwCtl ? hwCtl.nextSibling : hwBar.firstChild);
    // empty seg wrappers no longer needed visually (display:contents); leave in place
    ensureFold();
    setTimeout(setStick, 30);
  }
  function gb101Start() {
  if (gb101Started) { if (hwBar) layoutControls(); return; }
  gb101Started = true;
  layoutControls();
  if (hwBar && window.MutationObserver) {
    var hwMO = new MutationObserver(function () {
      var stray = false;
      if (controls && controls.parentNode !== hwBar) stray = true;
      if (controls) Array.prototype.slice.call(controls.children).forEach(function (ch) { if (!(ch.classList && ch.classList.contains('seg'))) stray = true; });
      var hc = q('#hwCtl'); if (hc && hc.parentNode !== hwBar) stray = true;
      ['hwCtlBack', 'sizeToggle', 'seriesContBtn', 'autoFollowBtn'].forEach(function (id) {
        var el = document.getElementById(id); if (el && el.parentNode !== hwBar) stray = true;
      });
      if (stray) { hwMO.disconnect(); layoutControls(); hwMO.observe(shell || document.body, { childList: true, subtree: true }); }
      addFsLabel();
    });
    hwMO.observe(shell || document.body, { childList: true, subtree: true });
  }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(gb101Start, 0); }); else setTimeout(gb101Start, 0);
  window.addEventListener('load', function () { setTimeout(gb101Start, 300); });
})();

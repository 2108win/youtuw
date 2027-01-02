/*
 * Chế độ Đĩa than: lớp phủ trong trình phát gồm bìa đĩa + đĩa than (kéo cần kim để tua), nền là ảnh bìa làm mờ và 4 bảng
 * Đang phát / Lời / Chương / Hàng đợi. Có bộ điều khiển riêng nên thanh của YouTube ẩn đi, chỉ hiện lại khi có quảng cáo.
 * Tiện ích đi kèm chỉ có tác dụng khi chế độ này bật: hẹn giờ tắt, hạ 144p, tốc độ riêng cho Nhạc / Podcast.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.vinyl) return;

  const V = (YTX.vinyl = { on: false });
  const h = YTX.h;
  const { t, num } = globalThis.YTX_I18N;

  const TABS = ['now', 'lyrics', 'chapters', 'queue'];
  const TAB_LABELS = {
    now: t('yt_vinyl_tab_now'), lyrics: t('yt_vinyl_tab_lyrics'), chapters: t('yt_vinyl_tab_chapters'), queue: t('yt_vinyl_tab_queue'),
  };
  const SOURCES = {
    captions: t('yt_vinyl_src_captions'), transcript: t('yt_vinyl_src_captions'), auto: t('yt_vinyl_src_auto'), lrclib: 'LRCLIB', music: 'YouTube Music',
  };
  const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const SLEEP_MINUTES = [15, 30, 45, 60];
  const TILT = 16; // độ nghiêng theo chuột: ở mép trái / phải / trên / dưới là một nửa
  // Góc cần kim (độ) khớp hình học trong content.css: gác ngoài đĩa, rãnh đầu, rãnh cuối.
  const ARM = { rest: 2, start: 16.7, end: 37 };
  // Còn dưới 1 giây mà dừng thì YouTube coi như hết bài và chuyển bài; timeupdate cách nhau tới ~0,27 giây.
  const endMargin = (rate) => 1.3 + 0.3 * rate;

  let choice = false;      // video này có mở Đĩa than không; null: đang nhớ là bật, chờ biết video có phải nhạc / podcast
  let memory = null;       // lần bấm bật / tắt gần nhất, chung cho mọi thẻ trình duyệt; null: chưa đọc xong
  let id = null;           // video đang hiển thị
  let info = null;         // thông tin từ trang (vinyl-bridge.js)
  let face = null;         // tên, bìa đang hiện: giữ bài cũ tới khi có bài mới, kẻo trống một quãng lúc chuyển
  let upcoming = null;     // tên, bìa của bài sắp mở
  let changedAt = 0;       // lúc đổi sang video này
  let infoBusy = false;
  let lyrics = null;       // null: chưa tải; { state, lines, … }
  let prepared = null;     // video đã áp 144p + tốc độ
  let saving = false;      // đang ép 144p
  let baseRate = null;     // tốc độ trước khi áp tốc độ riêng
  let sleep = { mode: 'off', at: 0 };
  let drag = null;
  let tab = 'now';
  let activeRow = -1;
  let userScrollAt = 0;
  let ui = null;
  let from = '';           // nguồn lời người dùng chọn cho video này: '' tự động, 'music', 'lrclib' hoặc id phụ đề
  const captions = new Map(); // phụ đề đã tải của video này
  let asked = 0;           // lần tải lời mới nhất; lần cũ về muộn thì bỏ
  let song;                // bản chỉ có nhạc của MV này (YouTube Music); undefined: chưa tìm, null: không có
  const cameFrom = new Map(); // bản nhạc -> video gốc đã mở ra nó
  const direct = new Set();   // bản nhạc mở thẳng, không ghé qua video gốc
  const asks = new Map();     // video -> câu hỏi YouTube Music
  const answers = new Map();  // video -> câu trả lời
  let previous = null;     // video ngay trước video này
  let songMode = false;    // người dùng vừa bấm bật Đĩa than: tự sang bản nhạc, cho tới khi họ tự vào video khác
  let movedAt = 0;         // lúc bài được chuyển từ trong Đĩa than hoặc vì vừa hết bài
  let enteredAt = 0;       // lúc người dùng bấm ở ngoài Đĩa than hoặc bấm Back: sau đó đổi video là họ tự vào video khác
  let standIn = false;     // bản nhạc đang đứng thay video gốc trong danh sách phát: ta tự chuyển bài, YouTube không biết chỗ
  let singing = false;     // karaoke: đang hạ giọng hát
  let voice = 0;           // mức giọng hát còn lại, lấy từ cài đặt khi dựng giao diện
  let queue = [];
  let queueKey = null;
  let shuffle = false;     // trộn bài: tự chọn ngẫu nhiên trong hàng đợi, YouTube vẫn giữ thứ tự cũ
  let pick = null;         // video sẽ phát tiếp khi trộn
  let hops = 0;            // số lần đã nhảy ngẫu nhiên, để nút "Bài trước" quay lại đúng bài vừa nghe
  let leaving = null;      // video vừa được chuyển đi, tránh chuyển hai lần
  const heard = new Set();
  let frame = 0;           // vòng lặp chữ chạy theo lời
  let fading = null;       // hoạt ảnh hiện / ẩn cả lớp
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  // ---- Gọi sang trang -------------------------------------------------------------
  const waiting = new Map();
  let serial = 0;
  document.addEventListener('ytx-vinyl:res', (e) => {
    try {
      const { n, result } = JSON.parse(e.detail);
      waiting.get(n)?.(result);
      waiting.delete(n);
    } catch (_) { /* không phải trả lời của ta */ }
  });
  function bridge(cmd, args = {}) {
    const n = (serial += 1);
    return new Promise((resolve) => {
      waiting.set(n, resolve);
      setTimeout(() => { if (waiting.delete(n)) resolve(null); }, 12000);
      document.dispatchEvent(new CustomEvent('ytx-vinyl:req', { detail: JSON.stringify({ ...args, cmd, n }) }));
    });
  }

  // ---- Tiện ích ----------------------------------------------------------------------
  const adPlaying = () => !!YTX.getPlayer()?.classList.contains('ad-showing');
  const length = () => {
    const d = YTX.getVideo()?.duration;
    return Number.isFinite(d) && d > 0 ? d : 0; // phát trực tiếp: Infinity
  };
  function clock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const mm = Math.floor(s / 60) % 60;
    const ss = String(s % 60).padStart(2, '0');
    return s >= 3600 ? `${Math.floor(s / 3600)}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  }
  function seek(sec) {
    const v = YTX.getVideo();
    if (v && length() && !adPlaying()) v.currentTime = Math.min(Math.max(0, sec), length() - 0.1);
  }
  function togglePlay() {
    const v = YTX.getVideo();
    if (v) (v.paused ? v.play().catch(() => {}) : v.pause());
  }

  // ---- Dựng giao diện -----------------------------------------------------------------
  function iconButton(icon, label, onclick) {
    return h('button', { type: 'button', class: 'ytx-v-icon', 'aria-label': label, title: label, onclick }, [YTX.icon(icon)]);
  }

  /** Nút nhỏ gồm mặt chữ / biểu tượng và một select trong suốt phủ lên trên. */
  function chip(label, options, onchange) {
    const face = h('span', { class: 'ytx-v-face', 'aria-hidden': 'true' });
    const el = h('select', { 'aria-label': label, title: label, onchange: () => onchange(el.value) },
      options.map(([value, text]) => h('option', { value, text })));
    return { el, face, box: h('span', { class: 'ytx-v-chip' }, [face, el]) };
  }

  /** Vân rãnh: các vòng tròn đồng tâm sáng tối ngẫu nhiên, thưa ở khoảng nghỉ giữa các bài. */
  function grooves() {
    const c = h('canvas', { width: 900, height: 900, class: 'ytx-v-grooves' });
    const x = c.getContext('2d');
    for (let r = 188; r < 440; r += 1.5) {
      const gap = [262, 318, 377].some((g) => Math.abs(g - r) < 2.5);
      x.strokeStyle = gap ? 'rgba(0,0,0,.8)' : `rgba(255,255,255,${0.02 + Math.random() ** 2 * 0.11})`;
      x.beginPath();
      x.arc(450, 450, r, 0, Math.PI * 2);
      x.stroke();
    }
    return c;
  }

  function build() {
    const cover = (cls) => h('img', { class: cls, alt: '', draggable: 'false' });
    ui = { covers: ['ytx-v-halo', 'ytx-v-glow', 'ytx-v-label'].map(cover) };
    const [halo, glowImg, label] = ui.covers;
    ui.disc = h('button', { type: 'button', class: 'ytx-v-disc', onclick: togglePlay }, [
      grooves(), h('div', { class: 'ytx-v-sheen' }), h('div', { class: 'ytx-v-spin' }, [label]), h('div', { class: 'ytx-v-pin' }),
    ]);
    ui.bubble = h('output', { class: 'ytx-v-bubble' });
    ui.arm = h('div', {
      class: 'ytx-v-arm', role: 'slider', tabindex: 0, 'aria-label': t('yt_vinyl_seek'), title: t('yt_vinyl_seek'), 'aria-valuemin': 0,
    }, [h('i', { class: 'ytx-v-tube' }), h('i', { class: 'ytx-v-weight' }), h('i', { class: 'ytx-v-head' })]);
    ui.sleeve = h('div', { class: 'ytx-v-sleeve' });
    ui.pivot = h('div', { class: 'ytx-v-pivot' });
    ui.art = h('div', { class: 'ytx-v-art' }, [
      glowImg, ui.sleeve, h('div', { class: 'ytx-v-slide' }, [ui.disc]), ui.pivot, ui.arm, ui.bubble,
    ]);

    // Thông tin bài và điều khiển
    ui.title = h('strong', { class: 'ytx-v-title' });
    ui.artist = h('span', { class: 'ytx-v-artist' });
    ui.chapter = h('button', { type: 'button', class: 'ytx-v-chapter', onclick: () => showTab('chapters') }, [YTX.icon('list'), h('span')]);
    ui.version = h('button', { type: 'button', class: 'ytx-v-chapter', onclick: switchVersion });
    ui.bar = h('div', { class: 'ytx-v-bar' });
    ui.range = h('input', { type: 'range', min: 0, step: 1, 'aria-label': t('yt_vinyl_position') });
    ui.now = h('span');
    ui.total = h('span');
    ui.play = iconButton('play', '', togglePlay);
    ui.play.classList.add('ytx-v-play');
    ui.loop = iconButton('repeat', t('yt_vinyl_repeat'), () => {
      const v = YTX.getVideo();
      if (v) v.loop = !v.loop;
      paint();
    });
    ui.shuffle = iconButton('shuffle', t('yt_vinyl_shuffle'), () => {
      shuffle = !shuffle;
      pick = null;
      hops = 0;
      ui.shuffle.setAttribute('aria-pressed', String(shuffle));
      paintNext();
    });
    ui.shuffle.setAttribute('aria-pressed', String(shuffle));
    const jump = (cls) => { movedAt = Date.now(); YTX.getPlayer()?.querySelector(cls)?.click(); };
    const prev = () => {
      if (!shuffle || !hops) {
        const before = standIn && queue[queue.findIndex((q) => q.current) - 1];
        if (before) open(before);
        else jump('.ytp-prev-button');
        return;
      }
      hops -= 1;
      movedAt = Date.now();
      history.go(cameFrom.has(id) && !direct.has(id) ? -2 : -1); // bản nhạc được mở từ video gốc nên lùi qua cả hai
    };
    const next = () => ((shuffle || standIn) && nextUp() ? openNext() : jump('.ytp-next-button'));
    ui.mute = iconButton('volume', t('yt_vinyl_volume'), () => volume({ mute: ui.mute.getAttribute('aria-pressed') !== 'true' }));
    ui.volume = h('input', { type: 'range', min: 0, max: 100, 'aria-label': t('yt_vinyl_volume'), oninput: () => volume({ value: +ui.volume.value }) });
    ui.rate = chip(t('yt_vinyl_speed'), RATES.map((r) => [r, `${num(r)}×`]), (value) => setRate(+value));
    ui.sleep = chip(t('yt_vinyl_sleep'), [
      ['off', t('yt_vinyl_sleep_off')], ['end', t('yt_vinyl_sleep_end')],
      ...SLEEP_MINUTES.map((m) => [m, t('yt_vinyl_sleep_min', m)]),
    ], (value) => { sleep = { mode: value, at: Date.now() + value * 60000 }; paint(); });
    ui.sleepText = h('span');
    ui.sleep.face.append(ui.sleepText, YTX.icon('moon')); // chữ nằm trước để mặt trăng luôn thẳng cột với nút lặp lại
    ui.next = h('button', { type: 'button', class: 'ytx-v-next', onclick: openNext }, [
      h('small', { text: t('yt_vinyl_next_up') }), h('span'), YTX.icon('chevron'),
    ]);
    ui.info = h('div', { class: 'ytx-v-info' }, [
      ui.title, ui.artist, ui.version, ui.chapter,
      h('div', { class: 'ytx-v-seek' }, [ui.bar, ui.range]),
      h('div', { class: 'ytx-v-time' }, [ui.now, ui.total]),
      h('div', { class: 'ytx-v-keys' }, [
        ui.shuffle, h('div', {}, [
          iconButton('prev', t('yt_vinyl_prev'), prev), ui.play, iconButton('next', t('yt_vinyl_next'), next),
        ]), ui.loop,
      ]),
      h('div', { class: 'ytx-v-tools' }, [ui.mute, ui.volume, ui.rate.box, ui.sleep.box]),
      ui.next,
    ]);

    ui.panels = { now: ui.info, lyrics: h('div'), chapters: h('div'), queue: h('div') };
    ui.tabs = Object.fromEntries(TABS.map((name) => [name, h('button', {
      type: 'button', role: 'tab', hidden: name === 'chapters' || name === 'queue', id: `ytx-v-tab-${name}`, 'aria-controls': `ytx-v-${name}`, onclick: () => showTab(name),
    }, [h('span', { text: TAB_LABELS[name] }), h('small')])]));
    for (const name of TABS) {
      const p = ui.panels[name];
      p.id = `ytx-v-${name}`;
      p.setAttribute('role', 'tabpanel');
      p.setAttribute('aria-labelledby', `ytx-v-tab-${name}`);
      if (name === 'now') continue;
      p.className = `ytx-v-panel ytx-v-${name}`;
      for (const type of ['wheel', 'pointerdown']) p.addEventListener(type, () => { userScrollAt = Date.now(); }, { passive: true });
    }
    ui.lens = h('i', { class: 'ytx-v-lens' });
    ui.tablist = h('div', { class: 'ytx-v-tabs', role: 'tablist' }, [...Object.values(ui.tabs), ui.lens]);
    // Dùng toàn màn hình của YouTube: giữ nguyên quảng cáo và phím Esc.
    ui.fill = iconButton('expand', t('yt_vinyl_fill'), () => YTX.getPlayer()?.querySelector('.ytp-fullscreen-button')?.click());
    const exit = iconButton('screen', t('yt_vinyl_exit'), () => V.set(false));
    ui.source = chip(t('yt_vinyl_lyrics_from'), [], (value) => { from = value; lyrics = null; loadLyrics(); });
    ui.source.face.append(YTX.icon('captions'));
    ui.mic = iconButton('mic', t('yt_vinyl_karaoke'), () => karaoke(!singing));
    // Vừa chạm nút là bắt đầu tách ngầm, bấm xuống là nghe được ngay.
    for (const type of ['pointerenter', 'focus']) {
      ui.mic.addEventListener(type, () => { const v = YTX.getVideo(); if (!singing && v && !v.paused && !adPlaying()) YTX.karaoke.prime(v).catch(() => {}); });
    }
    for (const type of ['pointerleave', 'blur']) ui.mic.addEventListener(type, () => { if (!singing) YTX.karaoke.rest(); });
    voice = YTX.settings.vinylVoice;
    ui.voice = h('input', {
      type: 'range', min: 0, max: 100, value: voice * 100, 'aria-label': t('yt_vinyl_voice'), title: t('yt_vinyl_voice'), oninput: () => setVoice(ui.voice.value / 100),
      onchange: () => YTX.saveSettings({ vinylVoice: voice }), // chỉ lưu khi thả tay
    });
    ui.voice.style.setProperty('--p', `${voice * 100}%`);
    const sing = h('span', { class: 'ytx-v-sing' }, [ui.voice, ui.mic]);
    ui.top = h('div', { class: 'ytx-v-top' }, [exit, ui.fill]);
    ui.corner = h('div', { class: 'ytx-v-corner' }, [sing, ui.source.box]);
    paintKaraoke();
    const defs = YTX.glass.defs();
    ui.root = h('div', { class: 'ytx-vinyl' }, [
      defs, halo, h('div', { class: 'ytx-v-stage' }, [ui.art, ui.info, ui.panels.lyrics, ui.panels.chapters, ui.panels.queue]), ui.tablist, ui.top, ui.corner,
    ]);
    YTX.glass.apply(ui.tablist, defs);
    YTX.glass.apply(ui.lens, defs, { scale: 14, blur: 0, edge: 8 });
    for (const el of [...ui.top.children, ...ui.corner.children]) YTX.glass.apply(el, defs);
    new ResizeObserver(moveLens).observe(ui.tablist);

    bindArm();
    bindTilt();
    bindRange();
    ui.tablist.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const shown = TABS.filter((n) => !ui.tabs[n].hidden);
      showTab(shown[(shown.indexOf(tab) + step + shown.length) % shown.length]);
      ui.tabs[tab].focus();
    });
    YTX.ui.shield(ui.root); // kể cả vùng trống: lỡ chạm thì YouTube không dừng nhạc
    showTab(tab);
  }

  function moveLens() {
    const on = ui.tabs[tab];
    ui.lens.style.width = `${on.offsetWidth}px`;
    ui.lens.style.translate = `${on.offsetLeft}px`;
  }

  /** Chỉ cho đĩa rút ra / cất vào khi thật sự đổi thẻ: YouTube dời trình phát sang khung khác cũng làm hoạt ảnh CSS chạy lại. */
  function slide() {
    ui.root.classList.add('ytx-v-moving');
    clearTimeout(slide.timer);
    slide.timer = setTimeout(() => ui.root.classList.remove('ytx-v-moving'), 1000);
  }

  function showTab(name) {
    const was = tab;
    const before = was !== name && !calm.matches && ui.root.isConnected ? ui.art.getBoundingClientRect() : null;
    if (was !== name) slide();
    tab = name;
    if (singing && name !== 'lyrics') karaoke(false); // nút micro chỉ có ở bảng Lời
    ui.root.dataset.tab = name;
    for (const n of TABS) {
      ui.tabs[n].setAttribute('aria-selected', String(n === name));
      ui.tabs[n].tabIndex = n === name ? 0 : -1;
      if (n !== 'now') ui.panels[n].hidden = n !== name;
    }
    moveLens();
    renderSleeve();
    // Bìa đĩa trượt từ chỗ cũ sang chỗ mới thay vì nhảy; bộ điều khiển hiện dần tại chỗ, kẻo bay đè qua lời hát.
    const after = before && ui.art.getBoundingClientRect();
    if (before?.width && after.width && (name === 'now') !== (was === 'now')) {
      const easing = 'cubic-bezier(.3, 1, .3, 1)';
      ui.art.animate([
        { transformOrigin: '0 0', transform: `translate(${before.left - after.left}px, ${before.top - after.top}px) scale(${before.width / after.width})` },
        { transformOrigin: '0 0', transform: 'none' },
      ], { duration: 650, easing });
      ui.info.animate({ opacity: [0, 1], translate: ['0 14px', '0 0'] }, { duration: 450, easing });
    }
    userScrollAt = 0;
    activeRow = -1;
    if (name === 'lyrics' && V.on) {
      if (!lyrics || lyrics.state === 'error') loadLyrics();
      setTimeout(() => { if (V.on && tab === 'lyrics') YTX.karaoke.warm().catch(() => {}); }, 900); // chờ hoạt ảnh xong
    }
    if (name === 'queue') scrollQueue();
    paint();
  }

  async function volume(change = {}) {
    const now = await bridge('volume', change);
    if (!now || !ui) return;
    const off = now.muted || !now.value;
    ui.volume.value = now.muted ? 0 : now.value;
    ui.volume.style.setProperty('--p', `${ui.volume.value}%`);
    ui.mute.setAttribute('aria-pressed', String(off));
    ui.mute.replaceChildren(YTX.icon(off ? 'muted' : 'volume'));
  }

  // ---- Karaoke ----------------------------------------------------------------------------
  function paintKaraoke() {
    ui.mic.setAttribute('aria-pressed', String(singing));
    ui.voice.hidden = !singing;
  }

  function setVoice(value) {
    voice = value;
    ui.voice.style.setProperty('--p', `${voice * 100}%`);
    YTX.karaoke.level(voice);
  }

  /** Bật / tắt hạ giọng hát. tick() gọi lại để theo thẻ video mới và để quảng cáo phát tiếng bình thường. */
  async function karaoke(on, why) {
    singing = on;
    paintKaraoke();
    if (why) YTX.ui.toast(why);
    if (!on || adPlaying()) { YTX.karaoke.off(); return; }
    try {
      await YTX.karaoke.on(YTX.getVideo(), () => karaoke(false, t('yt_vinyl_karaoke_mono')));
      if (singing) YTX.karaoke.level(voice);
      else YTX.karaoke.off(); // đã tắt trong lúc chờ
    } catch (_) { karaoke(false, t('yt_vinyl_karaoke_fail')); }
  }

  /** Chữ chạy mượt từng khung hình; chỉ cần khi đang mở bảng Lời. */
  function runLyrics() {
    frame = 0;
    const v = YTX.getVideo();
    if (!V.on || !v || v.paused || tab !== 'lyrics' || calm.matches) return; // paint() gọi lại khi cần
    sing(drag ? drag.time : v.currentTime);
    frame = requestAnimationFrame(runLyrics);
  }

  function paintFill() {
    const full = !!document.fullscreenElement;
    const label = full ? t('yt_vinyl_fill_exit') : t('yt_vinyl_fill');
    ui.fill.replaceChildren(YTX.icon(full ? 'shrink' : 'expand'));
    ui.fill.title = label;
    ui.fill.setAttribute('aria-label', label);
  }

  // ---- Tua: thanh thời gian và cần kim ---------------------------------------------------------
  function finishDrag(commit) {
    if (!drag) return;
    const { time, id: from } = drag;
    drag = null;
    ui.root.classList.remove('ytx-v-drag');
    if (commit && from === id) seek(time); // bài đã đổi giữa chừng thì bỏ
    paint();
  }

  function bindRange() {
    ui.range.addEventListener('input', () => { drag = { time: +ui.range.value, id }; paint(); });
    for (const type of ['change', 'pointerup']) ui.range.addEventListener(type, () => finishDrag(true));
  }

  /** Bìa và đĩa nghiêng nhẹ về phía chuột; rời chuột thì nằm phẳng lại (chuyển động mượt nhờ transition trong CSS). */
  function bindTilt() {
    ui.root.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || drag || calm.matches) return; // đang kéo kim thì giữ yên cho dễ nhắm
      const box = ui.root.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width - 0.5;
      const y = (e.clientY - box.top) / box.height - 0.5;
      ui.art.style.rotate = `${(-y).toFixed(3)} ${x.toFixed(3)} 0 ${(Math.hypot(x, y) * TILT).toFixed(2)}deg`;
    });
    ui.root.addEventListener('pointerleave', () => { ui.art.style.rotate = ''; });
  }

  function bindArm() {
    const angleAt = (e) => {
      const box = ui.pivot.getBoundingClientRect();
      const dx = e.clientX - (box.left + box.width / 2);
      const dy = (e.clientY - (box.top + box.height / 2));
      return (Math.atan2(dy, dx) * 180) / Math.PI;
    };
    ui.arm.addEventListener('pointerdown', (e) => {
      if (e.button || !length() || adPlaying()) return;
      e.preventDefault();
      ui.arm.setPointerCapture(e.pointerId);
      drag = { from: angleAt(e), arm: armAngle(YTX.getVideo().currentTime), time: YTX.getVideo().currentTime, id };
      ui.root.classList.add('ytx-v-drag');
      paint();
    });
    ui.arm.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const a = Math.min(ARM.end, Math.max(ARM.start, drag.arm + angleAt(e) - drag.from));
      drag.time = ((a - ARM.start) / (ARM.end - ARM.start)) * length();
      paint();
    });
    ui.arm.addEventListener('pointerup', () => finishDrag(true));
    ui.arm.addEventListener('pointercancel', () => finishDrag(false));
    ui.arm.addEventListener('keydown', (e) => {
      const now = YTX.getVideo()?.currentTime || 0;
      const to = {
        ArrowRight: now + 5, ArrowUp: now + 5, ArrowLeft: now - 5, ArrowDown: now - 5,
        PageUp: now + 30, PageDown: now - 30, Home: 0, End: length() - 1,
      }[e.key];
      if (to == null) return;
      e.preventDefault();
      seek(to);
    });
  }
  const armAngle = (time) => (length() ? ARM.start + (ARM.end - ARM.start) * Math.min(1, time / length()) : ARM.rest);

  // ---- Vẽ theo thời gian phát ----------------------------------------------------------------
  function paint() {
    const v = YTX.getVideo();
    if (!V.on || !ui || !v) return;
    const time = drag ? drag.time : v.currentTime;
    const total = length();
    ui.arm.style.setProperty('--arm', `${armAngle(time).toFixed(2)}deg`);
    ui.arm.setAttribute('aria-valuemax', String(Math.round(total)));
    ui.arm.setAttribute('aria-valuenow', String(Math.round(time)));
    ui.arm.setAttribute('aria-valuetext', clock(time));
    ui.arm.setAttribute('aria-disabled', String(!total));
    ui.bubble.textContent = drag ? clock(time) : '';
    ui.now.textContent = clock(time);
    ui.total.textContent = total ? clock(total) : '';
    ui.range.max = Math.floor(total);
    ui.range.disabled = !total;
    if (!drag) ui.range.value = time;
    ui.range.setAttribute('aria-valuetext', clock(time));
    ui.bar.style.setProperty('--p', `${total ? (time / total) * 100 : 0}%`);
    ui.loop.setAttribute('aria-pressed', String(v.loop));
    ui.rate.face.textContent = `${num(v.playbackRate)}×`;
    ui.sleepText.textContent = { off: '', end: t('yt_vinyl_sleep_end') }[sleep.mode] ?? clock((sleep.at - Date.now()) / 1000);
    const chapter = info?.chapters.findLastIndex((c) => c.t <= time + 0.15) ?? -1;
    ui.chapter.hidden = chapter < 0;
    if (chapter >= 0) ui.chapter.lastChild.textContent = `${chapter + 1}/${info.chapters.length}  ${info.chapters[chapter].text}`;
    ui.root.classList.toggle('ytx-v-playing', !v.paused);
    if (!frame && !v.paused && tab === 'lyrics') frame = requestAnimationFrame(runLyrics);
    const label = v.paused ? t('yt_vinyl_play') : t('yt_vinyl_pause');
    if (ui.play.title !== label) {
      ui.play.replaceChildren(YTX.icon(v.paused ? 'play' : 'pause'));
      for (const b of [ui.play, ui.disc]) { b.title = label; b.setAttribute('aria-label', label); }
    }
    sing(time);
    if (tab === 'chapters' && info) highlight(info.chapters, time);
  }

  /** Chữ chạy theo giọng hát: content.css dùng --p để tô dần câu đang hát và thanh dọc bên cạnh. */
  function sing(at) {
    if (tab !== 'lyrics' || !lyrics?.synced) return;
    const time = at - (drag ? 0 : YTX.karaoke.delay() * YTX.getVideo().playbackRate); // karaoke: tiếng ra trễ hơn video
    highlight(lyrics.lines, time);
    const line = lyrics.lines[activeRow];
    if (!line) return;
    const p = `${(YTX.lyrics.progress(line, lyrics.lines[activeRow + 1], time) * 100).toFixed(1)}%`;
    // Đặt trên đúng dòng đang hát: đặt trên cả bảng thì trình duyệt phải tính lại kiểu của mọi dòng ở mỗi khung hình.
    const row = ui.panels.lyrics.children[activeRow];
    if (row && row.style.getPropertyValue('--p') !== p) row.style.setProperty('--p', p);
  }

  /** Tô dòng đang phát và cuộn tới nó (tạm ngưng 4 giây khi người dùng tự cuộn). */
  function highlight(items, time) {
    const i = items.findLastIndex((x) => x.t <= time + 0.15);
    if (i === activeRow) return;
    const panel = ui.panels[tab];
    const rows = panel.querySelectorAll('.ytx-v-line');
    const entering = activeRow < 0; // vừa mở bảng: đứng sẵn ở dòng đang phát, không cuộn từ đầu xuống
    // Bỏ mọi dòng đang tô, không chỉ dòng activeRow: đổi bảng làm activeRow về -1 mà dòng cũ vẫn còn tô, thành hai dòng cùng chạy.
    for (const r of panel.querySelectorAll('[aria-current]')) r.removeAttribute('aria-current');
    activeRow = i;
    if (tab === 'lyrics') rows.forEach((r, k) => r.style.setProperty('--far', Math.min(5, Math.abs(k - i)))); // xa dần thì mờ dần
    const row = rows[i];
    if (!row) return;
    row.setAttribute('aria-current', 'true');
    if (Date.now() - userScrollAt < 4000) return;
    // Không dùng scrollIntoView: nó cuộn luôn cả trang YouTube.
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.scrollTo({ top: row.offsetTop - (panel.clientHeight - row.offsetHeight) / 2, behavior: smooth && !entering ? 'smooth' : 'instant' });
  }

  // ---- Các bảng ------------------------------------------------------------------------------
  const note = (text) => h('p', { class: 'ytx-v-note', text });
  const timedRow = ({ t: at, text }, number) => h('button', {
    type: 'button', class: 'ytx-v-line', onclick: () => { userScrollAt = 0; seek(at); },
  }, [number && h('i', { text: String(number) }), h('span', {}, [h('span', { text })]), number && h('time', { text: clock(at) })]);

  /** Bảng Lời: bìa là ảnh của riêng kênh. Chỗ khác: ảnh ghép từ danh sách phát nếu có. */
  function renderSleeve() {
    const { mix = [], avatar } = face?.sleeve || {};
    const images = (tab !== 'lyrics' && mix.length ? mix : [avatar || face?.cover]).filter((src) => /^https:/.test(src || ''));
    if (images.join() === [...ui.sleeve.children].map((el) => el.src).join()) return;
    ui.sleeve.replaceChildren(...images.map((src) => h('img', { src, alt: '', draggable: 'false' })));
  }

  // ---- Bản chỉ có nhạc ------------------------------------------------------------------------
  /** Hỏi trước được cho video chưa mở: lúc cần thì có sẵn. */
  function askSong(video) {
    if (!asks.has(video)) asks.set(video, bridge('songs', { id: video }).then((r) => { answers.set(video, r); return r; }));
    return asks.get(video);
  }

  async function findSong() {
    const forId = id;
    song = null;
    const found = YTX.lyrics.pickSong(await askSong(id), length());
    if (forId !== id) return;
    song = found;
    renderVersion();
    // Vừa từ chính bản nhạc đó quay về (nút Về video gốc hoặc nút Back) là muốn xem video: không kéo đi lần nữa.
    if (song && V.on && songMode && previous !== song.id) switchVersion();
    else tick(); // ở lại video này: tải lời ngay
  }

  function renderVersion() {
    const back = cameFrom.has(id);
    ui.version.hidden = !back && !song;
    ui.version.title = back ? '' : song ? `${song.title} · ${song.artist}` : '';
    ui.version.replaceChildren(YTX.icon(back ? 'screen' : 'vinyl'), h('span', { text: back ? t('yt_vinyl_to_video') : t('yt_vinyl_to_song') }));
  }

  function switchVersion() {
    const back = cameFrom.get(id);
    const to = back || song?.id;
    if (!to) return;
    if (back) {
      hops = 0; // lịch sử không còn xen kẽ video gốc / bản nhạc
      songMode = false;
    } else {
      cameFrom.set(to, id);
      direct.delete(to);
      upcoming = { ...face, title: song.title, author: song.artist };
    }
    // Hai bản dài như nhau thì nghe tiếp từ chỗ đang nghe, không quay về đầu bài.
    const same = !back && Math.abs(YTX.lyrics.seconds(song.time) - length()) <= 2;
    const at = same ? Math.floor(YTX.getVideo().currentTime) : 0;
    go(to, at > 3 ? at : 0);
  }
  function go(to, at) {
    movedAt = Date.now();
    bridge('open', { id: to, at, list: new URLSearchParams(location.search).get('list') });
  }

  /** Mở một bài trong hàng đợi; đã biết bản chỉ có nhạc thì mở thẳng bản đó, khỏi ghé qua MV. */
  function open(item) {
    upcoming = { ...face, title: item.text, author: item.by };
    movedAt = Date.now();
    const to = songMode && item.time && YTX.lyrics.pickSong(answers.get(item.v), YTX.lyrics.seconds(item.time));
    if (!to || to.id === id) { item.open(); return; }
    cameFrom.set(to.id, item.v);
    direct.add(to.id);
    go(to.id);
  }

  function renderInfo() {
    if (info) face = info;
    renderVersion();
    ui.source.el.replaceChildren(...[['', t('yt_vinyl_lyrics_auto')], ...(info?.tracks || []).map((x) => [x.id, x.name]),
      ...(info && info.kind !== 'podcast' ? [['music', SOURCES.music], ['lrclib', 'LRCLIB']] : [])].map(([value, text]) => h('option', { value, text })));
    ui.source.el.value = from;
    ui.title.textContent = face?.title || '';
    ui.artist.textContent = face?.author || '';
    for (const img of ui.covers) {
      if (/^https:/.test(face?.cover || '')) { if (img.src !== face.cover) img.src = face.cover; }
      else img.removeAttribute('src');
    }
    renderSleeve();
    // Khe hở trên thanh thời gian ở đầu mỗi chương.
    const total = length();
    const cuts = total ? (info?.chapters || []).slice(1).map((c) => (c.t / total) * 100) : [];
    ui.bar.style.maskImage = cuts.length ? `linear-gradient(90deg, #000 ${cuts.map((c) => (
      `calc(${c}% - 1px), transparent calc(${c}% - 1px) calc(${c}% + 1px), #000 calc(${c}% + 1px)`)).join(' ')} 100%)` : '';
    ui.tabs.chapters.lastChild.textContent = info?.chapters.length || '';
    if (info) { // đang chuyển bài thì chờ biết chắc, tránh thẻ chớp tắt
      ui.tabs.chapters.hidden = !info.chapters.length;
      if (tab === 'chapters' && !info.chapters.length) showTab('now');
    }
    ui.panels.chapters.replaceChildren(...(info?.chapters.length
      ? info.chapters.map((c, i) => timedRow(c, i + 1)) : [note(t('yt_vinyl_chapters_none'))]));
  }

  function renderLyrics() {
    activeRow = -1;
    const rows = [];
    if (!lyrics || lyrics.state === 'loading') { rows.push(note(t('yt_vinyl_lyrics_loading'))); rows[0].classList.add('ytx-v-wait'); }
    else if (lyrics.state === 'error') rows.push(note(t('yt_vinyl_lyrics_error')));
    else if (!lyrics.lines) rows.push(note(t('yt_vinyl_lyrics_none')));
    else {
      rows.push(...lyrics.lines.map((l) => (lyrics.synced ? timedRow(l) : h('p', { class: 'ytx-v-plain', text: l.text }))));
      rows.push(note(t('yt_vinyl_lyrics_source', SOURCES[lyrics.source] + (lyrics.by ? ` (${lyrics.by})` : ''))));
      if (lyrics.source === 'lrclib') rows.push(note(t('yt_vinyl_lyrics_find_title'))); // nói rõ đã gửi gì
    }
    ui.panels.lyrics.replaceChildren(...rows);
    paint();
  }

  /** Như bridge, nhưng nhớ phụ đề và lời đã tải của video này. */
  function ask(cmd, args) {
    const { lang, kind, id: track } = args.track || {};
    const key = [cmd, args.id, lang, kind, track].join();
    if (!captions.has(key)) captions.set(key, bridge(cmd, args).then((r) => { if (!r) captions.delete(key); return r; }));
    return captions.get(key);
  }

  /** Chạy ngay khi bài bắt đầu, không chờ mở bảng Lời. */
  async function loadLyrics() {
    if (!info) return; // tick() gọi lại khi đủ thông tin
    // Đang quảng cáo thì chưa đọc được phụ đề của video: lấy tạm nguồn khác, hết quảng cáo tick() tải lại.
    const early = adPlaying() && info.tracks.length > 0;
    const turn = (asked += 1);
    if (!lyrics?.lines) { lyrics = { state: 'loading' }; renderLyrics(); } else lyrics.early = false;
    let next;
    try {
      const found = await YTX.lyrics.load({ id, info: early ? { ...info, tracks: [] } : info, duration: info.length || length() || Infinity, bridge: ask, lrclib: YTX.settings.lrclib, from });
      next = { state: 'ready', ...found };
    } catch (_) {
      next = { state: 'error' };
    }
    if (turn !== asked) return; // đã sang bài khác hoặc chọn nguồn khác
    lyrics = { ...next, early };
    renderLyrics();
    if (!calm.matches && tab === 'lyrics') ui.panels.lyrics.animate({ opacity: [0, 1] }, { duration: 260, easing: 'ease-out' });
  }

  /** Danh sách phát / hàng đợi của YouTube nếu có, không thì các video đề xuất kế tiếp. */
  function readQueue() {
    standIn = false;
    const seen = new Set();
    const items = [];
    const add = (el, link, title, by, current) => {
      const text = title?.textContent.trim();
      if (!link || !text || seen.has(link.href)) return;
      seen.add(link.href);
      const time = el.querySelector('ytd-thumbnail, yt-thumbnail-view-model')?.textContent.match(/(?:\d+:)?\d?\d:\d\d/)?.[0] || '';
      items.push({ v: new URL(link.href).searchParams.get('v'), text, by: by?.textContent.trim() || '', time, current, open: () => link.click() });
    };
    for (const el of document.querySelectorAll('ytd-watch-flexy ytd-playlist-panel-video-renderer')) {
      if (el.closest('[hidden]')) continue;
      add(el, el.querySelector('a#wc-endpoint'), el.querySelector('#video-title'), el.querySelector('#byline'), el.hasAttribute('selected'));
    }
    if (!items.length) {
      for (const el of document.querySelectorAll('#related yt-lockup-view-model')) {
        add(el, el.querySelector('a[href^="/watch"]'), el.querySelector('h3'), el.querySelector('.ytContentMetadataViewModelMetadataRow'));
      }
    } else if (cameFrom.has(id) && !items.some((q) => q.current)) {
      // Bản chỉ có nhạc không nằm trong danh sách phát: coi như đang ở chỗ của video gốc.
      const place = items.find((q) => q.v === cameFrom.get(id));
      if (place) place.current = standIn = true;
    }
    return items;
  }
  function nextUp() {
    if (!shuffle) return queue[queue.findIndex((q) => q.current) + 1];
    const others = queue.filter((q) => !q.current && q.v !== id);
    let fresh = others.filter((q) => !heard.has(q.v));
    if (!fresh.length) { heard.clear(); fresh = others; } // đã nghe hết một vòng
    const found = fresh.find((q) => q.v === pick) || fresh[Math.floor(Math.random() * fresh.length)];
    pick = found?.v;
    return found;
  }

  function openNext() {
    const next = nextUp();
    if (!next) return;
    leaving = id;
    if (shuffle) hops += 1;
    open(next);
  }

  /** Trộn bài, bản nhạc đứng thay: sang bài đã chọn ngay trước khi hết, kẻo YouTube tự chuyển theo thứ tự của nó. */
  function nextAtEnd(v) {
    if (length() && !adPlaying() && v.duration - v.currentTime < 1) movedAt = Date.now(); // YouTube tự sang bài kế
    if (!(shuffle || standIn) || v.loop || v.paused && !v.ended || leaving === id || !length() || adPlaying()) return;
    if (v.duration - v.currentTime <= 0.4 * v.playbackRate) openNext();
  }

  function paintNext() {
    const next = nextUp();
    ui.next.hidden = !next;
    if (next) ui.next.children[1].textContent = next.text;
  }

  function updateQueue() {
    const items = readQueue();
    const key = JSON.stringify(items);
    queue = items;
    ui.tabs.queue.hidden = !items.length && tab !== 'queue'; // đang mở thì giữ: danh sách trống thoáng qua lúc chuyển bài
    paintNext();
    if (key === queueKey) return;
    queueKey = key;
    ui.panels.queue.replaceChildren(...(items.length ? items.map((q, i) => h('button', {
      type: 'button', class: 'ytx-v-line ytx-v-track', 'aria-current': q.current && 'true', onclick: () => { if (queue[i]) open(queue[i]); },
    }, [
      q.current ? h('i', { class: 'ytx-v-eq' }, [h('b'), h('b'), h('b')]) : h('i', { text: String(i + 1) }),
      h('span', {}, [h('span', { text: q.text }), h('small', { text: q.by })]), h('time', { text: q.time }),
    ])) : [note(t('yt_vinyl_queue_none'))]));
    ui.tabs.queue.lastChild.textContent = items.length || '';
    scrollQueue();
  }

  function scrollQueue() {
    const current = ui.panels.queue.querySelector('[aria-current]');
    if (current) ui.panels.queue.scrollTop = current.offsetTop - 90;
  }

  // ---- Tốc độ, 144p, hẹn giờ ---------------------------------------------------------------------
  function setRate(value) {
    bridge('rate', { value });
    if (info?.kind) YTX.saveSettings({ vinylRates: { ...YTX.settings.vinylRates, [info.kind]: value } });
  }

  function applyRate() {
    const v = YTX.getVideo();
    const wanted = info.kind ? YTX.settings.vinylRates[info.kind] : baseRate;
    if (info.kind && baseRate == null) baseRate = v.playbackRate;
    if (wanted && wanted !== v.playbackRate) bridge('rate', { value: wanted });
    if (!info.kind) baseRate = null;
  }

  function applySaver() {
    const want = V.on && YTX.settings.vinylSaver;
    if (want || saving) bridge('quality', { on: want, music: info?.kind === 'music' });
    saving = want;
  }

  function checkSleep(v) {
    if (sleep.mode === 'off' || v.paused || adPlaying()) return;
    const due = sleep.mode === 'end'
      ? length() && v.duration - v.currentTime <= endMargin(v.playbackRate)
      : Date.now() >= sleep.at;
    if (!due) return;
    v.pause();
    sleep.mode = 'off';
    ui.sleep.el.value = 'off';
    YTX.ui.toast(t('yt_vinyl_sleep_done'));
  }

  /** Hiện / ẩn dần cả lớp; ẩn xong mới gỡ khỏi trang. */
  function fade(on) {
    const at = getComputedStyle(ui.root).opacity; // đang mờ dở mà bấm lại thì đi tiếp từ đó
    fading?.cancel();
    if (calm.matches) { if (!on) ui.root.remove(); return; }
    fading = ui.root.animate({ opacity: [on && !fading ? 0 : at, on ? 1 : 0] }, { duration: on ? 320 : 240, easing: 'ease-out', fill: on ? 'none' : 'forwards' });
    fading.onfinish = () => {
      if (!on) ui.root.remove();
      fading.cancel(); // fill: forwards còn giữ độ mờ 0 cho lần bật sau
      fading = null;
    };
  }

  // ---- Bật / tắt -----------------------------------------------------------------------------------
  function sync() {
    const want = YTX.isWatchPage() && (choice ?? V.on); // chưa biết loại thì giữ nguyên, tránh chớp tắt giữa hai bài
    if (want === V.on) return;
    V.on = want;
    const player = YTX.getPlayer();
    if (want) {
      if (!ui) build();
      if (ui.root.parentElement !== player) player.append(ui.root);
      fade(true);
      slide();
      ui.rate.el.value = String(YTX.getVideo()?.playbackRate ?? 1);
      volume();
      updateQueue();
      renderInfo();
      showTab(tab);
      paintFill();
      paint();
    } else {
      karaoke(false);
      fade(false);
      drag = null;
      sleep.mode = 'off'; // không để hẹn giờ chạy ngầm khi không còn chỗ xem / tắt nó
      ui.sleep.el.value = 'off';
      if (baseRate != null) bridge('rate', { value: baseRate });
      baseRate = null;
      prepared = null;
    }
    document.documentElement.classList.toggle('ytx-vinyl-on', want);
    applySaver();
    YTX.emit('state');
  }

  /** Chạy mỗi giây: lấy thông tin video, áp 144p + tốc độ khi quảng cáo đã xong. */
  async function tick() {
    if (memory == null) return;
    const now = YTX.isWatchPage() ? YTX.getVideoId() : null;
    if (now !== id) {
      previous = id;
      id = now;
      changedAt = Date.now();
      face = upcoming || face;
      upcoming = null;
      captions.clear();
      leaving = null;
      if (now) heard.add(now);
      // Nghe nối tiếp (hết bài, Bài sau, phím media) thì giữ nguyên. Tự vào video khác thì theo lần bấm nút gần nhất, và chỉ với nhạc / podcast.
      const entered = enteredAt > movedAt && Date.now() - enteredAt < 30000;
      if (!now) choice = false;
      else if (!choice || entered) { songMode = memory; choice = songMode ? null : false; }
      enteredAt = 0;
      info = null;
      lyrics = null;
      asked += 1;
      from = '';
      song = undefined;
      prepared = null;
      drag = null;
      if (V.on) {
        ui.root.classList.remove('ytx-v-drag');
        renderInfo();
        renderLyrics();
      }
    }
    if (id && !info && !infoBusy && choice !== false) {
      infoBusy = true;
      const forId = id;
      const got = await bridge('info', { id });
      infoBusy = false;
      if (forId !== id) return;
      info = got;
      if (info && choice == null) choice = !!info.kind;
      if (!info && Date.now() - changedAt < 8000) setTimeout(tick, 120); // trang chưa kịp có thông tin: hỏi lại ngay, khỏi chờ nhịp sau
      if (info && V.on) { renderInfo(); showTab(tab); }
    }
    sync();
    if (!V.on) return;
    const player = YTX.getPlayer();
    if (player && ui.root.parentElement !== player) player.append(ui.root);
    if (info && prepared !== id && !adPlaying() && YTX.getVideo()?.readyState) {
      prepared = id;
      applyRate();
      applySaver();
    }
    if (song === undefined && info && info.kind !== 'podcast' && length() && !adPlaying() && !YTX.getVideo().paused) findSong();
    updateQueue();
    if (info?.kind === 'music') {
      const next = nextUp();
      if (next?.v) askSong(next.v);
    }
    // Sắp sang bản nhạc thì đừng đụng tới phụ đề, trừ khi người dùng đang chờ ở bảng Lời. Tạm dừng hay quảng cáo thì vẫn tải lời.
    const held = adPlaying() || YTX.getVideo()?.paused;
    if (info && info.kind !== 'podcast' && held) askSong(id);
    const deciding = song ? previous !== song.id : song === undefined && !held;
    const staying = !songMode || info?.kind === 'podcast' || (answers.has(id) && !deciding);
    if ((!lyrics || (lyrics.early && !adPlaying())) && (staying || tab === 'lyrics')) loadLyrics();
    const v = YTX.getVideo();
    if (v && singing && !v.paused) karaoke(true);
    paint();
  }

  V.set = (on) => {
    if (on && !YTX.isWatchPage()) return V.on;
    const pressed = on && !V.on;
    choice = songMode = memory = !!on;
    chrome.storage.local.set({ vinylOn: memory }).catch(() => {});
    movedAt = Date.now();
    sync();
    tick();
    if (pressed && song) switchVersion(); // đã biết bản nhạc từ lần bật trước
    return V.on;
  };
  V.bridge = bridge; // smooth.js dùng chung
  V.toggle = () => V.set(!V.on);
  V.onNavigate = tick;

  V.init = () => {
    // Sự kiện media không nổi bọt; nghe ở pha capture để không phải gắn lại khi YouTube thay thẻ video.
    for (const type of ['timeupdate', 'play', 'pause', 'seeking', 'seeked', 'ratechange', 'durationchange', 'volumechange', 'ended']) {
      document.addEventListener(type, (e) => {
        if (!V.on || e.target !== YTX.getVideo()) return;
        if (type === 'ratechange') ui.rate.el.value = String(e.target.playbackRate);
        if (type === 'volumechange') { YTX.karaoke.volume(e.target); volume(); return; }
        if (type === 'play' || type === 'pause') YTX.karaoke.hold(type === 'pause');
        if (type === 'seeking') { YTX.karaoke.seek(); return; }
        if (type === 'durationchange') { renderInfo(); tick(); } // khe chương tính theo độ dài
        checkSleep(e.target);
        nextAtEnd(e.target);
        paint();
      }, true);
    }
    document.addEventListener('fullscreenchange', () => { if (V.on) paintFill(); });
    // isTrusted: bỏ qua cú bấm do chính Đĩa than tạo ra khi chuyển bài.
    window.addEventListener('click', (e) => { if (V.on && e.isTrusted && !ui.root.contains(e.target)) enteredAt = Date.now(); }, true);
    window.addEventListener('popstate', () => { if (Date.now() - movedAt > 3000) enteredAt = Date.now(); });
    // Dựng sẵn khi chuột vừa chạm nút, để lúc bấm là hiện ngay.
    document.addEventListener('pointerover', (e) => {
      if (V.on || !e.target.closest?.('#ytx-btn-vinyl')) return;
      if (!ui) build();
      const now = YTX.getVideoId();
      if (now) askSong(now);
    }, { passive: true });
    YTX.on('settings', () => { applySaver(); tick(); });
    chrome.storage.local.get('vinylOn').catch(() => ({})).then(({ vinylOn }) => { memory ??= !!vinylOn; tick(); });
    // Bấm ở thẻ khác: thẻ này chỉ theo từ bài sau, không đổi bài đang mở.
    chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.vinylOn) memory = !!changes.vinylOn.newValue; });
    setInterval(tick, 1000);
  };
})();

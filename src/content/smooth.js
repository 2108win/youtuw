/*
 * Chống giật: theo dõi khung hình bị rớt (máy yếu) và video phải dừng chờ tải (mạng yếu). Giật thì hạ trần độ phân giải
 * một nấc, mượt đủ lâu thì thử nâng lại. Dưới mức trần, chế độ Tự động của YouTube vẫn chạy.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.smooth) return;

  const { t } = globalThis.YTX_I18N;
  const NAMES = { hd2880: '2880p', hd2160: '2160p', hd1440: '1440p', hd1080: '1080p', hd720: '720p', large: '480p', medium: '360p', small: '240p' };
  const SETTLE = 8;          // giây bỏ qua sau khi đổi bài, tua hoặc đổi mức: lúc đó khựng là bình thường
  const WINDOW = 5;          // giây đo khung hình rớt
  const DROP_RATIO = 0.08;
  const STALL_LIMIT = 2;     // số giây đứng hình trong 30 giây gần nhất
  const PATIENCE = [120, 1800]; // giây mượt trước khi nâng lại; nâng mà vẫn giật thì chờ gấp đôi, tối đa 30 phút

  /** Bộ quyết định, không chạm DOM (thử: node tools/smooth-test.mjs). sample() gọi mỗi giây, trả 'down' | 'up' | null. */
  function createMonitor() {
    let frames = [];
    let stalls = [];
    let settle = SETTLE;
    let good = 0;
    let patience = PATIENCE[0];
    let raised = false;
    const reset = () => { frames = []; stalls = []; settle = SETTLE; };
    const down = () => {
      if (raised) patience = Math.min(PATIENCE[1], patience * 2);
      raised = false;
      good = 0;
      reset();
      return 'down';
    };
    return {
      reset,
      sample({ dropped, total, stalled, capped }) {
        if (settle > 0) { settle -= 1; return null; }
        stalls = [...stalls, stalled ? 1 : 0].slice(-30);
        if (stalls.reduce((a, b) => a + b, 0) >= STALL_LIMIT) return down();
        if (stalled) return null;
        if (frames.length && total < frames.at(-1)[1]) frames = []; // trình phát nạp lại nguồn: bộ đếm về 0
        frames = [...frames, [dropped, total]].slice(-WINDOW - 1);
        const shown = total - frames[0][1];
        if (frames.length > WINDOW && shown >= 50 && (dropped - frames[0][0]) / shown > DROP_RATIO) return down();
        if (!capped) { good = 0; return null; }
        good += 1;
        if (good < patience) return null;
        good = 0;
        raised = true;
        reset();
        return 'up';
      },
    };
  }

  const S = (YTX.smooth = { createMonitor });
  let monitor = createMonitor();
  let id = null;
  let cap = null;       // mức trần đang áp, null: không giới hạn
  let manual = null;    // video mà người dùng đã tự chọn lại chất lượng: để yên
  let busy = false;

  async function change(step) {
    busy = true;
    const res = await YTX.vinyl.bridge('limit', { step });
    busy = false;
    if (!res) return;
    if (res.manual) manual = id;
    if (res.cap && res.cap !== cap && step === 'down') YTX.ui.toast(t('yt_toast_smooth', NAMES[res.cap] || res.cap));
    cap = res.cap;
  }

  function tick() {
    if (busy) return;
    if (!YTX.settings.smooth) {
      if (cap) { change('off'); monitor = createMonitor(); }
      return;
    }
    const v = YTX.getVideo();
    const saving = YTX.vinyl.on && YTX.settings.vinylSaver; // Đĩa than đã hạ 144p
    // Tab ẩn: trình duyệt tự bỏ khung hình, không phải giật.
    if (!YTX.isWatchPage() || !v || v.paused || v.ended || document.hidden || saving || YTX.getPlayer()?.classList.contains('ad-showing')) {
      monitor.reset();
      return;
    }
    const now = YTX.getVideoId();
    if (now !== id) {
      id = now;
      monitor.reset();
      if (cap) change('keep');
      return;
    }
    if (manual === id) return;
    const { droppedVideoFrames: dropped, totalVideoFrames: total } = v.getVideoPlaybackQuality();
    const step = monitor.sample({ dropped, total, stalled: v.readyState < 3, capped: !!cap });
    if (step) change(step);
  }

  S.init = () => {
    document.addEventListener('seeking', (e) => { if (e.target === YTX.getVideo()) monitor.reset(); }, true);
    setInterval(tick, 1000);
  };
})();

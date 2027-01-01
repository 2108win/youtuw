/*
 * Nghe mức nhạc của video đang phát để ánh sáng của cảnh đĩa than thở theo. Dùng captureStream() nên không đụng tới đường
 * tiếng của YouTube (phần đó chỉ karaoke.js chạm vào); dữ liệu chỉ là con số to / nhỏ trong bộ nhớ, không ghi, không gửi đi.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.vinylAudio) return;

  let ctx = null;
  let analyser = null;
  let bins = null;
  let video = null;
  let stream = null;
  let source = null;
  const range = { bass: [0.4, 0.5], all: [0.3, 0.4] }; // [thấp, cao] gần đây: tự cân theo bài và âm lượng

  function attach() {
    source?.disconnect();
    source = null;
    for (const t of stream.getVideoTracks()) t.stop(); // chỉ cần tiếng
    // Sau khi chuyển bài, track cũ vẫn báo 'live' nhưng đã đứng; Web Audio chỉ nghe một track nên lấy track mới nhất.
    const live = stream.getAudioTracks().filter((t) => t.readyState === 'live').at(-1);
    if (!live) return;
    source = ctx.createMediaStreamSource(new MediaStream([live]));
    source.connect(analyser);
  }

  function stopStream() {
    if (!stream) return;
    stream.onaddtrack = null;
    source?.disconnect();
    source = null;
    for (const t of stream.getTracks()) t.stop();
    stream = null;
  }

  /** Gọi định kỳ: nối lại khi YouTube đổi nguồn (chuyển bài, hết quảng cáo). Video có DRM thì thôi, cảnh vẫn đẹp. */
  function listen(el) {
    try {
      if (!ctx) {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.6;
        analyser.minDecibels = -80;
        analyser.maxDecibels = -8; // mặc định -30 làm nhạc to bị kịch trần, ánh sáng đứng yên
        bins = new Uint8Array(analyser.frequencyBinCount);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {}); // chưa có thao tác nào trên trang: lần gọi sau thử lại
      if (el === video && stream?.getAudioTracks().some((t) => t.readyState === 'live')) return;
      stopStream();
      video = el;
      stream = el.captureStream();
      stream.onaddtrack = attach;
      attach();
    } catch (_) { stopStream(); }
  }

  function scaled(name, v) {
    const r = range[name];
    r[0] += (v - r[0]) * (v < r[0] ? 0.2 : 0.005);
    r[1] += (v - r[1]) * (v > r[1] ? 0.2 : 0.005);
    return Math.min(1, Math.max(0, (v - r[0]) / Math.max(0.12, r[1] - r[0])));
  }
  const mean = (a, b) => { let s = 0; for (let i = a; i < b; i += 1) s += bins[i]; return s / (b - a) / 255; };

  /** { bass, all } từ 0 tới 1, hoặc null khi chưa nghe được. */
  function levels() {
    if (!source || ctx.state !== 'running') return null;
    analyser.getByteFrequencyData(bins);
    if (!bins[1] && !bins[8]) return null;
    return { bass: scaled('bass', mean(1, 3)), all: scaled('all', mean(3, 70)) };
  }

  function stop() {
    stopStream();
    video = null;
    ctx?.close().catch(() => {});
    ctx = null;
  }

  YTX.vinylAudio = { listen, levels, stop };
})();

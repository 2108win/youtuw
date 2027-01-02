/*
 * Karaoke cho chế độ Đĩa than: đưa tiếng của video qua karaoke-worklet.js để hạ giọng hát, kèm mô hình tách giọng
 * (separator.js) nếu máy chạy kịp. Trình duyệt chỉ cho nối thẻ video vào Web Audio một lần và không gỡ ra
 * được, nên chỉ nối khi người dùng chạm vào nút; tắt là cho tiếng đi thẳng, không đóng ctx.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.karaoke) return;

  const RATE = 44100;     // tần số mẫu mà mô hình học
  const FRAMES = 128;     // ~3 giây gần nhất cho mô hình nghe
  const AHEAD = 4;        // chỉ lấy kết quả của khung đã có 4 khung theo sau
  const TAKE = 16;        // lấy 16 khung mỗi lượt dù chỉ 8 khung mới: lỡ một lượt vẫn đủ
  const LOUDNESS = 40000; // tổng bình phương biên độ phổ mỗi khung ở bản thu to vừa phải
  const TOO_SLOW = 90;    // ms mỗi lượt; phải xong trong ~186 ms
  const FAST = 35;        // ms: máy nhanh thì gửi dày hơn, tiếng ra sớm hơn ~0,2 giây

  const sources = new WeakMap(); // thẻ video -> { input, dry, wet }
  let ctx = null;
  let node = null;
  let ready = null;
  let model = null;
  let late = 0;                  // mô hình cần chờ thêm mấy khung
  let fed = null;                // phần nối đang đưa tiếng vào bộ xử lý: { part, since }
  let active = null;             // phần nối của thẻ video đang hạ giọng (nghe thấy)
  let mono = null;
  let epoch = 0;                 // tăng mỗi lần bỏ phần tiếng đang chờ, để kết quả cũ không dùng nhầm
  let history = null;
  let busy = false;
  let waiting = null;

  async function loadModel() {
    const made = await YTX.separator.create(chrome.runtime.getURL('models/vocals.bin'), FRAMES, [FRAMES - AHEAD - TAKE, TAKE]);
    history = new Float32Array(FRAMES * YTX.separator.BINS * 2);
    let best = Infinity;
    for (let i = 0; i < 4; i += 1) { // lượt đầu luôn chậm
      const from = performance.now();
      await made.run(history);
      best = Math.min(best, performance.now() - from);
    }
    if (best > TOO_SLOW) { made.close(); throw new Error('slow'); }
    const quick = best <= FAST;
    late = quick ? 12 : 20;
    node.port.postMessage({ size: quick ? 4 : 8, late });
    made.lost.then(() => { model = null; node?.port.postMessage({ ai: false, reset: (epoch += 1) }); });
    return made;
  }

  async function start() {
    ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
    await ctx.audioWorklet.addModule(chrome.runtime.getURL('src/page/karaoke-worklet.js'));
    node = new AudioWorkletNode(ctx, 'ytx-karaoke', { channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2] });
    node.port.onmessage = ({ data }) => (data === 'mono' ? active && mono() : separate(data));
    model = await loadModel().catch(() => null); // không có WebGPU, máy chậm: dùng cách trừ phần giữa
    node.port.postMessage({ ai: !!model });
    await ctx.suspend(); // nạp sẵn thôi, chưa dùng: không để luồng âm thanh chạy không
  }

  /** Mô hình nhạy với độ to, nên đưa về một mức chung; kết quả là tỉ lệ nên không phải đổi lại. */
  function leveled() {
    let sum = 0;
    let rows = 0;
    const row = YTX.separator.BINS * 2;
    for (let at = 0; at < history.length; at += row) {
      let s = 0;
      for (let i = at; i < at + row; i += 1) s += history[i] * history[i];
      if (s > 1) { sum += s; rows += 1; }
    }
    const gain = rows ? Math.min(30, Math.sqrt(LOUDNESS / (sum / rows))) : 1;
    return history.map((x) => x * gain);
  }

  async function separate(data) {
    if (data.epoch !== epoch || !model) return;
    history.copyWithin(0, data.batch.length);
    history.set(data.batch, history.length - data.batch.length);
    waiting = data;
    if (busy) return;
    busy = true;
    try {
      while (waiting && model) {
        const { end, epoch: of } = waiting;
        waiting = null;
        const ratio = await model.run(leveled());
        const skip = Math.max(0, AHEAD + TAKE - end); // khung trước khi bắt đầu
        const keep = ratio.slice(skip * YTX.separator.BINS * 2);
        if (keep.length) node.port.postMessage({ ratio: keep, first: end - AHEAD - TAKE + skip, epoch: of }, [keep.buffer]);
      }
    } catch (_) { /* card đồ hoạ bị ngắt: model.lost lo phần chuyển cách */ }
    busy = false;
  }

  /** Bỏ phần tiếng đang chờ (vừa tua, vừa bật). */
  function flush() {
    epoch += 1;
    history?.fill(0);
    waiting = null;
    node.port.postMessage({ reset: epoch });
  }

  const lag = () => (4096 + (model ? late * 1024 : 0)) / RATE;
  const delay = () => (active ? lag() : 0);

  function link(video) {
    const input = ctx.createMediaElementSource(video); // lỗi nếu trang hoặc tiện ích khác đã nối thẻ này
    const [dry, wet] = [ctx.createGain(), ctx.createGain()];
    wet.gain.value = 0;
    input.connect(dry).connect(ctx.destination);
    wet.connect(ctx.destination);
    const part = { input, dry, wet };
    sources.set(video, part);
    return part;
  }

  function fade({ dry, wet }, on, at = ctx.currentTime) {
    for (const [gain, to] of [[dry.gain, on ? 0 : 1], [wet.gain, on ? 1 : 0]]) {
      gain.cancelScheduledValues(0);
      gain.setTargetAtTime(to, at, 0.03);
    }
  }

  function bypass() {
    if (!fed) return;
    const { part } = fed;
    fade(part, false);
    part.input.disconnect(node);
    node.disconnect(part.wet);
    fed = active = null;
    ctx.resume(); // đang dừng theo video mà để vậy thì lát nữa phát sẽ mất tiếng
  }

  /** Nạp sẵn mô hình, chưa chạm vào tiếng của video. */
  const warm = () => (ready ??= start().catch((e) => { ready = null; ctx?.close(); throw e; }));

  /** Đưa tiếng vào bộ xử lý nhưng chưa cho nghe: tới lúc bấm thì phần đã hạ giọng có sẵn. */
  async function prime(video) {
    if (video.mediaKeys) throw new Error('DRM');
    await warm();
    if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1000))]);
    if (ctx.state !== 'running') throw new Error('suspended'); // nối lúc này thì video mất tiếng
    const part = sources.get(video) || link(video);
    if (fed?.part === part) return;
    bypass();
    flush();
    volume(video);
    part.input.connect(node).connect(part.wet);
    fed = { part, since: ctx.currentTime };
  }

  /** Hạ giọng của thẻ video này. Lỗi thì ném ra và tiếng vẫn như cũ. onMono: bản thu mono, không tách được. */
  async function on(video, onMono) {
    mono = onMono;
    await prime(video);
    if (!fed || active === fed.part) return;
    active = fed.part;
    fade(active, true, Math.max(ctx.currentTime, fed.since + lag())); // tiếng gốc phát tiếp tới khi phần đã hạ giọng ra tới nơi
  }

  /** voice: mức giọng còn lại, 0–1. */
  const level = (voice) => node?.port.postMessage({ cut: 1 - voice });
  const volume = (video) => node?.port.postMessage({ volume: video.muted ? 0 : video.volume });
  /** Tiếng ra trễ hơn video, nên dừng / phát phải giữ luôn phần đang chờ. */
  const hold = (paused) => { if (fed) (paused ? ctx.suspend() : ctx.resume()); };
  const seek = () => { if (fed) { flush(); fed.since = ctx.currentTime; } };
  /** Chuột rời nút mà không bấm. */
  const rest = () => { if (!active) bypass(); };

  YTX.karaoke = { on, warm, prime, rest, off: bypass, level, volume, hold, seek, delay };
})();

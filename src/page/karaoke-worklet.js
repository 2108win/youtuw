/*
 * Karaoke: hạ giọng hát, chạy trong luồng âm thanh. Mỗi khung được đổi sang phổ tần, trừ bớt phần giọng rồi ghép lại.
 * Hai cách biết đâu là giọng:
 *   - AI: gửi biên độ phổ cho karaoke.js, separator.js trả về tỉ lệ nhạc nền ở từng tần số. Tiếng ra trễ thêm `late` khung để chờ.
 *   - Phần giữa (không có mô hình hoặc WebGPU): trái và phải càng giống nhau thì phần chung càng bị trừ. Dưới ~150 Hz và trên
 *     ~10 kHz để nguyên. Nhạc cụ nằm giữa cũng nhỏ theo, bản mono thì chịu.
 */
const SIZE = 4096;
const HOP = SIZE / 4;
const MASK = SIZE - 1;
const BINS = 1024;  // số tần số mô hình nhìn thấy (tới ~11 kHz)
const RING = 32;

const clamp = (x) => Math.min(1, Math.max(0, x));
const cos = Float32Array.from({ length: SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / SIZE));
const sin = Float32Array.from({ length: SIZE / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / SIZE));
const win = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE)); // Hann như lúc mô hình học; bình phương chồng 4 lớp = 1,5

/** FFT cơ số 2 tại chỗ. Đổi chỗ re và im khi gọi thì thành biến đổi ngược (chưa chia SIZE). */
function fft(re, im) {
  for (let i = 1, j = 0; i < SIZE; i += 1) {
    let bit = SIZE >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let x = re[i]; re[i] = re[j]; re[j] = x;
      x = im[i]; im[i] = im[j]; im[j] = x;
    }
  }
  for (let half = 1; half < SIZE; half *= 2) {
    const step = SIZE / 2 / half;
    for (let from = 0; from < SIZE; from += half * 2) {
      for (let k = 0; k < half; k += 1) {
        const a = from + k;
        const b = a + half;
        const c = cos[k * step];
        const s = -sin[k * step];
        const x = re[b] * c - im[b] * s;
        const y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

class Karaoke extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cut = 1;
    this.ai = false;
    this.size = 8;             // gom mấy khung mới gửi một lần
    this.late = 20;            // khung: 4 nghe trước + 7 gom + 9 dự phòng cho card đồ hoạ và luồng chính bận
    this.volume = 1;
    this.volumes = [];         // âm lượng trong 5 khung gần nhất: một khung chứa cả tiếng trước và sau lúc vặn
    this.re = new Float32Array(SIZE);
    this.im = new Float32Array(SIZE);
    this.band = Float32Array.from({ length: SIZE / 2 }, (_, k) => {
      const hz = (k * sampleRate) / SIZE;
      return clamp((hz - 120) / 80) * clamp((11000 - hz) / 3000);
    });
    this.reset(0);
    this.port.onmessage = ({ data }) => {
      if (data.ratio) { if (data.epoch === this.epoch) this.learn(data); } else {
        const { reset, ...change } = data;
        Object.assign(this, change); // cut, ai, size, late, volume
        if (reset != null) this.reset(reset);
      }
    };
  }

  reset(epoch) {
    this.epoch = epoch;
    this.input = [new Float32Array(SIZE), new Float32Array(SIZE)];
    this.output = [new Float32Array(SIZE), new Float32Array(SIZE)];
    this.center = new Float32Array(SIZE / 2);
    this.at = 0;
    this.mono = 0;
    this.count = 0;            // số khung đã nhận
    this.past = [];            // phổ các khung đang chờ ra
    this.ratios = new Array(RING);
    this.ratio = null;         // tỉ lệ đang dùng; khung nào chưa có kết quả thì dùng tạm của khung trước
    this.batch = new Float32Array(this.size * BINS * 2);
  }

  learn({ ratio, first }) {
    for (let i = 0; i * BINS * 2 < ratio.length; i += 1) {
      this.ratios[(first + i) % RING] = { n: first + i, of: ratio.subarray(i * BINS * 2, (i + 1) * BINS * 2) };
    }
  }

  /** Gửi biên độ trái / phải của khung vừa nhận, gom `size` khung một lần. */
  listen(re, im, n) {
    const row = (n % this.size) * BINS * 2;
    for (let k = 1; k < BINS; k += 1) {
      const m = SIZE - k;
      this.batch[row + k * 2] = Math.hypot(re[k] + re[m], im[k] - im[m]) / 2;
      this.batch[row + k * 2 + 1] = Math.hypot(im[k] + im[m], re[m] - re[k]) / 2;
    }
    if (n % this.size < this.size - 1) return;
    this.port.postMessage({ batch: this.batch, end: n + 1, epoch: this.epoch }, [this.batch.buffer]);
    this.batch = new Float32Array(this.size * BINS * 2);
  }

  frame() {
    let { re, im } = this;
    const { band, center, cut, at } = this;
    // Trái là phần thực, phải là phần ảo: một lần FFT cho cả hai kênh.
    for (let i = 0; i < SIZE; i += 1) {
      re[i] = this.input[0][(at + i) & MASK] * win[i];
      im[i] = this.input[1][(at + i) & MASK] * win[i];
    }
    fft(re, im);
    const n = this.count;
    this.count += 1;
    if (this.ai) this.listen(re, im, n);
    this.volumes = [...this.volumes, this.volume].slice(-5);
    this.past.push({ re: re.slice(), im: im.slice(), volume: Math.max(...this.volumes) });
    if (this.past.length <= (this.ai ? this.late : 0)) return;
    const due = this.past.shift();
    ({ re, im } = due);
    if (this.ai) {
      const found = this.ratios[(n - this.late) % RING];
      if (found?.n === n - this.late) this.ratio = found.of;
    }
    const ratio = this.ai && this.ratio;
    const high = [1, 1]; // trên 11 kHz mô hình không thấy: theo trung bình của dải ngay dưới
    if (ratio) for (const c of [0, 1]) { high[c] = 0; for (let k = BINS - 128; k < BINS; k += 1) high[c] += ratio[k * 2 + c] / 128; }

    let mid = 0;
    let side = 0;
    for (let k = 1; k < SIZE / 2; k += 1) {
      const m = SIZE - k;
      let lr = (re[k] + re[m]) / 2; let li = (im[k] - im[m]) / 2;
      let rr = (im[k] + im[m]) / 2; let ri = (re[m] - re[k]) / 2;
      if (this.ai) {
        const l = ratio ? 1 - cut * (1 - (k < BINS ? ratio[k * 2] : high[0])) : 1;
        const r = ratio ? 1 - cut * (1 - (k < BINS ? ratio[k * 2 + 1] : high[1])) : 1;
        lr *= l; li *= l; rr *= r; ri *= r;
      } else {
        const mr = (lr + rr) / 2; const mi = (li + ri) / 2;
        const same = (2 * (lr * rr + li * ri)) / (lr * lr + li * li + rr * rr + ri * ri + 1e-12); // 1: giống hệt, 0: không liên quan
        mid += mr * mr + mi * mi;
        side += ((lr - rr) ** 2 + (li - ri) ** 2) / 4;
        center[k] += (clamp((same - 0.6) / 0.35) - center[k]) * 0.6; // mượt theo thời gian để không nghe lạo xạo
        const g = cut * band[k] * center[k];
        lr -= g * mr; li -= g * mi; rr -= g * mr; ri -= g * mi;
      }
      re[k] = lr - ri; im[k] = li + rr;
      re[m] = lr + ri; im[m] = rr - li;
    }
    fft(im, re);
    // Tiếng ra trễ hơn nút âm lượng: vặn nhỏ hoặc tắt tiếng thì phải nhỏ ngay cả phần đang chờ.
    const loud = due.volume > 0 ? Math.min(1, this.volume / due.volume) : 1;
    for (let i = 0; i < SIZE; i += 1) {
      const gain = (win[i] * loud) / (1.5 * SIZE);
      this.output[0][(at + i) & MASK] += re[i] * gain;
      this.output[1][(at + i) & MASK] += im[i] * gain;
    }
    // Bản thu mono thì giữa là tất cả: báo để tắt thay vì làm mất cả nhạc.
    if (mid > 1e-2) this.mono = side < mid * 1e-4 ? this.mono + 1 : 0;
    if (this.mono === Math.round((2 * sampleRate) / HOP)) this.port.postMessage('mono');
  }

  process([input], [output]) {
    if (!input.length) return true;
    const size = input[0].length;
    for (let c = 0; c < 2; c += 1) {
      const from = input[c] || input[0];
      for (let i = 0; i < size; i += 1) {
        const p = (this.at + i) & MASK;
        output[c][i] = this.output[c][p];
        this.output[c][p] = 0;
        this.input[c][p] = from[i];
      }
    }
    this.at = (this.at + size) & MASK;
    if (this.at % HOP === 0) this.frame();
    return true;
  }
}

registerProcessor('ytx-karaoke', Karaoke);

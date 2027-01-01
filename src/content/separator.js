/*
 * Tách giọng hát bằng mô hình Spleeter 2stems (Deezer, giấy phép MIT), chạy trên card đồ hoạ qua WebGPU, ngay trên máy.
 * Vào: biên độ phổ trái / phải của FRAMES khung; ra: ở mỗi tần số, phần nào (0–1) là nhạc nền. Hai mạng U-Net giống nhau,
 * một cho giọng, một cho nền. Tệp trọng số models/vocals.bin do tools/spleeter-convert.py tạo.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.separator) return;

  const BINS = 1024;
  const WIDTHS = [2, 16, 32, 64, 128, 256, 512];
  const up4 = (n) => Math.ceil(n / 4);

  /** Một lớp: đọc x (và skip) rồi ghi y. Kênh gom 4 một; bố cục [khung][tần số][kênh/4]. */
  function shader({ kind, from, to, t, f, skip }) {
    const [I, O] = [up4(from), up4(to)];
    const [ti, fi] = { down: [t * 2, f * 2], up: [t / 2, f / 2], last: [t, f] }[kind];
    const S = skip ? I / 2 : 0;
    const N = kind === 'up' ? O : I; // số nhóm kênh của bước chuẩn hoá
    const read = skip ? `select(x[p + i - ${S}u], skip[p + i], i < ${S}u)` : 'x[p + i]';
    const input = kind === 'down' && from > 2
      ? `let n = ${read} * norm[i] + norm[i + ${N}u]; let v = select(n * 0.2, n, n > vec4f(0));` : `let v = ${read};`;
    const walk = {
      down: ['k < 25', 'i32(k / 5u)', 'i32(k % 5u)', 'i32(g.y) * 2 + kt - 1', 'i32(g.x) * 2 + kf - 1'],
      last: ['k < 16', 'i32(k / 4u)', 'i32(k % 4u)', 'i32(g.y) + kt * 2 - 3', 'i32(g.x) + kf * 2 - 3'],
      up: ['k < 9', 'i32((g.y + 1) % 2 + (k / 3u) * 2)', 'i32((g.x + 1) % 2 + (k % 3u) * 2)', '(i32(g.y) + 1 - kt) / 2', '(i32(g.x) + 1 - kf) / 2'],
    }[kind];
    const size = kind === 'last' ? 4 : 5;
    const out = { down: 'r', last: '1 / (1 + exp(-r))', up: `max(r, vec4f(0)) * norm[g.z] + norm[g.z + ${N}u]` }[kind];
    return `
@group(0) @binding(0) var<storage, read> norm: array<vec4f>; // A, B, S, C
@group(0) @binding(1) var<storage, read> w: array<vec4u>;
@group(0) @binding(2) var<storage, read> x: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> y: array<vec4f>;
${skip ? '@group(0) @binding(4) var<storage, read> skip: array<vec4f>;' : ''}
@compute @workgroup_size(8, 4, 1) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= ${f} || g.y >= ${t}) { return; }
  var r = vec4f(0);
  for (var k = 0u; ${walk[0]}; k++) {
    let kt = ${walk[1]}; let kf = ${walk[2]};
    if (kt >= ${size} || kf >= ${size}) { continue; }
    let a = ${walk[3]}; let b = ${walk[4]};
    if (a < 0 || b < 0 || a >= ${ti} || b >= ${fi}) { continue; }
    let p = (u32(a) * ${fi} + u32(b)) * ${S || I};
    let q = g.z * ${I * size * size} + u32(kt * ${size} + kf);
    for (var i = 0u; i < ${I}; i++) {
      ${input}
      let m = w[q + i * ${size * size}];
      r += unpack4x8snorm(m.x) * v.x + unpack4x8snorm(m.y) * v.y + unpack4x8snorm(m.z) * v.z + unpack4x8snorm(m.w) * v.w;
    }
  }
  r = r * norm[g.z + ${2 * N}] + norm[g.z + ${2 * N + O}];
  y[(g.y * ${f} + g.x) * ${O} + g.z] = ${out};
}`;
  }

  /** frames: bội của 64. take: [khung đầu, số khung] cần lấy kết quả. */
  async function create(url, frames, take) {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('WebGPU');
    const file = await fetch(url);
    if (!file.ok) throw new Error('model');
    const bytes = await file.arrayBuffer();
    const device = await adapter.requestDevice();
    const { STORAGE, COPY_DST, COPY_SRC, MAP_READ } = GPUBufferUsage;
    const buffer = (size, usage = STORAGE) => device.createBuffer({ size, usage });
    const upload = (from, size) => {
      const b = buffer(size, STORAGE | COPY_DST);
      device.queue.writeBuffer(b, 0, bytes, from, size);
      return b;
    };
    const pipeline = (code) => device.createComputePipelineAsync({
      layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
    });
    const bind = (pipe, buffers) => device.createBindGroup({
      layout: pipe.getBindGroupLayout(0), entries: buffers.filter(Boolean).map((b, binding) => ({ binding, resource: { buffer: b } })),
    });

    const input = buffer(frames * BINS * 16, STORAGE | COPY_DST);
    const layers = [
      ...[1, 2, 3, 4, 5, 6].map((d) => ({ kind: 'down', from: WIDTHS[d - 1], to: WIDTHS[d], t: frames >> d, f: BINS >> d })),
      ...[5, 4, 3, 2, 1, 0].map((d) => ({ kind: 'up', from: WIDTHS[d + 1] * (d < 5 ? 2 : 1), to: d ? WIDTHS[d] : 1, t: frames >> d, f: BINS >> d, skip: d < 5 ? d : -1 })),
      { kind: 'last', from: 1, to: 2, t: frames, f: BINS },
    ].map((l) => ({ ...l, skip: l.skip >= 0 ? l.skip : null }));
    const pipes = await Promise.all(layers.map((l) => pipeline(shader({ ...l, skip: l.skip != null }))));
    let at = 0;
    const steps = [];
    const results = [0, 1].map(() => {
      const outs = [];
      let x = input;
      layers.forEach((l, n) => {
        const [I, O] = [up4(l.from), up4(l.to)];
        const floats = (2 * (l.kind === 'up' ? O : I) + 2 * O) * 16;
        const weights = O * I * (l.kind === 'last' ? 16 : 25) * 16;
        const y = buffer(l.t * l.f * O * 16);
        const skip = l.skip == null ? null : outs[l.skip];
        steps.push([pipes[n], bind(pipes[n], [upload(at, floats), upload(at + floats, weights), x, y, skip]), Math.ceil(l.f / 8), Math.ceil(l.t / 4), O]);
        at += floats + weights;
        outs.push(y);
        x = y;
      });
      return x;
    });
    const size = take[1] * BINS * 8;
    const ratio = buffer(size, STORAGE | COPY_SRC);
    const merge = await pipeline(`
@group(0) @binding(0) var<storage, read> voice: array<vec4f>;
@group(0) @binding(1) var<storage, read> music: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> y: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.y * ${BINS} + g.x;
  let p = i + ${take[0] * BINS};
  let v = voice[p].xy * voice[p].xy; let m = music[p].xy * music[p].xy;
  y[i] = (m + 1e-10) / (v + m + 2e-10);
}`);
    steps.push([merge, bind(merge, [...results, ratio]), BINS / 64, take[1], 1]);
    const out = buffer(size, MAP_READ | COPY_DST);
    const data = new Float32Array(frames * BINS * 4);

    /** magnitudes: [khung][tần số][trái, phải]. Trả về cùng bố cục cho các khung trong take. */
    async function run(magnitudes) {
      for (let i = 0; i < frames * BINS; i += 1) { data[i * 4] = magnitudes[i * 2]; data[i * 4 + 1] = magnitudes[i * 2 + 1]; }
      device.queue.writeBuffer(input, 0, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      for (const [pipe, group, ...count] of steps) { pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.dispatchWorkgroups(...count); }
      pass.end();
      encoder.copyBufferToBuffer(ratio, 0, out, 0, size);
      device.queue.submit([encoder.finish()]);
      await out.mapAsync(GPUMapMode.READ);
      const copy = new Float32Array(out.getMappedRange().slice(0));
      out.unmap();
      return copy;
    }
    return { run, lost: device.lost, close: () => device.destroy() };
  }

  YTX.separator = { create, BINS };
})();

#!/usr/bin/env node
/* Kiểm tra bộ hạ giọng hát (src/page/karaoke-worklet.js) bằng âm tổng hợp:  node tools/karaoke-test.mjs */
import assert from 'node:assert/strict';

globalThis.sampleRate = 48000;
globalThis.AudioWorkletProcessor = class { port = { sent: [], postMessage(m) { this.sent.push(m); this.reply?.(m); } }; };
let Karaoke;
globalThis.registerProcessor = (_, c) => { Karaoke = c; };
await import('../src/page/karaoke-worklet.js');

const LENGTH = 48000 * 3;
/** Cho left(t), right(t) chạy qua bộ xử lý, trả về hai kênh ra. */
function run(left, right, cut = 1, reply, more = {}) {
  const p = new Karaoke();
  p.port.onmessage({ data: { cut, ai: !!reply, ...more } });
  if (reply) p.port.reply = (m) => p.port.onmessage({ data: reply(m) });
  const out = [new Float32Array(LENGTH), new Float32Array(LENGTH)];
  for (let at = 0; at + 128 <= LENGTH; at += 128) {
    const input = [left, right].map((f) => Float32Array.from({ length: 128 }, (_, i) => f((at + i) / 48000)));
    p.process([input], [out.map((c) => c.subarray(at, at + 128))]);
  }
  return { out, sent: p.port.sent };
}
/** Biên độ của một tần số trong nửa sau của tín hiệu. */
function level(signal, hz) {
  let re = 0; let im = 0; const from = LENGTH / 3;
  for (let i = from; i < LENGTH; i += 1) { const a = (2 * Math.PI * hz * i) / 48000; re += signal[i] * Math.cos(a); im += signal[i] * Math.sin(a); }
  return (2 * Math.hypot(re, im)) / (LENGTH - from);
}
const tone = (hz, a = 0.2) => (t) => a * Math.sin(2 * Math.PI * hz * t);
const mix = (...fs) => (t) => fs.reduce((s, f) => s + f(t), 0);
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} khác ${b}`);

// Giọng 1000 Hz ở giữa; bass 60 Hz ở giữa; đàn 700 Hz bên trái, 1500 Hz bên phải.
const left = mix(tone(1000), tone(60), tone(700));
const right = mix(tone(1000), tone(60), tone(1500));
const { out: [l, r], sent } = run(left, right);
for (const c of [l, r]) { assert.ok(level(c, 1000) < 0.01, `giọng còn ${level(c, 1000)}`); near(level(c, 60), 0.2, 0.01); }
near(level(l, 700), 0.2, 0.01);
near(level(r, 1500), 0.2, 0.01);
assert.ok(level(r, 700) < 0.01 && level(l, 1500) < 0.01); // nền vẫn là stereo
assert.deepEqual(sent, []);

near(level(run(left, right, 0.5).out[0], 1000), 0.1, 0.01); // hạ một nửa

// cut = 0: ra y như vào, chỉ trễ đúng một khung.
const same = run(left, right, 0).out[0];
for (let i = 20000; i < LENGTH; i += 997) near(same[i], left((i - 4096) / 48000), 1e-3);

assert.deepEqual(run(left, left).sent, ['mono']);

// Có mô hình: làm theo tỉ lệ trả về (đây: xoá 1000 Hz ở kênh trái), đúng khung, trễ thêm 20 khung.
const bin = Math.round((1000 * 4096) / 48000);
const ratio = (m) => {
  const r = new Float32Array(8 * 1024 * 2).fill(1);
  for (let f = 0; f < 8; f += 1) for (let k = bin - 4; k <= bin + 4; k += 1) r[(f * 1024 + k) * 2] = 0;
  return { ratio: r, first: m.end - 8, epoch: m.epoch };
};
const ai = run(left, right, 1, ratio).out;
assert.ok(level(ai[0], 1000) < 0.005);
near(level(ai[1], 1000), 0.2, 0.005);
near(level(ai[0], 700), 0.2, 0.005);
const whole = run(left, right, 0, ratio).out[0];
for (let i = 40000; i < LENGTH; i += 997) near(whole[i], left((i - 4096 - 20 * 1024) / 48000), 1e-3);
// Máy nhanh: gom 4 khung, trễ 12 khung.
const fast = (m) => { assert.equal(m.batch.length, 4 * 1024 * 2); return { ratio: new Float32Array(4 * 1024 * 2).fill(1), first: m.end - 4, epoch: m.epoch }; };
const quick = run(left, right, 1, fast, { size: 4, late: 12, reset: 1 }).out[0];
for (let i = 40000; i < LENGTH; i += 997) near(quick[i], left((i - 4096 - 12 * 1024) / 48000), 1e-3);
console.log('OK: karaoke');

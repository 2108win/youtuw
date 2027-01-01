#!/usr/bin/env node
/* Kiểm tra bộ quyết định chống giật (src/content/smooth.js):  node tools/smooth-test.mjs */
import assert from 'node:assert/strict';

globalThis.YTX = {};
globalThis.YTX_I18N = { t: (k) => k };
await import('../src/content/smooth.js');

function run(monitor, seconds, { drop = 0, stalledAt = [], capped = false } = {}) {
  const out = [];
  for (let i = 0; i < seconds; i += 1) {
    run.total += 30;
    run.dropped += 30 * drop;
    const r = monitor.sample({ dropped: run.dropped, total: run.total, stalled: stalledAt.includes(i), capped });
    if (r) out.push([i, r]);
  }
  return out;
}
run.total = 0;
run.dropped = 0;
const make = () => globalThis.YTX.smooth.createMonitor();

assert.deepEqual(run(make(), 300), []);                       // mượt, chưa hạ gì: để yên
assert.deepEqual(run(make(), 100, { drop: 0.03 }), []);       // rớt vài khung: bỏ qua
assert.deepEqual(run(make(), 20, { drop: 0.3 }), [[13, 'down']]);
assert.deepEqual(run(make(), 60, { stalledAt: [0, 1, 2, 20] }), []); // khựng lúc mới mở + một lần lẻ
assert.deepEqual(run(make(), 30, { stalledAt: [20, 21] }), [[21, 'down']]);
assert.deepEqual(run(make(), 90, { stalledAt: [20, 60] }), []);  // hai lần cách xa nhau

const m = make();
run(m, 200);
assert.deepEqual(run(m, 1, { drop: 1 }), [[0, 'down']]);
assert.deepEqual(run(m, 128, { capped: true }), [[127, 'up']]);
assert.deepEqual(run(m, 14, { drop: 0.3, capped: true }), [[13, 'down']]); // nâng lên lại giật: chờ gấp đôi
assert.deepEqual(run(m, 250, { capped: true }), [[247, 'up']]);
console.log('OK: smooth');

#!/usr/bin/env node
/* Kiểm tra thứ tự nút và tách phím tắt cho tooltip (src/content/ui.js):  node tools/ui-test.mjs */
import assert from 'node:assert/strict';

globalThis.YTX = {};
await import('../src/content/ui.js');
const { order, splitKey } = globalThis.YTX.ui;

assert.deepEqual(order(['a', 'b', 'c']), ['a', 'b', 'c']);
assert.deepEqual(order(['a', 'b', 'c'], ['c', 'a', 'b']), ['c', 'a', 'b']);
assert.deepEqual(order(['a', 'b', 'c'], ['x', 'c']), ['c', 'a', 'b']); // nút đã bỏ / nút mới
assert.deepEqual(splitKey('Tắt đèn (Alt+Shift+L)'), ['Tắt đèn', 'Alt+Shift+L']);
assert.deepEqual(splitKey('画中画（Alt+Shift+P）'), ['画中画', 'Alt+Shift+P']);
assert.deepEqual(splitKey('Exit (Esc)'), ['Exit', 'Esc']);
assert.deepEqual(splitKey('Xoay, lật & phóng to'), ['Xoay, lật & phóng to', undefined]);
console.log('OK: ui');

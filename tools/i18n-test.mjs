#!/usr/bin/env node
/* Kiểm tra chọn ngôn ngữ (src/shared/i18n.js):  node tools/i18n-test.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = {};
globalThis.chrome = {
  i18n: { getMessage: (k, subs) => (k === 'chi_chrome' ? `chrome ${subs?.[0] ?? ''}` : '') },
  storage: { local: { get: async () => ({ ...store }), set: async (v) => Object.assign(store, v) }, onChanged: { addListener: (f) => { store.changed = f; } } },
};
globalThis.fetch = async (path) => ({ json: async () => JSON.parse(readFileSync(new URL(`..${path}`, import.meta.url), 'utf8')) });
await import('../src/shared/i18n.js');
const { t, tn, num, setLang, LOCALES } = globalThis.YTX_I18N;

assert.equal(t('popup_set_language'), 'popup_set_language'); // chưa chọn: hỏi Chrome
await setLang('de');
store.changed({ lang: { newValue: store.lang } }, 'local'); // như service worker
assert.equal(t('popup_set_language_auto'), 'Wie Chrome');
assert.equal(num(1234.5), '1.234,5');
assert.equal(t('chi_chrome', 7), 'chrome 7'); // bản dịch đã lưu thiếu khoá mới
globalThis.YTX_LANG.messages.thu = '$2 $$ $1 $3';
assert.equal(t('thu', 'a', 5), '5 $ a ');
globalThis.YTX_LANG.messages.dem_one = 'một $1';
assert.equal(tn('dem', 1), 'một 1');
for (const code of LOCALES) { await setLang(code); assert.ok(store.lang.messages.locale_code, code); }
await setLang('');
assert.equal(store.lang, null);
console.log('OK: i18n');

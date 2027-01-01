/*
 * Đa ngôn ngữ: lấy chuỗi giao diện từ _locales/<ngôn ngữ>/messages.json theo ngôn ngữ của trình duyệt
 * (chrome.i18n). Ngôn ngữ không có bản dịch dùng tiếng Anh (default_locale).
 * Người dùng chọn ngôn ngữ khác trong popup thì chuỗi lấy từ YTX_LANG = { code, messages } (setLang lưu ở khoá "lang"
 * của chrome.storage.local); tên extension và tên phím tắt trong Chrome vẫn theo Chrome.
 *
 *   t('key', a, b)        -> chuỗi, thay $1, $2… bằng a, b (số tự đổi thành chuỗi)
 *   tn('key', n, a)       -> chọn 'key_one' / 'key_other' theo số n; $1 là n đã định dạng, $2… là a…
 *   rich('key', a)        -> DocumentFragment: **chữ đậm** -> <b>, `mã` -> <code> (không dùng innerHTML)
 *   num(n, options)       -> số theo ngôn ngữ đang hiển thị
 *   apply(root)           -> điền chữ cho [data-i18n], [data-i18n-rich], [data-i18n-title], [data-i18n-aria-label],
 *                            [data-i18n-placeholder], [data-i18n-alt]; ở trang của extension đặt luôn <html lang>.
 *
 * Tên khoá chỉ gồm a-z, 0-9, _ (chrome.i18n không phân biệt hoa thường). Khoá bắt đầu bằng "full_" chỉ có
 * ở bản đầy đủ: tools/build.mjs xoá chúng khỏi bản Chrome Web Store.
 * Trang offscreen không có chrome.i18n: trả mã lỗi để service worker dịch.
 */
(() => {
  'use strict';
  // Luôn dựng lại (rẻ): sau khi cập nhật extension, bản cũ còn trên trang gắn với ngữ cảnh đã mất.

  const api = globalThis.chrome && chrome.i18n && chrome.i18n.getMessage ? chrome.i18n : null;

  const storage = globalThis.chrome?.storage?.local;
  const LANG_KEY = 'ytx-lang';
  const use = (lang) => { globalThis.YTX_LANG = lang || null; };
  const simplify = (json) => Object.fromEntries(Object.entries(json).map(([k, v]) => [k, v.message]));
  const fileOf = (code) => `/_locales/${code}/messages.json`;
  let ready = Promise.resolve();
  if (globalThis.location?.protocol === 'chrome-extension:' && globalThis.XMLHttpRequest) {
    // Trang của extension dựng chữ ngay khi nạp nên phải có bản dịch trước: đọc đồng bộ tệp trong gói (vài ms).
    try {
      const code = localStorage.getItem(LANG_KEY);
      if (code) {
        const req = new XMLHttpRequest();
        req.open('GET', fileOf(code), false);
        req.send();
        use({ code, messages: simplify(JSON.parse(req.responseText)) });
      }
    } catch (_) { /* dùng ngôn ngữ của Chrome */ }
  } else if (storage) {
    // YouTube: manifest nạp tệp này ở document_start, các tệp khác ở document_idle nên bản dịch đã về kịp.
    // shortcut: lưu trữ chậm hơn cả trang thì lần tải đó hiện theo ngôn ngữ của Chrome; cần chắc chắn thì đăng ký script theo ngôn ngữ.
    ready = storage.get('lang').then(({ lang }) => use(lang), () => {});
    // Service worker sống lâu: đổi theo ngay. Tab web thì giữ tới khi tải lại, tránh lẫn hai thứ tiếng.
    if (!globalThis.document) chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.lang) use(c.lang.newValue); });
  }

  /** Đổi ngôn ngữ (gọi từ popup và lúc cập nhật extension). code rỗng: theo Chrome. */
  async function setLang(code) {
    const lang = code ? { code, messages: simplify(await (await fetch(fileOf(code))).json()) } : null;
    await storage.set({ lang });
    if (globalThis.localStorage) localStorage.setItem(LANG_KEY, code);
  }

  /** Đưa bản dịch vào một tab ngay trước khi chèn script vào đó. Không được await trước thao tác cần cử chỉ người dùng. */
  const inject = (target) => chrome.scripting.executeScript({
    target, args: [globalThis.YTX_LANG || null], func: (lang) => { globalThis.YTX_LANG = lang; },
  }).catch(() => {});

  function t(key, ...subs) {
    const own = globalThis.YTX_LANG?.messages[key];
    if (own) return own.replace(/\$([$1-9])/g, (_, c) => (c === '$' ? '$' : String(subs[c - 1] ?? '')));
    let msg = '';
    try {
      msg = api ? api.getMessage(key, subs.length ? subs.map((s) => (s == null ? '' : String(s))) : undefined) : '';
    } catch (_) { /* quá 9 tham số hoặc ngữ cảnh đã mất */ }
    return msg || key; // thiếu khoá: hiện tên khoá cho dễ thấy lỗi, không để trống
  }

  // Ngôn ngữ thật sự đang hiển thị (có thể khác ngôn ngữ trình duyệt khi không có bản dịch).
  function locale() {
    try {
      const code = t('locale_code');
      if (Intl.NumberFormat.supportedLocalesOf([code]).length) return code;
    } catch (_) { /* mã lạ */ }
    return 'en';
  }

  function tn(key, n, ...subs) {
    return t(`${key}_${new Intl.PluralRules(locale()).select(n) === 'one' ? 'one' : 'other'}`, num(n), ...subs);
  }

  function num(n, options) {
    try {
      return Number(n).toLocaleString(locale(), options);
    } catch (_) {
      return String(n);
    }
  }

  /** **đậm** và `mã` trong bản dịch -> phần tử thật; phần còn lại là chữ thường. */
  function rich(key, ...subs) {
    const doc = globalThis.document;
    const frag = doc.createDocumentFragment();
    const text = t(key, ...subs);
    const re = /\*\*(.+?)\*\*|`(.+?)`/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.append(text.slice(last, m.index));
      const el = doc.createElement(m[1] != null ? 'b' : 'code');
      el.textContent = m[1] != null ? m[1] : m[2];
      frag.append(el);
      last = re.lastIndex;
    }
    if (last < text.length) frag.append(text.slice(last));
    return frag;
  }

  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

  function apply(root = globalThis.document) {
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of root.querySelectorAll('[data-i18n-rich]')) el.replaceChildren(rich(el.dataset.i18nRich));
    for (const attr of ATTRS) {
      for (const el of root.querySelectorAll(`[data-i18n-${attr}]`)) {
        el.setAttribute(attr, t(el.getAttribute(`data-i18n-${attr}`)));
      }
    }
    // Chỉ đổi lang trên trang của chính extension, không đụng vào trang web (YouTube…).
    if (root === globalThis.document && globalThis.location && globalThis.location.protocol === 'chrome-extension:') {
      root.documentElement.lang = locale();
    }
  }

  // Cùng danh sách với _locales/ (tools/i18n-check.mjs đối chiếu).
  const LOCALES = ['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'tr', 'vi', 'zh_CN', 'zh_TW'];

  globalThis.YTX_I18N = Object.freeze({ t, tn, rich, num, apply, LOCALES, setLang, inject, ready });
})();

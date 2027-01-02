/*
 * Kính lỏng: mép phần tử bẻ cong thứ nằm dưới nó như thấu kính. Mỗi phần tử có một bản đồ dịch chuyển vẽ đúng cỡ,
 * dùng qua backdrop-filter: url(#…). Trình duyệt không hỗ trợ thì còn lớp kính mờ trong content.css.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.glass) return;

  const NS = 'http://www.w3.org/2000/svg';
  let serial = 0;
  const node = (name, attrs, kids = []) => {
    const el = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };

  const maps = new Map();

  /** Bản đồ dịch chuyển cho hình viên thuốc w × h: kênh R, G là hướng lấy mẫu, mạnh dần ra mép. */
  function map(w, h, edge) {
    const key = `${w}x${h}x${edge}`;
    if (maps.has(key)) return maps.get(key);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true }); // canvas trong RAM: toDataURL không bắt trang đứng chờ GPU
    const img = ctx.createImageData(w, h);
    const r = Math.min(w, h) / 2;
    const bezel = Math.min(r, edge);
    for (let y = 0, i = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1, i += 4) {
        const px = x + 0.5;
        const py = y + 0.5;
        const dx = px - Math.min(Math.max(px, r), w - r);
        const dy = py - Math.min(Math.max(py, r), h - r);
        const len = Math.hypot(dx, dy);
        const k = Math.min(1, Math.max(0, 1 - (r - len) / bezel));
        const bend = len ? (1 - Math.sqrt(1 - k * k)) / len : 0; // mặt cắt cung tròn
        img.data[i] = 128 - dx * bend * 127;
        img.data[i + 1] = 128 - dy * bend * 127;
        img.data[i + 2] = 128;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    maps.set(key, c.toDataURL());
    return maps.get(key);
  }

  /** Biến el (bo tròn hoàn toàn) thành kính; defs: phần tử SVG chứa bộ lọc. */
  function apply(el, defs, { scale = 34, blur = 3, edge = 18 } = {}) {
    const id = `ytx-glass-${(serial += 1)}`;
    const image = node('feImage', { result: 'map', preserveAspectRatio: 'none' });
    const filter = node('filter', { id, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, [
      image,
      node('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale, xChannelSelector: 'R', yChannelSelector: 'G' }),
    ]);
    defs.append(filter);
    let last = '';
    let timer = 0;
    new ResizeObserver(() => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (!w || !h || last === `${w}x${h}`) return;
      last = `${w}x${h}`;
      for (const n of [image, filter]) for (const [k, v] of Object.entries({ x: 0, y: 0, width: w, height: h })) n.setAttribute(k, v);
      // Đang đổi cỡ từ từ (giọt kính trượt giữa các thẻ): kéo giãn bản đồ cũ, chỉ vẽ lại khi đã đứng yên.
      clearTimeout(timer);
      const draw = () => image.setAttribute('href', map(w, h, edge));
      if (image.hasAttribute('href')) { timer = setTimeout(draw, 120); return; }
      draw();
      el.style.backdropFilter = `blur(${blur}px) url(#${id}) saturate(1.5)`;
    }).observe(el);
  }

  YTX.glass = { apply, defs: () => node('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute' }) };
})();

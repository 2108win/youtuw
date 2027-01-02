/*
 * Chế độ Rạp phim: trình phát cao bằng cả màn hình ở đầu trang (dựa trên chế độ
 * rạp/theater của YouTube), vẫn lăn xuống xem tiêu đề, bình luận, đề xuất.
 * Phần viền đen quanh video được đèn nền (ambient.js) lấp đầy.
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.cinema) return;

  const C = (YTX.cinema = { on: false });
  let liftTimer = 0;
  let turnedOnTheater = false; // ta đã tự bật theater thì khi thoát sẽ tắt lại

  const flexy = () => document.querySelector('ytd-watch-flexy');
  const isTheater = () => !!flexy()?.hasAttribute('theater');
  const clickSize = () => YTX.getPlayer()?.querySelector('.ytp-size-button')?.click();

  // YouTube tính lại kích thước video/thanh điều khiển khi cửa sổ đổi cỡ.
  function relayout() {
    window.dispatchEvent(new Event('resize'));
    setTimeout(() => window.dispatchEvent(new Event('resize')), 300);
  }

  /** Đổi giao diện trong cùng một nhịp với YouTube, để hiệu ứng chuyển cảnh đi thẳng từ khung cũ sang khung mới. */
  function apply() {
    window.scrollTo({ top: 0, behavior: 'instant' });
    document.documentElement.classList.toggle('ytx-cinema', C.on);
    YTX.ambient.sync();
    YTX.transform.update();
    relayout();
  }

  /** Đang tắt đèn: YouTube dời trình phát sang khung khác lúc nào thì nâng lại ngay lúc đó, kẻo màn che phủ lên video. */
  function keepLifted(until) {
    if (!YTX.lights.dark) return;
    YTX.stack.refresh();
    if (performance.now() < until) requestAnimationFrame(() => keepLifted(until));
  }

  /** Bấm nút theater của YouTube rồi gọi apply() đúng lúc nó đổi khung (nó có thể đổi chậm một nhịp để chụp khung cũ). */
  function applyWithTheater() {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      watch.disconnect();
      apply();
    };
    const watch = new MutationObserver(finish);
    watch.observe(flexy(), { attributes: true, attributeFilter: ['theater'] });
    setTimeout(finish, 400); // YouTube không đổi khung: vẫn áp dụng
    clickSize();
  }

  C.set = (on) => {
    on = !!on;
    if (on && !YTX.isWatchPage()) return C.on;
    if (on === C.on) return C.on;
    C.on = on;
    if (on) turnedOnTheater = !isTheater();
    const click = flexy() && turnedOnTheater && (on || isTheater());
    if (!on) turnedOnTheater = false;
    // Nâng trình phát sẽ tắt hiệu ứng chuyển cảnh của nó: hạ trước khi thoát, chỉ nâng khi đã chuyển xong.
    YTX.stack.release();
    clearTimeout(liftTimer);
    liftTimer = setTimeout(YTX.stack.sync, 450);
    keepLifted(performance.now() + 700);
    if (click) applyWithTheater();
    else if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.startViewTransition(apply).ready.catch(() => {}); // bị chuyển cảnh khác chen ngang: apply vẫn chạy
    } else apply();
    YTX.emit('state');
    return C.on;
  };

  C.toggle = () => C.set(!C.on);

  C.onNavigate = () => {
    if (!YTX.isWatchPage()) C.set(false);
  };
})();

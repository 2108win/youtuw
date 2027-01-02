/*
 * Cầu nối cho chế độ Đĩa than và Chống giật: chạy trong thế giới MAIN của trang YouTube, vì các hàm của #movie_player
 * (getPlayerResponse, setPlaybackQualityRange, setOption…) không thấy được từ content script.
 * Nhận lệnh qua CustomEvent "ytx-vinyl:req", trả lời qua "ytx-vinyl:res" (chuỗi JSON). Chỉ dùng hàm mà trang vốn đã có,
 * không chạm tới chrome.*.
 */
(() => {
  'use strict';
  const player = () => document.querySelector('ytd-watch-flexy #movie_player') || document.querySelector('#movie_player');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Địa chỉ phụ đề mà chính trình phát đã tải (có đủ token). Dùng observer vì bộ đệm resource timing có giới hạn.
  let captionUrls = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.name.includes('/api/timedtext')) captionUrls = [...captionUrls, e.name].slice(-30);
  }).observe({ type: 'resource', buffered: true });

  function findAll(node, key, out = [], depth = 0) {
    if (!node || typeof node !== 'object' || depth > 25) return out;
    for (const [k, v] of Object.entries(node)) {
      if (k === key) out.push(v);
      else findAll(v, key, out, depth + 1);
    }
    return out;
  }
  const text = (t) => (t && (t.simpleText || (t.runs || []).map((r) => r.text).join(''))) || '';

  /** Giữ nguyên lựa chọn chất lượng / phụ đề mà YouTube ghi nhớ cho người dùng khi ta đổi tạm. */
  function keepStorage(re) {
    const saved = [localStorage, sessionStorage].map((s) => [s, Object.entries(s).filter(([k]) => re.test(k))]);
    return () => {
      for (const [s, entries] of saved) {
        for (const k of Object.keys(s)) if (re.test(k) && !entries.some(([old]) => old === k)) s.removeItem(k);
        for (const [k, v] of entries) s.setItem(k, v);
      }
    };
  }

  /** Hình bìa sau đĩa. mix: ảnh 4 bài khác trong danh sách phát (nếu đủ); avatar: ảnh đại diện kênh. */
  function sleeveImages(next, id) {
    const page = next.contents?.twoColumnWatchNextResults;
    const mix = (page?.playlist?.playlist?.contents || []).map((c) => c.playlistPanelVideoRenderer)
      .filter((v) => v && v.videoId !== id).map((v) => v.thumbnail?.thumbnails?.at(-1)?.url).filter(Boolean);
    const avatar = findAll(page?.results, 'videoOwnerRenderer')[0]?.thumbnail?.thumbnails?.at(-1)?.url;
    return { mix: mix.length >= 4 ? mix.slice(0, 4) : [], avatar: avatar ? avatar.replace(/=s\d+/, '=s800') : '' }; // địa chỉ gốc chỉ 176px
  }

  /** Hỏi máy chủ YouTube với tư cách ứng dụng YouTube Music (chỉ bên đó mới phân biệt bài hát với MV). Không kèm cookie. */
  async function music(path, body, app) {
    const day = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10).replaceAll('-', '');
    const client = { clientName: 'WEB_REMIX', clientVersion: `1.${day}.01.00`, ...app, hl: window.ytcfg?.get('HL') || 'en', gl: window.ytcfg?.get('GL') || 'US' };
    const res = await fetch(`/youtubei/v1/${path}?prettyPrint=false`, {
      method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ context: { client }, ...body }),
    });
    if (!res.ok) throw new Error(`${path} ${res.status}`);
    return res.json();
  }

  let watched = {};         // câu trả lời "next" gần nhất: tìm bản nhạc và tìm lời đều cần
  /** Trang phát của video trên YouTube Music, và loại của nó. */
  async function musicPage(id) {
    if (watched.id !== id) watched = { id, page: music('next', { videoId: id }) };
    const mine = watched;
    const page = await mine.page.catch((e) => { if (watched === mine) watched = {}; throw e; });
    const video = findAll(page, 'playlistPanelVideoRenderer').find((x) => x.videoId === id);
    return { page, video, type: findAll(video, 'musicVideoType')[0] };
  }

  let qualityBefore = null; // { chosen, actual } trước khi hạ 144p
  let autoTimer = 0;
  let cap = null;           // mức trần do Chống giật đặt (smooth.js)
  let capBefore = 'auto';   // lựa chọn của người dùng trước khi có trần
  let capTimer = 0;

  /** Đặt khoảng chất lượng mà không đổi lựa chọn YouTube đã ghi nhớ cho người dùng. */
  function setRange(min, max = min) {
    const restore = keepStorage(/^yt-player-quality/);
    const p = player();
    const at = p.getCurrentTime();
    p.setPlaybackQualityRange(min, max);
    restore();
    // Ép đúng một mức thì YouTube nạp lại nguồn, và nếu mới phát vài giây đầu thì nó chạy lại từ 0.
    if (min === max && min !== 'auto' && at > 0 && at < 10 && !p.classList.contains('ad-showing')) p.seekTo(at, true);
  }

  const COMMANDS = {
    /** Thông tin video; null khi trình phát chưa chuyển xong sang video này. */
    info({ id }) {
      const p = player();
      const res = p && p.getPlayerResponse && p.getPlayerResponse();
      const d = res && res.videoDetails;
      if (!d || d.videoId !== id) return null;
      const next = p.getWatchNextResponse && p.getWatchNextResponse();
      const nextId = next?.currentVideoEndpoint?.watchEndpoint?.videoId;
      if (!next || (nextId && nextId !== id)) return null;
      const category = res.microformat?.playerMicroformatRenderer?.category;
      const podcast = findAll(next.engagementPanels, 'accessibilityId').includes('podcast_hero_card');
      const maps = findAll(next.playerOverlays, 'markersMap')[0] || [];
      const chapters = (maps.find((m) => m.value?.chapters)?.value.chapters || []).map(({ chapterRenderer: c }) => (
        { t: c.timeRangeStartMillis / 1000, text: text(c.title) }));
      const cap = res.captions?.playerCaptionsTracklistRenderer || {};
      return {
        title: d.title,
        author: d.author,
        length: Number(d.lengthSeconds) || 0,
        cover: d.thumbnail?.thumbnails?.at(-1)?.url || '',
        sleeve: sleeveImages(next, id),
        kind: podcast ? 'podcast' : category === 'Music' ? 'music' : null,
        chapters,
        tracks: (cap.captionTracks || []).map((t) => ({ lang: t.languageCode, kind: t.kind || '', id: t.vssId, name: text(t.name) || t.languageCode })),
      };
    },

    /** Video này là bài nào trên YouTube Music, và các bản chỉ có nhạc tìm được. null: không phải nhạc, hoặc đã là bản chỉ có nhạc. */
    async songs({ id }) {
      const { video: v, type } = await musicPage(id);
      if (!type || type === 'MUSIC_VIDEO_TYPE_ATV') return null;
      const [title, artist] = [text(v.title), v.longBylineText?.runs?.[0]?.text || ''];
      const found = await music('search', { query: `${title} ${artist}`, params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D' }); // params: lọc mục Bài hát
      const songs = findAll(found, 'musicResponsiveListItemRenderer').slice(0, 10).map((x) => {
        const [name, by] = (x.flexColumns || []).map((c) => c.musicResponsiveListItemFlexColumnRenderer?.text);
        return { id: x.playlistItemData?.videoId, title: text(name), artist: text(by).split(' • ')[0], time: by?.runs?.at(-1)?.text || '' };
      }).filter((x) => x.id);
      return { title, artist, songs };
    },

    /** Lời trên YouTube Music: { song: video này là bản chỉ có nhạc, by: bên cung cấp, lines: [{ t?, end?, text }] }, hoặc null. */
    async lyrics({ id }) {
      const { page, type } = await musicPage(id);
      const browseId = findAll(page, 'browseId').find((x) => x.startsWith('MPLY'));
      if (!browseId) return null;
      const name = (s) => (s || '').split(/[:：]/).at(-1).trim(); // "Nguồn: LyricFind"
      // Chỉ ứng dụng điện thoại mới được trả mốc giờ; bản web chỉ có chữ.
      const app = await music('browse', { browseId }, { clientName: 'ANDROID_MUSIC', clientVersion: '7.21.50' }).catch(() => null);
      const timed = findAll(app, 'timedLyricsData')[0];
      if (timed?.length) {
        return { song: type === 'MUSIC_VIDEO_TYPE_ATV', by: name(findAll(app, 'sourceMessage')[0]), lines: timed.map((l) => ({
          text: l.lyricLine || '', t: l.cueRange?.startTimeMilliseconds / 1000, end: l.cueRange?.endTimeMilliseconds / 1000 })) };
      }
      const plain = findAll(await music('browse', { browseId }), 'musicDescriptionShelfRenderer')[0];
      return plain ? { by: name(text(plain.footer)), lines: text(plain.description).split(/\r?\n/).map((x) => ({ text: x })) } : null;
    },

    /** Mở video khác mà không tải lại trang, giữ danh sách phát đang mở. at: giây bắt đầu phát. */
    open({ id, list, at }) {
      const url = `/watch?v=${id}${list ? `&list=${encodeURIComponent(list)}` : ''}${at ? `&t=${at}s` : ''}`; // thiếu t thì trình phát bỏ qua startTimeSeconds
      document.querySelector('ytd-app').fire('yt-navigate', { endpoint: {
        commandMetadata: { webCommandMetadata: { url, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
        watchEndpoint: { videoId: id, ...(list && { playlistId: list }), ...(at && { startTimeSeconds: at }) },
      } });
      return true;
    },

    /** Nội dung phụ đề (json3) của một track, hoặc '' nếu YouTube không trả về. */
    async captions({ id, track }) {
      const p = player();
      const find = () => captionUrls.findLast((raw) => {
        const q = new URL(raw).searchParams;
        return q.get('v') === id && q.get('lang') === track.lang && (q.get('kind') || '') === track.kind && !q.get('tlang');
      });
      if (!find()) {
        const restore = keepStorage(/^yt-player-caption/);
        const wasOn = p.isSubtitlesOn();
        p.loadModule('captions');
        for (let i = 0; i < 15 && !(p.getOption('captions', 'tracklist') || []).length; i += 1) await sleep(200);
        const before = p.getOption('captions', 'track');
        try {
          p.setOption('captions', 'track', { languageCode: track.lang, kind: track.kind, vss_id: track.id });
          for (let i = 0; i < 15 && !find(); i += 1) await sleep(200);
        } finally {
          p.setOption('captions', 'track', wasOn && before ? before : {});
          restore();
        }
      }
      const found = find();
      if (!found) return '';
      const url = new URL(found);
      url.searchParams.set('fmt', 'json3');
      return (await fetch(url)).text();
    },

    /** on: hạ xuống 144p (nhớ lựa chọn cũ); off: trả lại. music: nhạc không được đứt, chịu hình mờ tới hết phần đã đệm (~20 giây). */
    quality({ on, music }) {
      const p = player();
      if (!p || !p.setPlaybackQualityRange) return false;
      clearTimeout(autoTimer);
      clearTimeout(capTimer);
      if (on) {
        if (!qualityBefore) qualityBefore = { chosen: p.getPreferredQuality?.() || 'auto', actual: p.getPlaybackQuality() };
        setRange('auto', 'tiny'); // chỉ hạ phần chưa tải: ép đúng một mức thì nhạc bị đứt
      } else if (qualityBefore) {
        const { chosen, actual } = qualityBefore;
        if (music || (chosen === 'auto' && p.getPlaybackQuality() !== 'tiny')) { // chưa kịp hạ thì cũng khỏi nạp lại
          if (cap) setRange('tiny', cap);
          else setRange('auto', chosen);
          qualityBefore = null;
        } else if ((cap || chosen === 'auto') && actual && actual !== 'unknown') {
          // Trả thẳng về "auto" thì YouTube phát nốt ~30 giây 144p đã đệm; ép mức cũ trước để bỏ bộ đệm đó.
          setRange(actual);
          autoTimer = setTimeout(() => { (cap ? setRange('tiny', cap) : setRange('auto')); qualityBefore = null; }, 3000);
        } else {
          setRange(chosen);
          qualityBefore = null;
        }
      }
      return true;
    },

    /**
     * Mức trần chống giật. step: 'down' hạ một nấc, 'up' nâng một nấc, 'keep' áp lại cho video mới, 'off' bỏ.
     * Trả { cap, manual }; manual: người dùng vừa tự chọn chất lượng khác nên trần bị bỏ. null: chưa làm được.
     */
    limit({ step }) {
      const p = player();
      if (qualityBefore || !p?.getAvailableQualityLevels) return null; // Đĩa than đang giữ 144p
      const levels = p.getAvailableQualityLevels().filter((q) => q !== 'auto'); // cao -> thấp
      if (!levels.length) return null;
      clearTimeout(capTimer);
      if (cap && step !== 'keep' && p.getPreferredQuality() !== cap && levels.includes(cap)) {
        cap = null;
        return { cap, manual: true };
      }
      const release = () => { cap = null; setRange(capBefore); return { cap }; };
      if (step === 'off') return release();
      if (step === 'up') {
        const higher = levels[levels.indexOf(cap) - 1];
        if (!higher || higher === capBefore || higher === levels[0]) return release();
        cap = higher;
      } else if (step !== 'keep') {
        // Mức đang phát có thể còn cao hơn trần (đoạn tải dở), nên lấy mức thấp hơn trong hai mức.
        const at = Math.max(levels.indexOf(p.getPlaybackQuality()), levels.indexOf(cap));
        const lower = levels[at + 1];
        if (at < 0 || !lower || lower === 'tiny') return { cap }; // dưới 240p thì không còn xem được
        if (!cap) capBefore = p.getPreferredQuality() || 'auto';
        cap = lower;
      }
      if (step === 'down') {
        // Ép đúng mức mới để bỏ phần nặng đã đệm hoặc đang tải dở, rồi mới nới thành mức trần.
        setRange(cap);
        capTimer = setTimeout(() => { if (cap && p.getPreferredQuality() === cap) setRange('tiny', cap); }, 3000);
      } else setRange('tiny', cap);
      return { cap };
    },

    /** Đặt âm lượng (0–100) hoặc bật / tắt tiếng nếu có yêu cầu; luôn trả về mức hiện tại. */
    volume({ value, mute }) {
      const p = player();
      if (value != null) { p.setVolume(value); p.unMute(); }
      if (mute != null) (mute ? p.mute() : p.unMute());
      return { value: p.getVolume(), muted: p.isMuted() };
    },

    rate({ value }) {
      player()?.setPlaybackRate?.(value);
      return true;
    },
  };

  document.addEventListener('ytx-vinyl:req', async (e) => {
    let n = null;
    let result = null;
    try {
      const msg = JSON.parse(e.detail);
      n = msg.n;
      if (Object.hasOwn(COMMANDS, msg.cmd)) result = await COMMANDS[msg.cmd](msg);
    } catch (_) { /* YouTube đổi API: trả null, giao diện tự lùi về cách khác */ }
    document.dispatchEvent(new CustomEvent('ytx-vinyl:res', { detail: JSON.stringify({ n, result }) }));
  });
})();

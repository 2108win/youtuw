/*
 * Lời bài hát đồng bộ cho chế độ Đĩa than. Mỗi nguồn trả { source, synced, lines: [{ t, text, end?, words? }] } hoặc null
 * (load() cho mọi câu có mốc từng từ, xem perWord; end: lúc hát xong câu; words: [[giây, số ký tự đã hát trước đó]] nếu nguồn có mốc từng từ):
 *   1. phụ đề do người đăng làm, đúng tiếng hát   2. YouTube Music   3. LRCLIB (chỉ khi người dùng đã bật)
 *   4. phụ đề tự động   5. bảng "Bản chép lời" của YouTube (khi YouTube không trả tệp phụ đề)
 */
(() => {
  'use strict';
  const YTX = globalThis.YTX;
  if (!YTX || YTX.lyrics) return;

  const LRC_MAX_DRIFT = 10; // giây: bản LRCLIB lệch thời lượng hơn mức này thường là bản thu khác
  const SONG_MAX = 1200;    // giây: dài hơn là tuyển tập nhiều bài, lời một bài không dùng được

  const tidy = (s) => String(s || '').replace(/[♪♫🎵🎶]/gu, '').replace(/\[\s*\]/g, '').replace(/\s+/g, ' ').trim();

  // Chú thích âm thanh trong ngoặc tròn hoặc dấu sao. Chỉ bỏ những chữ chắc chắn không phải lời: (ooh), (em ơi) là hát bè, phải giữ.
  const SOUND = /[(（*]\s*(?:(?:âm )?nhạc(?: dạo| nền| chờ| không lời)?|ca hát|vỗ tay|cười|tiếng (?:nhạc|vỗ tay|cười|reo hò|hò reo)|(?:(?:upbeat|soft|gentle|dramatic|slow|sad|background|intro|outro) )?(?:music|instrumental|applause|cheering|laughter|laughing|clapping)(?: playing)?|música|aplausos|musique|applaudissements|musik|applaus|музыка|аплодисменты|音楽|拍手|音乐|音樂|掌声|掌聲|음악|박수)\s*[)）*]/giu;
  /** Chỉ giữ chữ hát: bỏ [âm nhạc], [ca hát], dấu >> đổi người nói, nốt nhạc. Dòng không còn chữ nào thành ''. */
  function clean(s) {
    const text = String(s || '').normalize('NFC')
      .replace(/[\u200b-\u200d\u2060\ufeff\ufe0f]/g, '')
      .replace(/\[[^\]]*\]|【[^】]*】/g, ' ').replace(SOUND, ' ')
      .replace(/[♩♪♫♬♭♮♯🎵🎶🎼🎤🎧🎙]/gu, ' ')
      .replace(/(?:>|&gt;|＞|»){2,}|^\s*(?:>|&gt;|»|[-–—]\s)/g, ' ')
      .replace(/\s+/g, ' ').trim();
    return /[\p{L}\p{N}]/u.test(text) ? text : '';
  }

  function parseJson3(raw) {
    let data;
    try { data = JSON.parse(raw); } catch (_) { return []; }
    return (data.events || [])
      .filter((e) => e.segs && !e.aAppend)
      .map((e) => {
        const t = (e.tStartMs || 0) / 1000;
        const line = { t, text: clean(e.segs.map((s) => s.utf8 || '').join('')) };
        if (e.segs.some((s) => s.tOffsetMs)) {
          // Phụ đề tự động: có mốc từng từ, còn dDurationMs là lúc dòng biến mất chứ không phải lúc hát xong.
          const before = (i) => clean(e.segs.slice(0, i).map((x) => x.utf8 || '').join('').replace(/\[[^\]]*$/, '')).length;
          line.words = e.segs.map((s, i) => [t + (s.tOffsetMs || 0) / 1000, Math.min(line.text.length, before(i))]);
          while (line.words[1]?.[1] === 0) line.words.shift(); // đầu dòng là chú thích đã bỏ: câu bắt đầu từ chữ hát đầu tiên
          line.t = line.words[0][0];
        } else if (e.dDurationMs) line.end = t + e.dDurationMs / 1000;
        return line;
      })
      .filter((l) => l.text);
  }

  function parseLrc(raw) {
    const lines = [];
    const offset = Number((/^\[offset:\s*([+-]?\d+)\s*\]/im.exec(raw || '') || [])[1] || 0) / 1000;
    for (const row of String(raw || '').split(/\r?\n/)) {
      const tags = [...row.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
      const text = clean(row.replace(/<\d+:[\d.:]+>/g, ''));
      if (!text) continue;
      for (const m of tags) lines.push({ t: Math.max(0, +m[1] * 60 + Number(m[2].replace(':', '.')) - offset), text });
    }
    return lines.sort((a, b) => a.t - b.t);
  }

  /** Phần câu đã hát (0–1): theo mốc từng từ nếu có, không thì chạy đều tới hết câu. */
  function progress(line, next, time) {
    const size = line.text.length;
    const marks = line.words || [[line.t, 0]];
    const [lastAt, lastChar] = marks.at(-1);
    // Không biết lúc hát xong thì ước theo độ dài chữ, để chữ không bò chậm qua cả đoạn nhạc dạo.
    const end = Math.min(next?.t ?? Infinity, line.end ?? lastAt + 1 + (size - lastChar) * 0.2);
    const i = marks.findLastIndex(([at]) => at <= time);
    if (i < 0) return 0;
    const [at, from] = marks[i];
    const [until, to] = marks[i + 1] || [end, size];
    return (from + (to - from) * (until > at ? Math.min(1, (time - at) / (until - at)) : 1)) / size;
  }

  /** Bỏ dấu, hoa thường, dấu câu để so tên bài và so từng từ. */
  const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const isVietnamese = (s) => /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(String(s || '').normalize('NFC'));
  const noBrackets = (s) => String(s || '').replace(/[([【「][^)\]】」]*[)\]】」]/g, ' ');

  /** Các phần của tên video ("Ca sĩ - Tên bài | Official MV"), đã bỏ ngoặc và những chữ không thuộc tên bài. */
  const titleParts = (title) => noBrackets(title.normalize('NFC')).replace(/\bm\/v\b/gi, ' ').split(/\s[-–—l]\s|[|｜/]/)
    .map((x) => tidy(x
      .replace(/(?<![\p{L}\p{N}])(ft|feat|prod)(?![\p{L}\p{N}]).*$/iu, ' ')
      .replace(/(?<![\p{L}\p{N}])(official|lyrics?|music video|video|mv|audio|visuali[sz]er|karaoke|4k|hd)(?![\p{L}\p{N}])/giu, ' ')
      .replace(/["'“”‘’]/g, ' ')))
    .filter((x) => fold(x));

  const splitArtists = (s) => String(s).split(/,|&|;|\bx\b|\bfeat\b|\bft\b/i);
  const VERSION = /\b(live|remix|cover|acoustic|karaoke|instrumental|beat|piano|sped up|speed up|slowed|nightcore|lofi|lo fi|demo|mashup|medley|8d)\b/g;
  const version = (s) => [...new Set(fold(s).match(VERSION))].sort().join();

  /** Bản chỉ có nhạc của đúng bài này (đúng tên, đúng ca sĩ, đúng kiểu bản thu), hoặc null. found: lệnh "songs" của vinyl-bridge.js. */
  function pickSong(found, duration) {
    if (!found) return null;
    const names = new Set([found.title, ...titleParts(found.title)].map(fold));
    const page = ` ${fold(`${found.title} ${found.artist}`)} `;
    return found.songs.find((s) => {
      const name = fold(noBrackets(s.title));
      return name && names.has(name) && version(s.title) === version(found.title)
        && splitArtists(s.artist).some((a) => fold(a) && page.includes(` ${fold(a)} `))
        && Math.abs(seconds(s.time) - duration) < 240; // MV hay dài hơn vì có đoạn phim; hơn nữa thường là tuyển tập
    }) || null;
  }

  /** Các câu tìm, chính xác trước, rộng sau: LRCLIB đòi khớp mọi từ nên thừa một chữ "Official" là không ra gì. */
  function searchQueries(title, author) {
    const channel = tidy(author.replace(/\s*-\s*Topic$|VEVO$|\bofficial\b/gi, ' '));
    const parts = titleParts(title).slice(0, 2);
    if (!parts.length) return [tidy(title)];
    const names = parts.filter((x) => !`${fold(channel)} `.startsWith(`${fold(x)} `)); // bỏ phần chỉ có tên ca sĩ
    return [...new Set([parts.length > 1 ? parts.join(' ') : `${channel} ${parts[0]}`, ...names])];
  }

  /** Lời có mốc từng từ của LRCLIB (trường lyricsfile, YAML do máy chủ sinh với thụt lề cố định). */
  function parseLyricsfile(raw) {
    const unquote = (v) => {
      if (v.startsWith('"')) { try { return JSON.parse(v); } catch (_) { return v.slice(1, -1); } }
      return v.startsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v;
    };
    const lines = [];
    let line = null;
    let word = null;
    for (const row of String(raw || '').split(/\r?\n/)) {
      const [, indent, key, value] = /^(- | {2}- | {2}| {4})(text|start_ms|end_ms): ?(.*)$/.exec(row) || [];
      if (!key) { if (/^\S/.test(row) && !row.startsWith('-')) line = null; continue; }
      if (indent === '- ' && key === 'text') { const raw = unquote(value); line = { t: NaN, text: clean(raw), words: [], sung: '', same: clean(raw) === raw.normalize('NFC').trim() }; lines.push(line); word = null; }
      else if (!line) continue;
      else if (indent === '  - ' && key === 'text') word = unquote(value);
      else if (indent === '    ' && key === 'start_ms' && word != null) {
        line.words.push([value / 1000, Math.min(line.text.length, line.sung.length)]);
        line.sung += word;
      } else if (indent === '  ' && key === 'start_ms') line.t = value / 1000;
      else if (indent === '  ' && key === 'end_ms') line.end = value / 1000;
    }
    return lines.filter((l) => l.text && Number.isFinite(l.t)).map(({ sung, words, same, ...l }) => (words.length && same ? { ...l, words } : l)); // đã bỏ bớt chữ thì mốc từng từ không còn khớp
  }

  /**
   * Tìm độ lệch giữa lời và tiếng hát (MV hay có đoạn mở đầu) bằng phụ đề tự động: mỗi cụm 3 từ trùng nhau bỏ một phiếu cho
   * hiệu thời gian của nó; lời đúng bài thì phiếu dồn về một chỗ. Trả { shift, share } (share: phần số câu khớp).
   */
  function align(lines, heard) {
    const at = new Map();
    const words = heard.flatMap((l) => {
      const marks = l.words || [[l.t, 0]];
      return marks.flatMap(([t, from], i) => fold(l.text.slice(from, marks[i + 1]?.[1])).split(' ').filter(Boolean).map((w) => [w, t]));
    });
    words.forEach(([w, t], i) => {
      if (i + 2 >= words.length) return;
      const key = `${w} ${words[i + 1][0]} ${words[i + 2][0]}`;
      at.set(key, [...(at.get(key) || []), t]);
    });
    const votes = lines.flatMap((l, n) => (at.get(fold(l.text).split(' ').slice(0, 3).join(' ')) || []).map((t) => ({ n, d: t - l.t })))
      .sort((x, y) => x.d - y.d);
    let best = [];
    for (let i = 0, j = 0; j < votes.length; j += 1) {
      while (votes[j].d - votes[i].d > 1.2) i += 1;
      if (j - i >= best.length) best = votes.slice(i, j + 1);
    }
    const hits = new Set(best.map((v) => v.n)).size;
    return { shift: best.length ? best[best.length >> 1].d : 0, share: hits >= 4 ? hits / lines.length : 0 };
  }

  const shiftAll = (lines, by) => lines.map((l) => ({
    ...l, t: Math.max(0, l.t + by), ...(l.end && { end: l.end + by }), ...(l.words && { words: l.words.map(([t, c]) => [t + by, c]) }),
  }));

  /** Chọn bản hợp nhất trong kết quả LRCLIB. heard: phụ đề tự động của chính video này, nếu có. */
  function pickLrc(list, { title, author, duration, vietnamese, heard = [] }) {
    const page = ` ${fold(`${title} ${author}`)} `;
    const onPage = (s) => !!fold(s) && page.includes(` ${fold(s)} `);
    const found = (Array.isArray(list) ? list : [])
      .filter((x) => x && onPage(noBrackets(x.trackName)))
      .map((x) => {
        const words = parseLyricsfile(x.lyricsfile);
        const lines = words.some((l) => l.words) ? words : parseLrc(x.syncedLyrics);
        return {
          lines, plain: x.plainLyrics, drift: Math.abs(x.duration - duration), ...align(lines, heard),
          artist: onPage(x.artistName) || splitArtists(x.artistName).some(onPage),
          marked: !vietnamese || isVietnamese(x.plainLyrics || x.syncedLyrics) ? 0 : 1, // bản gõ không dấu xếp sau
          perWord: lines.some((l) => l.words) ? 0 : 1,
        };
      });
    const result = (lines, synced) => ({ source: 'lrclib', synced, lines });
    const [sure] = found.filter((x) => x.share >= 0.15)
      .sort((a, b) => a.marked - b.marked || Math.round((b.share - a.share) * 5) || a.perWord - b.perWord || b.share - a.share);
    if (sure) return result(Math.abs(sure.shift) > 0.7 ? shiftAll(sure.lines, sure.shift) : sure.lines, true);
    const near = found.filter((x) => x.artist && x.drift <= LRC_MAX_DRIFT)
      .sort((a, b) => a.marked - b.marked || Math.round(a.drift / 2) - Math.round(b.drift / 2) || a.perWord - b.perWord || a.drift - b.drift);
    const timed = near.find((x) => x.lines.length);
    if (timed) return result(timed.lines, true);
    // Khác bản thu thì mốc thời gian sai nhưng chữ vẫn đúng: hiện lời không chạy.
    const text = near.find((x) => x.plain) || found.filter((x) => x.artist && x.plain).sort((a, b) => a.marked - b.marked)[0];
    return text ? result(text.plain.split(/\r?\n/).map((s) => ({ t: 0, text: clean(s) })).filter((l, i, all) => l.text || all[i - 1]?.text), false) : null;
  }

  /** Mọi từ kèm giây bắt đầu, từ những câu có mốc từng từ. */
  const spokenWords = (lines) => lines.flatMap((l) => (l.words || []).flatMap(([t, from], i) => (
    fold(l.text.slice(from, l.words[i + 1]?.[1])).split(' ').filter(Boolean).map((word) => ({ word, t })))));

  /** Các cặp [i, j] của dãy từ chung dài nhất giữa a và b. */
  function common(a, b) {
    const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) best[i][j] = a[i] === b[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
    }
    const pairs = [];
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (a[i] === b[j]) { pairs.push([i, j]); i += 1; j += 1; } else if (best[i + 1][j] >= best[i][j + 1]) i += 1; else j += 1;
    }
    return pairs;
  }

  const syllables = (word) => Math.max(1, (word.match(/[aeiouy]+/g) || []).length);
  /** Tốc độ hát ước chừng của bài (giây mỗi âm tiết): câu thường nối nhau gần kín, trừ lúc ngân và nghỉ. */
  function pace(lines) {
    const all = lines.slice(0, -1).map((l, i) => (lines[i + 1].t - l.t) / fold(l.text).split(' ').reduce((n, w) => n + syllables(w), 0))
      .filter((x) => x > 0).sort((a, b) => a - b);
    return Math.min(0.5, Math.max(0.15, (all[all.length >> 1] || 0.4) * 0.72));
  }

  /**
   * Cho mọi câu chạy từng từ: mượn mốc của cùng câu đó ở nguồn khác (donors: các bộ câu có mốc từng từ, có thể lệch giờ),
   * không có thì ước theo số âm tiết.
   */
  function perWord(lines, donors = []) {
    const pools = donors.map((d) => ({ d, ...align(d, lines) })).filter((x) => x.share >= 0.15)
      .sort((a, b) => b.share - a.share).map((x) => spokenWords(shiftAll(x.d, x.shift)));
    const beat = pace(lines);
    return lines.map((line, n) => {
      const parts = [...line.text.matchAll(/\S+/g)].map((m) => ({ at: m.index, word: fold(m[0]) })).filter((x) => x.word);
      if (line.words || !parts.length) return line;
      const until = Math.min(lines[n + 1]?.t ?? Infinity, line.end ?? Infinity);
      for (const pool of pools) {
        const near = pool.filter((w) => w.t > line.t - 1 && w.t < Math.min(until, line.t + 20) + 0.3);
        const pairs = common(parts.map((p) => p.word), near.map((w) => w.word));
        if (pairs.length < parts.length * 0.6) continue;
        const words = pairs.map(([i, j]) => [near[j].t, parts[i].at]);
        if (pairs[0][0]) words.unshift([Math.min(line.t, words[0][0]), 0]); else words[0][1] = 0;
        return { ...line, t: words[0][0], end: Math.min(until, words.at(-1)[0] + 1.2), words };
      }
      const sizes = parts.map((p) => syllables(p.word));
      const total = sizes.reduce((a, b) => a + b, 0);
      const span = Math.min(until - line.t, total * beat);
      let sung = 0;
      const words = parts.map((p, i) => { const t = line.t + (span * sung) / total; sung += sizes[i]; return [t, i ? p.at : 0]; });
      return { ...line, end: line.t + span, words };
    });
  }

  async function fromLrclib(info, duration, vietnamese, heard) {
    if (!(duration <= SONG_MAX)) return { best: null, donors: [] }; // kể cả phát trực tiếp (Infinity)
    let all = [];
    let best = null;
    for (const q of searchQueries(info.title, info.author)) {
      const url = new URL('https://lrclib.net/api/search');
      url.searchParams.set('q', q);
      const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000) });
      if (!res.ok) { if (best) break; throw new Error(`LRCLIB ${res.status}`); } // 429: hỏi quá nhanh
      // Dưới 60 ký tự là bản gửi đùa hoặc gửi thiếu, không phải lời cả bài.
      all = all.concat((await res.json()).filter((x) => (x.plainLyrics || x.syncedLyrics || x.lyricsfile || '').length > 60));
      best = pickLrc(all, { ...info, duration, vietnamese, heard });
      if (best?.synced) break;
    }
    const page = ` ${fold(`${info.title} ${info.author}`)} `;
    const donors = all.filter((x) => page.includes(` ${fold(noBrackets(x.trackName))} `)).map((x) => parseLyricsfile(x.lyricsfile)).filter((x) => x.some((l) => l.words));
    return { best, donors };
  }

  /** Lời trên YouTube Music. Mốc giờ tính theo bản chỉ có nhạc: MV thì phải khớp với phụ đề tự động, không khớp được thì chỉ hiện chữ. */
  async function fromMusic(id, bridge, heard = []) {
    const got = await bridge('lyrics', { id });
    const all = (got?.lines || []).map((l) => ({ ...l, text: clean(l.text) }));
    if (!all.some((l) => l.text)) return null;
    const result = (lines, synced) => ({ source: 'music', by: got.by, synced, lines });
    const timed = all.filter((l) => l.text && Number.isFinite(l.t));
    if (timed.length && got.song) return result(timed, true);
    const { shift, share } = align(timed, heard);
    if (share >= 0.15) return result(Math.abs(shift) > 0.7 ? shiftAll(timed, shift) : timed, true);
    return result(all.filter((l, i) => l.text || all[i - 1]?.text).map(({ text }) => ({ t: 0, text })), false);
  }

  async function fromCaptions(id, track, bridge) {
    const lines = parseJson3(await bridge('captions', { id, track }));
    return lines.length ? { source: track.kind === 'asr' ? 'auto' : 'captions', synced: true, lines } : null;
  }

  const seconds = (s) => s.trim().split(':').reduce((a, b) => a * 60 + Number(b), 0);

  /** Mở bảng "Bản chép lời" (ẩn bằng CSS), đọc rồi đóng lại. */
  async function fromTranscript(id) {
    const SEG = 'transcript-segment-view-model, ytd-transcript-segment-renderer';
    const button = document.querySelector('ytd-video-description-transcript-section-renderer button');
    if (!button) return null;
    const root = document.documentElement;
    const y = window.scrollY;
    const alreadyOpen = document.querySelector(SEG)?.checkVisibility();
    root.classList.add('ytx-grab-transcript');
    try {
      if (!alreadyOpen) button.click();
      let segs = [];
      for (let i = 0; i < 25; i += 1) {
        await new Promise((r) => setTimeout(r, 200));
        const now = [...document.querySelectorAll(SEG)];
        if (now.length && now.length === segs.length) break; // danh sách đã nạp xong
        segs = now;
      }
      if (YTX.getVideoId() !== id) return null;
      const lines = segs.map((el) => {
        const time = el.querySelector('.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp');
        const body = el.querySelector('.ytAttributedStringHost, .segment-text');
        return { t: seconds(time?.textContent || ''), text: clean(body?.textContent) };
      }).filter((l) => l.text && Number.isFinite(l.t));
      return lines.length ? { source: 'transcript', synced: true, lines } : null;
    } finally {
      if (!alreadyOpen) {
        document.querySelector(SEG)?.closest('ytd-engagement-panel-section-list-renderer')
          ?.querySelector('#visibility-button button')?.click();
        window.scrollTo(0, y);
      }
      root.classList.remove('ytx-grab-transcript');
    }
  }

  /**
   * Lấy lời theo thứ tự ưu tiên, hoặc chỉ từ nguồn người dùng chọn. from: '' tự động, 'music', 'lrclib', hoặc id của một phụ đề.
   */
  async function load({ id, info, duration, bridge, lrclib, from }) {
    const attempt = (fn) => fn().catch(() => null); // một nguồn lỗi thì thử nguồn kế
    const base = (t) => t.lang.split('-')[0];
    const auto = info.tracks.find((t) => t.kind === 'asr');
    const manual = info.tracks.filter((t) => t.kind !== 'asr');
    // Tên bài có dấu tiếng Việt thì tin tên bài: YouTube có khi nhận nhầm tiếng hát (vd. tiếng Tây Ban Nha).
    const lang = isVietnamese(`${info.title} ${info.author}`) ? 'vi' : auto && base(auto);
    const own = manual.find((t) => base(t) === (lang || 'vi')) || (!lang && manual[0]);
    const spoken = auto && base(auto) === lang ? auto : null;
    const hear = () => attempt(async () => spoken && fromCaptions(id, spoken, bridge));
    let heard = null;
    let donors = [];
    const search = async () => {
      const found = await fromLrclib(info, duration, lang === 'vi', heard?.lines);
      donors = found.donors;
      return found.best;
    };
    const askLrclib = () => (lrclib && info.kind !== 'podcast' ? attempt(search) : null);
    const soon = (job) => Promise.race([job, new Promise((r) => { setTimeout(r, 2500); })]); // chỉ để mượn mốc từng từ: không chờ lâu
    /** LRCLIB cũng giúp canh giờ khi MV không có phụ đề tự động. */
    const music = async (job) => {
      const res = await fromMusic(id, bridge, heard?.lines);
      if (!res) return null;
      const other = await (res.synced ? soon(job) : job);
      return !res.synced && other?.synced ? fromMusic(id, bridge, other.lines) : res;
    };

    async function choose() {
      if (from && from !== 'music' && from !== 'lrclib') {
        const job = askLrclib();
        const res = await fromCaptions(id, info.tracks.find((t) => t.id === from), bridge);
        await soon(job);
        return res;
      }
      if (own && !from) {
        const job = askLrclib();
        const res = await attempt(() => fromCaptions(id, own, bridge));
        if (res) { await soon(job); return res; }
      }
      heard = await hear();
      if (from === 'lrclib') return search();
      const job = askLrclib();
      if (from === 'music') return music(job);
      const sung = info.kind !== 'podcast' ? await attempt(() => music(job)) : null;
      if (sung?.synced) return sung;
      const found = await job;
      if (found?.synced) return found;
      return heard || (info.tracks.length && await attempt(() => fromTranscript(id))) || sung || found
        || (manual[0] && manual[0] !== own ? attempt(() => fromCaptions(id, manual[0], bridge)) : null); // cùng lắm mới dùng bản dịch
    }
    const res = await choose();
    return res?.synced ? { ...res, lines: perWord(res.lines, heard ? [...donors, heard.lines] : donors) } : res;
  }

  YTX.lyrics = { load, progress, parseJson3, parseLrc, parseLyricsfile, searchQueries, align, perWord, pickLrc, pickSong, seconds, clean };
})();

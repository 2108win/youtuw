#!/usr/bin/env node
/* Kiểm tra bộ phân tích lời bài hát (src/content/lyrics.js):  node tools/lyrics-test.mjs */
import assert from 'node:assert/strict';

globalThis.YTX = {};
await import('../src/content/lyrics.js');
const { progress, parseJson3, parseLrc, parseLyricsfile, searchQueries, align, pickLrc, pickSong, load, clean, perWord } = globalThis.YTX.lyrics;

assert.deepEqual(parseLrc('[ar:X]\n[00:12.50]Một\n[00:05.00][01:05.00]Điệp khúc\n[00:20.00]'), [
  { t: 5, text: 'Điệp khúc' }, { t: 12.5, text: 'Một' }, { t: 65, text: 'Điệp khúc' }]);
assert.deepEqual(parseLrc('[offset:+500]\n[00:01.00]<00:01.00>a <00:01.50>b'), [{ t: 0.5, text: 'a b' }]);
assert.deepEqual(parseLrc(null), []);

assert.deepEqual(parseJson3(JSON.stringify({ events: [
  { tStartMs: 0 }, { tStartMs: 1360, segs: [{ utf8: '[♪♪♪]' }] }, { tStartMs: 1500, aAppend: 1, segs: [{ utf8: '\n' }] },
  { tStartMs: 18640, segs: [{ utf8: '♪ We are\n' }, { utf8: 'here ♪' }] }] })),
[{ t: 18.64, text: 'We are here' }]);
assert.deepEqual(parseJson3(''), []); // YouTube trả tệp rỗng

// Chỉ giữ chữ hát.
for (const [raw, want] of [['[âm nhạc]', ''], ['[Âm nhạc] >> [ca hát]', ''], ['>> Em ơi', 'Em ơi'], ['&gt;&gt; Em ơi >> anh đây', 'Em ơi anh đây'], ['♪ Hello ♬', 'Hello'],
  ['🎵🎶', ''], ['(nhạc dạo)', ''], ['(Upbeat Music)', ''], ['*applause*', ''], ['- Anh à', 'Anh à'], ['...', ''], ['em [ __ ] anh', 'em anh'],
  ['Yêu em (yêu em)', 'Yêu em (yêu em)'], ['(ooh)', '(ooh)'], ['(play my music)', '(play my music)'], ['nhạc lên đi', 'nhạc lên đi'], ['la-la', 'la-la'], ['(I love this music box)', '(I love this music box)']]) assert.equal(clean(raw), want, raw);
// Chú thích đứng đầu: câu bắt đầu, và tô chữ, từ chữ hát đầu tiên.
assert.deepEqual(parseJson3(JSON.stringify({ events: [{ tStartMs: 1000, segs: [{ utf8: '[âm nhạc]' }, { utf8: ' em', tOffsetMs: 3000 }, { utf8: ' ơi', tOffsetMs: 4000 }] },
  { tStartMs: 9000, segs: [{ utf8: '[vỗ' }, { utf8: ' tay]', tOffsetMs: 500 }] }] })), [{ t: 4, text: 'em ơi', words: [[4, 0], [5, 2]] }]);

assert.deepEqual(searchQueries('Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)', 'Rick Astley'),
  ['Rick Astley Never Gonna Give You Up', 'Never Gonna Give You Up']);
assert.deepEqual(searchQueries('NƠI NÀY CÓ ANH | OFFICIAL MUSIC VIDEO | SƠN TÙNG M-TP', 'Sơn Tùng M-TP Official'),
  ['NƠI NÀY CÓ ANH SƠN TÙNG M-TP', 'NƠI NÀY CÓ ANH']);
assert.deepEqual(searchQueries('Đen - Trốn Tìm ft. MTV band (M/V)', 'Đen Vâu Official'), ['Đen Trốn Tìm', 'Trốn Tìm']);
assert.deepEqual(searchQueries('Hello', 'Adele - Topic'), ['Adele Hello', 'Hello']);

const song = { title: 'Ca sĩ - Bài', author: 'Ca sĩ', duration: 213, vietnamese: true };
const made = (duration, syncedLyrics, more) => ({ trackName: 'Bài', artistName: 'Ca Sĩ', duration, syncedLyrics, ...more });
assert.equal(pickLrc([made(205, '[00:01.00]xa'), made(212, '[00:01.00]gần')], song).lines[0].text, 'gần');
assert.equal(pickLrc([made(213, '[00:01.00]khac', { plainLyrics: 'khong dau' }), made(210, '[00:01.00]có dấu', { plainLyrics: 'được' })], song).lines[0].text, 'có dấu');
assert.equal(pickLrc([made(400, '[00:01.00]khác')], song), null);
assert.equal(pickLrc([made(400, '[00:01.00]a', { plainLyrics: 'a\nb' })], song).synced, false); // bản thu khác: chữ không chạy
assert.equal(pickLrc([made(213, '[00:01.00]a', { trackName: 'Bài khác' })], song), null);
assert.equal(pickLrc([made(213, '[00:01.00]a', { artistName: 'Người lạ' })], song), null);
assert.equal(pickLrc({ error: 1 }, song), null);

// MV dạo đầu thêm 20 giây: phụ đề tự động kéo lời về đúng chỗ, dù thời lượng lệch nhiều.
const lrc = ['một hai ba', 'bốn năm sáu', 'bảy tám chín', 'mười mươi trăm'].map((x, i) => `[00:${10 + i * 5}.00]${x}`).join('\n');
const heard = parseLrc(lrc).map((l) => ({ ...l, t: l.t + 20 }));
assert.deepEqual(align(parseLrc(lrc), heard), { shift: 20, share: 1 });
assert.equal(pickLrc([made(190, lrc)], { ...song, heard }).lines[0].t, 30);

assert.deepEqual(parseLyricsfile(`version: '1.0'
metadata:
  title: X
lines:
- text: 'Câu: tạm'
  start_ms: 670
  end_ms: 3000
  words:
  - text: 'Câu: '
    start_ms: 670
  - text: tạm
    start_ms: 950
plain: |-
  text: không phải câu`), [{ t: 0.67, text: 'Câu: tạm', end: 3, words: [[0.67, 0], [0.95, 5]] }]);

// Nhạc Việt bị nhận nhầm tiếng: lấy phụ đề tiếng Việt, không lấy bản dịch đứng đầu danh sách.
const asked = [];
await load({ id: 'x', duration: 200, bridge: async (_, { track }) => { asked.push(track.lang); return '{"events":[{"tStartMs":1,"segs":[{"utf8":"a"}]}]}'; },
  info: { title: 'Có Chắc Yêu Là Đây', author: '', tracks: [{ lang: 'es', kind: 'asr' }, { lang: 'ar', kind: '' }, { lang: 'vi', kind: '' }] } });
assert.deepEqual(asked, ['vi']);

// Người dùng chọn hẳn một phụ đề: chỉ lấy đúng phụ đề đó, rỗng thì không tự đổi sang nguồn khác.
const chosen = (from, body) => load({ id: 'x', duration: 200, from, bridge: async (_, { track }) => { asked.push(track.id); return body; },
  info: { title: 'Bài', author: '', tracks: [{ lang: 'vi', kind: '', id: '.vi' }, { lang: 'vi', kind: 'asr', id: 'a.vi' }] } });
asked.length = 0;
assert.equal((await chosen('a.vi', '{"events":[{"tStartMs":1,"segs":[{"utf8":"a"}]}]}')).source, 'auto');
assert.equal(await chosen('.vi', ''), null);
assert.deepEqual(asked, ['a.vi', '.vi']);

const [auto] = parseJson3(JSON.stringify({ events: [{ tStartMs: 1000, dDurationMs: 9000, segs: [{ utf8: 'ab' }, { utf8: ' cd', tOffsetMs: 2000 }] }] }));
assert.deepEqual(auto, { t: 1, text: 'ab cd', words: [[1, 0], [3, 2]] });
assert.equal(progress(auto, { t: 4 }, 0.9), 0);
assert.equal(progress(auto, { t: 4 }, 2), 0.2);  // nửa từ đầu
assert.equal(progress(auto, { t: 4 }, 3.5), 0.7);
assert.equal(progress({ t: 0, end: 4, text: 'abcd' }, { t: 10 }, 2), 0.5);
assert.equal(progress({ t: 0, text: 'abcde' }, { t: 60 }, 2), 1); // không chờ hết đoạn nhạc dạo
assert.equal(progress({ t: 5, text: 'a' }, { t: 5 }, 5), 1);

// Bản chỉ có nhạc: đúng tên, đúng ca sĩ, không lẫn bản remix / cover / bài khác của cùng ca sĩ.
const one = (id, title, artist, time = '4:21') => ({ id, title, artist, time });
const songs = [one('remix', 'Nơi Này Có Anh (Remix)', 'Sơn Tùng M-TP'), one('khac', 'Nơi Này Có Anh', 'Ai Đó'), one('dung', 'Nơi Này Có Anh', 'Sơn Tùng M-TP')];
const match = (title, artist, duration = 279, list = songs) => pickSong({ title, artist, songs: list }, duration)?.id;
assert.equal(match('Nơi này có anh', 'Sơn Tùng M-TP'), 'dung');
assert.equal(match('SƠN TÙNG M-TP | NƠI NÀY CÓ ANH | OFFICIAL MUSIC VIDEO', 'Kênh Nhạc'), 'dung');
assert.equal(match('Nơi này có anh - Sơn Tùng M-TP (cover)', 'Bạn Hát'), undefined);
assert.equal(match('Nơi này có em', 'Sơn Tùng M-TP'), undefined);
assert.equal(match('Nơi này có anh', 'Sơn Tùng M-TP', 3600), undefined); // tuyển tập
assert.equal(match('Hãy Trao Cho Anh (feat. Snoop Dogg)', 'Sơn Tùng M-TP', 263, [one('a', 'Hãy Trao Cho Anh (feat. Snoop Dogg)', 'Sơn Tùng M-TP & Snoop Dogg')]), 'a');
assert.equal(pickSong(null, 200), null);
// Tắt LRCLIB thì không được gửi gì tới đó; bật thì bỏ bản gửi đùa vài chữ.
let sent = 0;
globalThis.fetch = async () => { sent += 1; return { ok: true, json: async () => [made(213, '[00:01.00]*Rickrolling*'), made(190, lrc + lrc)] }; };
const plainVideo = { id: 'x', duration: 213, bridge: async () => '', lrclib: true, from: '', info: { title: song.title, author: song.author, tracks: [], kind: 'music' } };
assert.equal(await load({ ...plainVideo, lrclib: false }), null);
assert.equal(sent, 0);
assert.notEqual((await load(plainVideo))?.lines?.[0].text, '*Rickrolling*');
assert.ok(sent > 0);

// Lời YouTube Music: bản nhạc thì tin mốc giờ; MV thì dời theo phụ đề tự động, không có gì để khớp thì chỉ hiện chữ.
const sungLines = ['một hai ba bốn', 'năm sáu bảy tám', 'chín mười hôm nay', 'em ở nơi đâu', 'anh vẫn chờ em'];
const fromApp = (isSong) => ({ song: isSong, by: 'LyricFind', lines: [{ t: 0, end: 10, text: '♪' }, ...sungLines.map((text, i) => ({ t: 10 + i * 5, end: 14 + i * 5, text }))] });
const asr = JSON.stringify({ events: sungLines.map((utf8, i) => ({ tStartMs: 30000 + i * 5000, segs: [{ utf8 }] })) });
const ask = (isSong, tracks = []) => load({ ...plainVideo, lrclib: false, info: { ...plainVideo.info, title: 'Lạ lùng', tracks },
  bridge: async (cmd) => (cmd === 'lyrics' ? fromApp(isSong) : asr) });
sent = 0;
const own = await ask(true);
assert.deepEqual([own.source, own.by, own.synced, own.lines.length, own.lines[0].t], ['music', 'LyricFind', true, 5, 10]);
assert.equal((await ask(false, [{ lang: 'vi', kind: 'asr', id: 'a.vi' }])).lines[0].t, 30);
assert.equal((await ask(false)).synced, false);
assert.equal(sent, 0);
globalThis.fetch = async () => ({ ok: true, json: async () => [] });
const words = await load({ ...plainVideo, bridge: async (cmd) => (cmd === 'lyrics' ? fromApp(false) : '') });
assert.deepEqual([words.source, words.synced, words.lines[0].text], ['music', false, 'một hai ba bốn']);

// Chạy từng từ: mượn mốc của nguồn khác dù lệch giờ và thiếu một từ; không có thì ước, không vượt sang câu sau.
const plainLines = sungLines.map((text, i) => ({ t: 10 + i * 5, text }));
const donor = sungLines.map((text, i) => ({ t: 40 + i * 5, text, words: text.split(' ').map((w, k, all) => [40 + i * 5 + k * 0.7, all.slice(0, k).join(' ').length + (k ? 1 : 0)]) }));
donor[1] = { ...donor[1], text: 'năm sáu tám', words: [[45, 0], [45.7, 4], [47.1, 8]] };
const [one1, two2] = perWord(plainLines, [donor]);
assert.deepEqual(one1.words.map(([t, c]) => [+t.toFixed(1), c]), [[10, 0], [10.7, 4], [11.4, 8], [12.1, 11]]);
assert.deepEqual(two2.words.map(([t, c]) => [+t.toFixed(1), c]), [[15, 0], [15.7, 4], [17.1, 12]]);
const guessed = perWord(plainLines);
guessed.forEach((l, i) => {
  assert.equal(l.words.length, l.text.split(' ').length);
  assert.ok(l.words.every(([t], k) => t >= l.t && (!k || t > l.words[k - 1][0]) && t < (plainLines[i + 1]?.t ?? Infinity)));
});
assert.ok(own.lines.every((l) => l.words.length > 1));
console.log('OK: lyrics');

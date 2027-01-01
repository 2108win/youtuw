#!/usr/bin/env node
/* Kiểm tra bộ phân tích lời bài hát (src/content/lyrics.js):  node tools/lyrics-test.mjs */
import assert from 'node:assert/strict';

globalThis.YTX = {};
await import('../src/content/lyrics.js');
const { progress, parseJson3, parseLrc, parseLyricsfile, searchQueries, align, pickLrc, pickSong, load } = globalThis.YTX.lyrics;

assert.deepEqual(parseLrc('[ar:X]\n[00:12.50]Một\n[00:05.00][01:05.00]Điệp khúc\n[00:20.00]'), [
  { t: 5, text: 'Điệp khúc' }, { t: 12.5, text: 'Một' }, { t: 65, text: 'Điệp khúc' }]);
assert.deepEqual(parseLrc('[offset:+500]\n[00:01.00]<00:01.00>a <00:01.50>b'), [{ t: 0.5, text: 'a b' }]);
assert.deepEqual(parseLrc(null), []);

assert.deepEqual(parseJson3(JSON.stringify({ events: [
  { tStartMs: 0 }, { tStartMs: 1360, segs: [{ utf8: '[♪♪♪]' }] }, { tStartMs: 1500, aAppend: 1, segs: [{ utf8: '\n' }] },
  { tStartMs: 18640, segs: [{ utf8: '♪ We are\n' }, { utf8: 'here ♪' }] }] })),
[{ t: 18.64, text: 'We are here' }]);
assert.deepEqual(parseJson3(''), []); // YouTube trả tệp rỗng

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
console.log('OK: lyrics');

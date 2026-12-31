// 執行：node --test dev/backend.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackend } = require('./fake-gas');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let n = 1000;
const ev = (message, user = 'U1') => ({
  type: 'message', replyToken: 'r', timestamp: Date.now(), source: { type: 'user', userId: user }, message: { id: String(++n), ...message }
});
const text = (t, user) => ev({ type: 'text', text: t }, user);
function bound() {
  const b = createBackend({ WEB_APP_URL: 'https://script.google.com/macros/s/x/exec', APP_URL: 'https://example.test/' });
  b.line(text('綁定 ' + b.props.ACCESS_KEY));
  return b;
}
const live = b => b.call('list').data.notes.filter(x => !x.deleted);

test('金鑰錯誤不能讀寫', () => {
  const b = createBackend();
  for (const key of ['wrong', '', undefined, null]) assert.equal(JSON.parse(b.post({ key, action: 'list' })).code, 'auth');
});

test('Webhook 密鑰錯誤時忽略事件', () => {
  const b = bound();
  b.post({ events: [text('偽造')] }, { hook: 'wrong' });
  assert.equal(live(b).length, 0);
});

test('只有綁定的人能記筆記，且金鑰不會存成筆記', () => {
  const b = bound();
  b.line(text('陌生人', 'U2'));
  b.line(text('綁定 ' + b.props.ACCESS_KEY));
  assert.equal(live(b).length, 0);
  assert.equal(b.props.OWNER_ID, 'U1');
});

test('LINE 文字：存檔、重送不重複、復原', () => {
  const b = bound();
  const e = text('=1+1 #算式');
  b.line(e); b.line(e);
  assert.deepEqual(live(b).map(x => [x.text, x.source]), [['=1+1 #算式', 'line']]);
  const data = b.replies.at(-1).quickReply.items[0].action.data;
  b.line({ type: 'postback', replyToken: 'r', source: { type: 'user', userId: 'U1' }, postback: { data } });
  assert.equal(live(b).length, 0);
});

test('LINE 多張圖片合併成一則並照順序', () => {
  const b = bound();
  const before = b.replies.length;
  const es = [2, 1].map(index => ev({ type: 'image', imageSet: { id: 'SET12345', index, total: 2 } }));
  es.forEach(e => b.lineContent.set(e.message.id, PNG));
  es.forEach(e => b.line(e)); b.line(es[0]);
  const [note] = live(b);
  assert.deepEqual(note.images.map(i => i.index), [1, 2]);
  assert.match(b.replies[before].text, /2 張/);
  const img = b.call('image', { id: note.id, imageKey: note.images[0].key }).data;
  assert.equal(img.data, PNG.toString('base64'));
});

test('圖片下載失敗會告知，不留下空筆記', () => {
  const b = bound();
  b.line(ev({ type: 'image' }));
  assert.match(b.replies.at(-1).text, /沒有存到/);
  assert.equal(live(b).length, 0);
});

test('今天、找、登入', () => {
  const b = bound();
  b.line(text('買牛奶')); b.line(text('寫報告'));
  b.line(text('找 牛奶'));
  assert.match(b.replies.at(-1).text, /共 1 則[\s\S]*買牛奶/);
  b.line(text('今天'));
  assert.match(b.replies.at(-1).text, /共 2 則/);
  b.line(text('登入'));
  const link = b.replies.at(-1).text.match(/#connect=(\S+)/)[1];
  assert.equal(JSON.parse(Buffer.from(link, 'base64url')).key, b.props.ACCESS_KEY);
  assert.equal(live(b).length, 2);
});

test('工具新增含圖片、修改、刪除與還原', () => {
  const b = createBackend();
  const add = { id: 'abcdefgh-1', text: '1/2', images: [{ key: 'k1', mime: 'image/png', data: PNG.toString('base64') }] };
  assert.equal(b.call('add', add).ok, true);
  b.call('add', add);
  assert.equal(live(b).length, 1);
  assert.equal(b.files.size, 1);
  b.call('patch', { id: add.id, changes: { text: '改過', pinned: true } });
  assert.deepEqual([live(b)[0].text, live(b)[0].pinned, live(b)[0].images.length], ['改過', true, 1]);
  b.call('patch', { id: add.id, changes: { deleted: true } });
  assert.equal(b.files.get('file1').trashed, true);
  b.call('patch', { id: add.id, changes: { deleted: false } });
  assert.equal(b.files.get('file1').trashed, false);
  assert.equal(live(b).length, 1);
});

test('拒絕空筆記、過長文字與非圖片檔', () => {
  const b = createBackend();
  assert.equal(b.call('add', { id: 'abcdefgh', text: ' ' }).ok, false);
  assert.equal(b.call('add', { id: 'abcdefgh', text: 'x'.repeat(20001) }).ok, false);
  assert.equal(b.call('add', { id: 'abcdefgh', images: [{ key: 'k', mime: 'image/svg+xml', data: '' }] }).ok, false);
  assert.equal(b.call('constructor').ok, false);
});

// TimeBoard 轉接測試：實際執行 TimeBoardBridge.gs，另一端接上模擬的流水筆記後端
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createBackend } = require('./fake-gas');

const PNG = Buffer.from('iVBORw0KGgo=', 'base64');
let n = 5000;
const text = (t, userId = 'U1') => ({ type: 'message', replyToken: 'r', timestamp: Date.now(), source: { type: 'user', userId }, message: { id: String(++n), type: 'text', text: t } });
const image = (userId = 'U1') => ({ ...text('', userId), message: { id: String(++n), type: 'image' } });

function setup({ hook = true, down = false } = {}) {
  const notes = createBackend({ WEB_APP_URL: 'https://script.google.com/macros/s/x/exec', APP_URL: 'https://example.test/' });
  const passed = [];
  const replies = [];
  const props = { LINE_CHANNEL_ACCESS_TOKEN: 'TB-TOKEN', ...(hook && { NOTES_HOOK_URL: 'https://x/exec?hook=' + notes.props.HOOK_KEY }) };
  const context = vm.createContext({
    console: { error() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null }) },
    UrlFetchApp: { fetch: (url, o) => {
      if (down) throw new Error('timeout ' + url);
      const content = notes.post(JSON.parse(o.payload), { hook: new URL(url).searchParams.get('hook') });
      return { getContentText: () => content };
    } },
    handleCheckinEvent_: e => { passed.push(e); },
    replyText_: (t, m) => { replies.push(m); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/TimeBoardBridge.gs'), 'utf8'), context);
  const live = () => notes.call('list').data.notes.filter(x => !x.deleted);
  const send = e => context.handleNotesEvent_(e);
  return { notes, passed, replies, live, send, bind: () => send(text('筆記 綁定 ' + notes.props.ACCESS_KEY)) };
}

test('TimeBoard 原有訊息原封不動交回', () => {
  const s = setup(); s.bind();
  const events = [...['買牛奶 明天 #生活', '打卡', '打卡 閱讀', '今天', '清單', '完成 報告', '記', '記得繳費 明天', '筆記本 週五買'].map(t => text(t)),
    { type: 'follow', replyToken: 'r', source: { type: 'user', userId: 'U1' } },
    { type: 'postback', source: { type: 'user', userId: 'U1' }, postback: { data: 'checkin:habit:1:2026-12-31:1' } },
    { ...image(), source: { type: 'group', groupId: 'G', userId: 'U1' } }];
  events.forEach(s.send);
  assert.deepEqual(s.passed, events);
  assert.equal(s.live().length, 0);
});

test('「記 …」與圖片存進流水筆記，並使用 TimeBoard 的權杖', () => {
  const s = setup(); s.bind();
  s.send(text('記 第一行\n第二行 #靈感'));
  s.send(text('記 今天'));
  s.send(text('記 綁定 abc'));
  const e = image(); s.notes.lineContent.set(e.message.id, PNG); s.send(e);
  assert.deepEqual(s.live().map(x => [x.text, x.images.length]), [['第一行\n第二行 #靈感', 0], ['今天', 0], ['綁定 abc', 0], ['', 1]]);
  assert.equal(s.passed.length, 0);
  assert.deepEqual([...new Set(s.notes.tokens)], ['Bearer TB-TOKEN']);
  const data = s.notes.replies.at(-1).quickReply.items[0].action.data;
  s.send({ type: 'postback', replyToken: 'r', source: { type: 'user', userId: 'U1' }, postback: { data } });
  assert.equal(s.live().length, 3);
});

test('「筆記」指令', () => {
  const s = setup(); s.bind();
  s.send(text('記 看牙醫'));
  s.send(text('筆記 今天')); assert.match(s.notes.replies.at(-1).text, /共 1 則/);
  s.send(text('筆記 找 牙醫')); assert.match(s.notes.replies.at(-1).text, /看牙醫/);
  s.send(text('筆記 登入')); assert.match(s.notes.replies.at(-1).text, /#connect=/);
  s.send(text('筆記')); assert.match(s.notes.replies.at(-1).text, /TimeBoard 便條/);
  assert.equal(s.live().length, 1);
});

test('TimeBoard 的其他使用者不受影響，也拿不到筆記', () => {
  const s = setup(); s.bind();
  const before = s.notes.replies.length;
  const events = [image('U2'), text('記 我的', 'U2'), text('筆記 登入', 'U2'), text('筆記 今天', 'U2')];
  events.forEach(s.send);
  assert.deepEqual(s.passed, events);
  assert.equal(s.notes.replies.length, before);
  s.send(text('筆記 綁定 wrong', 'U2'));
  assert.match(s.notes.replies.at(-1).text, /不正確/);
  assert.equal(s.notes.props.OWNER_ID, 'U1');
});

test('還沒綁定或沒填 NOTES_HOOK_URL 時照舊', () => {
  for (const s of [setup(), setup({ hook: false })]) {
    s.send(text('記 測試')); s.send(image());
    assert.equal(s.passed.length, 2);
  }
});

test('流水筆記沒回應時告知使用者', () => {
  const s = setup({ down: true });
  s.send(text('記 測試'));
  assert.match(s.replies[0], /沒有回應/);
  assert.equal(s.passed.length, 0);
});

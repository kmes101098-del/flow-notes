/**
 * 流水筆記後端（Google Apps Script，獨立專案）
 * 文字存在試算表，圖片存在雲端硬碟的私人資料夾。部署步驟見 README.md。
 *
 * 指令碼屬性：
 *   LINE_CHANNEL_ACCESS_TOKEN  只有使用獨立 LINE 帳號時才要填；和 TimeBoard 共用時由對方轉交
 *   WEB_APP_URL                部署後的 /exec 網址（手動填）
 *   APP_URL                    前端網址（手動填）
 *   ACCESS_KEY、HOOK_KEY、SHEET_ID、FOLDER_ID、OWNER_ID 由程式產生，請勿外流
 */
const HEADERS = ['ID', 'CreatedAt', 'UpdatedAt', 'Source', 'Text', 'Images', 'Pinned', 'Done', 'Deleted'];
const TZ = 'Asia/Taipei';
const MAX_TEXT = 20000;
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
let lineToken_ = '';     // TimeBoard 轉交的頻道權杖，只在這次請求使用
let shared_ = false;     // 這次請求是不是由 TimeBoard 轉來的
const GUARD = '\u200B'; // 加在文字最前面，避免「=1+1」「1/2」被試算表當成公式或日期

/* ---------- 安裝 ---------- */

/** 第一次使用時執行一次；重複執行不會覆蓋既有資料 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SHEET_ID')) {
    const book = SpreadsheetApp.create('流水筆記');
    const sheet = book.getSheets()[0];
    sheet.setName('Notes');
    sheet.getRange(1, 1, sheet.getMaxRows(), HEADERS.length).setNumberFormat('@');
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
    props.setProperty('SHEET_ID', book.getId());
  }
  if (!props.getProperty('FOLDER_ID')) {
    props.setProperty('FOLDER_ID', DriveApp.createFolder('流水筆記圖片').getId());
  }
  ['ACCESS_KEY', 'HOOK_KEY'].forEach(function (name) {
    if (!props.getProperty(name)) props.setProperty(name, newKey_());
  });
  showConnection();
}

/** 在執行記錄顯示連線資訊 */
function showConnection() {
  const url = prop_('WEB_APP_URL');
  if (!url) {
    console.log('已準備好。請先部署成網頁應用程式，把 /exec 網址填入指令碼屬性 WEB_APP_URL，再執行 showConnection。');
    return;
  }
  console.log([
    'LINE Webhook URL：' + url + '?hook=' + prop_('HOOK_KEY'),
    '　和 TimeBoard 共用 LINE 帳號時，改填到 TimeBoard 的指令碼屬性 NOTES_HOOK_URL',
    '在 LINE 傳給機器人：筆記 綁定 ' + prop_('ACCESS_KEY') + '（獨立帳號時不用加「筆記」）',
    '後端網址：' + url,
    '存取金鑰：' + prop_('ACCESS_KEY'),
    prop_('APP_URL') ? '一鍵連線：' + connectLink_() : '（填入 APP_URL 後會顯示一鍵連線連結）'
  ].join('\n'));
}

/** 金鑰外流時執行：舊裝置會全部登出，LINE Webhook URL 也要重新填 */
function resetKeys() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('ACCESS_KEY', newKey_());
  props.setProperty('HOOK_KEY', newKey_());
  showConnection();
}

function newKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
}

function prop_(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || '';
}

function connectLink_() {
  const data = JSON.stringify({ url: prop_('WEB_APP_URL'), key: prop_('ACCESS_KEY') });
  return prop_('APP_URL') + '#connect=' + Utilities.base64EncodeWebSafe(data).replace(/=+$/, '');
}

/* ---------- 入口 ---------- */

function doGet() {
  return json_({ ok: true, service: 'flow-notes' });
}

function doPost(e) {
  // Apps Script 讀不到 LINE 的簽章標頭，改用網址中的密鑰確認來源
  const hook = e && e.parameter && e.parameter.hook;
  if (hook) {
    if (prop_('HOOK_KEY') && hook === prop_('HOOK_KEY')) {
      const payload = JSON.parse(e.postData.contents);
      const events = payload.events || [];
      if (payload.forward) {
        lineToken_ = payload.token || '';
        shared_ = true;
        // 共用帳號的其他使用者交回 TimeBoard 處理
        if (!events.every(isMine_)) return json_({ handled: false });
      }
      events.forEach(function (event) {
        try {
          handleLine_(event);
        } catch (err) {
          console.error(err.stack || err);
          reply_(event.replyToken, '⚠️ 這則沒有存到，請再傳一次。');
        }
      });
      if (payload.forward) return json_({ handled: true });
    }
    return HtmlService.createHtmlOutput('ok'); // ContentService 會轉址，LINE 會判定失敗
  }

  try {
    const body = JSON.parse(e.postData.contents);
    if (!prop_('ACCESS_KEY') || body.key !== prop_('ACCESS_KEY')) return json_({ ok: false, code: 'auth', error: '存取金鑰不正確' });
    const action = Object.prototype.hasOwnProperty.call(ACTIONS, body.action) && ACTIONS[body.action];
    if (!action) throw new Error('不支援的動作');
    return json_({ ok: true, data: action(body) });
  } catch (err) {
    console.error(err.stack || err);
    return json_({ ok: false, code: 'error', error: err.message || String(err) });
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

const ACTIONS = {
  /** 回傳 since 之後有變動的筆記（含已刪除，讓其他裝置同步移除） */
  list: function (body) {
    const now = Date.now();
    const since = body.since || '';
    return {
      notes: readNotes_().filter(function (n) { return n.updatedAt > since; }),
      // 往回重疊兩分鐘，避免漏掉正在寫入的筆記；重複收到同一筆沒有影響
      cursor: new Date(now - 120000).toISOString()
    };
  },
  add: function (body) {
    return addNote_({
      id: body.id, text: body.text, createdAt: body.createdAt, source: 'app',
      pinned: body.pinned, done: body.done, images: body.images
    });
  },
  patch: function (body) {
    return patchNote_(body.id, body.changes || {});
  },
  image: function (body) {
    const note = readNotes_().find(function (n) { return n.id === body.id; });
    const image = note && note.images.find(function (i) { return i.key === body.imageKey; });
    if (!image) throw new Error('找不到圖片');
    const blob = DriveApp.getFileById(image.fileId).getBlob();
    return { mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
  }
};

/* ---------- 資料 ---------- */

function sheet_() {
  return SpreadsheetApp.openById(prop_('SHEET_ID')).getSheetByName('Notes');
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** 依試算表順序回傳所有筆記；row 是列號 */
function readNotes_() {
  return sheet_().getDataRange().getValues().slice(1).map(function (r, i) {
    return {
      row: i + 2,
      id: String(r[0]), createdAt: iso_(r[1]), updatedAt: iso_(r[2]), source: String(r[3]),
      text: String(r[4]).replace(GUARD, ''),
      images: r[5] ? JSON.parse(r[5]) : [],
      pinned: flag_(r[6]), done: flag_(r[7]), deleted: flag_(r[8])
    };
  }).filter(function (n) { return n.id; });
}

function iso_(v) { return v instanceof Date ? v.toISOString() : String(v); }
function flag_(v) { return String(v) === '1'; }

function writeNote_(note) {
  const sheet = sheet_();
  const row = note.row || sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 200);
  note.updatedAt = new Date().toISOString();
  sheet.getRange(row, 1, 1, HEADERS.length).setNumberFormat('@').setValues([[
    note.id, note.createdAt, note.updatedAt, note.source, GUARD + note.text,
    note.images.length ? JSON.stringify(note.images) : '',
    note.pinned ? '1' : '0', note.done ? '1' : '0', note.deleted ? '1' : '0'
  ]]);
  note.row = row;
  return note;
}

function cleanText_(text) {
  const value = String(text || '').trim();
  if (value.length > MAX_TEXT) throw new Error('文字太長，上限 ' + MAX_TEXT + ' 字');
  return value;
}

function saveImage_(key, blob) {
  if (blob.getBytes().length > MAX_IMAGE_BYTES) throw new Error('圖片太大');
  const file = DriveApp.getFolderById(prop_('FOLDER_ID')).createFile(blob.setName(key));
  return { key: key, fileId: file.getId() };
}

/** 相同 ID 只會新增一次，所以重送不會產生重複筆記 */
function addNote_(input) {
  if (!/^[\w-]{8,80}$/.test(String(input.id))) throw new Error('筆記 ID 不正確');
  const text = cleanText_(input.text);
  const images = input.images || [];
  if (!text && !images.length) throw new Error('筆記是空的');
  if (images.length > MAX_IMAGES) throw new Error('一則最多 ' + MAX_IMAGES + ' 張圖片');
  images.forEach(function (i) {
    if (!/^image\/(jpeg|png|gif|webp)$/.test(i.mime)) throw new Error('不支援的圖片格式');
    if (!/^[\w-]{1,80}$/.test(String(i.key))) throw new Error('圖片 ID 不正確');
  });
  return withLock_(function () {
    const existing = readNotes_().find(function (n) { return n.id === input.id; });
    if (existing) return existing;
    const created = new Date(input.createdAt || Date.now());
    return writeNote_({
      id: input.id,
      createdAt: (isNaN(created) ? new Date() : created).toISOString(),
      source: input.source, text: text,
      images: images.map(function (i) {
        return saveImage_(i.key, Utilities.newBlob(Utilities.base64Decode(i.data), i.mime, i.key));
      }),
      pinned: Boolean(input.pinned), done: Boolean(input.done), deleted: false
    });
  });
}

function patchNote_(id, changes) {
  return withLock_(function () {
    const note = readNotes_().find(function (n) { return n.id === id; });
    if (!note) throw new Error('找不到筆記');
    if ('text' in changes) {
      note.text = cleanText_(changes.text);
      if (!note.text && !note.images.length) throw new Error('筆記是空的');
    }
    ['pinned', 'done'].forEach(function (k) { if (k in changes) note[k] = Boolean(changes[k]); });
    if ('deleted' in changes && note.deleted !== Boolean(changes.deleted)) {
      note.deleted = Boolean(changes.deleted);
      // 圖片移到雲端硬碟垃圾桶，30 天內可救回
      note.images.forEach(function (i) {
        try { DriveApp.getFileById(i.fileId).setTrashed(note.deleted); } catch (err) { console.warn(String(err)); }
      });
    }
    return writeNote_(note);
  });
}

/* ---------- LINE ---------- */

function token_() { return lineToken_ || prop_('LINE_CHANNEL_ACCESS_TOKEN'); }

/** 主人的訊息，或任何人的綁定指令 */
function isMine_(event) {
  const text = event.message && event.message.type === 'text' ? event.message.text.trim() : '';
  return Boolean(prop_('OWNER_ID')) && event.source.userId === prop_('OWNER_ID') ||
    !event.noteOnly && /^綁定(\s|$)/.test(text);
}

function handleLine_(event) {
  const userId = event.source && event.source.type === 'user' && event.source.userId;
  if (!userId) return;
  const message = event.type === 'message' ? event.message : null;
  const text = message && message.type === 'text' ? message.text.trim() : '';

  if (userId !== prop_('OWNER_ID')) {
    const bind = text.match(/^綁定\s*(\S+)$/);
    if (bind && prop_('ACCESS_KEY') && bind[1] === prop_('ACCESS_KEY')) {
      PropertiesService.getScriptProperties().setProperty('OWNER_ID', userId);
      return reply_(event.replyToken, '✅ 綁定完成！\n\n' + helpText_());
    }
    return reply_(event.replyToken, shared_ ? '存取金鑰不正確。' : '這是私人筆記機器人。主人請傳「綁定 存取金鑰」。');
  }

  if (event.type === 'postback') {
    const undo = String(event.postback.data).match(/^undo:([\w-]+)$/);
    if (!undo) return;
    patchNote_(undo[1], { deleted: true });
    return reply_(event.replyToken, '↩️ 已刪除剛才那則');
  }
  if (!message) return;
  if (message.type === 'image') return lineImage_(event, message);
  if (message.type !== 'text') return reply_(event.replyToken, '目前只能記文字和圖片。');

  // 別把金鑰存成筆記
  if (text.indexOf(prop_('ACCESS_KEY')) >= 0 || !event.noteOnly && /^綁定(\s|$)/.test(text)) return reply_(event.replyToken, '已經綁定了。');
  if (event.noteOnly) return lineText_(event, message);
  if (/^(說明|help)$/i.test(text)) return reply_(event.replyToken, helpText_());
  if (text === '登入') {
    return reply_(event.replyToken, prop_('APP_URL') && prop_('WEB_APP_URL')
      ? '在要使用的裝置開啟（請勿轉傳，拿到的人就能看你的筆記）：\n' + connectLink_()
      : '請先在指令碼屬性填入 APP_URL 和 WEB_APP_URL。');
  }
  if (text === '今天') {
    const today = day_(new Date());
    return reply_(event.replyToken, digest_('今天', liveNotes_().filter(function (n) { return day_(new Date(n.createdAt)) === today; })));
  }
  const find = text.match(/^找\s+(.+)$/);
  if (find) {
    const word = find[1].toLowerCase();
    return reply_(event.replyToken, digest_('「' + find[1] + '」', liveNotes_().filter(function (n) {
      return n.text.toLowerCase().indexOf(word) >= 0;
    })));
  }

  lineText_(event, message);
}

function lineText_(event, message) {
  const id = 'line-' + message.id;
  addNote_({ id: id, text: message.text, createdAt: event.timestamp, source: 'line' });
  reply_(event.replyToken, '✓ 已記下', id);
}

/** 一次傳多張圖片時，LINE 會分開送出；用 imageSet 合併成同一則筆記 */
function lineImage_(event, message) {
  const set = message.imageSet;
  const id = set ? 'lineset-' + set.id : 'line-' + message.id;
  const res = UrlFetchApp.fetch('https://api-data.line.me/v2/bot/message/' + message.id + '/content', {
    headers: { Authorization: 'Bearer ' + token_() }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('LINE 圖片下載失敗：' + res.getResponseCode());

  const note = withLock_(function () {
    const existing = readNotes_().find(function (n) { return n.id === id; });
    const target = existing || {
      id: id, createdAt: new Date(event.timestamp).toISOString(), source: 'line', text: '', images: [],
      pinned: false, done: false, deleted: false
    };
    if (target.images.some(function (i) { return i.key === message.id; })) return target;
    const image = saveImage_(message.id, res.getBlob());
    if (set) image.index = set.index;
    target.images.push(image);
    target.images.sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
    return writeNote_(target);
  });
  if (!set || !set.total || note.images.length >= set.total) {
    reply_(event.replyToken, '✓ 已存 ' + note.images.length + ' 張圖片', id);
  }
}

function liveNotes_() {
  return readNotes_().filter(function (n) { return !n.deleted; })
    .sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
}

function day_(date) { return Utilities.formatDate(date, TZ, 'yyyy-MM-dd'); }

function digest_(title, notes) {
  if (!notes.length) return title + '沒有筆記。';
  const lines = notes.slice(0, 15).map(function (n) {
    const text = n.text.replace(/\s+/g, ' ');
    return Utilities.formatDate(new Date(n.createdAt), TZ, 'M/d HH:mm') + '　' +
      (n.images.length ? '🖼' + n.images.length + ' ' : '') + (text.length > 80 ? text.slice(0, 80) + '…' : text);
  });
  if (notes.length > 15) lines.push('…還有 ' + (notes.length - 15) + ' 則，請開啟流水筆記查看');
  return title + '共 ' + notes.length + ' 則\n\n' + lines.join('\n');
}

function helpText_() {
  if (shared_) {
    return ['流水筆記：直接傳圖片，或傳「記 內容」。', '', '記 靈感 #標籤　記一則並分類', '記 待辦 買牛奶　記成可勾選的待辦',
      '筆記 今天　列出今天的筆記', '筆記 找 關鍵字　搜尋', '筆記 登入　取得手機／電腦的連線連結', '', '其他文字照舊建立 TimeBoard 便條。'].join('\n');
  }
  return ['直接傳文字或圖片就會記下來。', '', '#標籤　自動分類', '待辦 買牛奶　記成待辦事項',
    '今天　列出今天的筆記', '找 關鍵字　搜尋', '登入　取得手機／電腦的連線連結'].join('\n');
}

/** 使用回覆訊息，不佔推播額度；回覆失敗不影響已存的筆記 */
function reply_(replyToken, text, undoId) {
  if (!replyToken) return;
  const message = { type: 'text', text: text.slice(0, 4900) };
  if (undoId) {
    message.quickReply = { items: [{ type: 'action', action: { type: 'postback', label: '復原', data: 'undo:' + undoId } }] };
  }
  try {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + token_() },
      payload: JSON.stringify({ replyToken: replyToken, messages: [message] })
    });
    if (res.getResponseCode() !== 200) console.warn('LINE 回覆失敗：' + res.getContentText());
  } catch (err) {
    console.warn('LINE 回覆失敗：' + err);
  }
}

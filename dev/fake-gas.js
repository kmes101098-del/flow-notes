// 在 Node 裡模擬 Apps Script 服務，直接執行正式的 Code.gs（只供本機測試，資料存在記憶體）
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function createBackend(initialProps = {}) {
  const props = { ...initialProps };
  const files = new Map();
  const rows = [];
  const replies = [];
  const tokens = []; // 呼叫 LINE 時用的權杖
  const lineContent = new Map(); // 訊息 ID → Buffer
  let seq = 0;

  const makeBlob = (bytes, mime, name) => ({
    getBytes: () => bytes, getContentType: () => mime,
    setName(n) { name = n; return this; }, getName: () => name
  });
  const sheet = {
    setName() {}, setFrozenRows() {}, getMaxRows: () => 1000, insertRowsAfter() {},
    getLastRow: () => rows.length,
    getDataRange: () => ({ getValues: () => rows.map(r => [...r]) }),
    getRange: (row, col) => ({
      setNumberFormat() { return this; },
      setValues(v) {
        v.forEach((cells, i) => {
          if (cells.some(c => /^[=+]/.test(String(c)))) throw new Error('會被試算表當成公式');
          rows[row - 1 + i] = [...cells];
        });
        return this;
      }
    })
  };
  const book = { getId: () => 'sheet', getSheets: () => [sheet], getSheetByName: () => sheet };
  const response = (code, body, mime) => ({
    getResponseCode: () => code, getContentText: () => String(body), getBlob: () => makeBlob(body, mime, 'blob')
  });
  const output = content => ({ content, setMimeType() { return this; } });

  const services = {
    console: { log() {}, warn: console.warn, error() {} },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }
    }) },
    SpreadsheetApp: { create: () => book, openById: () => book, flush() {} },
    DriveApp: {
      createFolder: () => ({ getId: () => 'folder' }),
      getFolderById: () => ({ createFile: blob => {
        const id = 'file' + (++seq);
        files.set(id, { blob, trashed: false });
        return { getId: () => id };
      } }),
      getFileById: id => ({ getBlob: () => files.get(id).blob, setTrashed: t => { files.get(id).trashed = t; } })
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { createTextOutput: output, MimeType: { JSON: 'json' } },
    HtmlService: { createHtmlOutput: output },
    Utilities: {
      getUuid: () => require('crypto').randomUUID(),
      base64Encode: b => Buffer.from(b).toString('base64'),
      base64Decode: s => Buffer.from(s, 'base64'),
      base64EncodeWebSafe: s => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      newBlob: makeBlob,
      formatDate: (d, tz, f) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
          timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        }).formatToParts(d).map(x => [x.type, x.value]));
        return f === 'yyyy-MM-dd' ? `${p.year}-${p.month}-${p.day}` : `${+p.month}/${+p.day} ${p.hour}:${p.minute}`;
      }
    },
    UrlFetchApp: { fetch: (url, opt) => {
      tokens.push(opt.headers.Authorization);
      const m = url.match(/message\/(\w+)\/content$/);
      if (m) return lineContent.has(m[1]) ? response(200, lineContent.get(m[1]), 'image/png') : response(404, 'not found');
      replies.push(JSON.parse(opt.payload).messages[0]);
      return response(200, '{}');
    } }
  };
  const code = new vm.Script(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'));
  // 每次請求都重新載入，和 Apps Script 一樣不會保留全域變數
  const load = () => { const context = vm.createContext({ ...services }); code.runInContext(context); return context; };
  load().setup();

  return {
    props, files, rows, replies, tokens, lineContent,
    post: (body, parameter = {}) => load().doPost({ parameter, postData: { contents: JSON.stringify(body) } }).content,
    call(action, body = {}) { return JSON.parse(this.post({ key: props.ACCESS_KEY, action, ...body })); },
    line(event) { return this.post({ events: [event] }, { hook: props.HOOK_KEY }); }
  };
}

module.exports = { createBackend };

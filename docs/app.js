'use strict';
/* 流水筆記前端：先寫進這台裝置（IndexedDB），再把待送清單同步到後端，所以離線也能記。 */

const $ = id => document.getElementById(id);
const MAX_IMAGES = 10;
const IMAGE_EDGE = 2000;
const PAGE = 150;
const TODO = /^(?:待辦|todo|\[ ?\])[\s:：]+/i;
const TOKEN = /(https?:\/\/[^\s<>"'，。、）」]+)|(?<![\w#/])#([\p{L}\p{N}_-]+)/gu;
const FILTERS = { all: '全部', todo: '待辦', image: '圖片', link: '連結', pinned: '釘選' };

/* ---------- 本機資料庫 ---------- */

const db = new Promise((resolve, reject) => {
  const open = indexedDB.open('flow-notes', 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore('notes', { keyPath: 'id' });
    open.result.createObjectStore('images');
    open.result.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
    open.result.createObjectStore('meta');
  };
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});

/** 在同一個交易裡執行 fn；fn 回傳的 IDBRequest 結果就是回傳值 */
async function tx(stores, mode, fn) {
  const t = (await db).transaction(stores, mode);
  const request = fn(...[].concat(stores).map(s => t.objectStore(s)));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(request && request.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}
const get = (store, key) => tx(store, 'readonly', s => s.get(key));
const all = store => tx(store, 'readonly', s => s.getAll());

/* ---------- 狀態 ---------- */

const notes = new Map();
let pending = new Set();   // 還有變更沒送出的筆記 ID
let connection = null;     // { url, key }
let draft = [];            // 尚未送出的圖片 [{ key, blob, url }]
let filter = 'all';
let tag = '';
let limit = PAGE;
let editing = null;
let syncState = 'idle';    // idle | busy | offline | auth | error
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('flow-notes') : null;

const isTodo = n => TODO.test(n.text);
const tagsOf = n => [...n.text.matchAll(TOKEN)].filter(m => m[2]).map(m => m[2]);
const newId = () => ([...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''));

async function loadLocal() {
  const [list, outbox] = await Promise.all([all('notes'), all('outbox')]);
  notes.clear();
  list.forEach(n => notes.set(n.id, n));
  pending = new Set(outbox.map(o => o.id));
}

/* ---------- 新增與修改 ---------- */

async function addNote(text, images) {
  const note = {
    id: newId(), createdAt: new Date().toISOString(), updatedAt: '', source: 'app', text,
    images: images.map(i => ({ key: i.key })), pinned: false, done: false, deleted: false
  };
  await tx(['notes', 'images', 'outbox'], 'readwrite', (n, i, o) => {
    n.put(note);
    images.forEach(x => i.put(x.blob, note.id + '/' + x.key));
    o.add({ id: note.id, action: 'add' });
  });
  notes.set(note.id, note);
  changed(note.id);
}

async function patchNote(id, changes) {
  const note = { ...notes.get(id), ...changes };
  await tx(['notes', 'outbox'], 'readwrite', (n, o) => {
    n.put(note);
    o.add({ id, action: 'patch', changes });
  });
  notes.set(id, note);
  changed(id);
}

function changed(id) {
  pending.add(id);
  render();
  channel?.postMessage('changed');
  sync();
}

/* ---------- 同步 ---------- */

async function api(action, body = {}, target = connection) {
  // 不設 Content-Type，瀏覽器會用 text/plain，Apps Script 才不需要 CORS 預檢
  const res = await fetch(target.url, { method: 'POST', body: JSON.stringify({ key: target.key, action, ...body }) });
  if (!res.ok) throw new Error('伺服器回應 ' + res.status);
  let result;
  try { result = await res.json(); } catch { throw new Error('後端沒有正確回應，請確認部署的存取權是「任何人」'); }
  if (!result.ok) throw Object.assign(new Error(result.error), { code: result.code });
  return result.data;
}

let syncing = false;
let again = false;
async function sync() {
  if (!connection) return showStatus();
  if (syncing) { again = true; return; }
  syncing = true;
  setState('busy');
  try {
    // 開多個分頁時，一次只讓一個分頁同步
    if (navigator.locks) await navigator.locks.request('flow-notes-sync', syncOnce);
    else await syncOnce();
  } catch (err) {
    console.warn(err);
    setState(err.code === 'auth' ? 'auth' : err instanceof TypeError ? 'offline' : 'error', err.message);
  }
  syncing = false;
  if (again) { again = false; sync(); }
}

async function syncOnce() {
  const target = connection;
  if (!target) return;
  const failed = new Map();
  let sent = 0;
  for (const op of await all('outbox')) {
    if (failed.has(op.id)) continue; // 同一則的後續修改要等前面成功
    try {
      if (op.action === 'add') {
        // 送出建立當下的內容；之後的修改另外排在後面
        const note = await get('notes', op.id);
        const images = [];
        for (const i of note.images) {
          const blob = await get('images', op.id + '/' + i.key);
          if (blob) images.push({ key: i.key, mime: blob.type, data: await toBase64(blob) });
        }
        await api('add', { id: note.id, text: note.text, createdAt: note.createdAt, images }, target);
      } else {
        await api('patch', { id: op.id, changes: op.changes }, target);
      }
      await tx('outbox', 'readwrite', s => s.delete(op.seq));
      sent++;
    } catch (err) {
      if (err.code !== 'error') throw err; // 斷線或金鑰錯誤：整批稍後再試
      failed.set(op.id, err.message);
    }
  }

  const { notes: incoming, cursor } = await api('list', { since: await get('meta', 'cursor') }, target);
  if (connection !== target) return; // 同步途中登出或換了後端
  await tx(['notes', 'outbox', 'meta'], 'readwrite', (n, o, m) => {
    const request = o.getAll();
    request.onsuccess = () => {
      const waiting = new Set(request.result.map(x => x.id));
      incoming.forEach(({ row, ...note }) => { if (!waiting.has(note.id)) n.put(note); });
      m.put(cursor, 'cursor');
    };
  });
  // 沒有變動就不重畫，避免每次輪詢都讓圖片閃爍、焦點跑掉
  if (sent || incoming.some(n => notes.get(n.id)?.updatedAt !== n.updatedAt)) {
    await loadLocal();
    channel?.postMessage('changed');
    render();
  }
  if (failed.size) setState('error', [...failed.values()][0]);
  else setState('idle');
}

function setState(state, detail = '') {
  syncState = state;
  showStatus(detail);
}

function showStatus(detail = '') {
  const label = !connection ? '尚未連線'
    : { busy: '同步中', offline: '離線', auth: '金鑰失效', error: '同步失敗', idle: '已同步' }[syncState];
  $('status').textContent = label;
  $('status').classList.toggle('warn', !connection || ['auth', 'error', 'offline'].includes(syncState));
  const count = pending.size ? `有 ${pending.size} 則等待同步。` : '';
  $('settings-state').textContent = !connection
    ? '尚未連線，筆記只存在這台裝置。連線後會同步到手機、電腦和 LINE。'
    : { busy: '正在同步…', offline: '目前離線，連上網路後會自動同步。', auth: '存取金鑰不正確，請重新連線。',
        error: '同步失敗：' + detail, idle: '已和後端同步。' }[syncState] + count;
}

const toBase64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/* ---------- 圖片 ---------- */

/** 縮到長邊 2000 px 再存，節省流量；GIF 保留原檔以免失去動畫 */
async function shrink(file) {
  if (file.type === 'image/gif' && file.size < 8e6) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 1e6 && /^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // JPEG 沒有透明，避免變成黑底
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
  if (!blob) throw new Error('無法轉換圖片');
  return blob;
}

async function attach(files) {
  for (const file of files) {
    if (!file.type.startsWith('image/')) { toast('只支援圖片檔'); continue; }
    if (draft.length >= MAX_IMAGES) { toast(`一則最多 ${MAX_IMAGES} 張圖片`); break; }
    try {
      const blob = await shrink(file);
      draft.push({ key: newId(), blob, url: URL.createObjectURL(blob) });
    } catch (err) {
      console.warn(err);
      toast('無法讀取這張圖片，請改用 JPG 或 PNG');
    }
  }
  drawDraft();
}

function drawDraft() {
  $('previews').hidden = !draft.length;
  $('previews').replaceChildren(...draft.map((d, i) => el('button', {
    type: 'button', ariaLabel: `移除第 ${i + 1} 張圖片`,
    onclick: () => { URL.revokeObjectURL(d.url); draft.splice(draft.indexOf(d), 1); drawDraft(); }
  }, el('img', { src: d.url, alt: '' }))));
  $('send').disabled = !$('text').value.trim() && !draft.length;
}

const urls = new Map(); // 圖片路徑 → 載入中的 Promise
function imageUrl(note, key) {
  const path = note.id + '/' + key;
  if (!urls.has(path)) {
    const load = (async () => {
      let blob = await get('images', path);
      if (!blob) {
        if (!connection) throw new Error('尚未連線');
        const { mime, data } = await api('image', { id: note.id, imageKey: key });
        blob = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: mime });
        await tx('images', 'readwrite', s => s.put(blob, path));
      }
      return URL.createObjectURL(blob);
    })();
    load.catch(() => urls.delete(path));
    urls.set(path, load);
  }
  return urls.get(path);
}

const seen = new IntersectionObserver(entries => entries.forEach(e => {
  if (e.isIntersecting) { seen.unobserve(e.target); e.target.load(); }
}), { rootMargin: '300px' });

function photo(note, image, index) {
  const button = el('button', { type: 'button', ariaLabel: `放大第 ${index + 1} 張圖片` }, '載入中');
  let url = '';
  button.load = async () => {
    try {
      url = await imageUrl(note, image.key);
      button.replaceChildren(el('img', { src: url, alt: '' }));
    } catch {
      button.textContent = '載入失敗，點一下重試';
    }
  };
  button.onclick = () => {
    if (!url) return button.load();
    $('viewer').querySelector('img').src = url;
    $('viewer').showModal();
  };
  seen.observe(button);
  return button;
}

/* ---------- 畫面 ---------- */

function el(name, props = {}, ...children) {
  const node = Object.assign(document.createElement(name), props);
  node.append(...children);
  return node;
}

function visibleNotes() {
  const words = $('search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return [...notes.values()].filter(n => {
    if (n.deleted) return false;
    if (tag && !tagsOf(n).includes(tag)) return false;
    if (filter === 'todo' && !(isTodo(n) && !n.done)) return false;
    if (filter === 'image' && !n.images.length) return false;
    if (filter === 'link' && !/https?:\/\//.test(n.text)) return false;
    if (filter === 'pinned' && !n.pinned) return false;
    return words.every(w => n.text.toLowerCase().includes(w));
  }).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function dayLabel(date) {
  const start = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((start(new Date()) - start(date)) / 864e5);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  const full = date.toLocaleDateString('zh-TW', { year, month: 'long', day: 'numeric', weekday: 'short' });
  return diff === 0 ? `今天　${full}` : diff === 1 ? `昨天　${full}` : full;
}

function render() {
  drawFilters();
  showStatus();
  if (editing) return; // 編輯中不重畫，避免打到一半的字消失
  const list = visibleNotes();
  const groups = new Map();
  list.slice(0, limit).forEach(n => {
    const label = dayLabel(new Date(n.createdAt));
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(n);
  });
  seen.disconnect();
  $('stream').replaceChildren(...[...groups].flatMap(([label, items]) => [
    el('h2', { className: 'day' }, label), ...items.map(noteView)
  ]));
  if (list.length > limit) {
    $('stream').append(el('button', { className: 'more', onclick: () => { limit += PAGE; render(); } }, '顯示更早的筆記'));
  }
  $('empty').hidden = list.length > 0;
  $('empty').textContent = filter !== 'all' || tag || $('search').value.trim()
    ? '沒有符合的筆記。'
    : '還沒有筆記。\n在上面寫下第一則，加 #標籤 會自動分類。';
}

function drawFilters() {
  const count = new Map();
  notes.forEach(n => { if (!n.deleted) new Set(tagsOf(n)).forEach(t => count.set(t, (count.get(t) || 0) + 1)); });
  if (tag && !count.has(tag)) tag = '';
  const chip = (label, on, onclick) => {
    const b = el('button', { type: 'button', onclick: () => { onclick(); limit = PAGE; render(); } }, label);
    b.setAttribute('aria-pressed', on);
    return b;
  };
  const left = $('filters').scrollLeft;
  $('filters').replaceChildren(
    ...Object.entries(FILTERS).map(([k, v]) => chip(v, filter === k, () => { filter = k; if (k === 'all') tag = ''; })),
    ...[...count].sort((a, b) => b[1] - a[1]).map(([t, c]) => chip(`#${t} ${c}`, tag === t, () => { tag = tag === t ? '' : t; }))
  );
  $('filters').scrollLeft = left;
}

function noteView(n) {
  const body = el('div', { className: 'body' });
  const article = el('article', { className: `${n.pinned ? 'pinned' : ''} ${n.done && isTodo(n) ? 'done' : ''}` },
    el('div', { className: 'when' },
      new Date(n.createdAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }),
      ...(n.source === 'line' ? [el('small', {}, 'LINE')] : [])),
    body);

  if (n.text) {
    const text = el('div', { className: 'text' }, ...richText(isTodo(n) ? n.text.replace(TODO, '') : n.text));
    if (isTodo(n)) {
      body.append(el('div', { className: 'task' },
        el('input', { type: 'checkbox', checked: n.done, ariaLabel: '完成', onchange: e => patchNote(n.id, { done: e.target.checked }) }), text));
    } else body.append(text);
  }
  if (n.images.length) body.append(el('div', { className: 'photos' }, ...n.images.map((i, x) => photo(n, i, x))));

  const row = el('div', { className: 'row' },
    el('button', { type: 'button', onclick: () => patchNote(n.id, { pinned: !n.pinned }) }, n.pinned ? '取消釘選' : '釘選'),
    el('button', { type: 'button', onclick: () => edit(n, body) }, '編輯'),
    ...(n.text ? [el('button', { type: 'button', onclick: () => copy(n.text) }, '複製')] : []),
    el('button', { type: 'button', onclick: () => remove(n) }, '刪除'));
  if (connection && pending.has(n.id)) row.append(el('span', { className: 'unsent' }, '待同步'));
  body.append(row);
  return article;
}

/** 把網址、#標籤、搜尋字變成可點或標示的節點；全程不用 innerHTML */
function richText(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    out.push(...highlight(text.slice(at, m.index)));
    out.push(m[1]
      ? el('a', { href: m[1], target: '_blank', rel: 'noopener noreferrer' }, m[1])
      : el('button', { type: 'button', className: 'tag', onclick: () => { tag = m[2]; render(); } }, '#' + m[2]));
    at = m.index + m[0].length;
  }
  return out.concat(highlight(text.slice(at)));
}

function highlight(text) {
  const words = $('search').value.trim().split(/\s+/).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return [text];
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) => (i % 2 ? el('mark', {}, part) : part));
}

function edit(n, body) {
  if (editing) return toast('請先儲存或取消正在編輯的筆記');
  editing = n.id;
  const area = el('textarea', { value: n.text, maxLength: 20000, ariaLabel: '編輯筆記' });
  const close = () => { editing = null; render(); };
  const save = async () => {
    const text = area.value.trim();
    if (!text && !n.images.length) return toast('筆記不能是空的');
    editing = null;
    if (text !== n.text) await patchNote(n.id, { text }); else render();
  };
  area.onkeydown = e => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
  };
  area.oninput = () => grow(area);
  body.replaceChildren(el('div', { className: 'edit' }, area, el('div', { className: 'actions' },
    el('button', { type: 'button', className: 'primary', onclick: save }, '儲存'),
    el('button', { type: 'button', onclick: close }, '取消'))));
  grow(area);
  area.focus();
}

async function remove(n) {
  await patchNote(n.id, { deleted: true });
  toast('已刪除', '復原', () => patchNote(n.id, { deleted: false }));
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('已複製'); } catch { toast('無法複製，請手動選取'); }
}

let toastTimer;
function toast(message, action, run) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(message);
  if (action) $('toast').append(el('button', { type: 'button', onclick: () => { $('toast').hidden = true; run(); } }, action));
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, action ? 7000 : 3000);
}

function grow(area) {
  area.style.height = 'auto';
  area.style.height = area.scrollHeight + 2 + 'px';
}

/* ---------- 輸入區 ---------- */

$('text').oninput = () => {
  grow($('text'));
  $('todo').setAttribute('aria-pressed', TODO.test($('text').value));
  localStorage.setItem('flow-notes-draft', $('text').value);
  drawDraft();
};
$('text').onkeydown = e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('composer').requestSubmit(); }
};
$('todo').onclick = () => {
  const value = $('text').value;
  $('text').value = TODO.test(value) ? value.replace(TODO, '') : '待辦 ' + value;
  $('text').oninput();
  $('text').focus();
};
$('pick').onclick = () => $('file').click();
$('file').onchange = async () => { const files = [...$('file').files]; $('file').value = ''; await attach(files); };

$('composer').onsubmit = async e => {
  e.preventDefault();
  const text = $('text').value.trim();
  const images = draft;
  if (!text && !images.length) return;
  draft = [];
  $('text').value = '';
  $('text').oninput();
  // 清掉篩選，剛記下的筆記才看得到
  filter = 'all'; tag = ''; $('search').value = '';
  try {
    await addNote(text, images);
    images.forEach(i => URL.revokeObjectURL(i.url));
  } catch (err) {
    console.error(err);
    draft = images;
    $('text').value = text;
    $('text').oninput();
    toast('這台裝置存不下，內容已保留在輸入框');
  }
};

document.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  if (!files.length || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  attach(files);
});
document.addEventListener('dragover', e => { e.preventDefault(); $('composer').classList.add('drop'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('composer').classList.remove('drop'); });
document.addEventListener('drop', e => {
  e.preventDefault();
  $('composer').classList.remove('drop');
  if (e.dataTransfer.files.length) attach([...e.dataTransfer.files]);
});
$('search').oninput = () => { limit = PAGE; render(); };

/* ---------- 連線與備份 ---------- */

function readLink(value) {
  const m = value.match(/#connect=([\w-]+)/);
  if (!m) return null;
  try {
    const { url, key } = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
    return { url: String(url), key: String(key) };
  } catch { return null; }
}

/** 只接受 Apps Script 網址，避免偽造的登入連結把筆記送到別處 */
function validUrl(value) {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1'].includes(location.hostname) && url.origin === location.origin;
    return local || (url.origin === 'https://script.google.com' && /^\/macros\/.+\/exec$/.test(url.pathname));
  } catch { return false; }
}

function openSettings(link) {
  $('api-url').value = link?.url || connection?.url || '';
  $('api-key').value = link?.key || connection?.key || '';
  $('disconnect').hidden = !connection;
  $('connect-error').hidden = true;
  if (!$('settings').open) $('settings').showModal();
}

$('status').onclick = () => { openSettings(); sync(); };
$('api-url').oninput = () => {
  const link = readLink($('api-url').value);
  if (link) { $('api-url').value = link.url; $('api-key').value = link.key; }
};
$('connect').onsubmit = async e => {
  e.preventDefault();
  const fail = message => { $('connect-error').textContent = message; $('connect-error').hidden = false; };
  const next = { url: $('api-url').value.trim(), key: $('api-key').value.trim() };
  if (!validUrl(next.url)) return fail('後端網址應該是 https://script.google.com/macros/s/…/exec');
  if (connection && connection.url !== next.url) return fail('要換到別的後端，請先登出這台裝置');
  const submit = e.submitter;
  if (submit) submit.disabled = true;
  try {
    await api('list', { since: '9999' }, next);
  } catch (err) {
    return fail(err instanceof TypeError ? '連不到後端，請檢查網路，以及部署的存取權是否為「任何人」' : err.message);
  } finally {
    if (submit) submit.disabled = false;
  }
  connection = next;
  await tx('meta', 'readwrite', s => s.put(next, 'connection'));
  navigator.storage?.persist?.();
  $('settings').close();
  toast('已連線');
  sync();
};

$('disconnect').onclick = async () => {
  const warning = pending.size ? `還有 ${pending.size} 則沒有同步，登出後會永久消失。` : '雲端的筆記不受影響。';
  if (!confirm('登出並清除這台裝置上的筆記？' + warning)) return;
  connection = null;
  await tx(['notes', 'images', 'outbox', 'meta'], 'readwrite', (...stores) => stores.forEach(s => s.clear()));
  localStorage.removeItem('flow-notes-draft');
  location.reload();
};

$('export').onclick = () => {
  const list = [...notes.values()].filter(n => !n.deleted).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  if (!list.length) return toast('沒有筆記可以匯出');
  let day = '';
  const lines = ['# 流水筆記'];
  list.forEach(n => {
    const date = new Date(n.createdAt);
    const label = date.toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
    if (label !== day) { day = label; lines.push('', '## ' + label, ''); }
    const time = date.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
    const text = isTodo(n) ? `[${n.done ? 'x' : ' '}] ${n.text.replace(TODO, '')}` : n.text;
    lines.push(`- ${isTodo(n) ? text + `（${time}）` : `**${time}** ${text}`}`.replace(/\n/g, '\n  '));
    n.images.forEach((i, x) => lines.push(i.fileId
      ? `  - [圖片 ${x + 1}](https://drive.google.com/file/d/${i.fileId}/view)` : `  - 圖片 ${x + 1}（尚未同步）`));
  });
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/markdown' }));
  el('a', { href: url, download: `流水筆記-${new Date().toLocaleDateString('sv')}.md` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });

/* ---------- 啟動 ---------- */

channel?.addEventListener('message', async () => { await loadLocal(); render(); });
window.addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
setInterval(() => { if (!document.hidden) sync(); }, 30000);

function takeLink() {
  const link = readLink(location.hash);
  if (!link) return;
  history.replaceState(null, '', location.pathname); // 別讓金鑰留在網址列
  openSettings(link);
}
window.addEventListener('hashchange', takeLink);

(async () => {
  try {
    await loadLocal();
    connection = await get('meta', 'connection') || null;
  } catch (err) {
    console.error(err);
    toast('瀏覽器不允許儲存資料，請關閉無痕模式');
  }
  $('text').value = localStorage.getItem('flow-notes-draft') || '';
  $('text').oninput();
  render();
  takeLink();
  sync();
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.warn);

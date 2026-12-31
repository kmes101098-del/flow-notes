/**
 * 流水筆記轉接。放在 TimeBoard 的 Apps Script 專案（檔名 FlowNotes），讓兩個工具共用同一個 LINE 帳號。
 *   圖片、「記 …」          → 存進流水筆記
 *   「筆記」「筆記 今天」等 → 流水筆記的指令
 *   其他訊息                → 照舊由 TimeBoard 處理
 *
 * 指令碼屬性 NOTES_HOOK_URL：流水筆記執行 showConnection 後顯示的 Webhook URL。沒有填就完全照舊。
 * 主程式 doPost 裡的 handleCheckinEvent_ 要改成 handleNotesEvent_。
 */
function handleNotesEvent_(event) {
  const request = notesRequest_(event);
  if (!request) return handleCheckinEvent_(event);
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('NOTES_HOOK_URL');
  if (!url) return handleCheckinEvent_(event);

  let result;
  try {
    const res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      // 讓流水筆記用同一個頻道下載圖片與回覆；只傳給自己的專案，對方不會儲存
      payload: JSON.stringify({ forward: true, token: props.getProperty('LINE_CHANNEL_ACCESS_TOKEN'), events: [request] })
    });
    result = JSON.parse(res.getContentText());
  } catch (err) {
    console.error('流水筆記沒有回應：' + (err.message || err).toString().split(url).join('***'));
    if (event.replyToken) replyText_(event.replyToken, '⚠️ 流水筆記沒有回應，這則可能沒有存到，請稍後再試。');
    return;
  }
  // 不是流水筆記的主人：照舊由 TimeBoard 處理
  if (!result.handled) return handleCheckinEvent_(event);
}

/** 要交給流水筆記的事件；不是的話回傳 null */
function notesRequest_(event) {
  if (!event || !event.source || event.source.type !== 'user') return null;
  if (event.type === 'postback') {
    return /^undo:/.test(String(event.postback && event.postback.data)) ? event : null;
  }
  if (event.type !== 'message' || !event.message) return null;
  if (event.message.type === 'image') return event;
  if (event.message.type !== 'text') return null;
  const m = String(event.message.text || '').trim().match(/^(記|筆記)(?:[\s:：]+([\s\S]+))?$/);
  if (!m || (m[1] === '記' && !m[2])) return null;
  return Object.assign({}, event, {
    noteOnly: m[1] === '記', // 「記 今天」是一則筆記，「筆記 今天」才是查詢
    message: Object.assign({}, event.message, { text: m[2] || '說明' })
  });
}

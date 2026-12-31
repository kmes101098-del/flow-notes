# 流水筆記

手機、電腦和 LINE 共用的一條流水筆記，支援文字與圖片。

```
LINE 訊息 ─┐
           ├→ Apps Script（Code.gs）→ 試算表（文字）＋雲端硬碟私人資料夾（圖片）
手機／電腦 ┘        ↑↓ 自動同步
```

| 位置 | 內容 |
|---|---|
| `docs/` | 前端網頁（PWA），放 GitHub Pages |
| `apps-script/Code.gs` | 後端，貼到 Apps Script |
| `dev/` | 本機試用與測試，不用上傳 |

## 本機試用

```powershell
node dev/server.js
```

開啟 <http://localhost:5178>。後端是模擬的，重開就清空。後端測試：`node --test dev/backend.test.js`

## 部署

### 1. 前端
在 GitHub 新增儲存庫（例如 `flow-notes`）並上傳檔案，到 Settings → Pages 選 `main` 分支的 `/docs`。前端不含任何金鑰或筆記，可以公開。記下網址，例如 `https://帳號.github.io/flow-notes/`。

### 2. LINE 頻道
**請另外建立一個官方帳號，不要用 TimeBoard 的**：一個頻道只能設定一個 Webhook，共用會互相干擾。
1. 在 [LINE Official Account Manager](https://manager.line.biz/) 建立帳號，並啟用 Messaging API。
2. 在 [LINE Developers Console](https://developers.line.biz/console/) 發行 **Channel access token**。
3. 在「回應設定」關閉自動回應訊息。

### 3. 後端
1. 到 [script.google.com](https://script.google.com/) 新增專案，貼上 `apps-script/Code.gs` 的全部內容。
2. 專案設定的時區選台北。
3. 執行 `setup` 並同意授權。試算表「流水筆記」和資料夾「流水筆記圖片」會自動建立。
4. 部署 → 新增部署作業 → 網頁應用程式；執行身分選「我」，存取權選「任何人」。沒有金鑰的人仍然讀不到筆記。
5. 專案設定 → 指令碼屬性，新增三項：

   | 屬性 | 值 |
   |---|---|
   | `LINE_CHANNEL_ACCESS_TOKEN` | 步驟 2 的 token |
   | `WEB_APP_URL` | 部署後的 `/exec` 網址 |
   | `APP_URL` | 步驟 1 的前端網址，結尾要有 `/` |

6. 執行 `showConnection`，執行記錄會顯示 Webhook URL、綁定文字和一鍵連線連結。

### 4. 連起來
1. 把 Webhook URL（含 `?hook=…`）填入 LINE Developers Console，開啟 **Use webhook**。
2. 加機器人好友，傳送記錄裡的「綁定 …」。之後只有你能使用。
3. 傳「登入」，機器人會回覆連線連結。

### 5. 安裝到桌面
- **電腦：** 用 Chrome 或 Edge 開啟連線連結，按「連線」，再點網址列右側的安裝圖示。
- **Android：** 用 Chrome 開啟連線連結，按「連線」，選單 →「加到主畫面」。
- **iPhone：** 用 Safari 開啟前端網址，分享 →「加入主畫面」。從主畫面打開後，點右上角「尚未連線」，把整段連線連結貼到「後端網址」欄。主畫面版和 Safari 的資料是分開的，所以要在主畫面版裡連線。

## LINE 指令

| 傳送 | 結果 |
|---|---|
| 任何文字、圖片 | 記下來；可按「復原」。一次選多張圖片會合成一則 |
| `#標籤` | 自動分類 |
| `待辦 買牛奶` | 記成可勾選的待辦 |
| `今天`、`找 關鍵字` | 列出筆記 |
| `登入`、`說明` | 連線連結、使用說明 |

回覆訊息不佔 LINE 的推播額度。

## 更新後端
貼上新版後，「部署 → 管理部署作業 → 編輯 → 新版本」。不要選「新增部署作業」，否則網址會改變。

## 注意
- 連線連結等於密碼，請勿轉傳。外流時執行 `resetKeys`，再更新 Webhook URL，並讓各裝置重新連線。
- 刪除筆記時，圖片移到雲端硬碟垃圾桶，30 天後由 Google 永久刪除。
- 不要手動調整試算表的欄位順序。
- 同一則筆記在兩台裝置同時修改時，以較晚同步的為準。

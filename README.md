# 流水筆記

手機、電腦和 LINE 共用的一條流水筆記，支援文字與圖片。

```
LINE → TimeBoard 後端 ─（圖片、記 …、筆記 …）→ 流水筆記後端 → 試算表（文字）＋雲端硬碟（圖片）
              └─（其他訊息）→ 照舊                  ↑↓ 自動同步
                                                手機／電腦網頁
```

| 位置 | 內容 |
|---|---|
| `docs/` | 前端網頁（PWA），放 GitHub Pages |
| `apps-script/Code.gs` | 後端，貼到 Apps Script |
| `apps-script/TimeBoardBridge.gs` | LINE 轉接，貼到 TimeBoard 的 Apps Script |
| `windows/` | Windows 桌面小工具 |
| `android/` | Android 主畫面小工具 |
| `dev/` | 本機試用與測試，不用上傳 |

## 本機試用

```powershell
node dev/server.js
```

開啟 <http://localhost:5178>。後端是模擬的，重開就清空。後端測試：`node --test dev/*.test.js`

## 部署

### 1. 前端
在 GitHub 新增儲存庫（例如 `flow-notes`）並上傳檔案，到 Settings → Pages 選 `main` 分支的 `/docs`。前端不含任何金鑰或筆記，可以公開。記下網址，例如 `https://帳號.github.io/flow-notes/`。

### 2. 後端
1. 到 [script.google.com](https://script.google.com/) 新增專案，貼上 `apps-script/Code.gs` 的全部內容。
2. 部署 → 新增部署作業 → 網頁應用程式；執行身分選「我」，存取權選「所有人」。沒有金鑰的人仍然讀不到筆記。
3. 專案設定 → 指令碼屬性，新增 `WEB_APP_URL`（部署後的 `/exec` 網址）和 `APP_URL`（步驟 1 的網址，結尾要有 `/`）。
4. 執行 `setup`。試算表「流水筆記」和資料夾「流水筆記圖片」會自動建立，執行記錄會顯示 Webhook URL、綁定文字和一鍵連線連結。

### 3. 和 TimeBoard 共用 LINE 帳號
1. 在 TimeBoard 的 Apps Script 新增檔案 `FlowNotes`，貼上 `apps-script/TimeBoardBridge.gs`。
2. 主程式 `doPost` 裡，將 `(payload.events || []).forEach(handleCheckinEvent_);` 改成 `(payload.events || []).forEach(handleNotesEvent_);`
3. 指令碼屬性新增 `NOTES_HOOK_URL`，值是流水筆記執行記錄裡的 Webhook URL（含 `?hook=…`）。
4. 部署 → 管理部署作業 → 編輯 → 新版本。LINE Developers Console 的 Webhook URL **不用改**。

TimeBoard 會在轉接時一併交出 LINE 頻道權杖，流水筆記用它下載圖片和回覆，不會儲存。其他 TimeBoard 使用者的訊息照舊處理。

### 4. 連起來
在 LINE 傳執行記錄裡的「筆記 綁定 …」，再傳「筆記 登入」取得連線連結。

### 5. 安裝到桌面
- **電腦：** 用 Chrome 或 Edge 開啟連線連結，按「連線」，再點網址列右側的安裝圖示。
- **Android：** 用 Chrome 開啟連線連結，按「連線」，選單 →「加到主畫面」。
- **iPhone：** 用 Safari 開啟前端網址，分享 →「加入主畫面」。從主畫面打開後，點右上角「尚未連線」，把整段連線連結貼到「後端網址」欄。主畫面版和 Safari 的資料是分開的，所以要在主畫面版裡連線。

## 桌面小工具

直接攤開在桌面上，按日期列出最近的筆記；按「＋」輸入文字或圖片。色條：藍色是 App、綠色是 LINE、橘色是待辦（可直接勾選）。兩個小工具都用 LINE「筆記 登入」回覆的連結連線。

### Windows
執行 `windows/build.ps1` 產生 `FlowNotes.exe`（使用 Windows 內建編譯器，不用安裝任何東西），再開啟它。
- 拖曳空白處移動，拖右下角調整大小；固定在其他視窗下面，按 Win + D 就看得到。
- 按右鍵可重新整理、設定開機時自動啟動、重新連線或結束。
- 輸入時可用 Ctrl + V 貼上截圖、Ctrl + Enter 送出。每分鐘自動更新。
- 連線資料與快取用你的 Windows 帳號加密，存在 `windows/data`。

### Android（9 以上）
從 [Releases](https://github.com/kmes101098-del/flow-notes/releases) 下載最新的 `flow-notes.apk` 安裝，開啟「流水筆記」貼上連結，再按「把小工具放到主畫面」。
- 新增後會立即更新；其他裝置或 LINE 的新筆記最多約 15 分鐘出現（Android 的背景限制），按 ⟳ 可立即更新。
- 在其他 App 按「分享」，也能把文字或圖片記進來。
- 推送 `android/` 的變更後，GitHub Actions 會自動建置、在模擬器測試並發布。簽署金鑰只存在 Actions 快取，太久沒建置會換新；若更新時顯示無法安裝，請先移除舊版再安裝並重新連線。

## LINE 指令

| 傳送 | 結果 |
|---|---|
| 圖片 | 存進流水筆記；可按「復原」。一次選多張會合成一則 |
| `記 靈感 #標籤` | 記一則並分類 |
| `記 待辦 買牛奶` | 記成可勾選的待辦 |
| `筆記 今天`、`筆記 找 關鍵字` | 列出筆記 |
| `筆記 登入`、`筆記` | 連線連結、使用說明 |
| 其他文字 | 照舊由 TimeBoard 處理 |

想改用獨立的 LINE 帳號時，把流水筆記的 Webhook URL 填進那個頻道，並在流水筆記的指令碼屬性填入 `LINE_CHANNEL_ACCESS_TOKEN`。這時不用加「記」或「筆記」，直接傳就會存。

回覆訊息不佔 LINE 的推播額度。

## 更新後端
貼上新版後，「部署 → 管理部署作業 → 編輯 → 新版本」。不要選「新增部署作業」，否則網址會改變。

## 注意
- 連線連結等於密碼，請勿轉傳。外流時執行 `resetKeys`，再更新 TimeBoard 的 `NOTES_HOOK_URL`，並讓各裝置重新連線。
- 刪除筆記時，圖片移到雲端硬碟垃圾桶，30 天後由 Google 永久刪除。
- 不要手動調整試算表的欄位順序。
- 同一則筆記在兩台裝置同時修改時，以較晚同步的為準。

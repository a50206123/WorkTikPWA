# WorkTik PWA 打卡系統

WorkTik 是一款基於 Progressive Web App (PWA) 的手機優先上下班打卡系統。支援離線打卡、Firebase Firestore 雲端同步、Google 登入、實時工作計時以及 GPS 定位紀錄。

目前正式站仍由 `master` 分支透過 GitHub Pages 發佈。Firestore 改版位於 `firestore` 功能分支，合併前請先完成 Firebase 專案設定與資料匯入驗證。

---

## ✨ 核心特色

1. **手機優先與深色介面**：毛玻璃與漸層風格，可安裝至手機主畫面，以獨立視窗開啟。
2. **離線打卡**：透過 Service Worker 快取與 Firestore `persistentLocalCache`，無網路時仍可打卡，恢復連線後再同步。
3. **Firebase Firestore 雲端同步**：資料寫在 `users/{uid}/worktikShifts/{id}`，僅登入者本人可讀寫。firebaseConfig 貼在設定頁、只存在此裝置的 localStorage，repo 裡不放任何金鑰。
4. **作廢進行中的打卡**：上班中要打下班時，可選擇「刪除、不記錄這筆打卡」。確認後會同時刪除本地與雲端的進行中班次，回到未上班狀態。已完成的其他班次不受影響。
5. **彈性多班制與加班**：同一天可登記多段班次；也支援補打完整班次或只補打上班。
6. **GPS 定位**：上班與確認下班當下重新取得座標，歷史紀錄可開啟 Google Maps。
7. **UTF-8 BOM CSV 匯出**：工作時長已扣除休息分鐘，用 Excel 開啟中文不會亂碼。
8. **一次性從 Google 試算表匯入**：沿用先前儲存的 Apps Script 網址，預覽筆數並確認後才寫入 Firestore。試算表會保留作為歸檔。

---

## 📂 檔案結構

- `index.html` — 主頁面（打卡儀表板、歷史、工時統計、雲端設定、下班／補打卡彈窗）
- `style.css` — 視覺樣式
- `app.js` — 介面、GPS、狀態機與雲端操作
- `logic.js` — 純邏輯（穩定 id、合併、匯入預覽、解析 firebaseConfig），供測試使用
- `store.js` — 本地快取與 Firestore 資料層（含測試用 MemoryCloudStore）
- `firestore.rules` — 僅允許本人讀寫自己的班次
- `manifest.json` / `sw.js` — PWA 設定與靜態快取（目前快取名 `worktik-pwa-cache-v1.1.6`）
- `icons/` — PWA 圖示
- `tests/` — `node --test` 單元測試

---

## 雲端資料結構

```
users/{uid}/worktikShifts/{id}
  {
    id, date,                      // id 為穩定編號，例如 shift_1730... 或 shift_2026-11-30_090000
    clockIn:  { time, timestamp, coords: { latitude, longitude } | null },
    clockOut: null | { time, timestamp, coords, restMinutes, workDescription, unfinishedTasks },
    updatedAt
  }
```

- 一筆文件就是一個班次。進行中的班次 `clockOut` 為 `null`。
- 合併與匯入的比對鍵是「日期 + 上班時間」；寫入雲端後一律使用穩定 `id`。
- 舊版若曾與 Google 試算表同步，本機 `synced` 旗標只代表當時已上傳試算表。登入 Firestore 後，尚未出現在雲端的本地紀錄會再標為未同步，可按「同步」或一併匯入。

---

## Firebase 主控台設定步驟（請自行完成）

請為 WorkTik **新建專用專案**，不要與健身記錄（FitnessLog）或其他專案共用。以下步驟都在 [Firebase 主控台](https://console.firebase.google.com/) 操作：

1. **建立專案**  
   按「新增專案」，名稱建議 `WorkTik`。方案維持免費的 Spark。可不啟用 Google Analytics。

2. **啟用 Google 登入**  
   左側「Build」→ Authentication →「開始使用」→「登入方式」啟用 **Google**，並填寫公開的專案支援電子郵件後儲存。

3. **授權網域**  
   Authentication →「設定」→「授權網域」，加入：
   - `a50206123.github.io`（GitHub Pages）
   - `localhost`（本機測試；主控台通常已預設）

4. **建立 Firestore**  
   Build → Firestore Database →「建立資料庫」。  
   - 區域請選 **asia-east1**（台灣）  
   - 以「正式版」模式建立

5. **發布安全規則**  
   Firestore →「規則」，將本 repo 的 `firestore.rules` 全文貼上並發布。規則只允許已登入使用者讀寫 `users/{自己的 uid}/worktikShifts/{id}`，其餘路徑一律拒絕。

6. **取得網頁設定**  
   專案設定（齒輪）→「一般」→「您的應用程式」→ 新增 **網頁**應用程式。複製產生的 `firebaseConfig` 物件。  
   **請不要把設定貼到聊天、issue 或 commit。** 到 WorkTik 的「雲端設定」頁貼上，按「儲存並使用雲端」，再按「用 Google 登入」。

設定值（apiKey、projectId 等）是用來識別專案，不是密碼；真正的保護來自 Google 登入與 `firestore.rules`。換手機或清除網站資料後需要再貼一次設定並登入。

---

## 從舊 Google 試算表匯入

1. 先完成上一節並成功登入。
2. 設定頁的 Apps Script 網址欄會帶入本機先前儲存的值（`localStorage` 的 `worktik_webhook_url`）。若為空白，請貼上既有的 Web App 網址。
3. 按「預覽並匯入 Google 試算表」。系統會用 `doGet` 讀取試算表，並與本地尚未同步的紀錄合併。
4. 先顯示筆數預覽（總筆數、試算表筆數、本地未同步、新增／更新）。確認後才寫入 Firestore。
5. Google 試算表會保留作為歸檔，不會被刪除或覆寫。匯入核對無誤後，可停止使用 Apps Script，改以「同步」與 Firestore 為準。

---

## 作廢進行中的打卡

在「上班中」狀態按下「下班打卡」，彈窗除了「確認下班打卡」之外，另有「刪除、不記錄這筆打卡」。再確認一次後：

- 刪除目前這筆進行中班次（本地與雲端都刪）
- 回到尚未上班狀態，計時歸零
- 今日已完成的其他班次不會被刪除

歷史頁展開後的「刪除此紀錄」同樣會連雲端一起刪除。

---

## 跨裝置同步注意事項

每一台裝置（電腦瀏覽器、iPhone 主畫面 PWA）都要在「雲端設定」貼上同一份 Firebase 設定並完成 Google 登入，才能看到彼此的上班中狀態。已登入時，按「上班」或「下班」會立刻把該筆寫入 Firestore，成功後圓點變綠；離線或失敗會先存在本機，網路恢復或下次開啟時自動補傳。未登入只存本機、不報錯。登入後 App 也會以 Firestore `onSnapshot` 即時同步；按「同步」若超過 15 秒仍無回應，會顯示明確錯誤（未登入、離線、網域未授權或權限被拒）並解除「同步中」狀態。

更新後若 iPhone 仍顯示舊版，請關閉 PWA 再重新打開，或到主畫面刪除圖示後重新「加入主畫面」。

## 本機啟動與測試

```bash
# 靜態預覽
python3 -m http.server 8080

# 單元測試（邏輯、匯入預覽、記憶體模擬的刪除／匯入）
npm test
```

瀏覽器開啟 `http://localhost:8080`。本機測試 Firebase 時，授權網域需包含 `localhost`。

每次修改前端檔案，請把 `sw.js` 的 `CACHE_NAME`（目前為 `worktik-pwa-cache-v1.1.6`）、首頁版本號與 `package.json` 的 `version` 一起加一，並將新增的前端 JS 加入 `ASSETS` 清單。已安裝的 App 在開啟、回到前景或按「檢查更新」時會偵測新版，出現「有新版，點此更新」後點一下即可套用，不必反覆重開。

---

## 部署

- 正式站：`https://a50206123.github.io/WorkTikPWA/`，來源為 `master`。
- 本改版請在 `firestore` 分支開發與驗證，**確認無誤並經 YuChen 同意後再合併 `master`**，才會更新 GitHub Pages。

---

## 版本紀錄

- v1.1.6（快取 `worktik-pwa-cache-v1.1.6`）：偵測到新版時顯示「有新版，點此更新」，點一下即可套用；可手動檢查更新或強制重新載入（不清本機資料）。
- v1.1.5（快取 `worktik-pwa-cache-v1.1.5`）：上班／下班打卡後立即寫入 Firestore；離線或失敗先存本機，恢復連線或下次開啟時自動補傳。
- v1.1.4（快取 `worktik-pwa-cache-v1.1.4`）：同步成功或雲端已有相同班次時，歷史清單狀態圓點改為綠色已同步；批次上傳不再被 15 秒截斷。
- v1.1.3（快取 `worktik-pwa-cache-v1.1.3`）：同一則雲端錯誤只顯示一則可關閉的提示；permission-denied 時停止 onSnapshot／寫入重試，避免洗版。Firestore 固定連到預設資料庫 (default)。
- v1.1.2（快取 `worktik-pwa-cache-v1.1.2`）：雲端寫入失敗會顯示 Firebase 錯誤碼；寫入時忽略 undefined 欄位。若權限被拒，請到主控台發布 firestore.rules。
- v1.1.1（快取 `worktik-pwa-cache-v1.1.1`）：修正 iPhone 同步一直停在「同步中」；同步改為 15 秒逾時並顯示明確錯誤；登入後立即用 onSnapshot 同步另一台裝置的上班中狀態。
- v1.1.0（快取 `worktik-pwa-cache-v1.1.0`）：雲端改為 Firestore + Google 登入；下班彈窗可作廢進行中班次；歷史刪除改為連雲端刪除；支援從 Google 試算表預覽後一次性匯入。
- v1.0.6：今日累計工時與上班時間顯示。

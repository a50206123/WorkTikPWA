# WorkTik PWA 打卡系統

WorkTik 是一款基於 Progressive Web App (PWA) 技術開發的現代化、手機優先的上下班打卡系統。支援離線打卡、雙向雲端同步、實時工作計時以及精確的 GPS 定位紀錄。

---

## ✨ 核心特色

1. **📱 手機優先與極致視覺**
   - 採用奢華的深色 Slate 風格，搭配毛玻璃特效 (Glassmorphism)、漸層霓虹發光元件與細緻的過渡動畫，提供如原生 App 般流暢的操作體驗。

2. **⚡ PWA 離線存取支援**
   - 透過 Service Worker 快取機制，即使在無網路環境下也能順暢開啟 App 並記錄打卡。
   - 支援將 App 安裝至手機主畫面（Android/iOS/Desktop），以 Standalone 獨立視窗開啟。

3. **🔁 Google Sheets 雙向雲端同步**
   - **上傳 (POST)**：一鍵同步本地打卡紀錄至 Google Sheets。支援**原地更新機制**，同一個班次上下班分開同步時會自動合併在試算表的同一列，不會產生重複資料。
   - **下載 (GET)**：自動從 Google Sheets 拉取歷史打卡紀錄，並與本地尚未同步的資料智能合併，實現**跨裝置歷史紀錄同步共享**。

4. **⏱️ 本次工作動態計時器**
   - 移除首頁繁雜的經緯度數值，在打卡時間下方顯示「本次工作已歷時」計時卡片。上班打卡後會以秒為單位即時累計 `小時:分鐘`。

5. **🕒 彈性多班制與加班支援**
   - 移除單日打卡限制。完成今日第一段班次的下班打卡後，「上班打卡」按鈕會再度亮起，無縫支援當天第二段班次或加班時間登記。

6. **📍 雙重即時 GPS 定位**
   - 在點擊「上班打卡」與點擊彈窗內「確認下班打卡」的**點擊瞬間**，皆會重新請求最精確的 GPS 經緯度，並提供直接連往 Google Maps 的歷史定位網址。

7. **📊 UTF-8 BOM CSV 匯出**
   - 匯出之 CSV 檔案特別寫入 UTF-8 BOM 檔頭，確保使用 Excel 或 Google 試算表開啟中文時絕無亂碼。自動計算並匯出「工作時長 (分鐘)」。

---

## 📂 檔案結構

- `index.html` - 主頁面結構（打卡儀表板、歷史明細、雲端串接設定與下班填報彈窗）
- `style.css` - 核心視覺設計、顏色變數、漸層效果、毛玻璃與響應式排版
- `app.js` - 地理定位、localStorage 讀寫、雙向雲端同步邏輯、定時器計時與 CSV 匯出
- `manifest.json` - PWA 配置檔（定義名稱、啟動路徑、獨立視窗模式與圖示）
- `sw.js` - Service Worker 靜態資源快取核心
- `icons/` - PWA 專用圖示集（SVG 向量原圖與 192x192, 512x512 PNG 圖示）

---

## 🚀 部署與啟動說明

### 1. 本地啟動
您可以使用任何靜態伺服器來載入此專案。例如使用 Python：
```bash
python -m http.server 8080
```
啟動後在瀏覽器開啟：`http://localhost:8080`

### 2. PWA 安裝
- **Android / Chrome**：點擊網址列右側的「安裝」圖示，或選單中的「安裝 WorkTik」。
- **iOS / Safari**：點選分享按鈕，並選取「加入主畫面」。

---

## ☁️ Google Sheets 雲端同步串接指南

本系統的一鍵同步是透過 Google Apps Script 將資料直接寫入您的 Google 雲端硬碟中，設定僅需 3 分鐘：

### 步驟 1：建立試算表
1. 登入 Google 雲端硬碟，建立一個全新的 **Google 試算表**。
2. 點擊頂部選單的 **「擴充功能」 -> 「Apps Script」**。

### 步驟 2：貼上指令碼
將編輯器中原本預設的程式碼全部清空，並貼上下列程式碼：

```javascript
function doGet(e) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    var data = sheet.getDataRange().getDisplayValues();
    var records = [];
    
    if (data.length <= 1) {
      return ContentService.createTextOutput(JSON.stringify([]))
        .setMimeType(ContentService.MimeType.JSON);
    }
    
    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      if (!row[0]) continue;
      
      var record = {
        date: row[0],
        clockIn: {
          time: row[1],
          coords: (row[2] && row[3]) ? { latitude: Number(row[2]), longitude: Number(row[3]) } : null
        },
        clockOut: row[4] ? {
          time: row[4],
          coords: (row[5] && row[6]) ? { latitude: Number(row[5]), longitude: Number(row[6]) } : null,
          workDescription: row[8],
          unfinishedTasks: row[9]
        } : null,
        synced: true
      };
      
      if (record.clockIn && record.clockIn.time) {
        var inDateTime = new Date(record.date.replace(/-/g, '/') + ' ' + record.clockIn.time);
        record.clockIn.timestamp = inDateTime.getTime() || Date.now();
      }
      if (record.clockOut && record.clockOut.time) {
        var outDateTime = new Date(record.date.replace(/-/g, '/') + ' ' + record.clockOut.time);
        record.clockOut.timestamp = outDateTime.getTime() || Date.now();
      }
      
      records.push(record);
    }
    
    return ContentService.createTextOutput(JSON.stringify(records))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", message: error.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    var records = Array.isArray(data) ? data : [data];
    
    if (sheet.getLastRow() === 0) {
      sheet.appendRow([
        "日期", "上班時間", "上班緯度", "上班經度", 
        "下班時間", "下班緯度", "下班經度", "工作時長(分鐘)",
        "本日工作描述", "未完成事項", "同步時間"
      ]);
    }
    
    var sheetData = sheet.getDataRange().getDisplayValues();
    
    records.forEach(function(r) {
      var durationMin = "";
      if (r.clockIn && r.clockIn.timestamp && r.clockOut && r.clockOut.timestamp) {
        durationMin = Math.round((r.clockOut.timestamp - r.clockIn.timestamp) / 60000);
      }
      
      var foundRowIndex = -1;
      for (var i = 1; i < sheetData.length; i++) {
        if (sheetData[i][0] === r.date && sheetData[i][1] === (r.clockIn ? r.clockIn.time : "")) {
          foundRowIndex = i + 1;
          break;
        }
      }
      
      var rowData = [
        r.date || "",
        (r.clockIn && r.clockIn.time) || "",
        (r.clockIn && r.clockIn.coords && r.clockIn.coords.latitude) || "",
        (r.clockIn && r.clockIn.coords && r.clockIn.coords.longitude) || "",
        (r.clockOut && r.clockOut.time) || "",
        (r.clockOut && r.clockOut.coords && r.clockOut.coords.latitude) || "",
        (r.clockOut && r.clockOut.coords && r.clockOut.coords.longitude) || "",
        durationMin,
        (r.clockOut && r.clockOut.workDescription) || "",
        (r.clockOut && r.clockOut.unfinishedTasks) || "",
        new Date()
      ];
      
      if (foundRowIndex > -1) {
        var range = sheet.getRange(foundRowIndex, 1, 1, rowData.length);
        range.setValues([rowData]);
      } else {
        sheet.appendRow(rowData);
      }
    });
    
    return ContentService.createTextOutput(JSON.stringify({ status: "success", count: records.length }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", message: error.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
```

### 步驟 3：部署 Web App
1. 點擊右上角的 **「部署」 -> 「新增部署」**。
2. 點選左側小齒輪圖示，選取 **「網頁應用程式」 (Web App)**。
3. 填入專案說明（如 `WorkTik Sync`）。
4. **將「執行身分」設為：「我 (您的帳號)」**。
5. **將「誰有權存取」設為：「任何人」 (Anyone)** （此設定非常關鍵，否則 PWA 將因權限不足無法傳輸資料）。
6. 點擊部署，授權存取，並**複製產生的「網頁應用程式網址」**。

### 步驟 4：套用至 App
1. 開啟 WorkTik App，點擊下方導覽列切換至 **「雲端設定」**。
2. 在網址欄位貼上剛才複製的 Google Apps Script 執行網址。
3. 點擊 **「儲存設定」**。
4. 切換至「歷史紀錄」，點擊 **「一鍵同步」**，您的打卡紀錄將直接寫入您的 Google 試算表！

> 💡 **注意事項**：若未來有修改 Apps Script 程式碼，請務必點選 **「部署」 -> 「管理部署」 -> 「編輯」**，並在版本選取 **「建立新版本」** 再次部署，否則變更將不會生效！

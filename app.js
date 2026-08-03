// Initialize State from LocalStorage
let records = JSON.parse(localStorage.getItem('worktik_records')) || [];
let webhookUrl = localStorage.getItem('worktik_webhook_url') || '';
let currentCoords = null;
let isLocating = false;
let durationTimerInterval = null;

// DOM Elements
const currentElDate = document.getElementById('current-date');
const currentElTime = document.getElementById('current-time');
const workStateText = document.getElementById('work-state-text');
const btnClockIn = document.getElementById('btn-clock-in');
const btnClockOut = document.getElementById('btn-clock-out');

// Work Duration Display Elements (Replacing GPS display on Dashboard)
const workDurationDisplay = document.getElementById('work-duration-display');
const workDurationSub = document.getElementById('work-duration-sub');

const gpsBadge = document.getElementById('gps-status-badge');

const navItems = document.querySelectorAll('.nav-item');
const pageViews = document.querySelectorAll('.page-view');

const historyList = document.getElementById('history-list');
const historyEmpty = document.getElementById('history-empty');
const historyCount = document.getElementById('history-count');
const statsList = document.getElementById('stats-list');
const statsEmpty = document.getElementById('stats-empty');
const btnExportCsv = document.getElementById('btn-export-csv');
const btnSyncSheets = document.getElementById('btn-sync-sheets');
const syncBanner = document.getElementById('sync-banner');

const inputWebhookUrl = document.getElementById('input-webhook-url');
const btnSaveSettings = document.getElementById('btn-save-settings');
const btnCopyCode = document.getElementById('btn-copy-code');
const codeSnippet = document.getElementById('code-snippet');

// Modal Elements
const modalClockOut = document.getElementById('modal-clock-out');
const formClockOut = document.getElementById('form-clock-out');
const inputWorkDesc = document.getElementById('input-work-desc');
const inputUnfinished = document.getElementById('input-unfinished');
const inputRestDuration = document.getElementById('input-rest-duration');
const btnModalCancel = document.getElementById('btn-modal-cancel');
const btnModalClose = document.getElementById('btn-modal-close');
const btnModalConfirm = document.getElementById('btn-modal-confirm');
const modalGpsIndicator = document.getElementById('modal-gps-indicator');

// Toast Container
const toastContainer = document.getElementById('toast-container');

// --- Helper: Format Date & Time ---
function getLocalDateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLocalTimeString(date) {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function updateClock() {
  const now = new Date();
  const weekDays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  
  if (currentElDate) {
    currentElDate.textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${weekDays[now.getDay()]}`;
  }
  if (currentElTime) {
    currentElTime.textContent = getLocalTimeString(now);
  }
}
setInterval(updateClock, 1000);
updateClock();

// --- Toast System ---
function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  
  // Icon mapping
  let icon = '';
  if (type === 'success') {
    icon = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  } else if (type === 'error') {
    icon = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
  } else {
    icon = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
  }
  
  toast.innerHTML = `${icon} <span>${message}</span>`;
  toastContainer.appendChild(toast);
  
  // Trigger animation
  setTimeout(() => toast.classList.add('show'), 50);
  
  // Remove after 3 seconds
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 400);
  }, 3000);
}

// --- GPS Geolocation Controller ---
function getGPSLocation(callback) {
  if (!navigator.geolocation) {
    showToast('您的瀏覽器不支援 GPS 定位系統。', 'error');
    if (callback) callback(null);
    return;
  }
  
  isLocating = true;
  
  const options = {
    enableHighAccuracy: true,
    timeout: 6000, // 6 seconds timeout
    maximumAge: 0
  };
  
  navigator.geolocation.getCurrentPosition(
    (position) => {
      isLocating = false;
      currentCoords = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy
      };
      
      // Update badge
      gpsBadge.className = 'badge gps-on';
      gpsBadge.querySelector('.label').textContent = 'GPS 已定位';
      
      if (callback) callback(currentCoords);
    },
    (error) => {
      isLocating = false;
      currentCoords = null;
      let errorMsg = '定位失敗';
      
      switch(error.code) {
        case error.PERMISSION_DENIED:
          errorMsg = '拒絕定位授權';
          break;
        case error.POSITION_UNAVAILABLE:
          errorMsg = '位置不可用';
          break;
        case error.TIMEOUT:
          errorMsg = '定位逾時';
          break;
      }
      
      gpsBadge.className = 'badge gps-off';
      gpsBadge.querySelector('.label').textContent = `GPS: ${errorMsg}`;
      
      if (callback) callback(null);
    },
    options
  );
}

// Trigger initial location check silently
getGPSLocation();

// --- Tab Navigation ---
navItems.forEach(item => {
  item.addEventListener('click', () => {
    const targetPageId = item.getAttribute('data-page');
    
    // Remove active classes
    navItems.forEach(n => n.classList.remove('active'));
    pageViews.forEach(p => p.classList.remove('active'));
    
    // Add active classes to current selection
    item.classList.add('active');
    
    // Fade in effect
    const targetPage = document.getElementById(targetPageId);
    targetPage.classList.add('active');
    
    // Render historical records if navigating to History
    if (targetPageId === 'page-history') {
      renderHistory();
      // Silently refresh from cloud when viewing history
      if (webhookUrl) {
        fetchCloudRecords(true);
      }
    }
    // Render stats if navigating to Stats
    if (targetPageId === 'page-stats') {
      renderStats();
    }
  });
});

// --- App State Engine (Multiple Shifts Support) ---
function getActiveShift() {
  return records.find(r => r.clockIn && !r.clockOut);
}

function hasCompletedShiftToday() {
  const today = getLocalDateString(new Date());
  return records.some(r => r.date === today && r.clockIn && r.clockOut);
}

function updateAppState() {
  const activeShift = getActiveShift();
  
  if (durationTimerInterval) {
    clearInterval(durationTimerInterval);
    durationTimerInterval = null;
  }
  
  if (!activeShift) {
    // State A: Not clocked in (or clocked out, ready to clock in again)
    if (hasCompletedShiftToday()) {
      workStateText.textContent = '今日已打卡下班，可再次上班加班';
      workStateText.className = 'status-ribbon text-gradient';
      workStateText.style.color = '';
    } else {
      workStateText.textContent = '尚未打卡上班';
      workStateText.className = 'status-ribbon text-gradient';
      workStateText.style.color = '';
    }
    
    btnClockIn.classList.remove('disabled');
    btnClockIn.disabled = false;
    document.getElementById('clock-in-time-label').textContent = '點擊登記上班時間';
    
    btnClockOut.classList.add('disabled');
    btnClockOut.disabled = true;
    document.getElementById('clock-out-time-label').textContent = '需先完成上班打卡';
    
    workDurationDisplay.textContent = '00:00';
    workDurationSub.textContent = '未在上班狀態';
  } 
  else {
    // State B: Clocked in (Active Shift exists)
    workStateText.textContent = `已於 ${activeShift.clockIn.time} 上班`;
    workStateText.className = 'status-ribbon';
    workStateText.style.color = 'var(--success)';
    
    btnClockIn.classList.add('disabled');
    btnClockIn.disabled = true;
    document.getElementById('clock-in-time-label').textContent = `已在上班中 (${activeShift.clockIn.time})`;
    
    btnClockOut.classList.remove('disabled');
    btnClockOut.disabled = false;
    document.getElementById('clock-out-time-label').textContent = '點擊填寫本日工作回報';
    
    const updateTimer = () => {
      const elapsedMs = Date.now() - activeShift.clockIn.timestamp;
      const hours = Math.floor(elapsedMs / 3600000);
      const minutes = Math.floor((elapsedMs % 3600000) / 60000);
      
      const formattedHours = String(hours).padStart(2, '0');
      const formattedMinutes = String(minutes).padStart(2, '0');
      
      workDurationDisplay.textContent = `${formattedHours}:${formattedMinutes}`;
      workDurationSub.textContent = `上班時間：${activeShift.clockIn.time} (${hours}小時${minutes}分鐘)`;
    };
    
    updateTimer();
    durationTimerInterval = setInterval(updateTimer, 1000);
  }
}

updateAppState();

// --- Clock-In Event (Fresh Geolocation on Click) ---
btnClockIn.addEventListener('click', () => {
  if (btnClockIn.disabled) return;
  
  btnClockIn.disabled = true;
  const label = document.getElementById('clock-in-time-label');
  label.textContent = '正在獲取當前 GPS 位置...';
  
  getGPSLocation((coords) => {
    const now = new Date();
    const today = getLocalDateString(now);
    const time = getLocalTimeString(now);
    
    const newRecord = {
      id: 'shift_' + now.getTime(),
      date: today,
      clockIn: {
        time: time,
        timestamp: now.getTime(),
        coords: coords
      },
      clockOut: null,
      synced: false
    };
    
    records.push(newRecord);
    localStorage.setItem('worktik_records', JSON.stringify(records));
    
    showToast('上班打卡成功！' + (coords ? ' (已記錄 GPS)' : ' (無 GPS 座標)'), 'success');
    updateAppState();
    
    // 如果有設定雲端同步網址，上班打卡時立即同步，以便其他裝置可以看到上班狀態
    if (webhookUrl) {
      syncWithGoogleSheets();
    }
  });
});

// --- Clock-Out Modal Controls ---
let modalGpsCoords = null;

btnClockOut.addEventListener('click', () => {
  if (btnClockOut.disabled) return;
  
  modalGpsCoords = null;
  modalClockOut.classList.add('active');
  modalGpsIndicator.innerHTML = '<div class="spinner spinner-xs"></div><span>正在背景預載 GPS 定位...</span>';
  
  getGPSLocation((coords) => {
    modalGpsCoords = coords;
    if (coords) {
      modalGpsIndicator.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        <span style="color: var(--success)">已就緒 GPS 座標</span>
      `;
    } else {
      modalGpsIndicator.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f43f5e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
        <span style="color: var(--danger)">無法獲取定位 (送出時將重試)</span>
      `;
    }
  });
});

function closeModal() {
  modalClockOut.classList.remove('active');
  formClockOut.reset();
  btnModalConfirm.disabled = false;
  btnModalConfirm.textContent = '確認下班打卡';
}

btnModalCancel.addEventListener('click', closeModal);
btnModalClose.addEventListener('click', closeModal);

// --- Clock-Out Submit (Fresh Geolocation on Submission) ---
formClockOut.addEventListener('submit', (e) => {
  e.preventDefault();
  
  const activeShift = getActiveShift();
  if (!activeShift) {
    showToast('打卡異常：找不到上班中的紀錄。', 'error');
    closeModal();
    return;
  }
  
  btnModalConfirm.disabled = true;
  btnModalConfirm.textContent = '正在重新確認 GPS 定位...';
  
  getGPSLocation((freshCoords) => {
    const finalCoords = freshCoords || modalGpsCoords;
    const now = new Date();
    const time = getLocalTimeString(now);
    
    activeShift.clockOut = {
      time: time,
      timestamp: now.getTime(),
      coords: finalCoords,
      restMinutes: Number(inputRestDuration.value) || 0,
      workDescription: inputWorkDesc.value.trim(),
      unfinishedTasks: inputUnfinished.value.trim()
    };
    activeShift.synced = false; // 標記為未同步，以便將完整的上下班紀錄更新至 Google Sheets
    
    localStorage.setItem('worktik_records', JSON.stringify(records));
    
    showToast('下班打卡成功！' + (finalCoords ? ' (已記錄最新 GPS)' : ' (無 GPS 座標)'), 'success');
    closeModal();
    updateAppState();
    
    if (webhookUrl) {
      syncWithGoogleSheets();
    }
  });
});

// --- Render History Lists ---
function renderHistory() {
  historyList.innerHTML = '';
  
  if (records.length === 0) {
    historyEmpty.style.display = 'flex';
    historyCount.textContent = '共 0 筆紀錄';
    return;
  }
  
  historyEmpty.style.display = 'none';
  historyCount.textContent = `共 ${records.length} 筆紀錄`;
  
  // Sort reverse chronologically by clockIn timestamp
  const sortedRecords = [...records].sort((a, b) => {
    const timeA = a.clockIn ? a.clockIn.timestamp : 0;
    const timeB = b.clockIn ? b.clockIn.timestamp : 0;
    return timeB - timeA;
  });
  
  sortedRecords.forEach(rec => {
    const card = document.createElement('div');
    card.className = `card history-card ${!rec.clockOut ? 'in-progress' : ''}`;
    
    const isSynced = rec.synced;
    const syncBadge = `<span class="history-badge ${isSynced ? 'sync-yes' : 'sync-no'}">${isSynced ? '已同步' : '未同步'}</span>`;
    
    let durationBadge = '';
    if (rec.clockOut) {
      const restMin = rec.clockOut.restMinutes || 0;
      const rawDiffMin = Math.round((rec.clockOut.timestamp - rec.clockIn.timestamp) / 60000);
      const diffMin = Math.max(0, rawDiffMin - restMin); // 扣除休息時間
      const h = Math.floor(diffMin / 60);
      const m = diffMin % 60;
      durationBadge = `<span class="history-badge" style="background: rgba(99, 102, 241, 0.1); color: #a78bfa; border: 1px solid rgba(99, 102, 241, 0.15)">工時 ${h}h ${m}m (${diffMin} 分)</span>`;
      if (restMin > 0) {
        durationBadge += ` <span class="history-badge" style="background: rgba(244, 63, 94, 0.1); color: var(--danger); border: 1px solid rgba(244, 63, 94, 0.15)">休息 ${restMin}m</span>`;
      }
    }
    
    let inGpsHtml = `<span class="gps-none">無座標</span>`;
    if (rec.clockIn && rec.clockIn.coords) {
      const lat = rec.clockIn.coords.latitude;
      const lng = rec.clockIn.coords.longitude;
      inGpsHtml = `<a href="https://www.google.com/maps/search/?api=1&query=${lat},${lng}" target="_blank" rel="noopener" class="gps-link">
        <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg> 地圖位置
      </a>`;
    }
    
    let outGpsHtml = `<span class="gps-none">無座標</span>`;
    let outTimeHtml = `<span class="time-val" style="color: var(--text-muted)">--:--:--</span>`;
    let workHtml = '';
    
    if (rec.clockOut) {
      outTimeHtml = `<span class="time-val">${rec.clockOut.time}</span>`;
      if (rec.clockOut.coords) {
        const lat = rec.clockOut.coords.latitude;
        const lng = rec.clockOut.coords.longitude;
        outGpsHtml = `<a href="https://www.google.com/maps/search/?api=1&query=${lat},${lng}" target="_blank" rel="noopener" class="gps-link">
          <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg> 地圖位置
        </a>`;
      }
      
      const unfinishedTxt = rec.clockOut.unfinishedTasks ? rec.clockOut.unfinishedTasks : '無';
      workHtml = `
        <div class="work-details">
          <div class="details-section">
            <span class="details-label">工作內容：</span>
            <span class="details-text">${rec.clockOut.workDescription}</span>
          </div>
          <div class="details-section">
            <span class="details-label">未完成事項：</span>
            <span class="details-text">${unfinishedTxt}</span>
          </div>
        </div>
      `;
    } else {
      workHtml = `
        <div class="work-details" style="border-left: 2px solid var(--warning); background: rgba(245, 158, 11, 0.05)">
          <span style="color: var(--warning); font-size: 12px; font-weight: 500;">進行中... 尚未完成下班打卡。</span>
        </div>
      `;
    }
    
    card.innerHTML = `
      <div class="history-card-header">
        <span class="history-date">${rec.date}</span>
        <div class="history-badges">
          ${durationBadge}
          ${syncBadge}
        </div>
      </div>
      <div class="history-times">
        <div class="time-box">
          <span class="time-label">上班打卡</span>
          <span class="time-val">${rec.clockIn.time}</span>
          ${inGpsHtml}
        </div>
        <div class="time-box">
          <span class="time-label">下班打卡</span>
          ${outTimeHtml}
          ${outGpsHtml}
        </div>
      </div>
      ${workHtml}
    `;
    
    historyList.appendChild(card);
  });
}

// --- Monthly Stats Calculation & Rendering ---
function renderStats() {
  statsList.innerHTML = '';
  
  const completedShifts = records.filter(r => r.clockIn && r.clockOut);
  
  if (completedShifts.length === 0) {
    statsEmpty.style.display = 'flex';
    return;
  }
  
  statsEmpty.style.display = 'none';
  
  // Group by YYYY-MM
  const monthlyData = {};
  
  completedShifts.forEach(r => {
    const month = r.date.substring(0, 7); // "YYYY-MM"
    if (!monthlyData[month]) {
      monthlyData[month] = {
        totalMs: 0,
        shiftsCount: 0,
        syncedCount: 0
      };
    }
    
    const durationMs = r.clockOut.timestamp - r.clockIn.timestamp;
    const restMs = (r.clockOut.restMinutes || 0) * 60000;
    const netDurationMs = Math.max(0, durationMs - restMs); // 扣除休息時間
    monthlyData[month].totalMs += netDurationMs;
    monthlyData[month].shiftsCount += 1;
    if (r.synced) {
      monthlyData[month].syncedCount += 1;
    }
  });
  
  // Sort months descending
  const sortedMonths = Object.keys(monthlyData).sort((a, b) => b.localeCompare(a));
  
  sortedMonths.forEach(month => {
    const data = monthlyData[month];
    const [year, mon] = month.split('-');
    
    // Total Hours and Minutes calculation
    const totalMinutes = Math.round(data.totalMs / 60000);
    const totalH = Math.floor(totalMinutes / 60);
    const totalM = totalMinutes % 60;
    
    // Average calculation
    const avgMinutes = Math.round(totalMinutes / data.shiftsCount);
    const avgH = Math.floor(avgMinutes / 60);
    const avgM = avgMinutes % 60;
    
    // Sync percentage
    const syncPct = Math.round((data.syncedCount / data.shiftsCount) * 100);
    
    const card = document.createElement('div');
    card.className = 'card stats-card';
    
    card.innerHTML = `
      <div class="stats-month-title">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        <span>${year} 年 ${mon} 月</span>
      </div>
      <div class="stats-main-number">
        <span class="stats-hours-value">${totalH} 小時 ${totalM} 分鐘</span>
        <span class="stats-hours-label">當月累計工作時數</span>
      </div>
      <div class="stats-grid">
        <div class="stats-item">
          <span class="stats-item-label">出勤次數</span>
          <span class="stats-item-val">${data.shiftsCount} 次</span>
        </div>
        <div class="stats-item">
          <span class="stats-item-label">平均單次工時</span>
          <span class="stats-item-val">${avgH}h ${avgM}m</span>
        </div>
        <div class="stats-item" style="grid-column: span 2; margin-top: 4px; border-top: 1px solid rgba(255,255,255,0.03); padding-top: 8px; display: flex; flex-direction: row; justify-content: space-between; align-items: center;">
          <span class="stats-item-label">雲端同步率</span>
          <span class="stats-item-val" style="font-size: 12px; color: ${syncPct === 100 ? 'var(--success)' : 'var(--warning)'}">${data.syncedCount} / ${data.shiftsCount} 筆 (${syncPct}%)</span>
        </div>
      </div>
    `;
    
    statsList.appendChild(card);
  });
}

// --- CSV Export Logic ---
btnExportCsv.addEventListener('click', () => {
  if (records.length === 0) {
    showToast('沒有可供匯出的打卡資料。', 'error');
    return;
  }
  
  // CSV Headers
  let csvContent = '\uFEFF'; // Add UTF-8 BOM to prevent Chinese character corruption in Excel
  csvContent += '日期,上班時間,上班緯度,上班經度,下班時間,下班緯度,下班經度,休息時間(分鐘),工作時長(分鐘),本日工作描述,未完成事項,同步狀態\r\n';
  
  records.forEach(r => {
    let restMin = '';
    let durationMin = '';
    
    if (r.clockIn && r.clockOut) {
      restMin = r.clockOut.restMinutes || 0;
      const rawDiff = Math.round((r.clockOut.timestamp - r.clockIn.timestamp) / 60000);
      durationMin = Math.max(0, rawDiff - restMin);
    }
    
    const row = [
      r.date,
      r.clockIn.time,
      r.clockIn.coords ? r.clockIn.coords.latitude : '',
      r.clockIn.coords ? r.clockIn.coords.longitude : '',
      r.clockOut ? r.clockOut.time : '',
      r.clockOut && r.clockOut.coords ? r.clockOut.coords.latitude : '',
      r.clockOut && r.clockOut.coords ? r.clockOut.coords.longitude : '',
      restMin,
      durationMin,
      r.clockOut ? `"${r.clockOut.workDescription.replace(/"/g, '""')}"` : '',
      r.clockOut ? `"${r.clockOut.unfinishedTasks.replace(/"/g, '""')}"` : '',
      r.synced ? '已同步' : '未同步'
    ];
    csvContent += row.join(',') + '\r\n';
  });
  
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `WorkTik_打卡紀錄_${getLocalDateString(new Date())}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast('CSV 匯出成功！', 'success');
});

// --- Google Sheets Download / Merge Logic (Bi-directional Sync) ---
async function fetchCloudRecords(silent = false) {
  if (!webhookUrl) return;
  
  if (!silent) {
    syncBanner.classList.remove('hidden');
    document.getElementById('sync-banner-text').textContent = '正在連線雲端下載歷史打卡...';
  }
  
  try {
    const response = await fetch(webhookUrl);
    const cloudRecs = await response.json();
    
    if (Array.isArray(cloudRecs)) {
      const unsynced = records.filter(r => !r.synced);
      const mergedMap = new Map();
      
      // Add all cloud records (they are synced)
      cloudRecs.forEach(cr => {
        const key = `${cr.date}_${cr.clockIn ? cr.clockIn.time : ''}`;
        mergedMap.set(key, cr);
      });
      
      // Preserve local unsynced records (they overwrite or coexist)
      unsynced.forEach(lr => {
        const key = `${lr.date}_${lr.clockIn ? lr.clockIn.time : ''}`;
        mergedMap.set(key, lr);
      });
      
      records = Array.from(mergedMap.values());
      localStorage.setItem('worktik_records', JSON.stringify(records));
      
      if (!silent) {
        showToast('雲端歷史資料下載並同步完成！', 'success');
      }
      renderHistory();
      updateAppState();
    } else {
      throw new Error('雲端返回格式不正確');
    }
  } catch (error) {
    console.error('Failed to fetch from Google Sheets:', error);
    if (!silent) {
      showToast('下載雲端紀錄失敗，請確認網路與網址配置。', 'error');
    }
  } finally {
    if (!silent) {
      syncBanner.classList.add('hidden');
    }
  }
}

// --- Google Sheets Sync Logic (Upload then Download) ---
async function syncWithGoogleSheets() {
  if (!webhookUrl) {
    showToast('尚未設定 API 網址，進入模擬同步模式...', 'info');
    syncBanner.classList.remove('hidden');
    document.getElementById('sync-banner-text').textContent = '正在連線雲端 (模擬同步)...';
    
    await new Promise(resolve => setTimeout(resolve, 1500));
    
    syncBanner.classList.add('hidden');
    showToast('模擬同步完成！(請於設定頁貼上 Google Apps Script 網址以正式同步)', 'success');
    return;
  }
  
  const unsyncedRecords = records.filter(r => !r.synced);
  
  if (unsyncedRecords.length > 0) {
    syncBanner.classList.remove('hidden');
    document.getElementById('sync-banner-text').textContent = `正在上傳 ${unsyncedRecords.length} 筆本地打卡紀錄...`;
    
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        mode: 'cors',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8'
        },
        body: JSON.stringify(unsyncedRecords)
      });
      
      const result = await response.json();
      
      if (result.status === 'success') {
        unsyncedRecords.forEach(r => r.synced = true);
        localStorage.setItem('worktik_records', JSON.stringify(records));
        showToast(`上傳成功！已將 ${unsyncedRecords.length} 筆資料寫入 Google Sheets`, 'success');
      } else {
        throw new Error(result.message || '雲端處理程序出錯');
      }
    } catch (error) {
      console.error('Google Sheets sync error:', error);
      showToast(`上傳失敗: ${error.message || '網路連線異常'}`, 'error');
      syncBanner.classList.add('hidden');
      return; // Stop here if upload failed
    }
  }
  
  // Download and merge cloud history
  await fetchCloudRecords();
}

btnSyncSheets.addEventListener('click', syncWithGoogleSheets);

// --- Settings Section Controller ---
if (inputWebhookUrl) {
  inputWebhookUrl.value = webhookUrl;
}

btnSaveSettings.addEventListener('click', () => {
  const urlVal = inputWebhookUrl.value.trim();
  if (urlVal && !urlVal.startsWith('https://script.google.com/')) {
    showToast('網址格式錯誤！應為 https://script.google.com/ 開頭', 'error');
    return;
  }
  
  webhookUrl = urlVal;
  localStorage.setItem('worktik_webhook_url', webhookUrl);
  showToast('設定已成功儲存！', 'success');
  
  if (webhookUrl) {
    fetchCloudRecords(true); // Silent fetch immediately after saving new URL
  }
});

btnCopyCode.addEventListener('click', () => {
  const codeText = codeSnippet.textContent;
  
  navigator.clipboard.writeText(codeText).then(() => {
    const oldText = btnCopyCode.textContent;
    btnCopyCode.textContent = '已複製！';
    btnCopyCode.style.background = 'var(--success)';
    btnCopyCode.style.borderColor = 'var(--success)';
    
    setTimeout(() => {
      btnCopyCode.textContent = oldText;
      btnCopyCode.style.background = '';
      btnCopyCode.style.borderColor = '';
    }, 2000);
    showToast('程式碼已複製到剪貼簿，請至 Google Apps Script 貼上。', 'success');
  }).catch(err => {
    console.error('Copy error:', err);
    showToast('複製失敗，請手動選取程式碼進行複製。', 'error');
  });
});

// --- Offline & Online Monitor ---
window.addEventListener('online', () => {
  const netStatus = document.getElementById('network-status');
  netStatus.className = 'badge online';
  netStatus.querySelector('.label').textContent = '線上';
  showToast('網路連線已恢復', 'success');
});

window.addEventListener('offline', () => {
  const netStatus = document.getElementById('network-status');
  netStatus.className = 'badge offline';
  netStatus.querySelector('.label').textContent = '離線';
  showToast('網路已斷開，打卡功能將保存在本地瀏覽器', 'info');
});

// --- Auto-sync on Load ---
if (webhookUrl) {
  fetchCloudRecords(true); // Silent fetch on load
}

// --- Register Service Worker ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => {
        console.log('ServiceWorker registered successfully with scope: ', reg.scope);
      })
      .catch(err => {
        console.warn('ServiceWorker registration failed: ', err);
      });
  });
}

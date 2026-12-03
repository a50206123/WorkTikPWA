import {
  AUTH_READY_TIMEOUT_MS,
  CLOUD_SYNC_TIMEOUT_MS,
  assignStableIds,
  deleteRecordById,
  cloudToastKey,
  describeCloudError,
  formatImportPreviewMessage,
  getCloudErrorCode,
  isStickyCloudError,
  parseFirebaseConfig,
  previewSheetImport,
  mergeCloudAndLocal,
  recordMergeKey,
  sanitizeRecords,
  shouldFlushUnsynced,
  uploadTimeoutMs,
  withTimeout,
} from './logic.js';
import {
  FirestoreStore,
  clearFirebaseConfig,
  getSavedFirebaseConfig,
  getWebhookUrl,
  loadLocalRecords,
  saveFirebaseConfig,
  saveLocalRecords,
  setWebhookUrl,
} from './store.js';

const APP_VERSION = '1.1.6';

// Initialize State from LocalStorage
let records = loadLocalRecords();
let webhookUrl = getWebhookUrl();
let cloudStore = null;
let cloudInitPromise = null;
let applyingCloudSnapshot = false;
let unsubCloudData = null;
let syncingCloud = false;
let flushUnsyncedPromise = null;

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
const todayDurationDisplay = document.getElementById('today-duration-display');
const todayDurationSub = document.getElementById('today-duration-sub');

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

// Backfill Modal Elements
const btnAddBackfill = document.getElementById('btn-add-backfill');
const modalBackfill = document.getElementById('modal-backfill');
const formBackfill = document.getElementById('form-backfill');
const btnBackfillClose = document.getElementById('btn-backfill-close');
const btnBackfillCancel = document.getElementById('btn-backfill-cancel');
const inputBfDate = document.getElementById('input-bf-date');
const inputBfInTime = document.getElementById('input-bf-in-time');
const inputBfOutTime = document.getElementById('input-bf-out-time');
const inputBfRest = document.getElementById('input-bf-rest');
const inputBfDesc = document.getElementById('input-bf-desc');
const inputBfUnfinished = document.getElementById('input-bf-unfinished');

// Backfill In Modal Elements
const btnAddBackfillIn = document.getElementById('btn-add-backfill-in');
const modalBackfillIn = document.getElementById('modal-backfill-in');
const formBackfillIn = document.getElementById('form-backfill-in');
const btnBackfillInClose = document.getElementById('btn-backfill-in-close');
const btnBackfillInCancel = document.getElementById('btn-backfill-in-cancel');
const inputBfInDate = document.getElementById('input-bf-in-date');
const inputBfInTimeVal = document.getElementById('input-bf-in-time-val');
const btnVoidShift = document.getElementById('btn-void-shift');

const inputFirebaseConfig = document.getElementById('input-firebase-config');
const btnSaveFirebase = document.getElementById('btn-save-firebase');
const btnSignIn = document.getElementById('btn-google-signin');
const btnSignOut = document.getElementById('btn-google-signout');
const btnClearFirebase = document.getElementById('btn-clear-firebase');
const authStatusText = document.getElementById('auth-status-text');
const btnPreviewImport = document.getElementById('btn-preview-import');
const importPreviewBox = document.getElementById('import-preview-box');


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
function findToastByKey(key) {
  if (!toastContainer) return null;
  return Array.from(toastContainer.querySelectorAll('[data-toast-key]')).find((el) => el.dataset.toastKey === key) || null;
}

function dismissToastEl(toast) {
  if (!toast || toast.dataset.closing === '1') return;
  toast.dataset.closing = '1';
  if (toast._hideTimer) {
    clearTimeout(toast._hideTimer);
    toast._hideTimer = null;
  }
  toast.classList.remove('show');
  setTimeout(() => toast.remove(), 400);
}

function showToast(message, type = 'info', opts = {}) {
  if (!toastContainer) return;
  const key = opts.key || cloudToastKey(type, message, opts.code);
  const existing = findToastByKey(key);
  if (existing && existing.dataset.closing !== '1') {
    return;
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.dataset.toastKey = key;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'toast-icon';
  iconWrap.setAttribute('aria-hidden', 'true');
  if (type === 'success') {
    iconWrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  } else if (type === 'error') {
    iconWrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
  } else {
    iconWrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
  }

  const text = document.createElement('span');
  text.className = 'toast-message';
  text.textContent = String(message || '');

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', '關閉提示');
  close.textContent = '×';
  close.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    dismissToastEl(toast);
  });

  toast.append(iconWrap, text, close);
  toastContainer.appendChild(toast);
  setTimeout(() => toast.classList.add('show'), 50);

  const sticky = !!opts.sticky;
  if (!sticky) {
    const duration = type === 'error' ? 6000 : 3000;
    toast._hideTimer = setTimeout(() => dismissToastEl(toast), duration);
  }
}

function showCloudError(err, opts = {}) {
  const offline = opts.offline ?? (typeof navigator !== 'undefined' && navigator.onLine === false);
  const message = describeCloudError(err, { offline });
  showToast(message, 'error', {
    code: getCloudErrorCode(err) || (offline ? 'offline' : ''),
    sticky: isStickyCloudError(err, { offline }),
  });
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

// --- Today's Accumulated Duration Calculation ---
function updateTodayDuration() {
  const today = getLocalDateString(new Date());
  let totalMs = 0;
  let completedShiftsCount = 0;
  
  // Calculate completed shifts for today
  records.forEach(r => {
    if (r.date === today && r.clockIn && r.clockOut) {
      const durationMs = r.clockOut.timestamp - r.clockIn.timestamp;
      const restMs = (r.clockOut.restMinutes || 0) * 60000;
      const netDurationMs = Math.max(0, durationMs - restMs);
      totalMs += netDurationMs;
      completedShiftsCount++;
    }
  });

  const activeShift = getActiveShift();
  let activeMs = 0;
  
  // If there's an active shift today, add its elapsed time to today's total
  if (activeShift && activeShift.date === today) {
    activeMs = Date.now() - activeShift.clockIn.timestamp;
    totalMs += activeMs;
  }
  
  const totalMinutes = Math.round(totalMs / 60000);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  
  const formattedHours = String(h).padStart(2, '0');
  const formattedMinutes = String(m).padStart(2, '0');
  
  if (todayDurationDisplay) {
    todayDurationDisplay.textContent = `${formattedHours}:${formattedMinutes}`;
  }
  if (todayDurationSub) {
    let subText = `今日已完成 ${completedShiftsCount} 筆打卡`;
    if (activeShift && activeShift.date === today) {
      const activeH = Math.floor(activeMs / 3600000);
      const activeM = Math.floor((activeMs % 3600000) / 60000);
      subText += ` (含上班中 ${activeH}小時${activeM}分鐘)`;
    }
    todayDurationSub.textContent = subText;
  }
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
    
    updateTodayDuration();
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
      
      updateTodayDuration();
    };
    
    updateTimer();
    durationTimerInterval = setInterval(updateTimer, 1000);
  }
}

updateAppState();


function isCloudReady() {
  return !!(cloudStore && cloudStore.isSignedIn());
}

function saveRecordsLocal() {
  assignStableIds(records);
  saveLocalRecords(records);
}

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isCloudBlocked() {
  return !!(cloudStore && typeof cloudStore.isCloudBlocked === 'function' && cloudStore.isCloudBlocked());
}

function flushGate(signedIn = isCloudReady()) {
  return shouldFlushUnsynced({
    hasConfig: !!getSavedFirebaseConfig(),
    signedIn,
    online: !isOffline(),
    cloudBlocked: isCloudBlocked(),
  });
}

/**
 * 若已有 Firebase 設定，等初始化與登入狀態就緒。
 * 未登入、離線或沒有設定時回傳 false，不報錯。
 * @returns {Promise<boolean>}
 */
async function ensureCloudReadyForUpload() {
  if (isOffline() || !getSavedFirebaseConfig()) return false;
  try {
    await initCloudStore();
  } catch (err) {
    console.error('初始化雲端失敗：', err);
    return false;
  }
  if (!cloudStore) return false;
  if (typeof cloudStore.waitForAuthReady === 'function' && !cloudStore.isSignedIn()) {
    try {
      await cloudStore.waitForAuthReady(AUTH_READY_TIMEOUT_MS);
    } catch (err) {
      console.warn('等待登入狀態時發生問題：', err);
    }
  }
  return isCloudReady();
}

async function persistShift(rec, opts = {}) {
  if (!rec) return false;
  rec.id = rec.id || ('shift_' + Date.now());
  rec.synced = false;
  saveRecordsLocal();

  if (isOffline()) {
    updateAppState();
    return false;
  }

  if (!isCloudReady()) {
    const ready = await ensureCloudReadyForUpload();
    if (!ready) {
      rec.synced = false;
      saveRecordsLocal();
      updateAppState();
      return false;
    }
  }

  if (isCloudBlocked()) {
    const blocked = typeof cloudStore.getLastCloudError === 'function' ? cloudStore.getLastCloudError() : null;
    if (blocked && !opts.silentBlocked) showCloudError(blocked);
    rec.synced = false;
    saveRecordsLocal();
    updateAppState();
    return false;
  }

  try {
    const saved = await cloudStore.upsert(rec);
    rec.id = saved.id;
    rec.synced = true;
    applySyncedState(saved.id, rec);
    saveRecordsLocal();
    updateAppState();
    return true;
  } catch (err) {
    console.error('寫入 Firestore 失敗：', err?.code || '', err);
    rec.synced = false;
    saveRecordsLocal();
    updateAppState();
    showCloudError(err);
    return false;
  }
}

/**
 * 把尚未同步的本機班次補傳到雲端。未登入或離線時靜默略過；permission-denied 不重試。
 * @returns {Promise<number>}
 */
async function flushUnsyncedToCloud() {
  if (flushUnsyncedPromise) return flushUnsyncedPromise;
  flushUnsyncedPromise = (async () => {
    if (isOffline() || !getSavedFirebaseConfig()) return 0;
    const ready = await ensureCloudReadyForUpload();
    if (!flushGate(ready)) return 0;
    return persistAllUnsynced();
  })().finally(() => {
    flushUnsyncedPromise = null;
  });
  return flushUnsyncedPromise;
}

async function persistAllUnsynced() {
  const unsynced = records.filter((r) => !r.synced);
  if (!isCloudReady() || unsynced.length === 0) return 0;
  if (cloudStore && typeof cloudStore.isCloudBlocked === 'function' && cloudStore.isCloudBlocked()) {
    const blocked = typeof cloudStore.getLastCloudError === 'function' ? cloudStore.getLastCloudError() : null;
    if (blocked) showCloudError(blocked);
    return 0;
  }

  if (unsynced.length > 1 && typeof cloudStore.importMany === 'function') {
    try {
      const saved = await withTimeout(
        cloudStore.importMany(unsynced),
        uploadTimeoutMs(unsynced.length),
        '上傳本地紀錄逾時，請檢查網路後再試'
      );
      const byId = new Map((saved || []).map((s) => [s.id, s]));
      unsynced.forEach((rec) => {
        const match = byId.get(rec.id);
        rec.synced = true;
        if (match) rec.id = match.id;
        applySyncedState(rec.id, rec);
      });
      saveRecordsLocal();
      updateAppState();
      return (saved || []).length;
    } catch (err) {
      console.error('批次上傳失敗：', err?.code || '', err);
      showCloudError(err);
      return 0;
    }
  }

  let uploaded = 0;
  for (const rec of unsynced) {
    if (cloudStore && typeof cloudStore.isCloudBlocked === 'function' && cloudStore.isCloudBlocked()) {
      break;
    }
    const ok = await persistShift(rec);
    if (ok) uploaded += 1;
    else if (cloudStore && typeof cloudStore.isCloudBlocked === 'function' && cloudStore.isCloudBlocked()) {
      break;
    }
  }
  return uploaded;
}

async function deleteShiftById(id) {
  records = deleteRecordById(records, id);
  saveRecordsLocal();
  if (isCloudReady()) {
    try {
      await cloudStore.remove(id);
    } catch (err) {
      console.error('刪除 Firestore 班次失敗：', err?.code || '', err);
      showCloudError(err);
      throw err;
    }
  }
}

function applyMergedRecords(merged) {
  applyingCloudSnapshot = true;
  records = sanitizeRecords(merged);
  assignStableIds(records);
  saveRecordsLocal();
  updateAppState();
  applyingCloudSnapshot = false;
}

function currentAuthLabel() {
  if (!cloudStore) return '尚未設定 Firebase';
  if (!cloudStore.user) return '已設定 Firebase，請使用 Google 帳號登入';
  const email = cloudStore.user.email || cloudStore.user.uid;
  return `已登入：${email}`;
}

function refreshAuthUi() {
  if (authStatusText) {
    authStatusText.textContent = currentAuthLabel();
  }
  const signedIn = isCloudReady();
  if (btnSignIn) btnSignIn.disabled = !cloudStore || signedIn;
  if (btnSignOut) btnSignOut.disabled = !signedIn;
  if (btnPreviewImport) btnPreviewImport.disabled = !signedIn;
}

function handleCloudSnapshot(cloudRecords) {
  if (applyingCloudSnapshot || syncingCloud) return;
  const merged = mergeCloudAndLocal(cloudRecords, records);
  applyMergedRecords(merged);
}

function applySyncedState(id, recHint) {
  const savedId = id || recHint?.id;
  const key = recHint ? recordMergeKey(recHint) : '';
  const current = records.find((r) => (savedId && r.id === savedId) || (key && recordMergeKey(r) === key));
  if (!current) return;
  current.synced = true;
  if (savedId) current.id = savedId;
}

async function initCloudStore() {
  if (cloudInitPromise) return cloudInitPromise;
  cloudInitPromise = (async () => {
    const config = getSavedFirebaseConfig();
    if (!config) {
      cloudStore = null;
      refreshAuthUi();
      return;
    }
    try {
      cloudStore = await FirestoreStore.create(config);
      cloudStore.onAuth(async (user) => {
        refreshAuthUi();
        if (user) {
          // 先掛上即時監聽，避免 getDocs 卡住時永遠收不到另一台裝置的上班狀態
          if (typeof cloudStore.subscribe === 'function') {
            if (unsubCloudData) unsubCloudData();
            unsubCloudData = cloudStore.subscribe(
              (cloudRecs) => handleCloudSnapshot(cloudRecs),
              (err) => showCloudError(err)
            );
          }
          try {
            const cloud = typeof cloudStore.waitForFirstSnapshot === 'function'
              ? await cloudStore.waitForFirstSnapshot(CLOUD_SYNC_TIMEOUT_MS)
              : await cloudStore.loadAll(CLOUD_SYNC_TIMEOUT_MS);
            applyMergedRecords(mergeCloudAndLocal(cloud, records));
            await flushUnsyncedToCloud();
          } catch (err) {
            console.error('載入雲端打卡失敗：', err);
            showCloudError(err);
          }
        }
      });
    } catch (err) {
      console.error('初始化 Firebase 失敗：', err);
      cloudStore = null;
      showToast(`無法初始化 Firebase：${err.message || '請檢查設定'}`, 'error');
    }
    refreshAuthUi();
  })();
  return cloudInitPromise;
}

function ensureCloudSubscription() {
  if (!cloudStore || typeof cloudStore.subscribe !== 'function') return;
  if (unsubCloudData) return;
  unsubCloudData = cloudStore.subscribe(
    (cloudRecs) => handleCloudSnapshot(cloudRecs),
    (err) => showCloudError(err)
  );
}

async function syncWithCloud() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showCloudError(null, { offline: true });
    return;
  }
  if (!getSavedFirebaseConfig()) {
    showToast('請先在設定頁貼上 Firebase 設定並登入 Google 帳號', 'info');
    return;
  }
  if (!cloudStore) {
    showToast('正在初始化雲端，請稍候再按同步；若持續失敗請到設定頁重新登入', 'info');
    initCloudStore();
    return;
  }
  if (!isCloudReady()) {
    showToast('尚未登入 Google 帳號，請到設定頁登入後再同步', 'info');
    return;
  }

  syncBanner.classList.remove('hidden');
  document.getElementById('sync-banner-text').textContent = '正在與 Firestore 同步打卡紀錄...';
  syncingCloud = true;
  try {
    if (typeof cloudStore.clearCloudBlock === 'function') {
      cloudStore.clearCloudBlock();
    }
    if (typeof cloudStore.resumeListening === 'function') {
      cloudStore.resumeListening();
    }
    ensureCloudSubscription();
    const pull = typeof cloudStore.waitForFirstSnapshot === 'function'
      ? cloudStore.waitForFirstSnapshot(CLOUD_SYNC_TIMEOUT_MS)
      : cloudStore.loadAll(CLOUD_SYNC_TIMEOUT_MS);
    const cloud = await pull;
    applyMergedRecords(mergeCloudAndLocal(cloud, records));
    const uploaded = await persistAllUnsynced();
    try {
      const refreshed = await cloudStore.loadAll(CLOUD_SYNC_TIMEOUT_MS);
      applyMergedRecords(mergeCloudAndLocal(refreshed, records));
    } catch (refreshErr) {
      // 上傳已完成時，改用目前 snapshot，不要讓第二次讀取卡住整段同步
      console.warn('重新整理雲端資料時發生問題，改用目前已同步的資料：', refreshErr);
    }
    showToast(uploaded > 0 ? `同步完成！已上傳 ${uploaded} 筆本地紀錄` : '同步完成，雲端資料已是最新', 'success');
  } catch (err) {
    console.error('同步失敗：', err);
    showCloudError(err);
  } finally {
    syncingCloud = false;
    syncBanner.classList.add('hidden');
  }
}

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
    persistShift(newRecord);

    showToast('上班打卡成功！' + (coords ? ' (已記錄 GPS)' : ' (無 GPS 座標)'), 'success');
    updateAppState();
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

if (btnVoidShift) {
  btnVoidShift.addEventListener('click', async () => {
    const activeShift = getActiveShift();
    if (!activeShift) {
      showToast('打卡異常：找不到上班中的紀錄。', 'error');
      closeModal();
      return;
    }
    if (!confirm('確定要刪除這筆上班打卡、不記錄嗎？此動作會同時刪除本地與雲端資料，且無法復原。')) {
      return;
    }
    btnVoidShift.disabled = true;
    try {
      await deleteShiftById(activeShift.id);
      closeModal();
      updateAppState();
      showToast('已刪除這筆打卡，未記錄。', 'info');
    } catch (err) {
      showToast(`刪除失敗：${err.message || '請稍後再試'}`, 'error');
    } finally {
      btnVoidShift.disabled = false;
    }
  });
}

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
    persistShift(activeShift);

    showToast('下班打卡成功！' + (finalCoords ? ' (已記錄最新 GPS)' : ' (無 GPS 座標)'), 'success');
    closeModal();
    updateAppState();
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
  
  historyList.className = 'history-list';
  
  sortedRecords.forEach(rec => {
    const item = document.createElement('div');
    item.className = 'history-item';
    
    const isSynced = rec.synced;
    const syncDotClass = isSynced ? 'synced' : 'unsynced';
    const syncTooltip = isSynced ? '已同步至雲端' : '未同步，點選同步上傳';
    
    let durationText = '進行中';
    let durationBadge = '';
    let restMin = 0;
    
    if (rec.clockOut) {
      restMin = rec.clockOut.restMinutes || 0;
      const rawDiffMin = Math.round((rec.clockOut.timestamp - rec.clockIn.timestamp) / 60000);
      const diffMin = Math.max(0, rawDiffMin - restMin);
      const h = Math.floor(diffMin / 60);
      const m = diffMin % 60;
      durationText = `${h}h ${m}m`;
      durationBadge = `<span class="history-item-duration">工時 ${durationText}</span>`;
    } else {
      durationBadge = `<span class="history-item-duration" style="background: rgba(245, 158, 11, 0.1); color: var(--warning); border-color: rgba(245, 158, 11, 0.15)">進行中</span>`;
    }
    
    const clockInTimeStr = rec.clockIn ? rec.clockIn.time : '--:--';
    const clockOutTimeStr = rec.clockOut ? rec.clockOut.time : '進行中...';
    
    // GPS Links
    let inGpsHtml = '<span style="color: var(--text-muted)">無 GPS</span>';
    if (rec.clockIn && rec.clockIn.coords) {
      const lat = rec.clockIn.coords.latitude;
      const lng = rec.clockIn.coords.longitude;
      inGpsHtml = `<a href="https://www.google.com/maps/search/?api=1&query=${lat},${lng}" target="_blank" rel="noopener" class="gps-link" style="font-size: 11px;">📍 定位</a>`;
    }
    
    let outGpsHtml = '<span style="color: var(--text-muted)">無 GPS</span>';
    if (rec.clockOut && rec.clockOut.coords) {
      const lat = rec.clockOut.coords.latitude;
      const lng = rec.clockOut.coords.longitude;
      outGpsHtml = `<a href="https://www.google.com/maps/search/?api=1&query=${lat},${lng}" target="_blank" rel="noopener" class="gps-link" style="font-size: 11px;">📍 定位</a>`;
    }
    
    const workDesc = rec.clockOut ? rec.clockOut.workDescription : '上班打卡成功，下班尚未登記。';
    const unfinished = rec.clockOut ? (rec.clockOut.unfinishedTasks || '無') : '--';
    
    item.innerHTML = `
      <div class="history-item-summary">
        <div class="history-item-left">
          <svg class="history-arrow" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="9 18 15 12 9 6"/></svg>
          <span class="history-item-date">${rec.date}</span>
        </div>
        <div class="history-item-center">
          ${clockInTimeStr} ~ ${clockOutTimeStr}
        </div>
        <div class="history-item-right">
          ${durationBadge}
          <div class="history-sync-dot ${syncDotClass}" title="${syncTooltip}"></div>
        </div>
      </div>
      <div class="history-item-details">
        <div class="details-content">
          <div class="details-grid-row">
            <div class="details-item-box">
              <span class="details-box-label">上班時間 & 位置</span>
              <span class="details-box-val">${clockInTimeStr} (${inGpsHtml})</span>
            </div>
            <div class="details-item-box">
              <span class="details-box-label">下班時間 & 位置</span>
              <span class="details-box-val">${clockOutTimeStr} (${outGpsHtml})</span>
            </div>
          </div>
          <div class="details-grid-row">
            <div class="details-item-box">
              <span class="details-box-label">休息時間</span>
              <span class="details-box-val">${restMin} 分鐘</span>
            </div>
            <div class="details-item-box">
              <span class="details-box-label">實際工作時長</span>
              <span class="details-box-val" style="color: #a78bfa">${durationText}</span>
            </div>
          </div>
          <div class="details-item-box">
            <span class="details-box-label">本日工作描述</span>
            <span class="details-box-val" style="white-space: pre-wrap; font-weight: normal; line-height: 1.4; color: var(--text-secondary);">${workDesc}</span>
          </div>
          <div class="details-item-box">
            <span class="details-box-label">未完成事項 / 明日待辦</span>
            <span class="details-box-val ${unfinished !== '無' && unfinished !== '--' ? 'unfinished' : ''}" style="white-space: pre-wrap; font-weight: normal; line-height: 1.4; color: var(--text-secondary);">${unfinished}</span>
          </div>
          
          <button class="btn-delete-record" data-id="${rec.id}">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
            刪除此紀錄
          </button>
        </div>
      </div>
    `;
    
    // Toggle expand event
    const summary = item.querySelector('.history-item-summary');
    summary.addEventListener('click', (e) => {
      const isExpanded = item.classList.contains('expanded');
      
      // Close other expanded items
      document.querySelectorAll('.history-item.expanded').forEach(otherItem => {
        if (otherItem !== item) {
          otherItem.classList.remove('expanded');
          otherItem.querySelector('.history-item-details').style.maxHeight = null;
        }
      });
      
      if (isExpanded) {
        item.classList.remove('expanded');
        item.querySelector('.history-item-details').style.maxHeight = null;
      } else {
        item.classList.add('expanded');
        const details = item.querySelector('.history-item-details');
        details.style.maxHeight = details.scrollHeight + 'px';
      }
    });
    
    // Delete record event
    const btnDelete = item.querySelector('.btn-delete-record');
    btnDelete.addEventListener('click', (e) => {
      e.stopPropagation(); // 阻止風琴拉簾觸發
      const recordId = btnDelete.getAttribute('data-id');
      
      if (confirm('確定要刪除這筆打卡紀錄嗎？此動作會同時刪除本地與雲端資料，且無法復原。')) {
        deleteShiftById(recordId).then(() => {
          showToast('紀錄已成功刪除！', 'info');
          updateAppState();
        }).catch(() => {
          updateAppState();
        });
      }
    });
    
    historyList.appendChild(item);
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
        syncedCount: 0,
        datesSet: new Set() // 用於計算不重複的出勤天數
      };
    }
    
    const durationMs = r.clockOut.timestamp - r.clockIn.timestamp;
    const restMs = (r.clockOut.restMinutes || 0) * 60000;
    const netDurationMs = Math.max(0, durationMs - restMs); // 扣除休息時間
    monthlyData[month].totalMs += netDurationMs;
    monthlyData[month].shiftsCount += 1;
    monthlyData[month].datesSet.add(r.date);
    if (r.synced) {
      monthlyData[month].syncedCount += 1;
    }
  });
  
  // Sort months descending
  const sortedMonths = Object.keys(monthlyData).sort((a, b) => b.localeCompare(a));
  
  sortedMonths.forEach(month => {
    const data = monthlyData[month];
    const [year, mon] = month.split('-');
    const attendanceDays = data.datesSet.size; // 出勤天數
    
    // Total Hours and Minutes calculation
    const totalMinutes = Math.round(data.totalMs / 60000);
    const totalH = Math.floor(totalMinutes / 60);
    const totalM = totalMinutes % 60;
    
    // Average calculation (平均單日工時：總工時 / 出勤天數)
    const avgMinutes = Math.round(totalMinutes / attendanceDays);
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
          <span class="stats-item-label">出勤天數</span>
          <span class="stats-item-val">${attendanceDays} 天</span>
        </div>
        <div class="stats-item">
          <span class="stats-item-label">平均單日工時</span>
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

// --- Firestore 同步 ---
async function fetchCloudRecords(silent = false) {
  if (!isCloudReady()) return;
  if (!silent) {
    syncBanner.classList.remove('hidden');
    document.getElementById('sync-banner-text').textContent = '正在從 Firestore 下載打卡紀錄...';
  }
  try {
    const cloud = await cloudStore.loadAll(CLOUD_SYNC_TIMEOUT_MS);
    applyMergedRecords(mergeCloudAndLocal(cloud, records));
    if (!silent) {
      showToast('雲端打卡資料已同步完成！', 'success');
    }
  } catch (error) {
    console.error('Failed to fetch from Firestore:', error);
    if (!silent) {
      showCloudError(error);
    }
  } finally {
    if (!silent) {
      syncBanner.classList.add('hidden');
    }
  }
}

btnSyncSheets.addEventListener('click', syncWithCloud);

// --- Settings Section Controller ---
if (inputWebhookUrl) {
  inputWebhookUrl.value = webhookUrl;
}

if (inputFirebaseConfig) {
  const saved = getSavedFirebaseConfig();
  if (saved) {
    inputFirebaseConfig.value = JSON.stringify(saved, null, 2);
  }
}

refreshAuthUi();

if (btnSaveSettings) {
  btnSaveSettings.addEventListener('click', () => {
    const urlVal = inputWebhookUrl.value.trim();
    if (urlVal && !urlVal.startsWith('https://script.google.com/')) {
      showToast('網址格式錯誤！應為 https://script.google.com/ 開頭', 'error');
      return;
    }
    webhookUrl = urlVal;
    setWebhookUrl(webhookUrl);
    showToast('已儲存 Google 試算表匯入網址（僅供一次性匯入）', 'success');
  });
}

if (btnSaveFirebase) {
  btnSaveFirebase.addEventListener('click', async () => {
    const raw = inputFirebaseConfig ? inputFirebaseConfig.value : '';
    try {
      const parsed = parseFirebaseConfig(raw);
      saveFirebaseConfig(parsed);
      cloudInitPromise = null;
      if (unsubCloudData) {
        unsubCloudData();
        unsubCloudData = null;
      }
      showToast('已儲存 Firebase 設定，正在初始化雲端...', 'success');
      await initCloudStore();
    } catch (err) {
      showToast(err?.message || 'Firebase 設定格式有誤', 'error');
    }
  });
}

if (btnSignIn) {
  btnSignIn.addEventListener('click', async () => {
    if (!cloudStore) {
      showToast('請先貼上並儲存 Firebase 設定', 'info');
      return;
    }
    try {
      await cloudStore.signIn();
      showToast('已登入 Google 帳號', 'success');
    } catch (err) {
      console.error('Google 登入失敗：', err);
      showToast(`登入失敗：${err.message || err.code || '請再試一次'}`, 'error');
    }
  });
}

if (btnSignOut) {
  btnSignOut.addEventListener('click', async () => {
    if (!cloudStore) return;
    try {
      await cloudStore.signOut();
      showToast('已登出，後續打卡會先存在本機', 'info');
      refreshAuthUi();
    } catch (err) {
      showToast(`登出失敗：${err.message || '請再試一次'}`, 'error');
    }
  });
}

if (btnClearFirebase) {
  btnClearFirebase.addEventListener('click', () => {
    if (!confirm('確定要清除此裝置上的 Firebase 設定嗎？本地打卡紀錄會保留。')) return;
    if (unsubCloudData) {
      unsubCloudData();
      unsubCloudData = null;
    }
    cloudStore = null;
    cloudInitPromise = null;
    clearFirebaseConfig();
    if (inputFirebaseConfig) inputFirebaseConfig.value = '';
    refreshAuthUi();
    showToast('已清除 Firebase 設定', 'info');
  });
}

if (btnPreviewImport) {
  btnPreviewImport.addEventListener('click', async () => {
    if (!isCloudReady()) {
      showToast('請先登入 Google 帳號再匯入', 'info');
      return;
    }
    const url = (inputWebhookUrl && inputWebhookUrl.value.trim()) || webhookUrl;
    if (!url) {
      showToast('請先填入既有的 Google Apps Script 網址', 'error');
      return;
    }
    if (!url.startsWith('https://script.google.com/')) {
      showToast('網址格式錯誤！應為 https://script.google.com/ 開頭', 'error');
      return;
    }

    webhookUrl = url;
    setWebhookUrl(webhookUrl);

    syncBanner.classList.remove('hidden');
    document.getElementById('sync-banner-text').textContent = '正在讀取 Google 試算表以預覽匯入...';
    try {
      const response = await fetch(webhookUrl);
      let sheetRecs = await response.json();
      if (!Array.isArray(sheetRecs)) {
        throw new Error('試算表回傳格式不正確');
      }
      sheetRecs = sanitizeRecords(sheetRecs);
      const cloud = await cloudStore.loadAll();
      const preview = previewSheetImport(sheetRecs, records, cloud);
      const message = formatImportPreviewMessage(preview);
      if (importPreviewBox) {
        importPreviewBox.hidden = false;
        importPreviewBox.textContent = message;
      }
      if (!confirm(message + '\n\n確定要寫入 Firestore 嗎？')) {
        showToast('已取消匯入', 'info');
        return;
      }
      applyingCloudSnapshot = true;
      try {
        const saved = await cloudStore.importMany(preview.merged);
        applyMergedRecords(mergeCloudAndLocal(saved, []));
      } finally {
        applyingCloudSnapshot = false;
      }
      showToast(`已匯入 ${saved.length} 筆班次至 Firestore`, 'success');
    } catch (err) {
      console.error('匯入試算表失敗：', err);
      showToast(`匯入失敗：${err.message || '請確認網址與網路'}`, 'error');
    } finally {
      syncBanner.classList.add('hidden');
    }
  });
}

// --- Offline & Online Monitor ---
window.addEventListener('online', () => {
  const netStatus = document.getElementById('network-status');
  netStatus.className = 'badge online';
  netStatus.querySelector('.label').textContent = '線上';
  showToast('網路連線已恢復', 'success');
  flushUnsyncedToCloud();
});

window.addEventListener('offline', () => {
  const netStatus = document.getElementById('network-status');
  netStatus.className = 'badge offline';
  netStatus.querySelector('.label').textContent = '離線';
  showToast('網路已斷開，打卡功能將保存在本地瀏覽器', 'info');
});

initCloudStore();

// --- Backfill Modal Logic ---
const openBackfillModal = () => {
  modalBackfill.classList.add('active');
  // Set default date to today, times to default shift (09:00 - 18:00)
  inputBfDate.value = getLocalDateString(new Date());
  inputBfInTime.value = "09:00:00";
  inputBfOutTime.value = "18:00:00";
  inputBfRest.value = "0";
  inputBfDesc.value = "";
  inputBfUnfinished.value = "";
};

const closeBackfillModal = () => {
  modalBackfill.classList.remove('active');
};

if (btnAddBackfill) {
  btnAddBackfill.addEventListener('click', openBackfillModal);
}
if (btnBackfillClose) {
  btnBackfillClose.addEventListener('click', closeBackfillModal);
}
if (btnBackfillCancel) {
  btnBackfillCancel.addEventListener('click', closeBackfillModal);
}

// Close when clicking outside of modal card
modalBackfill.addEventListener('click', (e) => {
  if (e.target === modalBackfill) {
    closeBackfillModal();
  }
});

formBackfill.addEventListener('submit', (e) => {
  e.preventDefault();
  
  const dateVal = inputBfDate.value;
  const inTimeVal = inputBfInTime.value;
  const outTimeVal = inputBfOutTime.value;
  const restVal = Number(inputBfRest.value) || 0;
  const descVal = inputBfDesc.value.trim();
  const unfinishedVal = inputBfUnfinished.value.trim();
  
  // Format times correctly: Ensure they have seconds, if not (e.g. HH:MM), append :00
  let formattedInTime = inTimeVal;
  if (formattedInTime.split(':').length === 2) {
    formattedInTime += ':00';
  }
  let formattedOutTime = outTimeVal;
  if (formattedOutTime.split(':').length === 2) {
    formattedOutTime += ':00';
  }
  
  // Validate times
  // Parse with replace(/-/g, '/') to be Safari-safe
  const inTimestamp = new Date(dateVal.replace(/-/g, '/') + ' ' + formattedInTime).getTime();
  let outTimestamp = new Date(dateVal.replace(/-/g, '/') + ' ' + formattedOutTime).getTime();
  
  // 判斷手動補打卡是否跨日 (下班時間早於上班時間，例如 22:00 上班 ~ 02:00 下班)
  const isCrossDay = formattedOutTime < formattedInTime;
  if (isCrossDay) {
    outTimestamp += 86400000; // 加上 24 小時的毫秒數 (24 * 60 * 60 * 1000)
  }
  
  if (isNaN(inTimestamp) || isNaN(outTimestamp)) {
    showToast('時間格式無效！', 'error');
    return;
  }
  
  if (outTimestamp <= inTimestamp) {
    showToast('下班時間必須晚於上班時間！', 'error');
    return;
  }
  
  const newRecord = {
    id: 'shift_bf_' + Date.now(),
    date: dateVal,
    clockIn: {
      time: formattedInTime,
      timestamp: inTimestamp,
      coords: null // 手動補卡無座標
    },
    clockOut: {
      time: formattedOutTime,
      timestamp: outTimestamp,
      coords: null,
      restMinutes: restVal,
      workDescription: descVal,
      unfinishedTasks: unfinishedVal
    },
    synced: false
  };
  
  records.push(newRecord);
  persistShift(newRecord);

  showToast('補打卡紀錄已手動新增！', 'success');
  closeBackfillModal();
  updateAppState();
});

// --- Backfill In Modal Logic ---
const openBackfillInModal = () => {
  if (getActiveShift()) {
    showToast('您目前已在上班中，請先下班打卡。', 'error');
    return;
  }
  modalBackfillIn.classList.add('active');
  // Set default date to today, times to current time
  inputBfInDate.value = getLocalDateString(new Date());
  inputBfInTimeVal.value = getLocalTimeString(new Date());
};

const closeBackfillInModal = () => {
  modalBackfillIn.classList.remove('active');
};

if (btnAddBackfillIn) {
  btnAddBackfillIn.addEventListener('click', openBackfillInModal);
}
if (btnBackfillInClose) {
  btnBackfillInClose.addEventListener('click', closeBackfillInModal);
}
if (btnBackfillInCancel) {
  btnBackfillInCancel.addEventListener('click', closeBackfillInModal);
}

modalBackfillIn.addEventListener('click', (e) => {
  if (e.target === modalBackfillIn) {
    closeBackfillInModal();
  }
});

formBackfillIn.addEventListener('submit', (e) => {
  e.preventDefault();
  
  if (getActiveShift()) {
    showToast('您目前已在上班中，請先下班打卡。', 'error');
    closeBackfillInModal();
    return;
  }
  
  const dateVal = inputBfInDate.value;
  const inTimeVal = inputBfInTimeVal.value;
  
  let formattedInTime = inTimeVal;
  if (formattedInTime.split(':').length === 2) {
    formattedInTime += ':00';
  }
  
  const inTimestamp = new Date(dateVal.replace(/-/g, '/') + ' ' + formattedInTime).getTime();
  
  if (isNaN(inTimestamp)) {
    showToast('時間格式無效！', 'error');
    return;
  }
  
  const newRecord = {
    id: 'shift_bf_in_' + Date.now(),
    date: dateVal,
    clockIn: {
      time: formattedInTime,
      timestamp: inTimestamp,
      coords: null // 手動補卡無座標
    },
    clockOut: null,
    synced: false
  };
  
  records.push(newRecord);
  persistShift(newRecord);

  showToast('補打上班登記成功！現為上班中狀態。', 'success');
  closeBackfillInModal();
  updateAppState();
});

/* ===== PWA 一鍵更新 ===== */
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

function showUpdateBanner() {
  const banner = document.getElementById('update-banner');
  if (banner) banner.hidden = false;
}

async function waitForInstalled(reg) {
  const worker = reg.installing;
  if (!worker) return;
  if (worker.state === 'installed' || worker.state === 'redundant') return;
  await new Promise((resolve) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' || worker.state === 'redundant') resolve();
    });
  });
}

function watchForWaitingWorker(reg) {
  const notifyIfWaiting = () => {
    if (reg.waiting && navigator.serviceWorker.controller) {
      showUpdateBanner();
    }
  };
  notifyIfWaiting();
  const track = (worker) => {
    if (!worker) return;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed') notifyIfWaiting();
    });
  };
  if (reg.installing) track(reg.installing);
  if (reg.waiting) track(reg.waiting);
  reg.addEventListener('updatefound', () => track(reg.installing));
}

async function applyWaitingUpdate(reg) {
  if (!reg?.waiting) return false;
  reg.waiting.postMessage('SKIP_WAITING');
  return true;
}

async function checkForAppUpdate({ manual = false } = {}) {
  if (!('serviceWorker' in navigator)) {
    if (manual) showToast('此瀏覽器不支援離線更新檢查', 'error');
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    if (manual) showToast(`已是最新版 v${APP_VERSION}`, 'success');
    return;
  }
  try {
    await reg.update();
    await waitForInstalled(reg);
  } catch {
    if (manual) showToast('檢查更新失敗，請稍後再試', 'error');
    return;
  }
  if (reg.waiting && navigator.serviceWorker.controller) {
    showUpdateBanner();
    return;
  }
  if (manual) showToast(`已是最新版 v${APP_VERSION}`, 'success');
}

async function forceReloadApp() {
  const ok = window.confirm('將清除離線快取並重新載入以取得最新版。本機的 Firebase 設定與打卡資料不會刪除。確定嗎？');
  if (!ok) return;
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } finally {
    location.reload();
  }
}

function initServiceWorkerUpdates() {
  if (!('serviceWorker' in navigator)) return;

  let reloading = false;
  let readyController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!readyController) {
      readyController = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    location.reload();
  });

  const start = () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        console.log('ServiceWorker registered successfully with scope: ', reg.scope);
        watchForWaitingWorker(reg);
        if (reg.waiting && !navigator.serviceWorker.controller) {
          reg.waiting.postMessage('SKIP_WAITING');
        }
        const requestUpdate = () => {
          if (document.visibilityState === 'visible') reg.update();
        };
        document.addEventListener('visibilitychange', requestUpdate);
        setInterval(requestUpdate, UPDATE_CHECK_INTERVAL_MS);
        reg.update();
      })
      .catch((err) => {
        console.warn('ServiceWorker registration failed: ', err);
      });
  };

  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);

  document.getElementById('btn-check-update')?.addEventListener('click', () => {
    checkForAppUpdate({ manual: true });
  });
  document.getElementById('btn-check-update-settings')?.addEventListener('click', () => {
    checkForAppUpdate({ manual: true });
  });
  document.getElementById('btn-force-reload')?.addEventListener('click', () => {
    forceReloadApp();
  });
  document.getElementById('update-banner')?.addEventListener('click', async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!(await applyWaitingUpdate(reg))) location.reload();
  });
}

initServiceWorkerUpdates();

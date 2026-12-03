/**
 * WorkTik PWA 純邏輯模組
 * 不接觸 DOM、localStorage 或網路，供瀏覽器與 Node 測試共用。
 */

export const REQUIRED_FIREBASE_KEYS = ['apiKey', 'authDomain', 'projectId', 'appId'];

/**
 * 跨日時間戳記自我修復：下班時間戳不大於上班時間時加一天。
 * @param {Array<object>} recs
 * @returns {Array<object>}
 */
export function sanitizeRecords(recs) {
  if (!Array.isArray(recs)) return [];
  recs.forEach((r) => {
    if (r.clockIn && r.clockOut && r.clockIn.timestamp && r.clockOut.timestamp) {
      if (r.clockOut.timestamp <= r.clockIn.timestamp) {
        r.clockOut.timestamp += 86400000;
      }
    }
  });
  return recs;
}

/**
 * 合併比對鍵：日期 + 上班時間。
 * @param {object} rec
 * @returns {string}
 */
export function recordMergeKey(rec) {
  const date = rec?.date || '';
  const time = rec?.clockIn?.time || '';
  return `${date}_${time}`;
}

function punchContentKey(punch) {
  if (!punch || typeof punch !== 'object') return 'null';
  const time = punch.time || '';
  const ts = Number(punch.timestamp) || 0;
  const rest = punch.restMinutes == null ? '' : String(Number(punch.restMinutes) || 0);
  const desc = punch.workDescription == null ? '' : String(punch.workDescription);
  const unfinished = punch.unfinishedTasks == null ? '' : String(punch.unfinishedTasks);
  let coords = '';
  if (punch.coords && typeof punch.coords === 'object') {
    const lat = Number(punch.coords.latitude);
    const lng = Number(punch.coords.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      coords = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    }
  }
  return [time, ts, rest, desc, unfinished, coords].join('|');
}

/**
 * 比對兩筆班次的內容是否相同（忽略 synced 與更新時間）。
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function isSameShiftContent(a, b) {
  if (!a || !b) return false;
  return (a.date || '') === (b.date || '')
    && punchContentKey(a.clockIn) === punchContentKey(b.clockIn)
    && punchContentKey(a.clockOut) === punchContentKey(b.clockOut);
}

/**
 * 批次上傳的逾時：筆數多時加長，避免 166 筆被 15 秒截斷。
 * @param {number} count
 * @returns {number}
 */
export function uploadTimeoutMs(count) {
  const n = Number(count) || 0;
  return Math.max(CLOUD_SYNC_TIMEOUT_MS, 15000 + Math.max(0, n) * 250);
}

/** 打卡後等待 Google 登入狀態就緒的最長時間（毫秒）。 */
export const AUTH_READY_TIMEOUT_MS = 5000;

/**
 * 是否應自動把未同步班次寫入雲端。
 * 未登入、離線、沒有 Firebase 設定、或權限已被拒時都不自動上傳。
 * @param {{ hasConfig?: boolean, signedIn?: boolean, online?: boolean, cloudBlocked?: boolean }} [opts]
 * @returns {boolean}
 */
export function shouldFlushUnsynced(opts = {}) {
  if (opts.online === false) return false;
  if (!opts.hasConfig) return false;
  if (!opts.signedIn) return false;
  if (opts.cloudBlocked) return false;
  return true;
}

/**
 * 判斷是否為可作為 Firestore 文件 ID 的穩定班次編號。
 * @param {unknown} id
 * @returns {boolean}
 */
export function isStableShiftId(id) {
  return (
    typeof id === 'string' &&
    /^shift_[A-Za-z0-9._-]+$/.test(id) &&
    !id.includes('undefined') &&
    !id.includes('null')
  );
}

/**
 * 產生穩定的班次 ID。已有合法 id 則沿用，否則以日期與上班時間組成。
 * @param {object} rec
 * @returns {string}
 */
export function stableShiftId(rec) {
  if (isStableShiftId(rec?.id)) return rec.id;
  const date = rec?.date || 'unknown';
  const rawTime = rec?.clockIn?.time;
  if (rawTime) {
    return `shift_${date}_${String(rawTime).replace(/:/g, '')}`;
  }
  if (rec?.clockIn?.timestamp) {
    return `shift_${date}_${rec.clockIn.timestamp}`;
  }
  return `shift_${date}_notime`;
}

/**
 * 正規化一筆班次，補上穩定 id，並可標記為已在雲端。
 * @param {object} rec
 * @param {{ fromCloud?: boolean }} [opts]
 * @returns {object}
 */
export function normalizeShift(rec, opts = {}) {
  const fromCloud = !!opts.fromCloud;
  const copy = rec && typeof rec === 'object' ? { ...rec } : {};
  if (copy.clockIn && typeof copy.clockIn === 'object') {
    copy.clockIn = { ...copy.clockIn };
  }
  if (copy.clockOut && typeof copy.clockOut === 'object') {
    copy.clockOut = { ...copy.clockOut };
  }
  copy.id = stableShiftId(copy);
  copy.date = copy.date || '';
  copy.clockIn = copy.clockIn || null;
  copy.clockOut = copy.clockOut || null;
  copy.synced = fromCloud ? true : !!copy.synced;
  return copy;
}

/**
 * 為陣列中每一筆補上穩定 id。若有變更則回傳 true。
 * @param {Array<object>} recs
 * @returns {boolean}
 */
export function assignStableIds(recs) {
  if (!Array.isArray(recs)) return false;
  let changed = false;
  recs.forEach((r) => {
    const id = stableShiftId(r);
    if (r.id !== id) {
      r.id = id;
      changed = true;
    }
  });
  return changed;
}

/**
 * 選擇較完整的班次：已下班者優先；其次工作描述較完整者。
 * 保留既有雲端／本地的穩定 id。
 * @param {object} a
 * @param {object} b
 * @returns {object}
 */
export function preferCompleteShift(a, b) {
  const aOut = !!(a?.clockOut && a.clockOut.time);
  const bOut = !!(b?.clockOut && b.clockOut.time);
  const preferId = isStableShiftId(a?.id) ? a.id : b?.id;
  let chosen;
  if (bOut && !aOut) chosen = b;
  else if (aOut && !bOut) chosen = a;
  else {
    const aDesc = a?.clockOut?.workDescription ? String(a.clockOut.workDescription).trim() : '';
    const bDesc = b?.clockOut?.workDescription ? String(b.clockOut.workDescription).trim() : '';
    if (bDesc && !aDesc) chosen = b;
    else chosen = a;
  }
  const result = { ...chosen };
  if (preferId) result.id = preferId;
  return result;
}

/**
 * 合併雲端與本地班次。
 * 雲端先入並視為已同步；僅存在於本地者保留並標為未同步。
 * 本地未同步但內容已與雲端相同者，維持已同步（綠色）；內容不同才覆寫並待上傳。
 * @param {Array<object>} cloudRecords
 * @param {Array<object>} localRecords
 * @returns {Array<object>}
 */
export function mergeCloudAndLocal(cloudRecords, localRecords) {
  const cloud = sanitizeRecords(Array.isArray(cloudRecords) ? cloudRecords.map((r) => ({ ...r })) : []);
  const local = sanitizeRecords(Array.isArray(localRecords) ? localRecords.map((r) => ({ ...r })) : []);
  const map = new Map();

  cloud.forEach((r) => {
    const n = normalizeShift(r, { fromCloud: true });
    map.set(recordMergeKey(n), n);
  });

  local.forEach((r) => {
    const n = normalizeShift(r, { fromCloud: false });
    const key = recordMergeKey(n);
    if (!map.has(key)) {
      n.synced = false;
      map.set(key, n);
    } else {
      const existing = map.get(key);
      if (!isStableShiftId(existing.id) && isStableShiftId(n.id)) {
        existing.id = n.id;
      }
      // 本地未同步但內容已與雲端相同（含已匯入的舊資料）→ 視為已同步
      if (!r.synced && isSameShiftContent(existing, n)) {
        existing.synced = true;
        return;
      }
      if (!r.synced) {
        n.synced = false;
        if (isStableShiftId(existing.id)) n.id = existing.id;
        map.set(key, n);
      }
    }
  });

  return Array.from(map.values());
}

/**
 * 從 Google 試算表匯入前的合併：保留既有雲端資料，再併入試算表與全部本地紀錄。
 * 本地未同步者覆寫同一鍵。
 * @param {Array<object>} sheetRecords
 * @param {Array<object>} localRecords
 * @param {Array<object>} [cloudRecords]
 * @returns {Array<object>}
 */
export function mergeForSheetImport(sheetRecords, localRecords, cloudRecords = []) {
  const sheet = sanitizeRecords(Array.isArray(sheetRecords) ? sheetRecords.map((r) => ({ ...r })) : []);
  const local = sanitizeRecords(Array.isArray(localRecords) ? localRecords.map((r) => ({ ...r })) : []);
  const cloud = sanitizeRecords(Array.isArray(cloudRecords) ? cloudRecords.map((r) => ({ ...r })) : []);
  const map = new Map();

  cloud.forEach((r) => {
    const n = normalizeShift(r, { fromCloud: true });
    map.set(recordMergeKey(n), n);
  });

  sheet.forEach((r) => {
    const n = normalizeShift(r, { fromCloud: false });
    const key = recordMergeKey(n);
    const existing = map.get(key);
    if (!existing) {
      n.synced = false;
      map.set(key, n);
    } else {
      const chosen = preferCompleteShift(existing, n);
      if (isSameShiftContent(existing, chosen) || isSameShiftContent(existing, n)) {
        chosen.synced = true;
        if (isStableShiftId(existing.id)) chosen.id = existing.id;
      } else {
        // 試算表補上了雲端缺少的內容，需再寫回雲端
        chosen.synced = false;
        if (isStableShiftId(existing.id)) chosen.id = existing.id;
      }
      map.set(key, chosen);
    }
  });

  local.forEach((r) => {
    const n = normalizeShift(r, { fromCloud: false });
    const key = recordMergeKey(n);
    const existing = map.get(key);
    if (!r.synced) {
      n.synced = false;
      // 已在雲端的文件沿用雲端 id；否則優先保留本地既有穩定 id
      if (existing && existing.synced && isStableShiftId(existing.id)) {
        n.id = existing.id;
      } else if (!isStableShiftId(n.id) && existing && isStableShiftId(existing.id)) {
        n.id = existing.id;
      }
      map.set(key, n);
    } else if (!existing) {
      n.synced = false;
      map.set(key, n);
    }
  });

  return Array.from(map.values());
}

/**
 * 匯入前預覽統計。
 * @param {Array<object>} sheetRecords
 * @param {Array<object>} localRecords
 * @param {Array<object>} [cloudRecords]
 * @returns {{ merged: Array<object>, sheetCount: number, localUnsyncedCount: number, localCount: number, cloudCount: number, totalCount: number, newCount: number, updateCount: number }}
 */
export function previewSheetImport(sheetRecords, localRecords, cloudRecords = []) {
  const merged = mergeForSheetImport(sheetRecords, localRecords, cloudRecords);
  const cloud = Array.isArray(cloudRecords) ? cloudRecords : [];
  const cloudKeys = new Set(cloud.map((r) => recordMergeKey(normalizeShift(r, { fromCloud: true }))));
  const localUnsyncedCount = (Array.isArray(localRecords) ? localRecords : []).filter((r) => !r.synced).length;

  return {
    merged,
    sheetCount: Array.isArray(sheetRecords) ? sheetRecords.length : 0,
    localUnsyncedCount,
    localCount: Array.isArray(localRecords) ? localRecords.length : 0,
    cloudCount: cloud.length,
    totalCount: merged.length,
    newCount: merged.filter((r) => !cloudKeys.has(recordMergeKey(r))).length,
    updateCount: merged.filter((r) => cloudKeys.has(recordMergeKey(r))).length,
  };
}

/**
 * 從陣列刪除指定 id 的班次，回傳新陣列（不修改原陣列）。
 * @param {Array<object>} recs
 * @param {string} id
 * @returns {Array<object>}
 */
export function deleteRecordById(recs, id) {
  if (!Array.isArray(recs)) return [];
  return recs.filter((r) => r && r.id !== id);
}

/**
 * 組出要寫入 Firestore 的文件內容（不含 undefined）。
 * @param {object} rec
 * @returns {object}
 */
export function toFirestoreShift(rec) {
  const n = normalizeShift(rec, { fromCloud: true });
  return stripUndefined({
    id: n.id,
    date: n.date,
    clockIn: n.clockIn,
    clockOut: n.clockOut,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * 遞迴移除 undefined，避免 Firestore 拒絕寫入。
 * @param {any} value
 * @returns {any}
 */
export function stripUndefined(value) {
  if (Array.isArray(value)) {
    return value.map(stripUndefined);
  }
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((key) => {
      if (value[key] !== undefined) out[key] = stripUndefined(value[key]);
    });
    return out;
  }
  return value;
}

/**
 * 解析 JS 物件字面量（支援未加引號 key、單引號字串、註解與結尾逗號），不使用 eval。
 * @param {string} src 起始字元為 '{' 的文字片段
 * @returns {Record<string, any>}
 */
function parseObjectLiteral(src) {
  let pos = 0;
  const len = src.length;

  function skipIgnored() {
    while (pos < len) {
      const ch = src[pos];
      if (/\s/.test(ch)) {
        pos++;
        continue;
      }
      if (ch === '/' && src[pos + 1] === '/') {
        pos += 2;
        while (pos < len && src[pos] !== '\n') pos++;
        continue;
      }
      if (ch === '/' && src[pos + 1] === '*') {
        pos += 2;
        while (pos < len && !(src[pos] === '*' && src[pos + 1] === '/')) pos++;
        if (pos >= len) {
          throw new Error('Firebase 設定格式錯誤：註解未正確結束');
        }
        pos += 2;
        continue;
      }
      break;
    }
  }

  function readString() {
    const quote = src[pos];
    pos++;
    let out = '';
    while (pos < len) {
      const ch = src[pos];
      if (ch === '\\') {
        pos++;
        if (pos >= len) {
          throw new Error('Firebase 設定格式錯誤：字串跳脫未完成');
        }
        const esc = src[pos];
        if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'u') {
          const hex = src.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new Error('Firebase 設定格式錯誤：無效的 Unicode 跳脫序列');
          }
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 4;
        } else {
          out += esc;
        }
        pos++;
        continue;
      }
      if (ch === quote) {
        pos++;
        return out;
      }
      out += ch;
      pos++;
    }
    throw new Error('Firebase 設定格式錯誤：字串引號未閉合');
  }

  function readIdentifier() {
    const start = pos;
    while (pos < len && /[A-Za-z0-9_$-]/.test(src[pos])) {
      pos++;
    }
    if (pos === start) {
      throw new Error('Firebase 設定格式錯誤：無法解析欄位名稱');
    }
    return src.slice(start, pos);
  }

  function readValue() {
    skipIgnored();
    if (pos >= len) {
      throw new Error('Firebase 設定格式錯誤：缺少欄位值');
    }
    const ch = src[pos];
    if (ch === '"' || ch === "'") {
      return readString();
    }
    if (ch === '{') {
      return readObject();
    }
    const start = pos;
    while (pos < len && !/[\s,}\]]/.test(src[pos])) {
      pos++;
    }
    const token = src.slice(start, pos);
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'null') return null;
    if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(token)) {
      return Number(token);
    }
    throw new Error(`Firebase 設定格式錯誤：無法解析的值「${token}」`);
  }

  function readObject() {
    skipIgnored();
    if (src[pos] !== '{') {
      throw new Error('Firebase 設定格式錯誤：找不到設定物件的左大括號');
    }
    pos++;
    const obj = {};

    while (pos < len) {
      skipIgnored();
      if (src[pos] === '}') {
        pos++;
        return obj;
      }

      const ch = src[pos];
      const key = ch === '"' || ch === "'" ? readString() : readIdentifier();

      skipIgnored();
      if (src[pos] !== ':') {
        throw new Error(`Firebase 設定格式錯誤：欄位「${key}」後方缺少冒號`);
      }
      pos++;

      const val = readValue();
      obj[key] = val;

      skipIgnored();
      if (src[pos] === ',') {
        pos++;
        continue;
      }
      if (src[pos] === '}') {
        pos++;
        return obj;
      }
      throw new Error('Firebase 設定格式錯誤：欄位之間缺少逗號或結束大括號');
    }

    throw new Error('Firebase 設定格式錯誤：設定物件的大括號未閉合');
  }

  return readObject();
}

/**
 * 解析 Firebase 設定文字：接受純 JSON 或主控台複製的 firebaseConfig 片段。
 * @param {string} text
 * @returns {Record<string, any>}
 */
export function parseFirebaseConfig(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error('請貼上 Firebase 設定內容');
  }

  const trimmed = text.trim();
  let config = null;

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      config = parsed;
    }
  } catch {
    // 非純 JSON 時改用寬鬆物件字面量解析器
  }

  if (!config) {
    let startIdx = -1;
    const assignMatch = /firebaseConfig\s*=\s*\{/.exec(trimmed) || /=\s*\{/.exec(trimmed);
    if (assignMatch) {
      startIdx = assignMatch.index + assignMatch[0].lastIndexOf('{');
    } else {
      startIdx = trimmed.indexOf('{');
    }

    if (startIdx === -1) {
      throw new Error('無法解析 Firebase 設定：找不到設定物件內容');
    }

    config = parseObjectLiteral(trimmed.slice(startIdx));
  }

  const missing = REQUIRED_FIREBASE_KEYS.filter(
    (key) => typeof config[key] !== 'string' || config[key].trim() === ''
  );
  if (missing.length > 0) {
    throw new Error(`Firebase 設定缺少必要欄位：${missing.join('、')}`);
  }

  return config;
}

/**
 * 組出匯入確認對話框使用的正體中文摘要。
 * @param {ReturnType<typeof previewSheetImport>} preview
 * @returns {string}
 */
export function formatImportPreviewMessage(preview) {
  return [
    `即將寫入 Firestore 共 ${preview.totalCount} 筆班次。`,
    `其中試算表 ${preview.sheetCount} 筆、本地尚未同步 ${preview.localUnsyncedCount} 筆、本地全部 ${preview.localCount} 筆。`,
    `相對於目前雲端：新增 ${preview.newCount} 筆、更新 ${preview.updateCount} 筆。`,
    '確認後才會寫入；Google 試算表會保留作為歸檔，不會被刪除。',
  ].join('\n');
}

/** 雲端同步預設逾時（毫秒） */
export const CLOUD_SYNC_TIMEOUT_MS = 15000;

/**
 * 為 Promise 加上逾時；逾時時拋出帶 code `worktik/timeout` 的 Error。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} [ms]
 * @param {string} [message]
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms = CLOUD_SYNC_TIMEOUT_MS, message = '同步逾時，請檢查網路後再試') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(message);
      err.code = 'worktik/timeout';
      reject(err);
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * 取出 Firebase／SDK 錯誤碼（例如 permission-denied、unauthenticated）。
 * @param {any} err
 * @returns {string}
 */
export function getCloudErrorCode(err) {
  const code = err && err.code != null ? String(err.code).trim() : '';
  return code;
}

/**
 * 是否為 Firestore 權限被拒（常見於規則尚未發布）。
 * @param {any} err
 * @returns {boolean}
 */
export function isPermissionDeniedError(err) {
  const code = getCloudErrorCode(err).toLowerCase();
  const message = String(err?.message || '').toLowerCase();
  return code === 'permission-denied' || message.includes('missing or insufficient permissions');
}

/**
 * 這類錯誤重試無效，應停止持續寫入／監聽，並讓提示停留到使用者關閉。
 * @param {any} err
 * @param {{ offline?: boolean }} [opts]
 * @returns {boolean}
 */
export function isStickyCloudError(err, opts = {}) {
  if (opts.offline) return false;
  const haystack = `${getCloudErrorCode(err)} ${err?.message || ''}`.toLowerCase();
  return isPermissionDeniedError(err)
    || haystack.includes('failed-precondition')
    || haystack.includes('unauthenticated')
    || haystack.includes('unauthorized-domain');
}

/**
 * 用來判斷是否為同一則提示：同一個錯誤碼（或同一則訊息）只保留一則。
 * @param {string} type
 * @param {string} message
 * @param {string} [code]
 * @returns {string}
 */
export function cloudToastKey(type, message, code) {
  const kind = type || 'info';
  const errCode = String(code || '').trim();
  if (errCode) return `${kind}:${errCode}`;
  return `${kind}:${String(message || '')}`;
}

/**
 * 將 Firebase／網路錯誤轉成使用者看得懂的正體中文說明，並附上錯誤碼。
 * @param {any} err
 * @param {{ offline?: boolean }} [opts]
 * @returns {string}
 */
export function describeCloudError(err, opts = {}) {
  const code = getCloudErrorCode(err);
  const message = String(err?.message || '');
  const haystack = `${code} ${message}`.toLowerCase();

  let text;
  if (opts.offline) {
    text = '目前沒有網路，請連線後再同步';
  } else if (code === 'worktik/timeout' || ((haystack.includes('timeout') || haystack.includes('逾時')) && !haystack.includes('unauthorized-domain'))) {
    text = message && message.includes('逾時') ? message : '同步逾時（15 秒內沒有收到雲端回應），請檢查網路後再試';
  } else if (haystack.includes('unauthorized-domain')) {
    text = '此網域尚未在 Firebase 授權。請到主控台把 a50206123.github.io（以及本機測試用的 localhost）加入授權網域，再到設定頁重新登入';
  } else if (haystack.includes('permission-denied') || haystack.includes('missing or insufficient permissions')) {
    text = '沒有權限讀寫雲端資料。最常見原因是 Firestore 仍是正式模式的預設規則（全部拒絕）。請到 Firebase 主控台「Firestore Database → 規則」貼上本專案 firestore.rules 後按「發布」';
  } else if (haystack.includes('failed-precondition') || (haystack.includes('not-found') && haystack.includes('database'))) {
    text = '找不到 Firestore 資料庫，或資料庫尚未建立。請到 Firebase 主控台建立 Firestore（區域選 asia-east1）並發布安全規則';
  } else if (haystack.includes('unsupported field value: undefined')) {
    text = '寫入資料含有 Firestore 不接受的空欄位（undefined），請再試一次；若持續發生請回報';
  } else if (haystack.includes('unauthenticated') || haystack.includes('auth/user-token-expired') || haystack.includes('auth/invalid-user-token')) {
    text = '尚未登入或登入已過期，請到設定頁用 Google 重新登入';
  } else if (haystack.includes('network-request-failed') || haystack.includes('unavailable') || haystack.includes('failed to get document because the client is offline')) {
    text = '目前無法連上雲端，請檢查網路後再試';
  } else if (haystack.includes('請先登入')) {
    text = '尚未登入 Google 帳號，請到設定頁登入後再同步';
  } else {
    text = message ? `雲端寫入失敗：${message}` : '雲端寫入失敗，請稍後再試';
  }

  if (code && !opts.offline && !text.includes(code)) {
    text = `${text}（錯誤碼：${code}）`;
  }
  return text;
}


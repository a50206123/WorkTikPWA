/**
 * WorkTik PWA 資料儲存層
 * 本地 localStorage 快取 + Firestore（Google 登入、離線持久快取）。
 * firebaseConfig 只存在使用者瀏覽器，此模組不會寫入任何金鑰到程式庫。
 */

import {
  AUTH_READY_TIMEOUT_MS,
  CLOUD_SYNC_TIMEOUT_MS,
  assignStableIds,
  isStickyCloudError,
  mergeCloudAndLocal,
  normalizeShift,
  sanitizeRecords,
  toFirestoreShift,
  withTimeout,
} from './logic.js';

export const RECORDS_KEY = 'worktik_records';
export const WEBHOOK_KEY = 'worktik_webhook_url';
export const FIREBASE_CONFIG_KEY = 'worktik.firebaseConfig';

const FIREBASE_CDN_BASE = 'https://www.gstatic.com/firebasejs/13.4.0';
const FIRESTORE_APP_NAME = 'worktik-pwa';
const FIRESTORE_BATCH_LIMIT = 400;
const SHIFTS_COLLECTION = 'worktikShifts';
/** 一律連到專案的預設資料庫，不使用命名資料庫。 */
export const DEFAULT_FIRESTORE_DATABASE_ID = '(default)';

/** 彈窗登入失敗時改用重新導向登入的錯誤碼清單 */
const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-environment',
  'auth/web-storage-unsupported',
  'auth/cancelled-popup-request',
  'popup-blocked',
  'operation-not-supported-in-environment',
  'web-storage-unsupported',
  'cancelled-popup-request',
]);

/**
 * 偵測 iOS / iPadOS（含桌面模式的 iPad），避免多分頁 IndexedDB 鎖住同步。
 * @returns {boolean}
 */
export function detectIOS() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iP(hone|ad|od)/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1;
}

/**
 * 開啟預設 Firestore 資料庫（(default)），避免連到命名資料庫。
 * @param {any} firestoreMod
 * @param {any} app
 * @param {Record<string, any>} [settings]
 * @returns {any}
 */
export function openDefaultFirestore(firestoreMod, app, settings) {
  const databaseId = DEFAULT_FIRESTORE_DATABASE_ID;
  const withSettings = settings && typeof settings === 'object' ? settings : {};
  if (typeof firestoreMod.initializeFirestore === 'function') {
    try {
      return firestoreMod.initializeFirestore(app, withSettings, databaseId);
    } catch {
      try {
        return firestoreMod.initializeFirestore(app, withSettings);
      } catch {
        // 改走 getFirestore
      }
    }
  }
  if (typeof firestoreMod.getFirestore === 'function') {
    try {
      return firestoreMod.getFirestore(app, databaseId);
    } catch {
      return firestoreMod.getFirestore(app);
    }
  }
  throw new Error('無法初始化 Firestore');
}

/**
 * 取得可用的 localStorage（Node 測試環境回傳 null）。
 * @returns {Storage | null}
 */
export function getStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 讀取本地打卡紀錄並補上穩定 id。
 * @returns {Array<object>}
 */
export function loadLocalRecords() {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(RECORDS_KEY) || '[]');
    const recs = sanitizeRecords(Array.isArray(parsed) ? parsed : []);
    if (assignStableIds(recs)) {
      storage.setItem(RECORDS_KEY, JSON.stringify(recs));
    }
    return recs;
  } catch {
    return [];
  }
}

/**
 * 將打卡紀錄寫回 localStorage。
 * @param {Array<object>} recs
 */
export function saveLocalRecords(recs) {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(RECORDS_KEY, JSON.stringify(Array.isArray(recs) ? recs : []));
}

/**
 * @returns {string}
 */
export function getWebhookUrl() {
  const storage = getStorage();
  if (!storage) return '';
  return storage.getItem(WEBHOOK_KEY) || '';
}

/**
 * @param {string} url
 */
export function setWebhookUrl(url) {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(WEBHOOK_KEY, url || '');
}

/**
 * @returns {Record<string, any> | null}
 */
export function getSavedFirebaseConfig() {
  const storage = getStorage();
  if (!storage) return null;
  const raw = storage.getItem(FIREBASE_CONFIG_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, any>} obj
 */
export function saveFirebaseConfig(obj) {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(FIREBASE_CONFIG_KEY, JSON.stringify(obj));
}

export function clearFirebaseConfig() {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(FIREBASE_CONFIG_KEY);
}

/**
 * 記憶體雲端儲存，供單元測試模擬 Firestore（不連網、不含金鑰）。
 */
export class MemoryCloudStore {
  /**
   * @param {{ uid?: string, signedIn?: boolean, initial?: Array<object> }} [opts]
   */
  constructor(opts = {}) {
    this.user = opts.signedIn === false ? null : { uid: opts.uid || 'test-uid', email: 'test@example.com' };
    this._docs = new Map();
    (opts.initial || []).forEach((r) => {
      const n = normalizeShift(r, { fromCloud: true });
      this._docs.set(n.id, n);
    });
    this._authSubscribers = new Set();
    this._dataSubscribers = new Set();
    this.writes = [];
    this.deletes = [];
    this.hangMs = opts.hangMs || 0;
  }

  isSignedIn() {
    return !!(this.user && this.user.uid);
  }

  async waitForAuthReady(timeoutMs = AUTH_READY_TIMEOUT_MS) {
    return this.user;
  }

  onAuth(cb) {
    this._authSubscribers.add(cb);
    cb(this.user);
    return () => this._authSubscribers.delete(cb);
  }

  async signIn() {
    this.user = this.user || { uid: 'test-uid', email: 'test@example.com' };
    this._authSubscribers.forEach((cb) => cb(this.user));
    return this.user;
  }

  async signOut() {
    this.user = null;
    this._authSubscribers.forEach((cb) => cb(null));
  }

  _requireUid() {
    if (!this.isSignedIn()) throw new Error('請先登入 Google 帳號');
    return this.user.uid;
  }

  async loadAll() {
    this._requireUid();
    if (this.hangMs) {
      await new Promise(() => {});
    }
    return Array.from(this._docs.values()).map((r) => normalizeShift(r, { fromCloud: true }));
  }

  async waitForFirstSnapshot(timeoutMs = CLOUD_SYNC_TIMEOUT_MS) {
    return withTimeout(this.loadAll(), timeoutMs, '同步逾時（15 秒內沒有收到雲端回應）');
  }

  subscribe(cb) {
    this._dataSubscribers.add(cb);
    cb(Array.from(this._docs.values()).map((r) => normalizeShift(r, { fromCloud: true })));
    return () => this._dataSubscribers.delete(cb);
  }

  async upsert(rec) {
    this._requireUid();
    const n = normalizeShift(rec, { fromCloud: true });
    this._docs.set(n.id, n);
    this.writes.push(n.id);
    return n;
  }

  async remove(id) {
    this._requireUid();
    this._docs.delete(id);
    this.deletes.push(id);
  }

  async importMany(recs) {
    this._requireUid();
    const list = Array.isArray(recs) ? recs : [];
    const saved = [];
    for (const rec of list) {
      saved.push(await this.upsert(rec));
    }
    return saved;
  }
}

/**
 * 將 Firestore 查詢快照轉成班次。伺服器已確認（hasPendingWrites === false，
 * 或 getDocsFromServer）者標為已同步。
 * @param {{ docs?: Array<any>, metadata?: { hasPendingWrites?: boolean } }} snap
 * @param {{ fromServer?: boolean }} [opts]
 * @returns {Array<object>}
 */
export function shiftsFromQuerySnapshot(snap, opts = {}) {
  const docs = snap && Array.isArray(snap.docs) ? snap.docs : [];
  return docs.map((docSnap) => {
    const pending = opts.fromServer
      ? false
      : !!(docSnap && docSnap.metadata && docSnap.metadata.hasPendingWrites);
    const data = typeof docSnap.data === 'function' ? docSnap.data() : (docSnap.data || {});
    const id = docSnap.id;
    return normalizeShift({ id, ...data }, { fromCloud: !pending });
  });
}

/**
 * Firestore 雲端儲存層（含 persistentLocalCache 與 Google 登入）。
 */
export class FirestoreStore {
  constructor({ app, auth, db, appMod, authMod, firestoreMod }) {
    this._app = app;
    this._auth = auth;
    this._db = db;
    this._appMod = appMod;
    this._authMod = authMod;
    this._firestoreMod = firestoreMod;
    this.user = auth.currentUser || null;
    this._shifts = [];
    this._dataSubscribers = new Set();
    this._authSubscribers = new Set();
    this._unsubShifts = null;
    this._hasSnap = false;
    this._snapWaiters = [];
    this._errorSubscribers = new Set();
    this._lastCloudError = null;
    this._lastListenErrorCode = '';
    this._cloudBlocked = false;
    this._unsubAuth = authMod.onAuthStateChanged(auth, (user) => {
      this.user = user || null;
      if (this.user) {
        this._attachSnapshots(this.user.uid);
      } else {
        this._detachSnapshots();
        this._shifts = [];
        this._notifyData();
      }
      this._notifyAuth();
    });
  }

  /**
   * 動態載入 Firebase CDN 並初始化。測試時可傳入 deps 略過 CDN。
   * @param {Record<string, any>} config
   * @param {object} [deps]
   * @returns {Promise<FirestoreStore>}
   */
  static async create(config, deps) {
    if (deps) {
      return new FirestoreStore(deps);
    }

    const [appMod, authMod, firestoreMod] = await Promise.all([
      import(`${FIREBASE_CDN_BASE}/firebase-app.js`),
      import(`${FIREBASE_CDN_BASE}/firebase-auth.js`),
      import(`${FIREBASE_CDN_BASE}/firebase-firestore.js`),
    ]);

    const existingApp = appMod.getApps().find((a) => a.name === FIRESTORE_APP_NAME);
    if (existingApp) {
      await appMod.deleteApp(existingApp);
    }

    const app = appMod.initializeApp(config, FIRESTORE_APP_NAME);
    const auth = authMod.getAuth(app);

    const isIOS = detectIOS();
    const tabManager = isIOS && typeof firestoreMod.persistentSingleTabManager === 'function'
      ? firestoreMod.persistentSingleTabManager({ forceOwnership: true })
      : (typeof firestoreMod.persistentMultipleTabManager === 'function'
        ? firestoreMod.persistentMultipleTabManager()
        : undefined);
    const settings = { ignoreUndefinedProperties: true };
    if (tabManager && typeof firestoreMod.persistentLocalCache === 'function') {
      settings.localCache = firestoreMod.persistentLocalCache({ tabManager });
    }
    const db = openDefaultFirestore(firestoreMod, app, settings);

    try {
      await withTimeout(authMod.getRedirectResult(auth), CLOUD_SYNC_TIMEOUT_MS, '登入狀態確認逾時，請重新整理後再試');
    } catch (err) {
      console.warn('處理 Google 重新導向登入結果時發生錯誤：', err);
    }

    return new FirestoreStore({ app, auth, db, appMod, authMod, firestoreMod });
  }

  isSignedIn() {
    return !!(this.user && this.user.uid);
  }

  /**
   * 等待 Auth 還原完成。已登入立即回傳；逾時仍未登入則回傳目前狀態（可能為 null）。
   * @param {number} [timeoutMs]
   * @returns {Promise<object | null>}
   */
  async waitForAuthReady(timeoutMs = AUTH_READY_TIMEOUT_MS) {
    if (this.isSignedIn()) return this.user;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(value);
      };
      const timer = setTimeout(() => finish(this.user || null), timeoutMs);
      const unsub = this.onAuth((user) => {
        if (user && user.uid) finish(user);
      });
    });
  }

  _requireUid() {
    if (!this.isSignedIn()) {
      throw new Error('請先登入 Google 帳號');
    }
    return this.user.uid;
  }

  _shiftsCollection(uid) {
    const { collection } = this._firestoreMod;
    return collection(this._db, 'users', uid, SHIFTS_COLLECTION);
  }

  _shiftDoc(uid, id) {
    const { doc } = this._firestoreMod;
    return doc(this._db, 'users', uid, SHIFTS_COLLECTION, id);
  }

  _notifyData() {
    for (const cb of this._dataSubscribers) {
      cb(this._shifts.map((r) => normalizeShift(r, { fromCloud: !!r.synced })));
    }
  }

  _notifyAuth() {
    for (const cb of this._authSubscribers) {
      cb(this.user);
    }
  }

  _resolveSnapWaiters(error) {
    const waiters = this._snapWaiters.splice(0);
    waiters.forEach(({ resolve, reject }) => {
      if (error) reject(error);
      else resolve(this._shifts.map((r) => normalizeShift(r, { fromCloud: !!r.synced })));
    });
  }

  _attachSnapshots(uid) {
    if (this._cloudBlocked) return;
    this._detachSnapshots();
    this._hasSnap = false;
    const { onSnapshot } = this._firestoreMod;
    this._unsubShifts = onSnapshot(
      this._shiftsCollection(uid),
      (snap) => {
        this._shifts = shiftsFromQuerySnapshot(snap);
        this._hasSnap = true;
        this._notifyData();
        this._resolveSnapWaiters();
      },
      (err) => {
        console.error('監聽打卡紀錄失敗：', err?.code || '', err);
        this._handleListenError(err);
      }
    );
  }

  _notifyListenError(err) {
    for (const cb of this._errorSubscribers) {
      cb(err);
    }
  }

  /**
   * 記錄雲端錯誤；權限類錯誤會停止監聽並避免持續重試。
   * @param {any} err
   */
  noteCloudError(err) {
    if (!err) return;
    this._lastCloudError = err;
    if (isStickyCloudError(err)) {
      this._cloudBlocked = true;
      this._detachSnapshots();
    }
  }

  isCloudBlocked() {
    return !!this._cloudBlocked;
  }

  getLastCloudError() {
    return this._lastCloudError;
  }

  clearCloudBlock() {
    this._cloudBlocked = false;
    this._lastCloudError = null;
    this._lastListenErrorCode = '';
  }

  resumeListening() {
    if (!this.user || !this.user.uid) return;
    this._attachSnapshots(this.user.uid);
  }

  _handleListenError(err) {
    const code = String(err?.code || '');
    const already = this._lastListenErrorCode !== '' && this._lastListenErrorCode === code;
    this.noteCloudError(err);
    this._lastListenErrorCode = code || this._lastListenErrorCode || 'listen-error';
    this._resolveSnapWaiters(err);
    if (!already) {
      this._notifyListenError(err);
    }
  }

  _throwIfBlocked() {
    if (this._cloudBlocked && this._lastCloudError) {
      throw this._lastCloudError;
    }
  }

  _detachSnapshots() {
    if (this._unsubShifts) {
      this._unsubShifts();
      this._unsubShifts = null;
    }
    this._hasSnap = false;
  }

  /**
   * 等待 onSnapshot 第一次從快取或伺服器回傳（含空集合）。
   * @param {number} [timeoutMs]
   * @returns {Promise<Array<object>>}
   */
  async waitForFirstSnapshot(timeoutMs = CLOUD_SYNC_TIMEOUT_MS) {
    this._requireUid();
    this._throwIfBlocked();
    if (this._hasSnap) {
      return this._shifts.map((r) => normalizeShift(r, { fromCloud: !!r.synced }));
    }
    const pending = new Promise((resolve, reject) => {
      this._snapWaiters.push({ resolve, reject });
    });
    return withTimeout(pending, timeoutMs, '同步逾時（15 秒內沒有收到雲端回應）');
  }

  onAuth(cb) {
    this._authSubscribers.add(cb);
    cb(this.user);
    return () => this._authSubscribers.delete(cb);
  }

  subscribe(onData, onError) {
    this._dataSubscribers.add(onData);
    if (onError) this._errorSubscribers.add(onError);
    onData(this._shifts.map((r) => normalizeShift(r, { fromCloud: true })));
    if (onError && this._lastCloudError) onError(this._lastCloudError);
    return () => {
      this._dataSubscribers.delete(onData);
      if (onError) this._errorSubscribers.delete(onError);
    };
  }

  async signIn() {
    const provider = new this._authMod.GoogleAuthProvider();
    try {
      return await this._authMod.signInWithPopup(this._auth, provider);
    } catch (err) {
      if (POPUP_FALLBACK_CODES.has(err?.code)) {
        return this._authMod.signInWithRedirect(this._auth, provider);
      }
      throw err;
    }
  }

  async signOut() {
    this._detachSnapshots();
    this.clearCloudBlock();
    this._shifts = [];
    this._notifyData();
    await this._authMod.signOut(this._auth);
  }

  async loadAll(timeoutMs = CLOUD_SYNC_TIMEOUT_MS) {
    const uid = this._requireUid();
    this._throwIfBlocked();
    const { getDocsFromServer, getDocsFromCache, getDocs } = this._firestoreMod;
    const col = this._shiftsCollection(uid);
    try {
      const getter = typeof getDocsFromServer === 'function' ? getDocsFromServer : getDocs;
      const snap = await withTimeout(getter(col), timeoutMs, '同步逾時（15 秒內沒有收到雲端回應）');
      this._shifts = shiftsFromQuerySnapshot(snap, { fromServer: true });
      this._hasSnap = true;
      return this._shifts.map((r) => normalizeShift(r, { fromCloud: !!r.synced }));
    } catch (err) {
      try {
        if (typeof getDocsFromCache === 'function') {
          const cached = await getDocsFromCache(col);
          this._shifts = shiftsFromQuerySnapshot(cached);
          this._hasSnap = true;
          return this._shifts.map((r) => normalizeShift(r, { fromCloud: !!r.synced }));
        }
      } catch {
        // 快取也沒有時，若已有 snapshot 資料則沿用
      }
      if (this._hasSnap || this._shifts.length) {
        return this._shifts.map((r) => normalizeShift(r, { fromCloud: !!r.synced }));
      }
      throw err;
    }
  }

  async upsert(rec) {
    const uid = this._requireUid();
    this._throwIfBlocked();
    const { setDoc } = this._firestoreMod;
    const payload = toFirestoreShift(rec);
    try {
      await withTimeout(setDoc(this._shiftDoc(uid, payload.id), payload), CLOUD_SYNC_TIMEOUT_MS, '寫入雲端逾時，請檢查網路後再試');
    } catch (err) {
      this.noteCloudError(err);
      throw err;
    }
    const n = normalizeShift(payload, { fromCloud: true });
    const idx = this._shifts.findIndex((r) => r.id === n.id);
    if (idx >= 0) this._shifts[idx] = n;
    else this._shifts.push(n);
    return n;
  }

  async remove(id) {
    const uid = this._requireUid();
    this._throwIfBlocked();
    const { deleteDoc } = this._firestoreMod;
    try {
      await withTimeout(deleteDoc(this._shiftDoc(uid, id)), CLOUD_SYNC_TIMEOUT_MS, '刪除雲端資料逾時，請檢查網路後再試');
    } catch (err) {
      this.noteCloudError(err);
      throw err;
    }
    this._shifts = this._shifts.filter((r) => r.id !== id);
  }

  async importMany(recs) {
    const uid = this._requireUid();
    this._throwIfBlocked();
    const { writeBatch, doc } = this._firestoreMod;
    const list = Array.isArray(recs) ? recs : [];
    const saved = [];

    for (let i = 0; i < list.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = list.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(this._db);
      chunk.forEach((rec) => {
        const payload = toFirestoreShift(rec);
        batch.set(doc(this._db, 'users', uid, SHIFTS_COLLECTION, payload.id), payload);
        saved.push(normalizeShift(payload, { fromCloud: true }));
      });
      try {
        await withTimeout(batch.commit(), CLOUD_SYNC_TIMEOUT_MS, '匯入雲端逾時，請檢查網路後再試');
      } catch (err) {
        this.noteCloudError(err);
        throw err;
      }
    }

    saved.forEach((n) => {
      const idx = this._shifts.findIndex((r) => r.id === n.id);
      if (idx >= 0) this._shifts[idx] = n;
      else this._shifts.push(n);
    });
    return saved;
  }
}

/**
 * 以記憶體或 Firestore 儲存層，將本地與雲端合併（雲端為準，本地未同步者保留）。
 * @param {Array<object>} localRecords
 * @param {{ loadAll: () => Promise<Array<object>>, isSignedIn: () => boolean }} store
 * @returns {Promise<Array<object>>}
 */
export async function pullAndMerge(localRecords, store) {
  if (!store || !store.isSignedIn()) {
    return sanitizeRecords(Array.isArray(localRecords) ? localRecords : []);
  }
  const cloud = await store.loadAll();
  return mergeCloudAndLocal(cloud, localRecords);
}

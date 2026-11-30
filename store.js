/**
 * WorkTik PWA 資料儲存層
 * 本地 localStorage 快取 + Firestore（Google 登入、離線持久快取）。
 * firebaseConfig 只存在使用者瀏覽器，此模組不會寫入任何金鑰到程式庫。
 */

import {
  assignStableIds,
  mergeCloudAndLocal,
  normalizeShift,
  sanitizeRecords,
  toFirestoreShift,
} from './logic.js';

export const RECORDS_KEY = 'worktik_records';
export const WEBHOOK_KEY = 'worktik_webhook_url';
export const FIREBASE_CONFIG_KEY = 'worktik.firebaseConfig';

const FIREBASE_CDN_BASE = 'https://www.gstatic.com/firebasejs/13.4.0';
const FIRESTORE_APP_NAME = 'worktik-pwa';
const FIRESTORE_BATCH_LIMIT = 400;
const SHIFTS_COLLECTION = 'worktikShifts';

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
    this.writes = [];
    this.deletes = [];
  }

  isSignedIn() {
    return !!(this.user && this.user.uid);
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
    return Array.from(this._docs.values()).map((r) => normalizeShift(r, { fromCloud: true }));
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

    let db;
    try {
      db = firestoreMod.initializeFirestore(app, {
        localCache: firestoreMod.persistentLocalCache({
          tabManager: firestoreMod.persistentMultipleTabManager(),
        }),
      });
    } catch {
      db = firestoreMod.getFirestore(app);
    }

    try {
      await authMod.getRedirectResult(auth);
    } catch (err) {
      console.warn('處理 Google 重新導向登入結果時發生錯誤：', err);
    }

    return new FirestoreStore({ app, auth, db, appMod, authMod, firestoreMod });
  }

  isSignedIn() {
    return !!(this.user && this.user.uid);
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
      cb(this._shifts.map((r) => normalizeShift(r, { fromCloud: true })));
    }
  }

  _notifyAuth() {
    for (const cb of this._authSubscribers) {
      cb(this.user);
    }
  }

  _attachSnapshots(uid) {
    this._detachSnapshots();
    const { onSnapshot } = this._firestoreMod;
    this._unsubShifts = onSnapshot(
      this._shiftsCollection(uid),
      (snap) => {
        this._shifts = snap.docs.map((docSnap) =>
          normalizeShift({ id: docSnap.id, ...docSnap.data() }, { fromCloud: true })
        );
        this._notifyData();
      },
      (err) => {
        console.error('監聽打卡紀錄失敗：', err);
      }
    );
  }

  _detachSnapshots() {
    if (this._unsubShifts) {
      this._unsubShifts();
      this._unsubShifts = null;
    }
  }

  onAuth(cb) {
    this._authSubscribers.add(cb);
    cb(this.user);
    return () => this._authSubscribers.delete(cb);
  }

  subscribe(cb) {
    this._dataSubscribers.add(cb);
    cb(this._shifts.map((r) => normalizeShift(r, { fromCloud: true })));
    return () => this._dataSubscribers.delete(cb);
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
    this._shifts = [];
    this._notifyData();
    await this._authMod.signOut(this._auth);
  }

  async loadAll() {
    const uid = this._requireUid();
    const { getDocs } = this._firestoreMod;
    const snap = await getDocs(this._shiftsCollection(uid));
    this._shifts = snap.docs.map((docSnap) =>
      normalizeShift({ id: docSnap.id, ...docSnap.data() }, { fromCloud: true })
    );
    return this._shifts.map((r) => normalizeShift(r, { fromCloud: true }));
  }

  async upsert(rec) {
    const uid = this._requireUid();
    const { setDoc } = this._firestoreMod;
    const payload = toFirestoreShift(rec);
    await setDoc(this._shiftDoc(uid, payload.id), payload);
    const n = normalizeShift(payload, { fromCloud: true });
    const idx = this._shifts.findIndex((r) => r.id === n.id);
    if (idx >= 0) this._shifts[idx] = n;
    else this._shifts.push(n);
    return n;
  }

  async remove(id) {
    const uid = this._requireUid();
    const { deleteDoc } = this._firestoreMod;
    await deleteDoc(this._shiftDoc(uid, id));
    this._shifts = this._shifts.filter((r) => r.id !== id);
  }

  async importMany(recs) {
    const uid = this._requireUid();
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
      await batch.commit();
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

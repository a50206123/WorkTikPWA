import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteRecordById,
  mergeCloudAndLocal,
  previewSheetImport,
} from '../logic.js';
import { FirestoreStore, MemoryCloudStore, openDefaultFirestore, pullAndMerge, DEFAULT_FIRESTORE_DATABASE_ID, shiftsFromQuerySnapshot } from '../store.js';
import { withTimeout } from '../logic.js';

function shift(partial) {
  return {
    id: partial.id,
    date: partial.date || '2026-11-30',
    clockIn: partial.clockIn || { time: '09:00:00', timestamp: 1000, coords: null },
    clockOut: partial.clockOut === undefined ? null : partial.clockOut,
    synced: !!partial.synced,
  };
}

describe('MemoryCloudStore 刪除與匯入流程', () => {
  it('可寫入、載入與真正刪除進行中班次', async () => {
    const store = new MemoryCloudStore({ signedIn: true, uid: 'user-1' });
    const openShift = shift({ id: 'shift_active', clockOut: null });
    await store.upsert(openShift);
    let all = await store.loadAll();
    assert.equal(all.length, 1);
    assert.equal(all[0].id, 'shift_active');

    await store.remove('shift_active');
    all = await store.loadAll();
    assert.equal(all.length, 0);
    assert.deepEqual(store.deletes, ['shift_active']);
  });

  it('刪除後本地陣列與雲端都不再包含該班次', async () => {
    const openShift = shift({ id: 'shift_void_me', clockOut: null, synced: true });
    const doneShift = shift({
      id: 'shift_keep',
      date: '2026-11-29',
      clockIn: { time: '08:00:00', timestamp: 10 },
      clockOut: { time: '17:00:00', timestamp: 20, workDescription: '保留', restMinutes: 0, unfinishedTasks: '' },
      synced: true,
    });
    const store = new MemoryCloudStore({ initial: [openShift, doneShift] });

    let local = [openShift, doneShift];
    local = deleteRecordById(local, 'shift_void_me');
    await store.remove('shift_void_me');

    const merged = mergeCloudAndLocal(await store.loadAll(), local);
    assert.deepEqual(merged.map((r) => r.id).sort(), ['shift_keep']);
  });

  it('匯入前預覽後才寫入，確認前雲端不變', async () => {
    const store = new MemoryCloudStore({ initial: [] });
    const sheet = [
      shift({
        date: '2026-11-01',
        clockIn: { time: '09:00:00', timestamp: 1 },
        clockOut: { time: '18:00:00', timestamp: 2, workDescription: '舊表', restMinutes: 60, unfinishedTasks: '' },
      }),
    ];
    const localUnsynced = [
      shift({ id: 'shift_local_new', date: '2026-11-02', clockIn: { time: '10:00:00', timestamp: 3 }, synced: false }),
    ];

    const preview = previewSheetImport(sheet, localUnsynced, await store.loadAll());
    assert.equal(preview.totalCount, 2);
    assert.equal((await store.loadAll()).length, 0, '確認前不應寫入');

    // 模擬使用者確認後才 importMany
    const saved = await store.importMany(preview.merged);
    assert.equal(saved.length, 2);
    const cloud = await store.loadAll();
    assert.equal(cloud.length, 2);
    const ids = cloud.map((r) => r.id).sort();
    assert.ok(ids.includes('shift_local_new'));
    assert.ok(ids.includes('shift_2026-11-01_090000'));
  });

  it('pullAndMerge 在已登入時合併雲端與本地未同步紀錄', async () => {
    const store = new MemoryCloudStore({
      initial: [shift({ id: 'shift_cloud', date: '2026-11-03', clockIn: { time: '09:00:00', timestamp: 1 } })],
    });
    const local = [
      shift({ id: 'shift_offline', date: '2026-11-04', clockIn: { time: '11:00:00', timestamp: 5 }, synced: false }),
    ];
    const merged = await pullAndMerge(local, store);
    assert.equal(merged.length, 2);
  });

  it('未登入時拒絕寫入與刪除', async () => {
    const store = new MemoryCloudStore({ signedIn: false });
    await assert.rejects(() => store.upsert(shift({ id: 'shift_x' })), /請先登入/);
    await assert.rejects(() => store.remove('shift_x'), /請先登入/);
  });
});

describe('同步逾時', () => {
  it('loadAll 永不結束時，withTimeout 會在時限內失敗', async () => {
    const store = new MemoryCloudStore({ hangMs: 1 });
    const started = Date.now();
    await assert.rejects(
      () => withTimeout(store.loadAll(), 30, '同步逾時（15 秒內沒有收到雲端回應）'),
      /逾時/
    );
    assert.ok(Date.now() - started < 1000);
  });

  it('waitForFirstSnapshot 在正常情況下可讀回進行中班次', async () => {
    const openShift = shift({ id: 'shift_active_other', clockOut: null });
    const store = new MemoryCloudStore({ initial: [openShift] });
    const cloud = await store.waitForFirstSnapshot(100);
    assert.equal(cloud.length, 1);
    assert.equal(cloud[0].id, 'shift_active_other');
    assert.equal(cloud[0].clockOut, null);
  });
});


function deniedError() {
  const err = new Error('Missing or insufficient permissions.');
  err.code = 'permission-denied';
  return err;
}

function createMockFirestoreStore(opts = {}) {
  const unsubCalls = { count: 0 };
  const setDocCalls = { count: 0 };
  const initCalls = [];
  let onErrorCb = null;
  const errorsToFire = opts.errorsToFire || [];
  const firestoreMod = {
    collection: () => ({ path: 'col' }),
    doc: () => ({ path: 'doc' }),
    onSnapshot: (_query, _onNext, onError) => {
      onErrorCb = onError;
      if (errorsToFire.length) {
        const pending = errorsToFire.splice(0);
        queueMicrotask(() => {
          for (const err of pending) onError(err);
        });
      }
      return () => {
        unsubCalls.count += 1;
      };
    },
    setDoc: async () => {
      setDocCalls.count += 1;
      if (opts.writeError) throw opts.writeError;
    },
    deleteDoc: async () => {},
  };
  const authMod = {
    onAuthStateChanged: (_auth, cb) => {
      cb(opts.user || { uid: 'u1', email: 'test@example.com' });
      return () => {};
    },
    signOut: async () => {},
  };
  const store = new FirestoreStore({
    app: {},
    auth: { currentUser: opts.user || { uid: 'u1', email: 'test@example.com' } },
    db: {},
    appMod: {},
    authMod,
    firestoreMod,
  });
  return {
    store,
    unsubCalls,
    setDocCalls,
    fireErrors: (errs) => {
      for (const err of errs) onErrorCb(err);
    },
    firestoreMod,
    initCalls,
  };
}

describe('openDefaultFirestore', () => {
  it('一律連到 (default) 資料庫，不使用命名資料庫', () => {
    assert.equal(DEFAULT_FIRESTORE_DATABASE_ID, '(default)');
    const calls = [];
    const fake = {
      initializeFirestore: (app, settings, databaseId) => {
        calls.push({ app, settings, databaseId });
        return { id: databaseId };
      },
    };
    const db = openDefaultFirestore(fake, { name: 'app' }, { ignoreUndefinedProperties: true });
    assert.equal(db.id, '(default)');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].databaseId, '(default)');
  });
});

describe('FirestoreStore 權限錯誤', () => {
  it('onSnapshot 多次 permission-denied 只通知一次並取消監聽', async () => {
    const denied = deniedError();
    const { store, unsubCalls } = createMockFirestoreStore({
      errorsToFire: [denied, denied, denied],
    });
    const heard = [];
    store.subscribe(() => {}, (err) => heard.push(err));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(heard.length, 1);
    assert.equal(heard[0].code, 'permission-denied');
    assert.equal(store.isCloudBlocked(), true);
    assert.ok(unsubCalls.count >= 1);

    const heardAgain = [];
    store.subscribe(() => {}, (err) => heardAgain.push(err));
    assert.equal(heardAgain.length, 1);
    assert.equal(heardAgain[0].code, 'permission-denied');
  });

  it('權限被拒後寫入會立刻失敗，不再打到雲端', async () => {
    const denied = deniedError();
    const { store, setDocCalls } = createMockFirestoreStore({ errorsToFire: [denied] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(store.isCloudBlocked(), true);
    await assert.rejects(
      () => store.upsert({
        id: 'shift_1',
        date: '2026-11-30',
        clockIn: { time: '09:00:00', timestamp: 1, coords: null },
        clockOut: null,
      }),
      (err) => err.code === 'permission-denied'
    );
    assert.equal(setDocCalls.count, 0);
  });

  it('清除封鎖後可再嘗試寫入', async () => {
    const denied = deniedError();
    const { store, setDocCalls } = createMockFirestoreStore({ errorsToFire: [denied] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    store.clearCloudBlock();
    store.resumeListening();
    const saved = await store.upsert({
      id: 'shift_2',
      date: '2026-11-30',
      clockIn: { time: '09:00:00', timestamp: 1, coords: null },
      clockOut: null,
    });
    assert.equal(saved.id, 'shift_2');
    assert.equal(setDocCalls.count, 1);
    assert.equal(store.isCloudBlocked(), false);
  });
});


describe('shiftsFromQuerySnapshot', () => {
  function docSnap(id, data, pending) {
    return {
      id,
      data: () => data,
      metadata: { hasPendingWrites: pending },
    };
  }

  it('伺服器已確認的文件標成已同步，尚有未寫入則為未同步', () => {
    const snap = {
      docs: [
        docSnap('shift_ok', { date: '2026-11-30', clockIn: { time: '09:00:00', timestamp: 1 }, clockOut: null }, false),
        docSnap('shift_pending', { date: '2026-11-30', clockIn: { time: '10:00:00', timestamp: 2 }, clockOut: null }, true),
      ],
    };
    const recs = shiftsFromQuerySnapshot(snap);
    const byId = Object.fromEntries(recs.map((r) => [r.id, r]));
    assert.equal(byId.shift_ok.synced, true);
    assert.equal(byId.shift_pending.synced, false);
  });

  it('getDocsFromServer 成功時全部視為已同步', () => {
    const snap = {
      docs: [
        docSnap('shift_ok', { date: '2026-11-30', clockIn: { time: '09:00:00', timestamp: 1 }, clockOut: null }, true),
      ],
    };
    const recs = shiftsFromQuerySnapshot(snap, { fromServer: true });
    assert.equal(recs[0].synced, true);
  });
});

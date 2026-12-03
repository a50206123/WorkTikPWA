import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignStableIds,
  deleteRecordById,
  formatImportPreviewMessage,
  isStableShiftId,
  mergeCloudAndLocal,
  mergeForSheetImport,
  parseFirebaseConfig,
  preferCompleteShift,
  previewSheetImport,
  recordMergeKey,
  sanitizeRecords,
  stableShiftId,
  describeCloudError,
  withTimeout,
  toFirestoreShift,
  isSameShiftContent,
  uploadTimeoutMs,
  shouldFlushUnsynced,
  getCloudErrorCode,
  isPermissionDeniedError,
  isStickyCloudError,
  cloudToastKey,
} from '../logic.js';

function shift(partial) {
  return {
    id: partial.id,
    date: partial.date || '2026-11-30',
    clockIn: partial.clockIn || { time: '09:00:00', timestamp: 1000, coords: null },
    clockOut: partial.clockOut === undefined ? null : partial.clockOut,
    synced: !!partial.synced,
  };
}

describe('sanitizeRecords', () => {
  it('下班時間戳早於或等於上班時加一天', () => {
    const recs = [
      shift({
        clockIn: { time: '22:00:00', timestamp: 1_000 },
        clockOut: { time: '02:00:00', timestamp: 900, restMinutes: 0, workDescription: '跨日', unfinishedTasks: '' },
      }),
    ];
    sanitizeRecords(recs);
    assert.equal(recs[0].clockOut.timestamp, 900 + 86400000);
  });
});

describe('stableShiftId', () => {
  it('已有合法 id 時沿用', () => {
    assert.equal(stableShiftId({ id: 'shift_123456', date: '2026-11-30' }), 'shift_123456');
    assert.equal(isStableShiftId('shift_bf_in_99'), true);
  });

  it('沒有 id 時以日期與上班時間組成穩定編號', () => {
    assert.equal(
      stableShiftId({ date: '2026-11-30', clockIn: { time: '09:05:07' } }),
      'shift_2026-11-30_090507'
    );
  });

  it('會拒絕 undefined 或非法 id 並重新產生', () => {
    assert.equal(isStableShiftId('undefined'), false);
    assert.equal(isStableShiftId('shift_undefined'), false);
    const rec = { id: 'shift_undefined', date: '2026-08-20', clockIn: { time: '08:00:00' } };
    assert.equal(stableShiftId(rec), 'shift_2026-08-20_080000');
  });

  it('assignStableIds 會寫回並回報是否變更', () => {
    const recs = [{ date: '2026-11-01', clockIn: { time: '10:00:00' } }];
    assert.equal(assignStableIds(recs), true);
    assert.equal(recs[0].id, 'shift_2026-11-01_100000');
    assert.equal(assignStableIds(recs), false);
  });
});

describe('mergeCloudAndLocal', () => {
  it('雲端紀錄優先，但本地未同步者覆寫同一鍵', () => {
    const cloud = [
      shift({ id: 'shift_cloud', date: '2026-11-30', clockIn: { time: '09:00:00', timestamp: 1 }, synced: true, clockOut: { time: '18:00:00', timestamp: 2, workDescription: '雲端', restMinutes: 0, unfinishedTasks: '' } }),
    ];
    const local = [
      shift({ id: 'shift_local', date: '2026-11-30', clockIn: { time: '09:00:00', timestamp: 1 }, synced: false, clockOut: { time: '18:30:00', timestamp: 3, workDescription: '本地新下班', restMinutes: 0, unfinishedTasks: '' } }),
      shift({ id: 'shift_only_local', date: '2026-11-29', clockIn: { time: '08:00:00', timestamp: 4 }, synced: true }),
    ];
    const merged = mergeCloudAndLocal(cloud, local);
    const byKey = Object.fromEntries(merged.map((r) => [recordMergeKey(r), r]));
    assert.equal(byKey['2026-11-30_09:00:00'].clockOut.workDescription, '本地新下班');
    assert.equal(byKey['2026-11-30_09:00:00'].id, 'shift_cloud');
    assert.equal(byKey['2026-11-30_09:00:00'].synced, false);
    assert.equal(byKey['2026-11-29_08:00:00'].id, 'shift_only_local');
    assert.equal(byKey['2026-11-29_08:00:00'].synced, false);
  });

  it('空的雲端不會清掉既有本地紀錄', () => {
    const local = [shift({ id: 'shift_keep', synced: true })];
    const merged = mergeCloudAndLocal([], local);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'shift_keep');
    assert.equal(merged[0].synced, false);
  });

  it('雲端已有相同內容時，即使本地旗標是未同步也標成已同步', () => {
    const payload = {
      id: 'shift_2026-11-30_090000',
      date: '2026-11-30',
      clockIn: { time: '09:00:00', timestamp: 1, coords: { latitude: 25.0, longitude: 121.5 } },
      clockOut: { time: '18:00:00', timestamp: 2, workDescription: '舊表', restMinutes: 60, unfinishedTasks: '' },
    };
    const cloud = [shift({ ...payload, synced: true })];
    const local = [shift({ ...payload, id: 'shift_local_old', synced: false })];
    const merged = mergeCloudAndLocal(cloud, local);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'shift_2026-11-30_090000');
    assert.equal(merged[0].synced, true);
    assert.equal(isSameShiftContent(cloud[0], local[0]), true);
  });
});

describe('sheet import preview and merge', () => {
  it('合併試算表與本地未同步，並保留既有雲端班次', () => {
    const sheet = [
      shift({ date: '2026-11-01', clockIn: { time: '09:00:00', timestamp: 10 }, clockOut: { time: '18:00:00', timestamp: 11, workDescription: '表', restMinutes: 60, unfinishedTasks: '' } }),
    ];
    const local = [
      shift({ id: 'shift_open', date: '2026-11-02', clockIn: { time: '08:30:00', timestamp: 20 }, synced: false }),
    ];
    const cloud = [
      shift({ id: 'shift_old', date: '2026-10-31', clockIn: { time: '09:00:00', timestamp: 1 }, synced: true, clockOut: { time: '17:00:00', timestamp: 2, workDescription: '舊雲端', restMinutes: 0, unfinishedTasks: '' } }),
    ];
    const preview = previewSheetImport(sheet, local, cloud);
    assert.equal(preview.sheetCount, 1);
    assert.equal(preview.localUnsyncedCount, 1);
    assert.equal(preview.totalCount, 3);
    assert.equal(preview.newCount, 2);
    assert.equal(preview.updateCount, 1);
    assert.match(formatImportPreviewMessage(preview), /共 3 筆/);
    assert.match(formatImportPreviewMessage(preview), /新增 2 筆/);

    const ids = preview.merged.map((r) => r.id).sort();
    assert.deepEqual(ids, ['shift_2026-11-01_090000', 'shift_old', 'shift_open']);
  });

  it('同一鍵時優先保留已下班且描述較完整的資料', () => {
    const a = shift({ id: 'shift_a', clockOut: null, synced: true });
    const b = shift({
      id: 'shift_b',
      clockOut: { time: '18:00:00', timestamp: 2000, workDescription: '完成', restMinutes: 0, unfinishedTasks: '' },
    });
    const chosen = preferCompleteShift(a, b);
    assert.equal(chosen.clockOut.workDescription, '完成');
    assert.equal(chosen.id, 'shift_a');
  });

  it('mergeForSheetImport 讓本地未同步覆寫試算表同一班次', () => {
    const sheet = [
      shift({
        date: '2026-11-30',
        clockIn: { time: '09:00:00', timestamp: 1 },
        clockOut: { time: '18:00:00', timestamp: 2, workDescription: '表上的描述', restMinutes: 0, unfinishedTasks: '' },
      }),
    ];
    const local = [
      shift({
        id: 'shift_edit',
        date: '2026-11-30',
        clockIn: { time: '09:00:00', timestamp: 1 },
        clockOut: { time: '18:10:00', timestamp: 3, workDescription: '本地尚未同步', restMinutes: 0, unfinishedTasks: '' },
        synced: false,
      }),
    ];
    const merged = mergeForSheetImport(sheet, local, []);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].clockOut.workDescription, '本地尚未同步');
    assert.equal(merged[0].id, 'shift_edit');
  });

  it('試算表舊資料若已存在雲端且內容相同，視為已同步', () => {
    const rec = shift({
      id: 'shift_2026-11-01_090000',
      date: '2026-11-01',
      clockIn: { time: '09:00:00', timestamp: 10 },
      clockOut: { time: '18:00:00', timestamp: 11, workDescription: '表', restMinutes: 60, unfinishedTasks: '' },
      synced: true,
    });
    const sheet = [shift({ ...rec, id: undefined, synced: false })];
    const merged = mergeForSheetImport(sheet, [], [rec]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'shift_2026-11-01_090000');
    assert.equal(merged[0].synced, true);
  });
});

describe('deleteRecordById', () => {
  it('只刪除指定班次且不修改原陣列', () => {
    const recs = [shift({ id: 'shift_a' }), shift({ id: 'shift_b', date: '2026-11-29', clockIn: { time: '08:00:00', timestamp: 2 } })];
    const next = deleteRecordById(recs, 'shift_a');
    assert.deepEqual(next.map((r) => r.id), ['shift_b']);
    assert.equal(recs.length, 2);
  });
});

describe('parseFirebaseConfig', () => {
  it('解析純 JSON 設定', () => {
    const json = JSON.stringify({
      apiKey: 'AIzaSyTestKey',
      authDomain: 'demo.firebaseapp.com',
      projectId: 'demo-project',
      appId: '1:123456:web:abcdef',
    });
    const cfg = parseFirebaseConfig(json);
    assert.equal(cfg.apiKey, 'AIzaSyTestKey');
    assert.equal(cfg.projectId, 'demo-project');
  });

  it('解析 Firebase 主控台複製的 JS 片段', () => {
    const snippet = `
      const firebaseConfig = {
        apiKey: "AIzaSyConsoleKey",
        authDomain: "demo.firebaseapp.com",
        projectId: "demo-project",
        appId: "1:123456789:web:abcdef012345",
      };
    `;
    const cfg = parseFirebaseConfig(snippet);
    assert.equal(cfg.apiKey, 'AIzaSyConsoleKey');
    assert.equal(cfg.appId, '1:123456789:web:abcdef012345');
  });

  it('缺少必要欄位或空白內容時丟出正體中文 Error', () => {
    assert.throws(
      () => parseFirebaseConfig('const firebaseConfig = { apiKey: "x", projectId: "p" };'),
      /缺少必要欄位/
    );
    assert.throws(() => parseFirebaseConfig(''), /請貼上/);
    assert.throws(() => parseFirebaseConfig('not a config'), /無法解析/);
  });
});

describe('withTimeout', () => {
  it('在時限內完成時回傳原值', async () => {
    const value = await withTimeout(Promise.resolve(42), 100);
    assert.equal(value, 42);
  });

  it('逾時時拋出 worktik/timeout', async () => {
    await assert.rejects(
      () => withTimeout(new Promise(() => {}), 20, '同步逾時（15 秒內沒有收到雲端回應）'),
      (err) => {
        assert.equal(err.code, 'worktik/timeout');
        assert.match(err.message, /逾時/);
        return true;
      }
    );
  });

  it('批次上傳逾時會隨筆數加長', () => {
    assert.ok(uploadTimeoutMs(166) > 15000);
    assert.equal(uploadTimeoutMs(1), 15250);
  });
});

describe('shouldFlushUnsynced', () => {
  it('已登入且在線時才自動補傳；未登入、離線或權限被拒則略過', () => {
    assert.equal(shouldFlushUnsynced({ hasConfig: true, signedIn: true, online: true, cloudBlocked: false }), true);
    assert.equal(shouldFlushUnsynced({ hasConfig: true, signedIn: false, online: true }), false);
    assert.equal(shouldFlushUnsynced({ hasConfig: true, signedIn: true, online: false }), false);
    assert.equal(shouldFlushUnsynced({ hasConfig: false, signedIn: true, online: true }), false);
    assert.equal(shouldFlushUnsynced({ hasConfig: true, signedIn: true, online: true, cloudBlocked: true }), false);
  });
});

describe('describeCloudError', () => {
  it('離線時提示檢查網路', () => {
    assert.match(describeCloudError(null, { offline: true }), /沒有網路/);
  });

  it('未登入、網域未授權、權限被拒、逾時都有明確說明', () => {
    assert.match(describeCloudError({ code: 'auth/unauthorized-domain' }), /授權網域/);
    assert.match(describeCloudError({ code: 'permission-denied' }), /沒有權限/);
    assert.match(describeCloudError({ code: 'unauthenticated' }), /登入/);
    assert.match(describeCloudError({ code: 'worktik/timeout', message: '同步逾時（15 秒內沒有收到雲端回應）' }), /逾時/);
    assert.match(describeCloudError(new Error('請先登入 Google 帳號')), /設定頁登入/);
  });

  it('會在訊息中附上真實的 Firebase 錯誤碼', () => {
    const denied = describeCloudError({
      code: 'permission-denied',
      message: 'Missing or insufficient permissions.',
    });
    assert.match(denied, /firestore\.rules|發布/);
    assert.match(denied, /錯誤碼：permission-denied/);

    const unauth = describeCloudError({ code: 'unauthenticated', message: 'Missing or insufficient permissions.' });
    assert.match(unauth, /錯誤碼：unauthenticated/);

    const pre = describeCloudError({ code: 'failed-precondition', message: 'The Firestore database does not exist' });
    assert.match(pre, /資料庫尚未建立|asia-east1/);
    assert.match(pre, /錯誤碼：failed-precondition/);
  });

  it('同一個錯誤碼會得到同一則提示鍵，權限錯誤應固定顯示', () => {
    const denied = { code: 'permission-denied', message: 'Missing or insufficient permissions.' };
    assert.equal(isPermissionDeniedError(denied), true);
    assert.equal(isStickyCloudError(denied), true);
    assert.equal(getCloudErrorCode(denied), 'permission-denied');
    assert.equal(
      cloudToastKey('error', describeCloudError(denied), getCloudErrorCode(denied)),
      'error:permission-denied'
    );
    assert.equal(
      cloudToastKey('error', '另一則相同錯誤碼的文字', 'permission-denied'),
      'error:permission-denied'
    );
  });
});

describe('toFirestoreShift', () => {
  it('會移除巢狀 undefined 欄位，並保留 clockOut null', () => {
    const doc = toFirestoreShift({
      id: 'shift_1',
      date: '2026-11-30',
      clockIn: { time: '09:00:00', timestamp: 1, coords: { latitude: 25.0, longitude: 121.5, accuracy: undefined } },
      clockOut: null,
      extra: undefined,
    });
    assert.equal(doc.id, 'shift_1');
    assert.equal(doc.clockOut, null);
    assert.deepEqual(doc.clockIn.coords, { latitude: 25.0, longitude: 121.5 });
    assert.equal('extra' in doc, false);
    assert.equal('accuracy' in doc.clockIn.coords, false);
    assert.ok(typeof doc.updatedAt === 'string');
  });
});

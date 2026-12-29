import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitWriteGroups, FirestoreRequestError, listCollection, queryCollection } from './firestoreRest';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('FIREBASE_PROJECT_ID', 'demo');
  vi.stubEnv('FIRESTORE_EMULATOR_HOST', 'localhost:1');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const group = (size: number, tag: string) => Array.from({ length: size }, () => ({ delete: tag }));
const commits = () =>
  fetchMock.mock.calls.map(([, init]) =>
    (JSON.parse(init.body).writes as { delete: string }[]).reduce<Record<string, number>>((acc, w) => {
      acc[w.delete] = (acc[w.delete] ?? 0) + 1;
      return acc;
    }, {}),
  );

describe('commitWriteGroups', () => {
  it('500개까지 채우고 묶음은 나누지 않는다', async () => {
    await commitWriteGroups([group(300, 'a'), group(200, 'b'), group(1, 'c'), group(499, 'd'), group(2, 'e')]);
    expect(commits()).toEqual([{ a: 300, b: 200 }, { c: 1, d: 499 }, { e: 2 }]);
  });

  it('500개를 넘는 묶음이 있으면 아무것도 커밋하지 않고 오류', async () => {
    await expect(commitWriteGroups([group(1, 'a'), group(501, 'b')])).rejects.toThrow('501');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('쓸 것이 없으면 요청하지 않는다', async () => {
    await commitWriteGroups([[], []]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('조회', () => {
  it('하위 컬렉션은 부모 문서 경로로 조회하고 updateTime을 넘긴다', async () => {
    fetchMock.mockResolvedValue(Response.json([{ document: { name: 'x/m1', updateTime: 't1' } }, {}]));
    const docs = await queryCollection('messages', [{ field: 'readBy', op: 'ARRAY_CONTAINS', value: 'a' }], {
      parent: 'chatRooms/r1',
    });
    expect(docs).toEqual([{ name: 'x/m1', id: 'm1', data: {}, updateTime: 't1' }]);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/documents\/chatRooms\/r1:runQuery$/);
  });

  it('전체 조회는 조건을 보내지 않는다', async () => {
    fetchMock.mockResolvedValue(Response.json([{}]));
    await listCollection('accountDeletions');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).structuredQuery).toEqual({
      from: [{ collectionId: 'accountDeletions' }],
    });
  });
});

describe('isWriteConflict', () => {
  it.each(['FAILED_PRECONDITION', 'NOT_FOUND', 'ALREADY_EXISTS', 'ABORTED'])('%s는 충돌', (status) => {
    expect(new FirestoreRequestError('p', 400, JSON.stringify({ error: { status } })).isWriteConflict).toBe(true);
  });
  it('권한·서버 오류는 충돌이 아니다', () => {
    expect(new FirestoreRequestError('p', 403, '{"error":{"status":"PERMISSION_DENIED"}}').isWriteConflict).toBe(false);
  });
});

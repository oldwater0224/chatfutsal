// 카카오 연결 끊기와 Firebase Auth 계정 삭제 (외부 호출은 모두 가짜)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./googleAuth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./googleAuth')>()),
  accessToken: vi.fn(async (scope: string) => `token:${scope}`),
}));

import { deleteAuthUser } from './firebaseAuthAdmin';
import { unlinkKakaoUser } from './kakaoAdmin';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('KAKAO_ADMIN_KEY', 'fake-admin-key');
  vi.stubEnv('FIREBASE_PROJECT_ID', 'demo-project');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('unlinkKakaoUser', () => {
  it('Admin Key로 회원번호의 연결을 끊는다', async () => {
    fetchMock.mockResolvedValue(Response.json({ id: 123 }));
    await unlinkKakaoUser('123');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://kapi.kakao.com/v1/user/unlink');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('KakaoAK fake-admin-key');
    expect(String(init.body)).toBe('target_id_type=user_id&target_id=123');
  });

  it('이미 끊긴 사용자(-101)는 성공으로 본다', async () => {
    fetchMock.mockResolvedValue(Response.json({ code: -101, msg: 'NotRegisteredUserException' }, { status: 400 }));
    await expect(unlinkKakaoUser('123')).resolves.toBeUndefined();
  });

  it('그 밖의 오류는 키와 회원번호 없이 던진다', async () => {
    fetchMock.mockResolvedValue(Response.json({ code: -401, msg: 'user 123 fake-admin-key' }, { status: 401 }));
    const error = await unlinkKakaoUser('123').catch((e: Error) => e);
    expect((error as Error).message).toBe('카카오 연결 끊기 실패: 401 code=-401');
  });

  it('키가 없으면 호출하지 않고 던진다', async () => {
    vi.stubEnv('KAKAO_ADMIN_KEY', '');
    await expect(unlinkKakaoUser('123')).rejects.toThrow('KAKAO_ADMIN_KEY');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('deleteAuthUser', () => {
  it('identitytoolkit 범위의 토큰으로 계정을 지운다', async () => {
    fetchMock.mockResolvedValue(Response.json({}));
    await deleteAuthUser('alice');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://identitytoolkit.googleapis.com/v1/projects/demo-project/accounts:delete');
    expect(init.headers.Authorization).toBe('Bearer token:https://www.googleapis.com/auth/identitytoolkit');
    expect(JSON.parse(init.body)).toEqual({ localId: 'alice' });
  });

  it('이미 없는 계정은 성공, 그 밖은 오류', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'USER_NOT_FOUND' } }, { status: 400 }));
    await expect(deleteAuthUser('alice')).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'PERMISSION_DENIED' } }, { status: 403 }));
    await expect(deleteAuthUser('alice')).rejects.toThrow('403 PERMISSION_DENIED');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), remove: vi.fn() }));
vi.mock('@/src/lib/server/idToken', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/src/lib/server/idToken')>()),
  verifyIdTokenClaims: mocks.verify,
}));
vi.mock('@/src/lib/server/accountDeletionJob', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/src/lib/server/accountDeletionJob')>()),
  deleteAccountData: mocks.remove,
}));

import { DeletionStepError } from '@/src/lib/server/accountDeletionJob';
import { IdTokenVerifierError } from '@/src/lib/server/idToken';
import { KakaoAdminKeyMissingError } from '@/src/lib/server/kakaoAdmin';
import { DELETE } from './route';

const nowSec = () => Math.floor(Date.now() / 1000);
const call = async (headers: Record<string, string> = { authorization: 'Bearer tok' }) => {
  const res = await DELETE(new NextRequest('http://localhost/api/account', { method: 'DELETE', headers }));
  return { status: res.status, body: await res.json() };
};

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetAllMocks();
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.verify.mockResolvedValue({ uid: 'kakao_123', authTimeSec: nowSec() });
});
afterEach(() => errorSpy.mockRestore());

describe('DELETE /api/account', () => {
  it('토큰이 없거나 잘못되면 401', async () => {
    expect(await call({})).toEqual({ status: 401, body: { error: 'unauthorized' } });
    mocks.verify.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each([null, nowSec() - 400])('로그인 시각이 %s이면 403', async (authTimeSec) => {
    mocks.verify.mockResolvedValue({ uid: 'kakao_123', authTimeSec });
    expect(await call()).toEqual({ status: 403, body: { error: 'reauth_required' } });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('토큰을 검증할 수 없으면 일시 장애는 503, 설정 오류는 500', async () => {
    mocks.verify.mockRejectedValue(new IdTokenVerifierError('unavailable', 'x'));
    expect(await call()).toEqual({ status: 503, body: { error: 'auth unavailable' } });
    mocks.verify.mockRejectedValue(new IdTokenVerifierError('config', 'x'));
    expect(await call()).toEqual({ status: 500, body: { error: 'server error' } });
  });

  it('끝나면 200, 다른 요청이 처리 중이면 409', async () => {
    mocks.remove.mockResolvedValue('completed');
    expect(await call()).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.remove).toHaveBeenCalledWith('kakao_123', expect.objectContaining({ authTimeSec: expect.any(Number) }));
    mocks.remove.mockResolvedValue('in_progress');
    expect(await call()).toEqual({ status: 409, body: { error: 'deletion_in_progress' } });
  });

  it('단계 실패는 단계 이름과 함께 500', async () => {
    mocks.remove.mockRejectedValue(new DeletionStepError('kakao_unlink', 'withdrawn_x', '실패'));
    expect(await call()).toEqual({ status: 500, body: { error: 'deletion_incomplete', step: 'kakao_unlink' } });
  });

  it('시작하지 못하면 server error이고 로그에 uid를 남기지 않는다', async () => {
    mocks.remove.mockRejectedValue(new Error('accountDeletions/kakao_123'));
    expect(await call()).toEqual({ status: 500, body: { error: 'server error' } });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('123');
  });

  it('카카오 Admin Key가 없으면 server error이고 로그로 원인을 알 수 있다', async () => {
    mocks.remove.mockRejectedValue(new KakaoAdminKeyMissingError());
    expect(await call()).toEqual({ status: 500, body: { error: 'server error' } });
    expect(JSON.stringify(errorSpy.mock.calls)).toContain('KakaoAdminKeyMissingError');
  });
});

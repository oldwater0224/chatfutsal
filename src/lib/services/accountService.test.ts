import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';

const mocks = vi.hoisted(() => ({ unregister: vi.fn(async () => {}) }));
vi.mock('../firebase', () => ({ db: {}, auth: {} }));
vi.mock('./pushService', () => ({ unregisterPushToken: mocks.unregister }));

import { deleteAccount } from './accountService';

const getIdToken = vi.fn(async () => 'tok');
const user = { getIdToken } as unknown as User;

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.unstubAllGlobals();
  // 성공하든 실패하든 푸시는 건드리지 않는다
  expect(mocks.unregister).not.toHaveBeenCalled();
});

describe('deleteAccount', () => {
  it('새로 받은 토큰으로 요청한다', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(deleteAccount(user)).resolves.toEqual({ ok: true });
    expect(getIdToken).toHaveBeenCalledWith(true);
    expect(fetchMock).toHaveBeenCalledWith('/api/account', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer tok' },
    });
  });

  it('본문이 JSON이 아니어도 예외로 바꾸지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 504 })));
    await expect(deleteAccount(user)).resolves.toEqual({ ok: false, reason: 'incomplete' });
  });

  it('서버에 닿지 못하면 예외를 던진다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    await expect(deleteAccount(user)).rejects.toThrow('fetch failed');
    getIdToken.mockRejectedValueOnce(new Error('network'));
    await expect(deleteAccount(user)).rejects.toThrow('network');
  });
});

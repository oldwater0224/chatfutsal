import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ posts: vi.fn(), notifications: vi.fn(), deletions: vi.fn() }));
vi.mock('@/src/lib/server/expiredPostsJob', () => ({ closeExpiredPosts: mocks.posts }));
vi.mock('@/src/lib/server/notificationRetention', () => ({ deleteOldNotifications: mocks.notifications }));
vi.mock('@/src/lib/server/accountDeletionJob', () => ({ finishAccountDeletions: mocks.deletions }));

import { GET } from './route';

const call = (authorization = 'Bearer s') =>
  GET(new NextRequest('http://localhost/api/cron/close-expired-posts', { headers: { authorization } }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('CRON_SECRET', 's');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.posts.mockResolvedValue({ checked: 1 });
  mocks.notifications.mockResolvedValue({ deletedNotifications: 2 });
  mocks.deletions.mockResolvedValue({ finished: 1 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/cron/close-expired-posts', () => {
  it('비밀값이 틀리면 아무 작업도 하지 않는다', async () => {
    expect((await call('Bearer x')).status).toBe(401);
    expect(mocks.deletions).not.toHaveBeenCalled();
  });

  it('기존 두 작업이 끝난 뒤 남은 탈퇴를 처리한다', async () => {
    let othersDone = false;
    mocks.posts.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      othersDone = true;
      return { checked: 1 };
    });
    mocks.deletions.mockImplementation(async () => {
      expect(othersDone).toBe(true);
      return { finished: 1 };
    });
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ checked: 1, deletedNotifications: 2, accountDeletions: { finished: 1 } });
  });

  it('앞 작업이 실패해도 탈퇴를 처리하고, 탈퇴 작업의 실패도 따로 알린다', async () => {
    mocks.posts.mockRejectedValue(new Error('x'));
    mocks.deletions.mockRejectedValue(new Error('y'));
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      postsError: 'cleanup failed',
      deletedNotifications: 2,
      accountDeletionsError: 'account deletion failed',
    });
  });
});

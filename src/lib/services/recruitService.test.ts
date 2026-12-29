import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  addDoc: vi.fn(),
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
}));

vi.mock('../firebase', () => ({ auth: {}, db: {} }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  addDoc: mocks.addDoc,
  collection: vi.fn((_db: unknown, path: string) => ({ path })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  getDoc: mocks.getDoc,
  serverTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
  updateDoc: mocks.updateDoc,
}));

import { RecruitPostError } from './recruitRules';
import { createRecruitPost, updateRecruitPost } from './recruitService';

const newPost = {
  title: '용병 구해요',
  content: '',
  date: '2026-12-21',
  time: '10:01',
  location: '풋살장',
  locationCoord: { lat: 37.5, lng: 127, address: '서울' },
  level: 'amateur',
  needCount: 2,
};

const snapshotOf = (data: Record<string, unknown> | undefined) => ({ data: () => data });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: new Date('2026-12-21T10:00:00+09:00') });
  mocks.addDoc.mockResolvedValue({ id: 'new-post' });
  mocks.updateDoc.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createRecruitPost 일정 검증', () => {
  beforeEach(() => {
    mocks.getDoc.mockResolvedValue(snapshotOf({ displayName: '작성자' }));
  });

  it.each([
    ['지난 날짜', { date: '2026-12-20', time: '23:59' }],
    ['오늘 지난 시각', { time: '09:59' }],
    ['같은 분', { time: '10:00' }],
    ['빈 시간', { time: '' }],
  ])('%s이면 거부하고 저장하지 않는다', async (_name, overrides) => {
    await expect(createRecruitPost('author', '작성자', { ...newPost, ...overrides })).rejects.toThrow(
      RecruitPostError,
    );
    expect(mocks.addDoc).not.toHaveBeenCalled();
  });

  it('미래 일정이면 저장한다', async () => {
    await expect(createRecruitPost('author', '작성자', newPost)).resolves.toBe('new-post');
    expect(mocks.addDoc).toHaveBeenCalledExactlyOnceWith(
      { path: 'recruitPosts' },
      expect.objectContaining({ date: '2026-12-21', time: '10:01', authorName: '작성자', status: 'open' }),
    );
  });
});

describe('updateRecruitPost 일정 검증', () => {
  const saved = (date: string, time: string) =>
    mocks.getDoc.mockResolvedValue(snapshotOf({ date, time }));

  it('지난 글도 같은 date·time을 보내면 일정을 뺀 나머지가 수정된다', async () => {
    saved('2026-12-01', '18:00');
    await updateRecruitPost('p1', { title: '새 제목', date: '2026-12-01', time: '18:00' });
    expect(mocks.updateDoc).toHaveBeenCalledExactlyOnceWith(
      { path: 'recruitPosts/p1' },
      { title: '새 제목', updatedAt: 'SERVER_TIMESTAMP' },
    );
  });

  describe.each([
    ['빈 값', { date: '2026-12-01', time: '' }],
    ['필드 없음', { date: '2026-12-01' }],
  ])('저장된 time이 %s인 예전 글', (_name, legacy) => {
    beforeEach(() => {
      mocks.getDoc.mockResolvedValue(snapshotOf(legacy));
    });

    it('일정이 그대로면 date·time을 쓰지 않고 수정된다', async () => {
      await updateRecruitPost('p1', { title: '새 제목', date: '2026-12-01', time: '' });
      expect(mocks.updateDoc).toHaveBeenCalledExactlyOnceWith(
        { path: 'recruitPosts/p1' },
        { title: '새 제목', updatedAt: 'SERVER_TIMESTAMP' },
      );
    });

    it.each([
      ['날짜만 미래로 바꾸고 시간이 비면', { date: '2026-12-22', time: '' }],
      ['지난 날짜에 시간만 채우면', { date: '2026-12-01', time: '18:00' }],
    ])('%s 거부한다', async (_case, change) => {
      await expect(updateRecruitPost('p1', change)).rejects.toThrow(RecruitPostError);
      expect(mocks.updateDoc).not.toHaveBeenCalled();
    });

    it('유효한 미래 일정으로 바꾸면 date·time을 저장한다', async () => {
      await updateRecruitPost('p1', { date: '2026-12-22', time: '18:00' });
      expect(mocks.updateDoc).toHaveBeenCalledExactlyOnceWith(
        { path: 'recruitPosts/p1' },
        { date: '2026-12-22', time: '18:00', updatedAt: 'SERVER_TIMESTAMP' },
      );
    });
  });

  // 바꾸지 않은 쪽은 저장된 값과 합쳐 판정한다
  it.each([
    ['date만', ['2026-12-22', '09:00'], { date: '2026-12-21' }],
    ['time만', ['2026-12-21', '18:00'], { time: '09:00' }],
  ])('%s 바꿔 과거가 되면 거부하고 저장하지 않는다', async (_name, [date, time], change) => {
    saved(date, time);
    await expect(updateRecruitPost('p1', change)).rejects.toThrow(RecruitPostError);
    expect(mocks.updateDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['date만', ['2026-12-20', '09:00'], { date: '2026-12-22' }],
    ['time만', ['2026-12-21', '09:00'], { time: '10:01' }],
  ])('%s 바꿔 미래가 되면 저장한다', async (_name, [date, time], change) => {
    saved(date, time);
    await updateRecruitPost('p1', change);
    expect(mocks.updateDoc).toHaveBeenCalledExactlyOnceWith(
      { path: 'recruitPosts/p1' },
      { ...change, updatedAt: 'SERVER_TIMESTAMP' },
    );
  });

  it('일정 필드가 없으면 현재 글을 읽지 않고 저장한다', async () => {
    await updateRecruitPost('p1', { title: '새 제목' });
    expect(mocks.getDoc).not.toHaveBeenCalled();
    expect(mocks.updateDoc).toHaveBeenCalledOnce();
  });
});

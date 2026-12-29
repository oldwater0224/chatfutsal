import { describe, expect, it, vi } from 'vitest';
import {
  authTimeSecFromString,
  AuthTimeState,
  deleteAccountResultFromStatus,
  DeletionDocState,
  deletionStatusOf,
  isRecentLogin,
  kakaoCallbackAction,
  missingUserAction,
  recentLoginRemainingSec,
} from './accountRules';

describe('isRecentLogin', () => {
  const nowMs = 1_790_000_000_000;
  const at = (offsetSec: number) => nowMs / 1000 + offsetSec;

  it.each([
    [-299, true],
    [-300, true],
    [-301, false],
    [60, true],
    [61, false],
  ])('지금보다 %i초 → %s', (offset, expected) => {
    expect(isRecentLogin(at(offset), nowMs)).toBe(expected);
  });

  it('로그인 시각을 모르면 false', () => {
    expect(isRecentLogin(null, nowMs)).toBe(false);
    expect(isRecentLogin(NaN, nowMs)).toBe(false);
  });
});

describe('recentLoginRemainingSec', () => {
  const issuedAt = 1_790_000_000;

  it.each([
    [0, 300],
    [1, 299],
    [299, 1],
    [300, 0],
    [301, 0],
    // 로그인 시각이 발급 시각보다 미래: 60초까지만 허용하고 최대 시간을 넘지 않는다
    [-1, 300],
    [-60, 300],
    [-61, 0],
  ])('로그인하고 %i초 뒤에 발급된 토큰 → %i초 남음', (ageSec, expected) => {
    expect(recentLoginRemainingSec(issuedAt - ageSec, issuedAt)).toBe(expected);
  });

  it('최대 시간을 바꿀 수 있다', () => {
    expect(recentLoginRemainingSec(issuedAt - 10, issuedAt, 60)).toBe(50);
    expect(recentLoginRemainingSec(issuedAt + 10, issuedAt, 60)).toBe(60);
    expect(recentLoginRemainingSec(issuedAt - 60, issuedAt, 60)).toBe(0);
  });

  it.each([null, NaN, Infinity, -Infinity])('시각이 %s이면 0', (value) => {
    expect(recentLoginRemainingSec(value, issuedAt)).toBe(0);
    expect(recentLoginRemainingSec(issuedAt, value)).toBe(0);
    expect(recentLoginRemainingSec(value, value)).toBe(0);
  });

  it('기기 시계가 틀려도 결과가 같다', () => {
    vi.useFakeTimers();
    try {
      for (const offsetSec of [-3600, 0, 3600]) {
        vi.setSystemTime((issuedAt + offsetSec) * 1000);
        expect(recentLoginRemainingSec(issuedAt - 10, issuedAt)).toBe(290);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('authTimeSecFromString', () => {
  it('UTC 날짜 문자열을 초로 바꾼다', () => {
    expect(authTimeSecFromString('Tue, 29 Dec 2026 00:00:01 GMT')).toBe(Date.UTC(2026, 11, 29, 0, 0, 1) / 1000);
  });
  it.each([null, undefined, '', '알 수 없음'])('%j → null', (value) => {
    expect(authTimeSecFromString(value)).toBeNull();
  });
});

describe('deletionStatusOf', () => {
  const completed: DeletionDocState = { kind: 'exists', completedAtMs: 1_000_500 };
  const pending: DeletionDocState = { kind: 'exists', completedAtMs: null };
  const loggedInAt = (authTimeSec: number | null): AuthTimeState => ({ kind: 'ready', authTimeSec });
  const status = (deletion: DeletionDocState, authTime: AuthTimeState = loggedInAt(1)) =>
    deletionStatusOf({ authReady: true, signedIn: true, deletion, authTime });

  it('인증 확인 전에는 loading, 비로그인은 none', () => {
    const base = { signedIn: false, deletion: { kind: 'loading' }, authTime: { kind: 'loading' } } as const;
    expect(deletionStatusOf({ ...base, authReady: false })).toBe('loading');
    expect(deletionStatusOf({ ...base, authReady: true })).toBe('none');
  });

  it('문서가 없거나 읽지 못하면 none', () => {
    expect(status({ kind: 'missing' })).toBe('none');
    expect(status({ kind: 'error' })).toBe('none');
    expect(status({ kind: 'loading' })).toBe('loading');
  });

  it('완료 전이면 로그인 시각을 기다리지 않고 deletion_pending', () => {
    expect(status(pending, { kind: 'loading' })).toBe('deletion_pending');
  });

  it('완료 시각은 초 단위로 내려 비교한다 (규칙과 같은 경계)', () => {
    expect(status(completed, loggedInAt(999))).toBe('withdrawn_session');
    expect(status(completed, loggedInAt(1000))).toBe('withdrawn_session');
    expect(status(completed, loggedInAt(1001))).toBe('none');
    expect(status(completed, loggedInAt(null))).toBe('withdrawn_session');
  });

  it('로그인 시각을 받는 중이면 loading, 받지 못하면 none', () => {
    expect(status(completed, { kind: 'loading' })).toBe('loading');
    expect(status(completed, { kind: 'error' })).toBe('none');
  });
});

describe('deleteAccountResultFromStatus', () => {
  it.each([
    [200, { ok: true }, { ok: true }],
    [401, { error: 'unauthorized' }, 'unauthorized'],
    [403, { error: 'reauth_required' }, 'reauth_required'],
    [403, null, 'unavailable'],
    [409, { error: 'deletion_in_progress' }, 'in_progress'],
    [500, { error: 'deletion_incomplete', step: 'user' }, 'incomplete'],
    [500, { error: 'server error' }, 'unavailable'],
    [500, null, 'incomplete'],
    [502, null, 'incomplete'],
    [503, { error: 'auth unavailable' }, 'unavailable'],
    [504, null, 'incomplete'],
    [404, null, 'unavailable'],
    [429, 'text', 'unavailable'],
  ])('%i %j → %j', (status, body, expected) => {
    expect(deleteAccountResultFromStatus(status, body)).toEqual(
      typeof expected === 'string' ? { ok: false, reason: expected } : expected,
    );
  });
});

describe('kakaoCallbackAction', () => {
  const base = { next: '/mypage/withdraw', currentUid: 'kakao_1', returnedUid: 'kakao_1' };
  it('탈퇴 화면에서 왔고 같은 계정이면 재인증', () => {
    expect(kakaoCallbackAction(base)).toBe('reauth');
  });
  it('다른 카카오 계정이면 로그인을 바꾸지 않는다', () => {
    expect(kakaoCallbackAction({ ...base, returnedUid: 'kakao_2' })).toBe('reauth_mismatch');
  });
  it('로그인하지 않았거나 다른 화면에서 왔으면 일반 로그인', () => {
    expect(kakaoCallbackAction({ ...base, currentUid: null })).toBe('login');
    expect(kakaoCallbackAction({ ...base, next: null })).toBe('login');
    expect(kakaoCallbackAction({ ...base, next: '/', returnedUid: 'kakao_2' })).toBe('login');
  });
});

describe('missingUserAction', () => {
  it.each([
    ['/mypage/withdraw', true, 'resume_deletion'],
    [null, true, 'resume_deletion'],
    ['/mypage/withdraw', false, 'no_account'],
    [null, false, 'signup'],
    ['/', false, 'signup'],
    ['/mypage', false, 'signup'],
    ['/mypage/withdraw/', false, 'signup'],
  ] as const)('next=%s, 탈퇴 진행 중=%s → %s', (next, deletionPending, expected) => {
    expect(missingUserAction({ next, deletionPending })).toBe(expected);
  });
});

import { describe, expect, it } from 'vitest';
import {
  anonymizeChatRoom,
  classifyOwnApplication,
  classifyOwnPost,
  kakaoUserId,
  redactUid,
  replaceInArray,
  shouldDeleteChatRoom,
  withdrawalNotificationId,
} from './accountDeletion';

const W = 'withdrawn_AAAAAAAAAAAAAAAAAAAA';
const match = { date: '2026-10-21', time: '18:00' };
const before = new Date('2026-10-21T08:59:59Z'); // KST 17:59:59
const started = new Date('2026-10-21T09:00:00Z'); // KST 18:00:00

describe('classifyOwnPost', () => {
  it('경기 전이면 신청 여부와 관계없이 delete_notify', () => {
    expect(classifyOwnPost(match, true, before)).toBe('delete_notify');
    expect(classifyOwnPost(match, false, before)).toBe('delete_notify');
  });
  it('시작 시각부터는 신청이 있으면 anonymize, 없으면 delete', () => {
    expect(classifyOwnPost(match, true, started)).toBe('anonymize');
    expect(classifyOwnPost(match, false, started)).toBe('delete');
  });
  it('시간이 없는 예전 글은 그날 23:59까지 경기 전이다', () => {
    expect(classifyOwnPost({ ...match, time: '' }, true, started)).toBe('delete_notify');
    const nextDay = new Date('2026-10-21T15:00:00Z'); // KST 다음 날 00:00
    expect(classifyOwnPost({ ...match, time: '' }, true, nextDay)).toBe('anonymize');
  });
  it.each([
    ['', ''],
    ['', '18:00'],
    ['2026-13-01', '18:00'],
    ['2026-10-22', '25:00'],
  ])('일정을 알 수 없으면(%j %j) 신청자의 기록을 지우지 않는다', (date, time) => {
    expect(classifyOwnPost({ date, time }, true, before)).toBe('anonymize');
    expect(classifyOwnPost({ date, time }, false, before)).toBe('delete');
  });
});

describe('classifyOwnApplication', () => {
  it.each([
    ['pending', 'delete_pending'],
    ['accepted', 'delete_accepted'],
    ['rejected', 'anonymize'],
    ['closed', 'anonymize'],
  ])('경기 전 %s → %s', (status, expected) => {
    expect(classifyOwnApplication({ status }, match, before)).toBe(expected);
  });
  it.each(['pending', 'accepted', 'rejected', 'closed'])('경기 후 %s → anonymize', (status) => {
    expect(classifyOwnApplication({ status }, match, started)).toBe('anonymize');
  });
  it('일정을 알 수 없으면 수락 기록은 남기고, 대기 신청은 취소한다', () => {
    const unknown = { date: '', time: '' };
    expect(classifyOwnApplication({ status: 'accepted' }, unknown, before)).toBe('anonymize');
    expect(classifyOwnApplication({ status: 'pending' }, unknown, before)).toBe('delete_pending');
  });
  it('글이 없으면 anonymize', () => {
    expect(classifyOwnApplication({ status: 'accepted' }, null, before)).toBe('anonymize');
  });
});

describe('anonymizeChatRoom', () => {
  it('참여자를 다시 정렬하고 이름·나간 시각의 키를 바꾼다', () => {
    const left = new Date(1000);
    const result = anonymizeChatRoom(
      {
        participants: ['kakao_1', 'zoe'],
        participantNames: { kakao_1: '에이', zoe: '조이' },
        leftAt: { kakao_1: left, zoe: new Date(5) },
      },
      'kakao_1',
      W,
    );
    expect(result).toEqual({
      participants: [W, 'zoe'],
      participantNames: { zoe: '조이', [W]: '탈퇴한 사용자' },
      leftAt: { [W]: left, zoe: new Date(5) },
    });
    expect(JSON.stringify(result)).not.toContain('kakao_1');
    const reordered = anonymizeChatRoom({ participants: ['abc', 'zoe'] }, 'zoe', 'withdrawn_1');
    expect(reordered.participants).toEqual([...reordered.participants].sort());
  });
  it('나간 기록이 없으면 만들지 않는다', () => {
    expect(anonymizeChatRoom({ participants: ['a', 'b'] }, 'a', W)).not.toHaveProperty('leftAt');
  });
});

describe('shouldDeleteChatRoom', () => {
  const lastMessageAt = new Date(1000);
  it('상대가 나갔거나 탈퇴자면 true, 남아 있으면 false', () => {
    expect(shouldDeleteChatRoom({ participants: ['a', 'b'], leftAt: { b: lastMessageAt }, lastMessageAt }, 'a')).toBe(true);
    expect(shouldDeleteChatRoom({ participants: ['a', W], lastMessageAt }, 'a')).toBe(true);
    expect(shouldDeleteChatRoom({ participants: ['a', 'b'], lastMessageAt }, 'a')).toBe(false);
  });
});

describe('replaceInArray', () => {
  it('순서를 지키고 중복을 만들지 않는다', () => {
    expect(replaceInArray(['b', 'a', 'c'], 'a', W)).toEqual(['b', W, 'c']);
    expect(replaceInArray(['a', W], 'a', W)).toEqual([W]);
  });
});

describe('kakaoUserId', () => {
  it('카카오 uid만 회원번호를 돌려준다', () => {
    expect(kakaoUserId('kakao_123')).toBe('123');
    expect(kakaoUserId('AbCdEf123')).toBeNull();
  });
  it('형식이 틀리면 uid를 드러내지 않고 오류', () => {
    expect(() => kakaoUserId('kakao_abc')).toThrow(/^(?!.*abc)/);
    expect(() => kakaoUserId('kakao_')).toThrow();
  });
});

describe('withdrawalNotificationId', () => {
  it('같은 입력이면 같은 20자 base62 값', () => {
    const id = withdrawalNotificationId(W, 'p1', 'bob');
    expect(id).toBe(withdrawalNotificationId(W, 'p1', 'bob'));
    expect(id).toMatch(/^wd[A-Za-z0-9]{18}$/);
  });
  it('입력이 하나라도 다르거나 경계가 다르면 다른 값', () => {
    const ids = [
      ['a', 'bc', 'd'],
      ['ab', 'c', 'd'],
      ['a', 'b', 'cd'],
      ['a', 'bc', 'e'],
      ['x', 'bc', 'd'],
    ].map(([w, p, r]) => withdrawalNotificationId(w, p, r));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('redactUid', () => {
  it('uid와 카카오 회원번호를 지운다', () => {
    expect(redactUid('users/kakao_123 (123)', 'kakao_123')).toBe('users/[uid] ([uid])');
  });
});

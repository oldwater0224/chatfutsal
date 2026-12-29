import { describe, expect, it } from 'vitest';
import { haveOthersLeft } from './chatRules';

const at = (ms: number) => new Date(ms);

describe('haveOthersLeft', () => {
  it('상대가 나간 뒤 새 메시지가 없으면 true, 있으면 false', () => {
    const room = { participants: ['a', 'b'], leftAt: { b: at(1000) } };
    expect(haveOthersLeft({ ...room, lastMessageAt: at(1000) }, 'a')).toBe(true);
    expect(haveOthersLeft({ ...room, lastMessageAt: at(1001) }, 'a')).toBe(false);
  });

  it('상대가 탈퇴자면 나간 기록이 없어도 true', () => {
    expect(haveOthersLeft({ participants: ['a', 'withdrawn_x'], lastMessageAt: at(1) }, 'a')).toBe(true);
  });

  it('나만 나간 방은 false', () => {
    expect(haveOthersLeft({ participants: ['a', 'b'], leftAt: { a: at(9) }, lastMessageAt: at(1) }, 'a')).toBe(false);
  });
});

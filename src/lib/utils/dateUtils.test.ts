import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  formatMatchDate,
  getKstNow,
  getTodayString,
  isMatchStartedKst,
  isPastKst,
  isPastKstDate,
  isPostExpired,
  isValidKstDate,
  isValidKstTime,
  kstDateString,
  parseKstDateTime,
} from './dateUtils';

const BEFORE_MIDNIGHT = new Date('2026-12-21T14:59:00Z'); // KST 12-21 23:59
const MIDNIGHT = new Date('2026-12-21T15:00:00Z'); // KST 12-22 00:00
const TEN_AM = new Date('2026-12-21T01:00:00Z'); // KST 12-21 10:00

afterEach(() => {
  vi.useRealTimers();
});

// 기기 시간대가 달라도 KST 기준 결과가 같아야 한다
describe.each([
  ['UTC', 0],
  ['America/Los_Angeles', 16],
  ['Asia/Seoul', 9],
])('기기 시간대 %s', (tz, localHourAtUtcMidnight) => {
  const originalTz = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = tz;
  });

  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it('시간대 변경이 실제로 적용됐다', () => {
    expect(new Date('2026-12-21T00:00:00Z').getHours()).toBe(localHourAtUtcMidnight);
  });

  it('getKstNow는 KST 자정에 날짜가 바뀐다', () => {
    expect(getKstNow(BEFORE_MIDNIGHT)).toEqual({ date: '2026-12-21', time: '23:59' });
    expect(getKstNow(MIDNIGHT)).toEqual({ date: '2026-12-22', time: '00:00' });
  });

  it('isPastKstDate는 KST 오늘까지 허용', () => {
    expect(isPastKstDate('2026-12-21', BEFORE_MIDNIGHT)).toBe(false);
    expect(isPastKstDate('2026-12-21', MIDNIGHT)).toBe(true);
  });

  it('isPastKst는 같은 분까지 지난 것으로 본다', () => {
    expect(isPastKst('2026-12-21', '09:59', TEN_AM)).toBe(true);
    expect(isPastKst('2026-12-21', '10:00', TEN_AM)).toBe(true);
    expect(isPastKst('2026-12-21', '10:01', TEN_AM)).toBe(false);
    expect(isPastKst('2026-12-21', '23:59', MIDNIGHT)).toBe(true);
  });

  describe('isPostExpired', () => {
    it.each([
      ['과거 시간이면 만료', '2026-10-11T15:00:00+09:00', '2026-10-11', '14:00', true],
      ['미래 시간이면 미만료', '2026-10-11T13:00:00+09:00', '2026-10-11', '14:00', false],
      ['정확히 같은 시간이면 만료', '2026-10-11T14:00:00+09:00', '2026-10-11', '14:00', true],
      ['시간 미지정 시 23:59 이전이면 미만료', '2026-10-11T23:58:00+09:00', '2026-10-11', '', false],
      ['시간 미지정 시 23:59에 도달하면 만료', '2026-10-11T23:59:00+09:00', '2026-10-11', '', true],
      ['미래 날짜면 시간 무관 미만료', '2026-10-11T23:59:00+09:00', '2026-10-12', '08:00', false],
    ])('%s', (_name, now, date, time, expected) => {
      vi.useFakeTimers({ now: new Date(now) });
      expect(isPostExpired(date, time)).toBe(expected);
    });
  });

  it('getTodayString은 KST 자정 직후에도 KST 날짜를 반환', () => {
    vi.useFakeTimers({ now: new Date('2026-03-05T10:00:00+09:00') });
    expect(getTodayString()).toBe('2026-03-05');
    vi.setSystemTime(new Date('2026-03-05T00:30:00+09:00'));
    expect(getTodayString()).toBe('2026-03-05');
  });
});

describe('형식 검사', () => {
  const invalid = [
    ['', '10:00'],
    ['2099-01-01', ''],
    ['2099-02-30', '10:00'],
    ['2099-13-01', '10:00'],
    ['2099-1-5', '10:00'],
    ['2099-01-01', '24:00'],
    ['2099-01-01', '9:00'],
    ['2099-01-01', '10:60'],
  ];

  // 미래 연도를 써서 "과거라서"가 아니라 "형식이 잘못돼서" 거부되는지 본다
  it.each(invalid)('"%s" "%s"는 해석하지 않고, 작성 검증에서 거부', (date, time) => {
    expect(parseKstDateTime(date, time)).toBeNull();
    expect(isPastKst(date, time, TEN_AM)).toBe(true);
  });

  it('올바른 값은 KST로 해석', () => {
    expect(parseKstDateTime('2026-12-21', '10:00')).toBe(TEN_AM.getTime());
    expect(isValidKstDate('2028-02-29')).toBe(true);
    expect(isValidKstDate('2026-02-29')).toBe(false);
    expect(isValidKstTime('00:00')).toBe(true);
    expect(isValidKstTime('23:59')).toBe(true);
  });

  it('형식이 잘못된 날짜는 isPastKstDate에서 거부', () => {
    expect(isPastKstDate('2099-02-30', TEN_AM)).toBe(true);
    expect(isPastKstDate('', TEN_AM)).toBe(true);
  });

  it('isMatchStartedKst는 형식 오류를 지난 것으로 보지 않는다', () => {
    expect(isMatchStartedKst('잘못된날짜', '09:00', TEN_AM)).toBe(false);
    expect(isMatchStartedKst('', '', TEN_AM)).toBe(false);
    expect(isMatchStartedKst('2020-01-01', '9:00', TEN_AM)).toBe(false);
  });
});

describe('화면을 열어 둔 채 시간이 지남', () => {
  it('기본 now는 호출할 때마다 새로 계산된다', () => {
    vi.useFakeTimers({ now: new Date('2026-12-21T00:58:30Z') });
    expect(isPastKst('2026-12-21', '10:00')).toBe(false);
    vi.advanceTimersByTime(90_000);
    expect(isPastKst('2026-12-21', '10:00')).toBe(true);
  });

  it('KST 자정을 넘기면 오늘 날짜가 바뀐다', () => {
    vi.useFakeTimers({ now: BEFORE_MIDNIGHT });
    expect(getKstNow().date).toBe('2026-12-21');
    vi.setSystemTime(MIDNIGHT);
    expect(getKstNow().date).toBe('2026-12-22');
  });
});

describe('kstDateString', () => {
  it('KST 날짜에서 일수를 이동한다', () => {
    expect(kstDateString(MIDNIGHT)).toBe('2026-12-22');
    expect(kstDateString(MIDNIGHT, -3)).toBe('2026-12-19');
    expect(kstDateString(MIDNIGHT, 10)).toBe('2027-01-01');
  });
});

describe('formatMatchDate', () => {
  it('M월 D일 (요일) 포맷 반환', () => {
    expect(formatMatchDate('2026-10-11')).toBe('10월 11일 (일)');
    expect(formatMatchDate('2026-10-17')).toBe('10월 17일 (토)');
  });

  it('잘못된 문자열은 그대로 반환', () => {
    expect(formatMatchDate('')).toBe('');
    expect(formatMatchDate('미정')).toBe('미정');
  });
});

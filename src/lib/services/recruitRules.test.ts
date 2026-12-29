import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertScheduleNotPast,
  getScheduleError,
  omitUnchangedSchedule,
  RecruitPostError,
  scheduleChanged,
} from './recruitRules';

const now = new Date('2026-12-21T01:00:00Z'); // KST 12-21 10:00
const DATE_ERROR = { field: 'date', message: '오늘 이후 날짜를 선택해 주세요' };
const TIME_ERROR = { field: 'time', message: '지금 이후 시간을 선택해 주세요' };

afterEach(() => {
  vi.useRealTimers();
});

describe('assertScheduleNotPast', () => {
  it('미래면 통과', () => {
    expect(() => assertScheduleNotPast('2026-12-21', '10:01', now)).not.toThrow();
    expect(() => assertScheduleNotPast('2026-12-22', '00:00', now)).not.toThrow();
  });

  it.each([
    ['지난 날짜', '2026-12-20', '23:59', DATE_ERROR.message],
    ['오늘 지난 시각', '2026-12-21', '09:59', TIME_ERROR.message],
    ['같은 분', '2026-12-21', '10:00', TIME_ERROR.message],
    ['없는 날짜', '2099-02-30', '10:00', '날짜와 시간을 다시 확인해 주세요'],
    ['잘못된 시간', '2099-01-01', '24:00', '날짜와 시간을 다시 확인해 주세요'],
    ['빈 시간', '2099-01-01', '', '날짜와 시간을 다시 확인해 주세요'],
  ])('%s이면 RecruitPostError', (_name, date, time, message) => {
    const run = () => assertScheduleNotPast(date, time, now);
    expect(run).toThrow(RecruitPostError);
    expect(run).toThrow(message);
  });

  it('화면을 열어 둔 사이 시각이 지나면 같은 값도 거부', () => {
    vi.useFakeTimers({ now: new Date('2026-12-21T00:58:30Z') });
    expect(() => assertScheduleNotPast('2026-12-21', '10:00')).not.toThrow();
    vi.advanceTimersByTime(90_000);
    expect(() => assertScheduleNotPast('2026-12-21', '10:00')).toThrow(RecruitPostError);
  });
});

describe('scheduleChanged', () => {
  const prev = { date: '2026-12-21', time: '10:00' };

  it('이전 값이 없으면 바뀐 것으로 본다', () => {
    expect(scheduleChanged(undefined, prev)).toBe(true);
  });

  it('같은 값이거나 키가 없으면 false', () => {
    expect(scheduleChanged(prev, { ...prev })).toBe(false);
    expect(scheduleChanged(prev, { date: prev.date })).toBe(false);
    expect(scheduleChanged(prev, {})).toBe(false);
  });

  it.each([
    ['빈 값', { date: '2026-12-21', time: '' }],
    ['필드 없음', { date: '2026-12-21' }],
  ])('저장된 time이 %s이면 빈 값과 같고, 채우면 바뀐 것으로 본다', (_name, legacy) => {
    expect(scheduleChanged(legacy, { date: '2026-12-21', time: '' })).toBe(false);
    expect(scheduleChanged(legacy, { date: '2026-12-21', time: '10:00' })).toBe(true);
    expect(scheduleChanged(legacy, { date: '2026-12-22', time: '' })).toBe(true);
  });

  it('date나 time 하나만 달라도 true', () => {
    expect(scheduleChanged(prev, { ...prev, date: '2026-12-22' })).toBe(true);
    expect(scheduleChanged(prev, { time: '11:00' })).toBe(true);
    expect(scheduleChanged(prev, { time: '' })).toBe(true);
  });
});

describe('omitUnchangedSchedule', () => {
  const original = { date: '2026-12-21', time: '10:00' };

  it('일정이 그대로면 date·time을 뺀다', () => {
    expect(omitUnchangedSchedule({ title: '수정', ...original }, original)).toEqual({ title: '수정' });
    const legacy = { date: '2026-12-01', time: '' };
    expect(omitUnchangedSchedule({ title: '수정', ...legacy }, legacy)).toEqual({ title: '수정' });
  });

  it('하나라도 바꾸거나 원래 일정을 모르면 둘 다 보낸다', () => {
    const form = { title: '수정', date: '2026-12-21', time: '11:00' };
    expect(omitUnchangedSchedule(form, original)).toEqual(form);
    expect(omitUnchangedSchedule(form, null)).toEqual(form);
  });
});

describe('getScheduleError', () => {
  it('작성: 어제면 date 오류', () => {
    expect(getScheduleError({ date: '2026-12-20', time: '' }, null, now)).toEqual(DATE_ERROR);
    expect(getScheduleError({ date: '2026-12-20', time: '23:00' }, undefined, now)).toEqual(DATE_ERROR);
  });

  it('작성: 오늘 지난 시각과 같은 분은 time 오류, 이후는 통과', () => {
    expect(getScheduleError({ date: '2026-12-21', time: '09:00' }, null, now)).toEqual(TIME_ERROR);
    expect(getScheduleError({ date: '2026-12-21', time: '10:00' }, null, now)).toEqual(TIME_ERROR);
    expect(getScheduleError({ date: '2026-12-21', time: '10:01' }, null, now)).toBeNull();
  });

  it('작성: 빈 값은 오류로 보지 않는다', () => {
    expect(getScheduleError({ date: '', time: '' }, null, now)).toBeNull();
    expect(getScheduleError({ date: '', time: '09:00' }, null, now)).toBeNull();
    expect(getScheduleError({ date: '2026-12-21', time: '' }, null, now)).toBeNull();
  });

  it('시간을 고른 뒤 날짜를 오늘로 바꿔 시간이 지나면 time 오류', () => {
    expect(getScheduleError({ date: '2026-12-22', time: '09:00' }, null, now)).toBeNull();
    expect(getScheduleError({ date: '2026-12-21', time: '09:00' }, null, now)).toEqual(TIME_ERROR);
  });

  it('수정: 원래 일정 그대로면 지난 글이어도 통과', () => {
    const original = { date: '2026-12-01', time: '10:00' };
    expect(getScheduleError({ ...original }, original, now)).toBeNull();
  });

  it('수정: 바꾼 일정이 과거면 오류, 미래면 통과', () => {
    const original = { date: '2026-12-21', time: '08:00' };
    expect(getScheduleError({ ...original, date: '2026-12-20' }, original, now)).toEqual(DATE_ERROR);
    expect(getScheduleError({ ...original, time: '09:00' }, original, now)).toEqual(TIME_ERROR);
    expect(getScheduleError({ ...original, date: '2026-12-22' }, original, now)).toBeNull();
  });
});

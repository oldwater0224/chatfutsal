const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];

// 모집글의 date("YYYY-MM-DD")·time("HH:MM")은 한국 시간이다.
// 판정은 기기·서버 시간대와 무관하게 항상 KST로 한다.
export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 실제로 있는 날짜인지 (2026-02-30, 2026-13-01, 2026-1-5는 false) */
export function isValidKstDate(date: string): boolean {
  if (!DATE_PATTERN.test(date)) return false;
  // 엔진에 따라 2월 30일을 3월 2일로 넘겨 해석하므로 되돌려 비교한다
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** 00:00 ~ 23:59 (24:00, 9:00은 false) */
export function isValidKstTime(time: string): boolean {
  return TIME_PATTERN.test(time);
}

/** KST 날짜·시간의 epoch ms. 형식이 잘못됐으면 null */
export function parseKstDateTime(date: string, time: string): number | null {
  if (!isValidKstDate(date) || !isValidKstTime(time)) return null;
  return Date.parse(`${date}T${time}:00+09:00`);
}

/** 현재 KST 날짜·시간 */
export function getKstNow(now: Date = new Date()): { date: string; time: string } {
  const iso = new Date(now.getTime() + KST_OFFSET_MS).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** now 기준 KST 날짜 문자열에서 offsetDays만큼 이동한 날짜 */
export function kstDateString(now: Date, offsetDays = 0): string {
  return getKstNow(new Date(now.getTime() + offsetDays * 24 * 60 * 60 * 1000)).date;
}

/**
 * 작성·수정 검증용: 시작 시각이 지났는지 (같은 분이면 지난 것).
 * 빈 값·형식 오류도 true라서 저장이 거부된다 (fail-closed).
 * 이미 저장된 글의 만료 판정에는 isMatchStartedKst를 쓴다.
 */
export function isPastKst(date: string, time: string, now: Date = new Date()): boolean {
  const start = parseKstDateTime(date, time);
  return start === null || now.getTime() >= start;
}

/** 작성·수정 검증용: KST 오늘보다 이른 날짜인지. 형식 오류는 true (fail-closed) */
export function isPastKstDate(date: string, now: Date = new Date()): boolean {
  return !isValidKstDate(date) || date < getKstNow(now).date;
}

/**
 * 저장된 글의 만료·정리용: 경기 시작 시각이 지났는지. 시간이 없으면 그날 23:59로 본다.
 * 형식 오류는 false라서 잘못된 글을 마음대로 닫지 않는다 (fail-open).
 * 새 일정 검증에는 isPastKst를 쓴다.
 */
export function isMatchStartedKst(date: string, time: string, now: Date = new Date()): boolean {
  const start = Date.parse(`${date}T${time || "23:59"}:00+09:00`);
  return !Number.isNaN(start) && now.getTime() >= start;
}

export function isPostExpired(date: string, time: string): boolean {
  return isMatchStartedKst(date, time);
}

export function toLocalDateString(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

// KST 기준 오늘
export function getTodayString(): string {
  return getKstNow().date;
}

export function getDayName(date: Date): string {
  return DAY_NAMES[date.getDay()];
}

export function formatMatchDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  return `${m}월 ${d}일 (${getDayName(new Date(y, m - 1, d))})`;
}

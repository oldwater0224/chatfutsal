// 모집글 일정 검증 (Firebase 의존성 없는 순수 함수)
// 화면과 recruitService가 함께 쓴다. 최종 강제는 firestore.rules(schedulableNow)가 서버 시각으로 한다.

import { isPastKst, isPastKstDate, parseKstDateTime } from "../utils/dateUtils";

type Schedule = { date: string; time: string };

const PAST_DATE_MESSAGE = "오늘 이후 날짜를 선택해 주세요";
const PAST_TIME_MESSAGE = "지금 이후 시간을 선택해 주세요";
const INVALID_SCHEDULE_MESSAGE = "날짜와 시간을 다시 확인해 주세요";

export class RecruitPostError extends Error {}

// 저장 직전 검증. 같은 분도 지난 것으로 본다
export function assertScheduleNotPast(date: string, time: string, now: Date = new Date()): void {
  if (parseKstDateTime(date, time) === null) throw new RecruitPostError(INVALID_SCHEDULE_MESSAGE);
  if (isPastKstDate(date, now)) throw new RecruitPostError(PAST_DATE_MESSAGE);
  if (isPastKst(date, time, now)) throw new RecruitPostError(PAST_TIME_MESSAGE);
}

// 수정으로 일정이 바뀌는지. next에 없는 값은 그대로 두는 것으로 본다.
// 예전 글은 필드가 없을 수 있고 수정 화면은 이를 ''로 보내므로, 저장된 값이 없는 것과 ''를 같게 본다
export function scheduleChanged(prev?: Partial<Schedule>, next: Partial<Schedule> = {}): boolean {
  if (!prev) return true;
  return (
    (next.date !== undefined && next.date !== (prev.date ?? "")) ||
    (next.time !== undefined && next.time !== (prev.time ?? ""))
  );
}

// 수정 화면이 저장할 값. 사용자가 일정을 바꾸지 않았으면 date·time을 뺀다.
// 함께 보내면 화면을 연 뒤 다른 탭에서 바꾼 일정을 이 화면의 오래된 값으로 되돌리게 된다
export function omitUnchangedSchedule<T extends Schedule>(
  form: T,
  original: Schedule | null,
): Omit<T, keyof Schedule> & Partial<Schedule> {
  if (!original || scheduleChanged(original, form)) return form;
  const rest: Omit<T, keyof Schedule> & Partial<Schedule> = { ...form };
  delete rest.date;
  delete rest.time;
  return rest;
}

// 화면 오류 문구. 빈 값은 제출 시 필수 입력 검사가 처리하므로 여기서는 오류로 보지 않는다.
// original(수정 화면의 원래 일정)과 같으면 지난 글이어도 오류가 아니다.
export function getScheduleError(
  value: Schedule,
  original?: Schedule | null,
  now: Date = new Date(),
): { field: "date" | "time"; message: string } | null {
  if (original && !scheduleChanged(original, value)) return null;
  if (!value.date) return null;
  if (isPastKstDate(value.date, now)) return { field: "date", message: PAST_DATE_MESSAGE };
  if (value.time && isPastKst(value.date, value.time, now)) {
    return { field: "time", message: PAST_TIME_MESSAGE };
  }
  return null;
}

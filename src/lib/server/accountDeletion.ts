// 회원 탈퇴 데이터 분류·익명화 (네트워크 의존성 없는 순수 함수). docs/features/회원탈퇴.md 4장, 9-2
import { createHash } from "crypto";
import { haveOthersLeft } from "../services/chatRules";
import { WITHDRAWN_NAME, WITHDRAWN_UID_PREFIX } from "../services/userRules";
import { isMatchStartedKst, isValidKstDate, isValidKstTime } from "../utils/dateUtils";

const KAKAO_UID_PREFIX = "kakao_";
const BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export interface MatchSchedule {
  date: string;
  time: string;
}

/**
 * 경기 시작 전이라고 확신할 수 있는지. isMatchStartedKst는 날짜가 없거나 잘못된 글도 "시작 전"으로 보므로,
 * 그것만 믿으면 이미 끝났을 수 있는 다른 사람의 기록을 지우게 된다
 */
function isKnownUpcoming({ date, time }: MatchSchedule, now: Date): boolean {
  return (
    isValidKstDate(date) && (!time || isValidKstTime(time)) && !isMatchStartedKst(date, time, now)
  );
}

/** 본인이 쓴 모집글. 일정을 알 수 없으면 지난 경기처럼 신청자의 기록을 남긴다 */
export function classifyOwnPost(
  post: MatchSchedule,
  hasApplications: boolean,
  now: Date,
): "delete_notify" | "delete" | "anonymize" {
  if (isKnownUpcoming(post, now)) return "delete_notify";
  return hasApplications ? "anonymize" : "delete";
}

/**
 * 본인이 낸 신청. 글이 이미 없거나(post가 null) 일정을 알 수 없으면 경기 전인지 모르므로 수락 기록을 지우지 않는다.
 * 일정을 알 수 없는 글의 대기 신청은 크론이 마감하지 못해 계속 남으므로 취소와 같게 지운다
 */
export function classifyOwnApplication(
  app: { status: unknown },
  post: MatchSchedule | null,
  now: Date,
): "delete_pending" | "delete_accepted" | "anonymize" {
  if (!post || isMatchStartedKst(post.date, post.time, now)) return "anonymize";
  if (app.status === "pending") return "delete_pending";
  if (app.status === "accepted" && isKnownUpcoming(post, now)) return "delete_accepted";
  return "anonymize";
}

/** 배열의 uid를 대체 ID로 바꾼다. 순서를 지키고 중복은 만들지 않는다 */
export function replaceInArray(values: string[], uid: string, withdrawnId: string): string[] {
  return [...new Set(values.map((value) => (value === uid ? withdrawnId : value)))];
}

function renameKey<T>(map: Record<string, T>, from: string, to: string): Record<string, T> {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key === from ? to : key, value]));
}

export interface ChatRoomFields {
  participants: string[];
  participantNames?: Record<string, string>;
  leftAt?: Record<string, Date>;
}

/** 채팅방에서 uid를 대체 ID로 바꾼 값. findExistingChatRoom이 정렬된 participants로 찾으므로 다시 정렬한다 */
export function anonymizeChatRoom(room: ChatRoomFields, uid: string, withdrawnId: string): ChatRoomFields {
  const names = Object.fromEntries(
    Object.entries(room.participantNames ?? {}).filter(([key]) => key !== uid),
  );
  return {
    participants: replaceInArray(room.participants, uid, withdrawnId).sort(),
    participantNames: { ...names, [withdrawnId]: WITHDRAWN_NAME },
    // 나간 기록이 없던 방에 새로 만들지 않는다
    ...(room.leftAt && { leftAt: renameKey(room.leftAt, uid, withdrawnId) }),
  };
}

/** 상대가 이미 나갔거나 탈퇴자라 볼 사람이 없는 방인지 */
export function shouldDeleteChatRoom(
  room: Pick<ChatRoomFields, "participants" | "leftAt"> & { lastMessageAt: Date },
  uid: string,
): boolean {
  return haveOthersLeft(room, uid);
}

/** 카카오 회원번호. 카카오 가입자가 아니면 null, 형식이 잘못됐으면 오류 (오류 메시지에 uid를 넣지 않는다) */
export function kakaoUserId(uid: string): string | null {
  if (!uid.startsWith(KAKAO_UID_PREFIX)) return null;
  const id = uid.slice(KAKAO_UID_PREFIX.length);
  if (!/^\d+$/.test(id)) throw new Error("카카오 uid 형식이 올바르지 않습니다");
  return id;
}

/**
 * 탈퇴 작업이 만드는 알림의 결정적 ID (20자). 대체 ID는 재시도에서도 같으므로 알림이 중복되지 않는다.
 * JSON으로 묶어 입력값 사이의 경계를 구분한다.
 */
export function withdrawalNotificationId(
  withdrawnId: string,
  postId: string,
  recipientUid: string,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([withdrawnId, postId, recipientUid]))
    .digest("hex");
  let rest = BigInt(`0x${digest}`);
  let id = "";
  for (let i = 0; i < 18; i++) {
    id += BASE62[Number(rest % BigInt(62))];
    rest /= BigInt(62);
  }
  return `wd${id}`;
}

/** 로그에 원래 uid와 카카오 회원번호가 남지 않게 지운다 */
export function redactUid(text: string, uid: string): string {
  const redacted = text.split(uid).join("[uid]");
  const kakaoId = uid.startsWith(KAKAO_UID_PREFIX) ? uid.slice(KAKAO_UID_PREFIX.length) : "";
  return kakaoId ? redacted.split(kakaoId).join("[uid]") : redacted;
}

export function newWithdrawnId(autoId: string): string {
  return `${WITHDRAWN_UID_PREFIX}${autoId}`;
}

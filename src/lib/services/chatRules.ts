// 채팅방 표시·삭제 판정 (Firebase 의존성 없는 순수 함수). 화면과 탈퇴 작업(서버)이 같은 기준을 쓴다
import { isWithdrawnUid } from "./userRules";

// 해당 유저 기준으로 채팅방이 숨김 상태인지 (나간 뒤 새 메시지가 없음)
export function isHiddenForUser(
  leftAt: Record<string, Date> | undefined,
  lastMessageAt: Date,
  userId: string,
): boolean {
  const myLeftAt = leftAt?.[userId];
  return !!myLeftAt && lastMessageAt.getTime() <= myLeftAt.getTime();
}

// userId 말고는 방을 볼 사람이 없는지 (상대가 나갔거나 탈퇴함). 이때 userId가 나가면 방을 지운다
export function haveOthersLeft(
  room: { participants: string[]; leftAt?: Record<string, Date>; lastMessageAt: Date },
  userId: string,
): boolean {
  return room.participants
    .filter((id) => id !== userId)
    .every((id) => isWithdrawnUid(id) || isHiddenForUser(room.leftAt, room.lastMessageAt, id));
}

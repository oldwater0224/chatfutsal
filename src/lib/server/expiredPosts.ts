// 경기 시간이 지난 모집글 정리 계획 (Firestore에 의존하지 않는 순수 함수)
// 서버는 UTC로 동작하므로, 모집글의 date/time(한국 시간)은 KST로 명시해 비교한다.

import { isMatchStartedKst, kstDateString } from "../utils/dateUtils";

// 화면과 같은 판정을 쓰도록 구현은 dateUtils에 두고, 기존 import를 위해 재export한다
export { isMatchStartedKst, kstDateString };

export interface ExpiredPostCandidate {
  id: string;
  title: string;
  date: string; // "YYYY-MM-DD" (KST)
  time: string; // "HH:MM" (KST)
  status: "open" | "closed";
  applicantIds?: string[];
  acceptedCount?: number;
}

export interface PendingApplication {
  id: string;
  applicantId: string;
}

export interface PostCleanupPlan {
  postId: string;
  postTitle: string;
  closePost: boolean;
  pending: PendingApplication[];
}

// 정리 대상 글: 경기 시간이 지났고, 아직 open이거나 대기 신청이 남은 글
// (applicantIds = 대기 + 수락, acceptedCount = 수락이므로 차이가 대기 인원)
export function needsCleanup(post: ExpiredPostCandidate, now: Date): boolean {
  if (!isMatchStartedKst(post.date, post.time, now)) return false;
  const pendingCount = (post.applicantIds?.length ?? 0) - (post.acceptedCount ?? 0);
  return post.status === "open" || pendingCount > 0;
}

export function planCleanup(
  post: ExpiredPostCandidate,
  pending: PendingApplication[],
): PostCleanupPlan {
  return { postId: post.id, postTitle: post.title, closePost: post.status === "open", pending };
}

// 회원 탈퇴 판정 (Firebase 의존성 없는 순수 함수). 화면과 서버(src/lib/server)가 함께 쓴다.
// docs/features/회원탈퇴.md 6-1, 7-3, 11-1

export const RECENT_LOGIN_MAX_AGE_SEC = 300;
// 서버와 발급 시각의 시계 차이로 허용하는 미래 시각
const CLOCK_SKEW_SEC = 60;

export const WITHDRAW_PATH = "/mypage/withdraw";

/** 로그인 시각(초)이 maxAgeSec 이내인지. null이면 false. 미래 시각은 시계 차이로 보고 60초까지 허용 */
export function isRecentLogin(
  authTimeSec: number | null,
  nowMs: number,
  maxAgeSec: number = RECENT_LOGIN_MAX_AGE_SEC,
): boolean {
  if (authTimeSec === null || !Number.isFinite(authTimeSec)) return false;
  const ageSec = nowMs / 1000 - authTimeSec;
  return ageSec <= maxAgeSec && ageSec >= -CLOCK_SKEW_SEC;
}

/**
 * 탈퇴 화면용: 본인 확인이 유효한 남은 시간(초). 만료됐거나 알 수 없으면 0.
 * 기기 시계는 틀릴 수 있어 쓰지 않는다. 방금 강제로 새로 받은 ID 토큰의 발급 시각(iat)을 서버의 현재 시각으로 본다.
 * 캐시된 토큰의 iat를 넣으면 실제보다 길게 나온다.
 */
export function recentLoginRemainingSec(
  authTimeSec: number | null,
  issuedAtSec: number | null,
  maxAgeSec: number = RECENT_LOGIN_MAX_AGE_SEC,
): number {
  if (authTimeSec === null || issuedAtSec === null) return 0;
  if (!Number.isFinite(authTimeSec) || !Number.isFinite(issuedAtSec)) return 0;
  const ageSec = issuedAtSec - authTimeSec;
  if (ageSec < -CLOCK_SKEW_SEC) return 0;
  return Math.min(maxAgeSec, Math.max(0, maxAgeSec - ageSec));
}

/** IdTokenResult의 시각(authTime, issuedAtTime. UTC 날짜 문자열)을 초로 바꾼다. 해석할 수 없으면 null */
export function authTimeSecFromString(authTime: string | null | undefined): number | null {
  if (!authTime) return null;
  const ms = Date.parse(authTime);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/**
 * 탈퇴가 끝난 뒤에 새로 로그인한 세션인지. 보안 규칙 notWithdrawing()과 같은 비교다:
 * 완료 시각을 초 단위로 내리고, 같은 초면 탈퇴 전 세션으로 본다.
 */
export function isLoginAfterDeletion(authTimeSec: number | null, completedAtMs: number): boolean {
  return authTimeSec !== null && authTimeSec > Math.floor(completedAtMs / 1000);
}

export type DeletionStatus = "loading" | "none" | "deletion_pending" | "withdrawn_session";

/** accountDeletions/{uid} 구독 결과. completedAtMs가 null이면 탈퇴가 아직 끝나지 않은 것 */
export type DeletionDocState =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error" }
  | { kind: "exists"; completedAtMs: number | null };

/** 이 세션의 로그인 시각. error는 토큰을 받지 못해 판정할 수 없는 경우 */
export type AuthTimeState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; authTimeSec: number | null };

/**
 * 탈퇴 상태 판정. 읽지 못한 경우(규칙 미배포, 네트워크)는 "none"이다.
 * 오류 때문에 앱 전체를 막지 않으며, 최종 방어는 보안 규칙이 한다.
 */
export function deletionStatusOf(input: {
  authReady: boolean;
  signedIn: boolean;
  deletion: DeletionDocState;
  authTime: AuthTimeState;
}): DeletionStatus {
  const { authReady, signedIn, deletion, authTime } = input;
  if (!authReady) return "loading";
  if (!signedIn) return "none";
  if (deletion.kind === "loading") return "loading";
  if (deletion.kind !== "exists") return "none";
  if (deletion.completedAtMs === null) return "deletion_pending";
  if (authTime.kind === "loading") return "loading";
  if (authTime.kind === "error") return "none";
  return isLoginAfterDeletion(authTime.authTimeSec, deletion.completedAtMs)
    ? "none"
    : "withdrawn_session";
}

export type DeleteAccountResult =
  | { ok: true }
  | {
      ok: false;
      reason: "reauth_required" | "in_progress" | "incomplete" | "unauthorized" | "unavailable";
    };

/** 응답 상태 코드와 본문(JSON이 아니면 null)으로 결과를 정한다 */
export function deleteAccountResultFromStatus(status: number, body: unknown): DeleteAccountResult {
  const fail = (reason: Extract<DeleteAccountResult, { ok: false }>["reason"]): DeleteAccountResult => ({
    ok: false,
    reason,
  });
  const error =
    typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;

  if (status === 200) return { ok: true };
  if (status === 401) return fail("unauthorized");
  if (status === 403 && error === "reauth_required") return fail("reauth_required");
  if (status === 409) return fail("in_progress");
  // 함수가 응답 전에 죽었거나(본문이 JSON이 아님) 게이트웨이 시간 초과면 작업이 일부 진행됐을 수 있다
  if (status === 500 && (body === null || error === "deletion_incomplete")) return fail("incomplete");
  if (status === 502 || status === 504) return fail("incomplete");
  return fail("unavailable");
}

/**
 * 카카오 콜백 분기. 탈퇴 화면에서 본인 확인하러 간 경우(이미 로그인돼 있고 돌아갈 곳이 탈퇴 화면)만 재인증이다.
 * 다른 카카오 계정이면 로그인을 바꾸지 않아야 하므로 signInWithCustomToken 전에 판정한다.
 */
export function kakaoCallbackAction(input: {
  next: string | null;
  currentUid: string | null;
  returnedUid: string;
}): "login" | "reauth" | "reauth_mismatch" {
  if (input.next !== WITHDRAW_PATH || !input.currentUid) return "login";
  return input.currentUid === input.returnedUid ? "reauth" : "reauth_mismatch";
}

/**
 * 카카오 로그인 뒤 users 문서가 없을 때 콜백이 할 일.
 * 탈퇴 화면으로 가려던 사람은 가입하려는 것이 아니다. 탈퇴가 이미 끝난 계정일 수 있으므로 새로 가입시키지 않는다.
 */
export function missingUserAction(input: {
  next: string | null;
  deletionPending: boolean;
}): "signup" | "resume_deletion" | "no_account" {
  if (input.deletionPending) return "resume_deletion";
  return input.next === WITHDRAW_PATH ? "no_account" : "signup";
}

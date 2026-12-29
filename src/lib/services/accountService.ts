// 회원 탈퇴 요청과 본인 확인 (docs/features/회원탈퇴.md 11장)
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  User as AuthUser,
} from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { DeleteAccountResult, deleteAccountResultFromStatus } from "./accountRules";

export type { DeleteAccountResult };

/**
 * DELETE /api/account를 호출한다. 성공하면 호출부가 useAuth().logout()을 부른다.
 * 푸시는 건드리지 않는다. 실패해도 이 기기의 푸시가 꺼지지 않게, 토큰 문서는 서버가 지우고 기기 토큰은 logout()이 정리한다.
 * 서버가 응답했으면 상태 코드와 관계없이 결과 객체를 돌려준다 (reject하지 않는다).
 * 서버에 닿지 못한 경우(fetch 실패·오프라인, ID 토큰 발급 실패)만 예외를 던진다.
 */
export async function deleteAccount(authUser: AuthUser): Promise<DeleteAccountResult> {
  // 본인 확인 직후의 auth_time이 담긴 새 토큰이 필요하다
  const idToken = await authUser.getIdToken(true);
  const res = await fetch("/api/account", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${idToken}` },
  });
  const body: unknown = await res.json().catch(() => null);
  return deleteAccountResultFromStatus(res.status, body);
}

/** 이메일 가입자 본인 확인 (비밀번호). Firebase Auth 오류(code 포함)를 그대로 던진다 */
export async function reauthenticateWithPassword(authUser: AuthUser, password: string): Promise<void> {
  await reauthenticateWithCredential(
    authUser,
    EmailAuthProvider.credential(authUser.email ?? "", password),
  );
}

/** 탈퇴가 시작됐지만 끝나지 않은 계정인지. 읽지 못하면 false */
export async function isDeletionPending(uid: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, "accountDeletions", uid));
    return snap.exists() && !snap.data().completedAt;
  } catch {
    return false;
  }
}

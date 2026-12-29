// Firebase Auth 계정 삭제 (firebase-admin 대신 Identity Toolkit REST). docs/features/회원탈퇴.md 8-1
import { accessToken, projectId, SCOPES } from "./googleAuth";

const TIMEOUT_MS = 10_000;

/** 이미 없는 계정(USER_NOT_FOUND)은 성공으로 본다. 다시 실행해도 결과가 같다 */
export async function deleteAuthUser(uid: string): Promise<void> {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${projectId()}/accounts:delete`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await accessToken(SCOPES.identitytoolkit)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ localId: uid }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (res.ok) return;

  const body = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
  const message = String(body?.error?.message ?? "");
  if (res.status === 400 && message.startsWith("USER_NOT_FOUND")) return;
  throw new Error(`Auth 계정 삭제 실패: ${res.status} ${message}`);
}

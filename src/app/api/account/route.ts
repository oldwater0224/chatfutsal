import { NextRequest, NextResponse } from "next/server";
import { deleteAccountData, DeletionStepError } from "@/src/lib/server/accountDeletionJob";
import { IdTokenClaims, IdTokenVerifierError, verifyIdTokenClaims } from "@/src/lib/server/idToken";
import { isRecentLogin } from "@/src/lib/services/accountRules";

// 회원 탈퇴 (docs/features/회원탈퇴.md 5장)
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 함수가 강제로 끝나면 잠금이 2분 동안 남는다. 그 전에 스스로 멈춰 잠금을 풀고 응답한다
const WORK_BUDGET_MS = 50_000;

const errorResponse = (status: number, error: string, extra: Record<string, string> = {}) =>
  NextResponse.json({ error, ...extra }, { status });

// /api/push와 같은 방식. 서버 쪽 문제로 토큰을 판정하지 못하면 바로 돌려줄 응답을 담는다
async function authenticate(
  request: NextRequest,
): Promise<{ claims: IdTokenClaims | null } | { response: NextResponse }> {
  const idToken = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!idToken) return { claims: null };
  try {
    return { claims: await verifyIdTokenClaims(idToken) };
  } catch (error) {
    if (error instanceof IdTokenVerifierError && error.kind === "unavailable") {
      console.error("탈퇴 인증 불가(일시 장애):", error.message);
      return { response: errorResponse(503, "auth unavailable") };
    }
    console.error("탈퇴 인증 오류:", error instanceof Error ? error.message : error);
    return { response: errorResponse(500, "server error") };
  }
}

export async function DELETE(request: NextRequest) {
  const deadlineMs = Date.now() + WORK_BUDGET_MS;

  const auth = await authenticate(request);
  if ("response" in auth) return auth.response;
  const { claims } = auth;
  if (!claims) return errorResponse(401, "unauthorized");

  // 서비스 계정으로 지우므로 Firebase가 최근 로그인을 강제하지 않는다. 서버가 직접 확인한다 (6장)
  const { uid, authTimeSec } = claims;
  if (authTimeSec === null || !isRecentLogin(authTimeSec, Date.now())) {
    return errorResponse(403, "reauth_required");
  }

  try {
    const outcome = await deleteAccountData(uid, { authTimeSec, deadlineMs });
    if (outcome === "in_progress") return errorResponse(409, "deletion_in_progress");
    return NextResponse.json({ ok: true });
  } catch (error) {
    // 단계 실패는 작업이 대체 ID와 함께 이미 기록했다
    if (error instanceof DeletionStepError) {
      return errorResponse(500, "deletion_incomplete", { step: error.step });
    }
    // 오류 메시지에 uid가 들어 있을 수 있어 종류만 남긴다
    const status = (error as { status?: unknown } | null)?.status;
    console.error("탈퇴 시작 실패:", error instanceof Error ? error.name : "unknown", status ?? "");
    return errorResponse(500, "server error");
  }
}

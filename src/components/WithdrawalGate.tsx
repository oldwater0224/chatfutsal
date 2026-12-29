"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/src/hooks/useAuth";
import { useDeletionStatus } from "@/src/hooks/useDeletionStatus";
import { WITHDRAW_PATH } from "@/src/lib/services/accountRules";

// 탈퇴가 중간에 멈춘 사용자도 볼 수 있는 화면.
// 로그인 화면은 탈퇴 API가 401을 돌려줬을 때 다시 로그인하러 가는 곳이라 막지 않는다
const PENDING_ALLOWED_PATHS = [WITHDRAW_PATH, "/privacy", "/terms", "/login"];

/**
 * 탈퇴 중이거나 탈퇴한 세션을 알맞은 화면으로 보낸다 (docs/features/회원탈퇴.md 2-5, 7-3).
 * 아무것도 그리지 않으므로 판정을 기다리는 동안에도 화면을 가리지 않는다.
 */
export default function WithdrawalGate() {
  const router = useRouter();
  const pathname = usePathname();
  const { logout } = useAuth();
  const { status } = useDeletionStatus();
  // logout은 렌더링마다 새 함수라 effect가 다시 돌 수 있다. 한 세션에 한 번만 부르게 막는다
  const logoutStartedRef = useRef(false);

  // 카카오 콜백은 로그인을 바꾸는 중이다. 여기서 이동하거나 로그아웃하면 본인 확인이나 재가입이 깨진다.
  // 콜백이 끝나고 다음 화면으로 넘어가면 다시 판정한다
  const isAuthCallback = pathname.startsWith("/auth/");
  const shouldResume =
    status === "deletion_pending" && !isAuthCallback && !PENDING_ALLOWED_PATHS.includes(pathname);
  // 탈퇴 화면은 완료 안내를 보여 준 뒤 직접 로그아웃한다
  const shouldLogout =
    status === "withdrawn_session" && !isAuthCallback && pathname !== WITHDRAW_PATH;

  useEffect(() => {
    if (shouldResume) router.replace(WITHDRAW_PATH);
  }, [shouldResume, router]);

  useEffect(() => {
    if (!shouldLogout) {
      logoutStartedRef.current = false;
      return;
    }
    if (logoutStartedRef.current) return;
    logoutStartedRef.current = true;

    logout()
      .then(() => router.replace("/"))
      .catch((error) => {
        console.error("탈퇴한 세션 로그아웃 실패:", error);
        logoutStartedRef.current = false;
      });
  }, [shouldLogout, logout, router]);

  return null;
}

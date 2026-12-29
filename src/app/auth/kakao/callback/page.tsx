"use client";

import { auth, db } from "@/src/lib/firebase";
import { useAuth } from "@/src/hooks/useAuth";
import { deleteAccount, isDeletionPending } from "@/src/lib/services/accountService";
import {
  kakaoCallbackAction,
  missingUserAction,
  WITHDRAW_PATH,
} from "@/src/lib/services/accountRules";
import { validateDisplayName } from "@/src/lib/services/userRules";
import { resolveNextPath } from "@/src/lib/utils/internalLink";
import { LOGIN_NEXT_STORAGE_KEY } from "@/src/components/AuthForm";
import {
  focusRingClass,
  kakaoSpinnerClass,
  primaryButtonClass,
  quietButtonClass,
  secondaryButtonClass,
} from "@/src/components/ui/styles";
import { signInWithCustomToken } from "firebase/auth";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";

const processedCodes = new Set<string>();

const WITHDRAW_LOGIN_HREF = `/login?next=${encodeURIComponent(WITHDRAW_PATH)}`;

// 카카오로 떠나기 전에 보관한 돌아갈 경로를 읽기만 한다
function peekStoredNext(): string | null {
  try {
    return sessionStorage.getItem(LOGIN_NEXT_STORAGE_KEY);
  } catch {
    return null;
  }
}

// 카카오로 떠나기 전에 AuthForm이 보관한 돌아갈 경로를 꺼내고 지운다
function takeStoredNext(): string | null {
  try {
    const stored = sessionStorage.getItem(LOGIN_NEXT_STORAGE_KEY);
    sessionStorage.removeItem(LOGIN_NEXT_STORAGE_KEY);
    return stored;
  } catch {
    return null;
  }
}

/**
 * 탈퇴 화면으로 가려고 로그인했는데 회원 정보가 없는 경우의 안내.
 * WithdrawalGate는 /auth/ 경로에서 아무것도 하지 않으므로 로그아웃과 이동을 여기서 직접 한다.
 * useAuth는 users 문서를 구독하므로 일반 로그인에 요청이 늘지 않게 이 화면에서만 쓴다.
 */
function NoAccount() {
  const router = useRouter();
  const { logout } = useAuth();
  const titleRef = useRef<HTMLHeadingElement>(null);
  // 상태 반영을 기다리지 않고 두 번째 클릭을 막는다
  const busyRef = useRef(false);
  const [isBusy, setIsBusy] = useState(false);
  const [failure, setFailure] = useState<"reauth" | "failed" | null>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  // 로그아웃에 실패해도 이동은 한다. 탈퇴한 세션이 남았으면 다음 화면에서 WithdrawalGate가 다시 로그아웃한다
  const leaveTo = async (path: string) => {
    try {
      await logout();
    } catch (e) {
      console.error("로그아웃 실패:", e);
    }
    router.replace(path);
  };

  const runOnce = async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setIsBusy(true);
    setFailure(null);
    try {
      await task();
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const handleCleanup = () =>
    runOnce(async () => {
      // 다른 탭에서 로그아웃했으면 다시 로그인해야 지울 수 있다
      if (!auth.currentUser) {
        setFailure("reauth");
        return;
      }
      try {
        const result = await deleteAccount(auth.currentUser);
        if (!result.ok) {
          setFailure(result.reason === "reauth_required" ? "reauth" : "failed");
          return;
        }
      } catch (e) {
        console.error("카카오 연결 정리 실패:", e);
        setFailure("failed");
        return;
      }
      await leaveTo("/");
    });

  return (
    <main className="min-h-screen flex flex-col items-center justify-center text-center px-4 break-keep">
      <h1
        ref={titleRef}
        tabIndex={-1}
        className="text-[22px] font-semibold text-gray-900 focus:outline-none"
      >
        가입된 계정이 없어요
      </h1>
      <p className="mt-2 text-[15px] text-gray-600">
        탈퇴가 이미 끝났거나 가입한 적이 없는 카카오 계정이에요
      </p>

      <div className="mt-6 w-full max-w-sm">
        <button
          type="button"
          onClick={handleCleanup}
          disabled={isBusy}
          aria-describedby="no-account-cleanup-help"
          className={`${primaryButtonClass} w-full h-12 text-[15px]`}
        >
          {isBusy ? "처리 중" : "연결 해제하고 홈으로"}
        </button>
        <p id="no-account-cleanup-help" className="mt-2 text-[13px] text-gray-600">
          방금 로그인하면서 생긴 카카오 연결과 로그인 정보를 지워요
        </p>

        {failure && (
          <p role="alert" className="mt-4 text-[13px] text-red-600">
            {failure === "reauth" ? (
              <>
                정리하려면 카카오 로그인을 다시 해야 해요.{" "}
                <Link
                  href={WITHDRAW_LOGIN_HREF}
                  className={`font-semibold underline underline-offset-2 rounded-sm ${focusRingClass}`}
                >
                  다시 로그인
                </Link>
              </>
            ) : (
              "정리하지 못했어요. 잠시 후 다시 시도해 주세요"
            )}
          </p>
        )}

        <button
          type="button"
          onClick={() => runOnce(() => leaveTo("/login"))}
          disabled={isBusy}
          className={`${quietButtonClass} mt-6 w-full h-12 text-[15px]`}
        >
          다른 방법으로 로그인
        </button>
      </div>
    </main>
  );
}

function KakaoCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState("");
  const [hasNoAccount, setHasNoAccount] = useState(false);

  const processLogin = useCallback(
    async (code: string) => {
      try {
        const res = await fetch("/api/auth/kakao", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });

        const data = await res.json();

        if (!res.ok) {
          throw new Error(data.error || "로그인하지 못했어요");
        }

        // 탈퇴 화면에서 본인 확인하러 온 경우. 다른 카카오 계정이면 로그인을 바꾸지 않는다
        // (docs/features/가입동의.md 5-2, 회원탈퇴.md 6-4)
        await auth.authStateReady();
        const action = kakaoCallbackAction({
          next: peekStoredNext(),
          currentUid: auth.currentUser?.uid ?? null,
          returnedUid: data.user.uid,
        });
        if (action !== "login") {
          takeStoredNext();
          if (action === "reauth_mismatch") {
            router.replace(`${WITHDRAW_PATH}?reauth=mismatch`);
            return;
          }
          // users 문서는 확인하지 않는다. 탈퇴가 중간에 멈춰 이미 지워졌을 수 있다
          await signInWithCustomToken(auth, data.token);
          router.replace(WITHDRAW_PATH);
          return;
        }

        await signInWithCustomToken(auth, data.token);

        const userRef = doc(db, "users", data.user.uid);
        const userDoc = await getDoc(userRef);

        if (!userDoc.exists()) {
          // 탈퇴 화면으로 가려던 사람을 새로 가입시키지 않는다. 일반 로그인은 탈퇴 상태를 조회하지 않는다
          const next = peekStoredNext();
          const missingAction = missingUserAction({
            next,
            deletionPending: next === WITHDRAW_PATH && (await isDeletionPending(data.user.uid)),
          });
          if (missingAction !== "signup") {
            takeStoredNext();
            if (missingAction === "resume_deletion") router.replace(WITHDRAW_PATH);
            else setHasNoAccount(true);
            return;
          }

          // 카카오 닉네임이 닉네임 규칙(2~12자 등)에 맞지 않으면 기본값으로 가입시킨다
          const nameCheck = validateDisplayName(data.user.nickname ?? "");
          // 프로필 사진·이메일은 쓰는 곳이 없어 저장하지 않는다. 허용 키는 보안 규칙 userKeys()
          try {
            await setDoc(userRef, {
              uid: data.user.uid,
              displayName: nameCheck.ok ? nameCheck.value : "사용자",
              provider: "kakao",
              createdAt: serverTimestamp(),
            });
          } catch (e) {
            // 탈퇴가 중간에 멈춘 계정이면 규칙이 가입을 거부한다. 탈퇴를 이어서 끝내는 화면으로 보낸다
            if (!(await isDeletionPending(data.user.uid))) throw e;
            takeStoredNext();
            router.replace(WITHDRAW_PATH);
            return;
          }
        }

        router.replace(resolveNextPath(takeStoredNext()));
      } catch (e) {
        setError(e instanceof Error ? e.message : "로그인 중 오류가 생겼어요");
      }
    },
    [router],
  );

  const code = searchParams.get("code");
  // 주소만 보고 알 수 있는 오류는 effect에서 상태로 옮기지 않고 렌더링 중에 계산한다
  const paramError = searchParams.get("error")
    ? "카카오 로그인을 취소했어요"
    : !code
      ? "인가 코드가 없어요"
      : "";

  useEffect(() => {
    if (paramError || !code) return;
    if (processedCodes.has(code)) return;
    processedCodes.add(code);

    processLogin(code);
  }, [code, paramError, processLogin]);

  const shownError = paramError || error;

  if (shownError) {
    return (
      <div role="alert" className="min-h-screen flex flex-col items-center justify-center text-center gap-6 px-4">
        <p className="text-[15px] text-red-600">{shownError}</p>
        <button
          onClick={() => router.push("/login")}
          className={`${secondaryButtonClass} h-10 px-5 text-[15px]`}
        >
          로그인 화면으로 돌아가기
        </button>
      </div>
    );
  }

  if (hasNoAccount) return <NoAccount />;

  return (
    <div className="min-h-screen flex items-center justify-center">
      <div role="status" className="flex flex-col items-center gap-4">
        <div className={kakaoSpinnerClass} aria-hidden="true" />
        <p className="text-[15px] text-gray-600">카카오 로그인 중</p>
      </div>
    </div>
  );
}

export default function KakaoCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center">
          <div className={kakaoSpinnerClass} role="status" aria-label="불러오는 중" />
        </div>
      }
    >
      <KakaoCallbackContent />
    </Suspense>
  );
}

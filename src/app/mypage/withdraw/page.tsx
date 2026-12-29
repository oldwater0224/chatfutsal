"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { User as AuthUser } from "firebase/auth";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CircleCheck } from "lucide-react";
import { KAKAO_REAUTH_URL, LOGIN_NEXT_STORAGE_KEY } from "@/src/components/AuthForm";
import SubHeader from "@/src/components/SubHeader";
import {
  avatarClass,
  fieldInputClass,
  fieldLabelClass,
  focusRingClass,
  primaryButtonClass,
  spinnerClass,
} from "@/src/components/ui/styles";
import { useAuth } from "@/src/hooks/useAuth";
import { useDeletionStatus } from "@/src/hooks/useDeletionStatus";
import {
  authTimeSecFromString,
  recentLoginRemainingSec,
  WITHDRAW_PATH,
} from "@/src/lib/services/accountRules";
import {
  deleteAccount,
  reauthenticateWithPassword,
  type DeleteAccountResult,
} from "@/src/lib/services/accountService";
import { WITHDRAWN_NAME } from "@/src/lib/services/userRules";
import { getInitial } from "@/src/lib/utils/getInitial";

const LOGIN_HREF = `/login?next=${encodeURIComponent(WITHDRAW_PATH)}`;

// 색만 다른 primaryButtonClass. 같은 속성을 두 번 주면 어느 쪽이 이길지 보장되지 않아 덧붙이지 않고 따로 적는다
const dangerButtonClass = `inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 disabled:bg-gray-300 cursor-pointer disabled:cursor-default transition-colors ${focusRingClass}`;

type FailureReason = Extract<DeleteAccountResult, { ok: false }>["reason"];
type ErrorKind =
  | FailureReason
  | "wrong_password"
  | "too_many_requests"
  | "reauth_failed"
  | "network";

// docs/features/회원탈퇴.md 2-5 오류 표
const ERROR_MESSAGES: Record<ErrorKind, string> = {
  wrong_password: "비밀번호가 올바르지 않아요",
  too_many_requests: "잠시 후 다시 시도해 주세요",
  reauth_failed: "본인 확인에 실패했어요. 잠시 후 다시 시도해 주세요",
  reauth_required: "본인 확인이 필요해요. 다시 확인한 뒤 탈퇴해 주세요",
  in_progress: "탈퇴를 처리하고 있어요. 1~2분 뒤 다시 시도해 주세요",
  incomplete: "탈퇴를 끝까지 처리하지 못했어요. 다시 시도하면 남은 부분부터 이어서 처리해요",
  unauthorized: "로그인 정보가 만료됐어요. 다시 로그인해 주세요",
  unavailable: "지금은 탈퇴를 처리할 수 없어요. 잠시 후 다시 시도해 주세요",
  network: "인터넷 연결을 확인하고 다시 시도해 주세요",
};

function reauthErrorKind(error: unknown): ErrorKind {
  switch ((error as { code?: string } | null)?.code) {
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "wrong_password";
    case "auth/too-many-requests":
      return "too_many_requests";
    case "auth/network-request-failed":
      return "network";
    default:
      return "reauth_failed";
  }
}

// users 문서는 탈퇴 도중 먼저 지워질 수 있어 가입 방식은 uid로 판단한다
function isKakaoUser(user: AuthUser): boolean {
  return user.uid.startsWith("kakao_");
}

function InfoList({ title, note, items }: { title: string; note?: string; items: ReactNode[] }) {
  return (
    <section className="pt-6">
      <h2 className="text-[15px] font-semibold text-gray-900">{title}</h2>
      {note && <p className="mt-1 text-[13px] text-gray-600">{note}</p>}
      <ul className="mt-3 list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed text-gray-900 marker:text-gray-400">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

// docs/features/회원탈퇴.md 4장 표와 같은 범위를 말한다. 표가 바뀌면 함께 고친다
function WithdrawInfo({ isKakao }: { isKakao: boolean }) {
  return (
    <>
      <InfoList
        title="지워지는 정보"
        items={[
          isKakao ? "닉네임 등 계정 정보" : "닉네임, 이메일·비밀번호 등 계정 정보",
          "푸시 알림 설정",
          "받은 알림과 내가 보낸 알림",
          "경기 전인 내 모집글과 그 글에 받은 참가 신청 (신청한 사람에게 모집 취소 알림이 가요)",
          "경기 전인 모집에 낸 참가 신청. 대기 중인 신청도, 이미 수락된 신청도 취소돼요 (수락된 신청이면 모집자에게 알림이 가요)",
          "지난 경기 중 아무도 신청하지 않은 내 모집글",
          "상대가 이미 나갔거나 상대도 탈퇴한 채팅방",
          ...(isKakao ? ["카카오 계정 연결"] : []),
        ]}
      />
      <InfoList
        title={`'${WITHDRAWN_NAME}'로 남는 기록`}
        note={`닉네임 대신 "${WITHDRAWN_NAME}"로 보여요`}
        items={[
          "다른 사람과 주고받은 채팅 메시지 내용",
          "다른 사람이 신청한 지난 경기의 내 모집글",
          "다른 사람 모집글에 낸 참가 신청 중 경기가 끝났거나 거절·마감된 신청 (신청 메시지는 지워져요)",
        ]}
      />
      <div className="mt-6 rounded-xl bg-gray-50 p-4 text-[13px] leading-relaxed text-gray-600">
        <p>
          <strong className="font-semibold text-gray-900">탈퇴하면 되돌릴 수 없어요.</strong> 같은
          이메일이나 카카오 계정으로 바로 다시 가입할 수 있지만, 이전 채팅과 모집·신청 기록은 이어지지
          않아요.
        </p>
        <p className="mt-2">
          자세한 내용은{" "}
          <Link
            href="/privacy"
            target="_blank"
            className={`font-semibold text-gray-900 underline underline-offset-2 rounded-sm ${focusRingClass}`}
          >
            개인정보 처리방침
            <span className="sr-only"> (새 탭에서 열림)</span>
          </Link>
          에서 볼 수 있어요
        </p>
      </div>
    </>
  );
}

function rememberReturnPath() {
  try {
    sessionStorage.setItem(LOGIN_NEXT_STORAGE_KEY, WITHDRAW_PATH);
  } catch {
    // 저장소를 쓸 수 없으면 본인 확인 후 홈으로 간다
  }
}

interface WithdrawFormProps {
  user: AuthUser;
  displayName: string;
  isPending: boolean;
  isMismatch: boolean;
  isDeleting: boolean;
  onDeletingChange: (isDeleting: boolean) => void;
  onDone: (isKakao: boolean) => void;
}

function WithdrawForm({
  user,
  displayName,
  isPending,
  isMismatch,
  isDeleting,
  onDeletingChange,
  onDone,
}: WithdrawFormProps) {
  const isKakao = isKakaoUser(user);
  const [confirmed, setConfirmed] = useState(false);
  const [password, setPassword] = useState("");
  // 카카오 본인 확인 여부. null이면 확인 중이다
  const [isRecentKakaoLogin, setIsRecentKakaoLogin] = useState<boolean | null>(null);
  // 같은 오류가 이어져도 포커스를 다시 옮기도록 매번 새 객체로 둔다
  const [error, setError] = useState<{ kind: ErrorKind } | null>(null);

  // 상태 반영을 기다리지 않고 두 번째 제출을 막는다
  const submittingRef = useRef(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const kakaoRef = useRef<HTMLAnchorElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // 화면 안내용 판정이다. 실제 판정은 서버가 하고, 403이 오면 그 응답을 따른다.
  // 기기 시계가 어긋나도 맞게 판정하도록 새 토큰의 발급 시각을 현재 시각으로 쓴다
  useEffect(() => {
    if (!isKakao) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const checkRecentLogin = async () => {
      // 토큰을 받지 못하면 0으로 두어 본인 확인 버튼을 보여 준다
      let remainingSec = 0;
      try {
        const { authTime, issuedAtTime } = await user.getIdTokenResult(true);
        remainingSec = recentLoginRemainingSec(
          authTimeSecFromString(authTime),
          authTimeSecFromString(issuedAtTime),
        );
      } catch (e) {
        console.error("로그인 시각 확인 실패:", e);
      }
      if (cancelled) return;

      setIsRecentKakaoLogin(remainingSec > 0);
      if (remainingSec > 0) {
        // 5분이 지나면 다시 본인 확인을 받는다
        timer = setTimeout(() => setIsRecentKakaoLogin(false), remainingSec * 1000);
      }
    };
    checkRecentLogin();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [user, isKakao]);

  // 처리 중에는 폼이 inert라 포커스를 잃는다. 오류가 나면 다음에 할 일로 포커스를 옮긴다
  useEffect(() => {
    if (!error) return;
    const needsReauth = error.kind === "wrong_password" || error.kind === "reauth_required";
    const target = needsReauth ? (passwordRef.current ?? kakaoRef.current) : submitRef.current;
    target?.focus();
  }, [error]);

  const isKakaoVerified = isKakao && isRecentKakaoLogin === true && !isMismatch;
  const canSubmit = confirmed && !isDeleting && (isKakao ? isKakaoVerified : password !== "");
  const isPasswordError =
    !isKakao && (error?.kind === "wrong_password" || error?.kind === "reauth_required");

  const handleFailure = (reason: FailureReason) => {
    if (reason === "reauth_required") {
      setPassword("");
      setIsRecentKakaoLogin(false);
    }
    setError({ kind: reason });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    setError(null);
    onDeletingChange(true);

    try {
      if (!isKakao) {
        try {
          await reauthenticateWithPassword(user, password);
        } catch (e) {
          setError({ kind: reauthErrorKind(e) });
          return;
        }
      }

      let result: DeleteAccountResult;
      try {
        result = await deleteAccount(user);
      } catch (e) {
        // 서버가 응답했으면 결과 객체가 오므로 예외는 모두 연결 문제다
        console.error("탈퇴 요청 실패:", e);
        setError({ kind: "network" });
        return;
      }

      if (result.ok) onDone(isKakao);
      else handleFailure(result.reason);
    } finally {
      submittingRef.current = false;
      onDeletingChange(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <main className="pt-14 pb-28 max-w-2xl mx-auto px-4 break-keep wrap-break-word">
        <section className="pt-6 pb-5">
          <h2 className="text-[13px] font-medium text-gray-500">탈퇴할 계정</h2>
          <div className="mt-3 flex items-center gap-3">
            <div className={`w-10 h-10 text-[15px] ${avatarClass}`} aria-hidden="true">
              {getInitial(displayName)}
            </div>
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-gray-900 truncate">{displayName}</p>
              <p className="mt-0.5 text-[13px] text-gray-600 truncate">
                {isKakao ? "카카오 계정으로 로그인" : user.email}
              </p>
            </div>
          </div>
        </section>

        <div className="-mx-4 h-2 bg-gray-50" />

        <WithdrawInfo isKakao={isKakao} />

        <div className="mt-6 border-t border-gray-100 pt-3">
          <label
            htmlFor="withdraw-confirm"
            className="min-h-11 flex items-center gap-3 text-[15px] text-gray-900 cursor-pointer"
          >
            <input
              id="withdraw-confirm"
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className={`w-5 h-5 shrink-0 accent-green-600 cursor-pointer rounded-sm ${focusRingClass}`}
            />
            위 내용을 확인했고 탈퇴에 동의해요
          </label>
        </div>

        <section className="pt-6" aria-labelledby="withdraw-reauth-title">
          <h2 id="withdraw-reauth-title" className="text-[15px] font-semibold text-gray-900">
            본인 확인
          </h2>

          {isPending && (
            <p className="mt-3 rounded-xl bg-gray-50 p-4 text-[13px] leading-relaxed text-gray-600">
              탈퇴가 아직 끝나지 않았어요. 본인 확인 후 탈퇴하기를 누르면 남은 부분부터 이어서 처리해요
            </p>
          )}
          {isMismatch && (
            <p role="alert" className="mt-3 text-[13px] text-red-600">
              다른 카카오 계정으로 로그인했어요. 탈퇴하려던 계정의 카카오 계정으로 다시 본인 확인해 주세요
            </p>
          )}

          {!isKakao ? (
            <div className="mt-3">
              <label htmlFor="withdraw-password" className={fieldLabelClass}>
                비밀번호
              </label>
              <input
                ref={passwordRef}
                id="withdraw-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={fieldInputClass}
                autoComplete="current-password"
                aria-invalid={isPasswordError}
                aria-describedby={
                  isPasswordError ? "withdraw-password-help withdraw-error" : "withdraw-password-help"
                }
              />
              <p id="withdraw-password-help" className="mt-2 text-[13px] text-gray-500">
                본인 확인을 위해 비밀번호를 다시 입력해 주세요
              </p>
            </div>
          ) : isKakaoVerified ? (
            <div className="mt-3">
              <p className="flex items-center gap-2 text-[15px] font-medium text-green-700">
                <CircleCheck className="w-5 h-5 shrink-0" aria-hidden="true" />
                본인 확인을 마쳤어요
              </p>
              <p className="mt-1 text-[13px] text-gray-600">5분 안에 탈퇴를 진행해 주세요</p>
            </div>
          ) : isRecentKakaoLogin === null && !isMismatch ? (
            <p className="mt-3 text-[13px] text-gray-500">본인 확인 상태를 불러오는 중</p>
          ) : (
            <div className="mt-3">
              <a
                ref={kakaoRef}
                href={KAKAO_REAUTH_URL}
                onClick={rememberReturnPath}
                aria-describedby="withdraw-kakao-help"
                className={`w-full h-12 flex items-center justify-center gap-2 px-4 rounded-lg text-[15px] font-semibold transition-opacity hover:opacity-90 ${focusRingClass}`}
                style={{ backgroundColor: "#FEE500", color: "rgba(0,0,0,0.85)" }}
              >
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M9 0.6C4.029 0.6 0 3.713 0 7.554c0 2.467 1.644 4.636 4.114 5.867l-1.05 3.848c-.093.34.297.607.586.4l4.514-2.987c.276.02.556.03.836.03 4.971 0 9-3.112 9-6.958C18 3.713 13.971 0.6 9 0.6"
                    fill="black"
                  />
                </svg>
                카카오로 본인 확인
              </a>
              <p id="withdraw-kakao-help" className="mt-2 text-[13px] text-gray-500">
                카카오 로그인을 한 번 더 해 주세요
              </p>
            </div>
          )}

          {error && (
            <p id="withdraw-error" role="alert" className="mt-4 text-[13px] text-red-600">
              {ERROR_MESSAGES[error.kind]}
              {error.kind === "unauthorized" && (
                <>
                  {" "}
                  <Link
                    href={LOGIN_HREF}
                    className={`font-semibold underline underline-offset-2 rounded-sm ${focusRingClass}`}
                  >
                    로그인
                  </Link>
                </>
              )}
            </p>
          )}
        </section>
      </main>

      <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100">
        <div className="max-w-2xl mx-auto px-4 py-3">
          <button
            ref={submitRef}
            type="submit"
            disabled={!canSubmit}
            className={`${dangerButtonClass} w-full h-12 text-[15px]`}
          >
            {error?.kind === "incomplete" ? "다시 시도" : "탈퇴하기"}
          </button>
        </div>
      </div>
    </form>
  );
}

function WithdrawComplete({ isKakao, logout }: { isKakao: boolean; logout: () => Promise<void> }) {
  const router = useRouter();
  const titleRef = useRef<HTMLHeadingElement>(null);
  // logout은 렌더링마다 새 함수라 effect가 다시 돌 수 있다. 처음 한 번의 결과만 보관한다
  const logoutPromiseRef = useRef<Promise<void> | null>(null);
  const [isLeaving, setIsLeaving] = useState(false);

  useEffect(() => {
    if (logoutPromiseRef.current) return;
    logoutPromiseRef.current = logout().catch((error) => {
      console.error("탈퇴 후 로그아웃 실패:", error);
    });
  }, [logout]);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  // 로그아웃이 끝나기 전에 나가면 홈에서 가드가 로그아웃을 한 번 더 부르므로 기다린다
  const handleGoHome = async () => {
    setIsLeaving(true);
    await logoutPromiseRef.current;
    router.replace("/");
  };

  return (
    <main className="min-h-screen flex flex-col items-center justify-center text-center px-4 break-keep">
      <CircleCheck className="w-10 h-10 text-green-600" aria-hidden="true" />
      <h1
        ref={titleRef}
        tabIndex={-1}
        className="mt-4 text-[22px] font-semibold text-gray-900 focus:outline-none"
      >
        탈퇴가 끝났어요
      </h1>
      <p className="mt-2 text-[15px] text-gray-600">그동안 ChatFutsal을 이용해 주셔서 고마워요</p>
      {isKakao && (
        <p className="mt-1 text-[13px] text-gray-600">카카오 계정 연결도 해제했어요</p>
      )}
      <button
        type="button"
        onClick={handleGoHome}
        disabled={isLeaving}
        className={`${primaryButtonClass} mt-6 h-10 px-5 text-[15px]`}
      >
        홈으로
      </button>
    </main>
  );
}

function LoadingScreen() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-white">
      <div className={spinnerClass} role="status" aria-label="불러오는 중" />
    </div>
  );
}

function WithdrawContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, userData, isLoading, logout } = useAuth();
  const { status } = useDeletionStatus();
  const [isDeleting, setIsDeleting] = useState(false);
  // 한번 완료되면 로그아웃으로 user와 status가 비어도 완료 화면을 유지한다
  const [done, setDone] = useState<{ isKakao: boolean } | null>(null);

  // 완료 표시는 서버 응답보다 먼저 올 수 있고, 다른 탭에서 탈퇴를 끝냈을 수도 있다.
  // 로그아웃 뒤에도 남아야 하는 값이라 렌더링 중에 한 번만 옮겨 둔다
  if (status === "withdrawn_session" && user && !done) {
    setDone({ isKakao: isKakaoUser(user) });
  }

  // 처리 중에는 계정이 먼저 사라져 로그인이 풀릴 수 있으므로 결과가 나올 때까지 이동하지 않는다
  const shouldLogin =
    !isLoading && !user && !done && !isDeleting && status !== "withdrawn_session";

  useEffect(() => {
    if (shouldLogin) router.replace(LOGIN_HREF);
  }, [shouldLogin, router]);

  if (done) return <WithdrawComplete isKakao={done.isKakao} logout={logout} />;

  return (
    <>
      {/* 덮개가 떠 있는 동안 키보드로도 뒤쪽 버튼에 닿지 않게 한다 */}
      <div inert={isDeleting} className="min-h-screen bg-white">
        {user && !isLoading ? (
          <>
            <SubHeader title="회원 탈퇴" backHref="/mypage" />
            <WithdrawForm
              // 다른 계정으로 바뀌면 체크와 비밀번호를 이어 쓰지 않는다
              key={user.uid}
              user={user}
              displayName={userData?.displayName || user.displayName || "사용자"}
              isPending={status === "deletion_pending"}
              isMismatch={searchParams.get("reauth") === "mismatch"}
              isDeleting={isDeleting}
              onDeletingChange={setIsDeleting}
              onDone={(isKakao) => setDone({ isKakao })}
            />
          </>
        ) : (
          !isDeleting && <LoadingScreen />
        )}
      </div>

      {/* 내용이 바뀔 때 읽히도록 role="status" 영역은 항상 둔다 */}
      <div role="status">
        {isDeleting && (
          <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center px-4">
            <div className="bg-white rounded-xl px-6 py-4 flex items-center gap-3">
              <div className={`shrink-0 ${spinnerClass}`} aria-hidden="true" />
              <span className="text-[15px] text-gray-900 break-keep">
                탈퇴를 처리하고 있어요. 창을 닫지 말아 주세요
              </span>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

export default function WithdrawPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <WithdrawContent />
    </Suspense>
  );
}

"use client";

import SubHeader from "@/src/components/SubHeader";
import {
  avatarClass,
  primaryButtonClass,
  secondaryButtonClass,
  spinnerClass,
} from "@/src/components/ui/styles";
import { useAuth } from "@/src/hooks/useAuth";
import { useUserProfile } from "@/src/hooks/useUserProfile";
import { startChat, WITHDRAWN_NAME } from "@/src/lib/services";
import { MessageCircle, UserX } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getInitial } from "@/src/lib/utils/getInitial";

export default function UserProfilePage() {
  const params = useParams();
  const router = useRouter();
  const targetUserId = params.userId as string;

  const { user: currentUser, userData, isLoading: authLoading } = useAuth();
  // 로그인 확인 후에만 조회한다 (users 문서는 로그인 사용자만 읽을 수 있다)
  const {
    status,
    user: targetUser,
    retry,
  } = useUserProfile(currentUser ? targetUserId : undefined);
  const [startingChat, setStartingChat] = useState(false);

  // 로그인하지 않은 사용자는 로그인 후 이 프로필로 돌아오도록 보낸다
  useEffect(() => {
    if (authLoading || currentUser) return;
    router.replace(`/login?next=${encodeURIComponent(`/users/${targetUserId}`)}`);
  }, [authLoading, currentUser, targetUserId, router]);

  const handleStartChat = async () => {
    if (!currentUser || !targetUser) return;
    setStartingChat(true);
    try {
      const roomId = await startChat(
        // 보안 규칙이 채팅방의 내 이름을 users 문서 닉네임과 비교하므로 같은 출처를 쓴다
        // Auth 프로필 이름은 users 문서와 다를 수 있어 대체값으로 쓰지 않는다
        { uid: currentUser.uid, displayName: userData?.displayName || "사용자" },
        { uid: targetUser.uid, displayName: targetUser.displayName || "사용자" },
      );
      router.push(`/chat/${roomId}`);
    } catch (e) {
      console.error("채팅 시작 에러:", e);
      alert("채팅을 시작하지 못했어요");
    }
    setStartingChat(false);
  };

  if (authLoading || !currentUser || status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className={spinnerClass} role="status" aria-label="불러오는 중" />
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center text-center px-4">
        <p role="alert" className="text-[15px] font-semibold text-gray-900">
          프로필을 불러오지 못했어요
        </p>
        <div className="mt-6 flex gap-2">
          <button
            type="button"
            onClick={retry}
            className={`${secondaryButtonClass} h-10 px-5 text-[15px]`}
          >
            다시 시도
          </button>
          <Link href="/" className={`${primaryButtonClass} h-10 px-5 text-[15px]`}>
            홈으로 돌아가기
          </Link>
        </div>
      </div>
    );
  }

  // 탈퇴하면 users 문서가 지워지므로 문서가 없는 경우도 탈퇴한 사용자로 보여 준다
  if (!targetUser) {
    return (
      <div className="min-h-screen bg-white">
        <SubHeader title="프로필" />
        <main className="pt-14 pb-12 max-w-2xl mx-auto px-4">
          <section className="py-10 flex flex-col items-center text-center">
            <div className={`w-20 h-20 ${avatarClass}`} aria-hidden="true">
              <UserX className="w-8 h-8 text-gray-400" />
            </div>
            <h2 className="mt-4 text-[22px] font-semibold text-gray-900">{WITHDRAWN_NAME}</h2>
            <p className="mt-1 text-[13px] text-gray-600">탈퇴해서 프로필을 볼 수 없어요</p>
          </section>
        </main>
      </div>
    );
  }

  const showChatButton = currentUser.uid !== targetUser.uid;

  return (
    <div className="min-h-screen bg-white">
      <SubHeader title="프로필" />

      <main className={`pt-14 ${showChatButton ? "pb-28" : "pb-12"} max-w-2xl mx-auto px-4`}>
        <section className="py-10 flex flex-col items-center text-center">
          <div className={`w-20 h-20 text-[22px] ${avatarClass}`} aria-hidden="true">
            {getInitial(targetUser.displayName, "U")}
          </div>
          <h2 className="mt-4 text-[22px] font-semibold text-gray-900">{targetUser.displayName}</h2>
          <p className="mt-1 text-[13px] text-gray-600">
            {targetUser.provider === "kakao" ? "카카오 회원" : "ChatFutsal 회원"}
          </p>
        </section>
      </main>

      {showChatButton && (
        <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100">
          <div className="max-w-2xl mx-auto px-4 py-3">
            <button
              onClick={handleStartChat}
              disabled={startingChat}
              className={`${primaryButtonClass} w-full h-12 text-[15px]`}
            >
              <MessageCircle className="w-5 h-5" aria-hidden="true" />
              {startingChat ? "채팅방 여는 중" : "채팅하기"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

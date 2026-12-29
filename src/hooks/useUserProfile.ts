"use client";

import { doc, getDoc } from "firebase/firestore";
import { useCallback, useEffect, useState } from "react";
import { auth, db } from "../lib/firebase";
import { isWithdrawnUid } from "../lib/services/userRules";
import { User } from "../types";

type ProfileResult =
  | { status: "found"; user: User }
  | { status: "not_found" | "error"; user: null };

// 어느 요청(uid, 시도 횟수)의 결과인지 함께 둔다. 대상이 바뀌거나 다시 시도하면 즉시 loading이 된다
interface ProfileState {
  uid: string;
  attempt: number;
  result: ProfileResult;
}

// 로그인하지 않았으면 null (users 문서는 로그인한 사용자만 읽을 수 있다)
async function fetchProfile(uid: string): Promise<ProfileResult | null> {
  await auth.authStateReady();
  if (!auth.currentUser) return null;
  try {
    const snap = await getDoc(doc(db, "users", uid));
    return snap.exists()
      ? { status: "found", user: { ...snap.data(), uid: snap.id } as User }
      : { status: "not_found", user: null };
  } catch (error) {
    console.error("사용자 조회 에러:", error);
    return { status: "error", user: null };
  }
}

/**
 * 다른 사용자의 프로필을 한 번 읽는다. 문서 없음(탈퇴 등)과 조회 오류를 구분한다
 * (docs/features/회원탈퇴.md 11-3). uid가 없거나 로그인하지 않았으면 loading으로 둔다.
 */
export function useUserProfile(uid: string | undefined): {
  status: "loading" | "found" | "not_found" | "withdrawn" | "error";
  user: User | null;
  retry: () => void;
} {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ProfileState | null>(null);
  const withdrawn = isWithdrawnUid(uid);

  useEffect(() => {
    if (!uid || withdrawn) return;
    let active = true;
    fetchProfile(uid).then((result) => {
      if (active && result) setState({ uid, attempt, result });
    });
    return () => {
      active = false;
    };
  }, [uid, withdrawn, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (withdrawn) return { status: "withdrawn", user: null, retry };
  if (!state || state.uid !== uid || state.attempt !== attempt) {
    return { status: "loading", user: null, retry };
  }
  return { ...state.result, retry };
}

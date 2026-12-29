"use client";

import { onIdTokenChanged, User } from "firebase/auth";
import { doc, DocumentSnapshot, FirestoreError, onSnapshot } from "firebase/firestore";
import { useCallback, useEffect, useState } from "react";
import { auth, db } from "../lib/firebase";
import {
  authTimeSecFromString,
  AuthTimeState,
  DeletionDocState,
  DeletionStatus,
  deletionStatusOf,
} from "../lib/services/accountRules";

export type { DeletionStatus };

// 어느 uid의 값인지 함께 둔다. 계정이 바뀐 직후 이전 계정의 상태를 새 계정에 적용하지 않기 위해서다
type Owned<T> = { uid: string; value: T };

/**
 * 로그인한 계정의 탈퇴 진행 상태 (docs/features/회원탈퇴.md 7-3, 7-4).
 * 비로그인, 문서 없음, 읽기 오류(규칙 미배포 포함)는 모두 "none"이다.
 */
export function useDeletionStatus(): { status: DeletionStatus } {
  const [authReady, setAuthReady] = useState(false);
  const [uid, setUid] = useState<string | null>(null);
  const [deletion, setDeletion] = useState<Owned<DeletionDocState> | null>(null);
  const [authTime, setAuthTime] = useState<Owned<AuthTimeState> | null>(null);

  // 같은 uid로 다시 로그인(재인증)하면 onAuthStateChanged는 불리지 않으므로 onIdTokenChanged로 로그인 시각을 갱신한다
  const handleTokenChange = useCallback((user: User | null, isLatest: () => boolean) => {
    setAuthReady(true);
    setUid(user?.uid ?? null);
    if (!user) {
      // 같은 uid로 다시 로그인해도 이전 세션의 값을 쓰지 않게 비운다
      setDeletion(null);
      setAuthTime(null);
      return;
    }
    user.getIdTokenResult().then(
      (result) => {
        if (!isLatest()) return;
        setAuthTime({
          uid: user.uid,
          value: { kind: "ready", authTimeSec: authTimeSecFromString(result.authTime) },
        });
      },
      () => {
        if (isLatest()) setAuthTime({ uid: user.uid, value: { kind: "error" } });
      },
    );
  }, []);

  const handleSnapshot = useCallback((ownerUid: string, snap: DocumentSnapshot) => {
    setDeletion({
      uid: ownerUid,
      value: snap.exists()
        ? { kind: "exists", completedAtMs: snap.data().completedAt?.toMillis?.() ?? null }
        : { kind: "missing" },
    });
  }, []);

  const handleError = useCallback((ownerUid: string, error: FirestoreError) => {
    // 로그아웃 중에 도착한 거부는 정상 흐름이다
    if (auth.currentUser) console.warn("탈퇴 상태 조회 실패:", error.code);
    setDeletion({ uid: ownerUid, value: { kind: "error" } });
  }, []);

  useEffect(() => {
    let sequence = 0;
    const unsubscribe = onIdTokenChanged(auth, (user) => {
      const current = ++sequence;
      handleTokenChange(user, () => current === sequence);
    });
    return () => {
      sequence = -1;
      unsubscribe();
    };
  }, [handleTokenChange]);

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      doc(db, "accountDeletions", uid),
      (snap) => handleSnapshot(uid, snap),
      (error) => handleError(uid, error),
    );
  }, [uid, handleSnapshot, handleError]);

  const status = deletionStatusOf({
    authReady,
    signedIn: uid !== null,
    deletion: deletion && deletion.uid === uid ? deletion.value : { kind: "loading" },
    authTime: authTime && authTime.uid === uid ? authTime.value : { kind: "loading" },
  });
  return { status };
}

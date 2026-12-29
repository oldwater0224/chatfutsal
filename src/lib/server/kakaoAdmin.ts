// 카카오 앱 연결 끊기 (Admin Key 방식). docs/features/회원탈퇴.md 8-2
// Admin Key는 앱의 모든 권한을 가지므로 오류 메시지와 로그에 넣지 않는다.

const TIMEOUT_MS = 5_000;
// 앱과 연결되지 않은 사용자. 이미 끊긴 상태이므로 성공으로 본다
const NOT_CONNECTED = -101;

// 이름만으로 원인을 알 수 있게 한다 (/api/account는 uid 노출을 막으려고 오류 이름만 기록한다)
export class KakaoAdminKeyMissingError extends Error {
  constructor() {
    super("KAKAO_ADMIN_KEY 환경 변수가 없습니다");
    this.name = "KakaoAdminKeyMissingError";
  }
}

export function kakaoAdminKey(): string {
  const adminKey = process.env.KAKAO_ADMIN_KEY;
  if (!adminKey) throw new KakaoAdminKeyMissingError();
  return adminKey;
}

export async function unlinkKakaoUser(kakaoId: string): Promise<void> {
  const adminKey = kakaoAdminKey();

  const res = await fetch("https://kapi.kakao.com/v1/user/unlink", {
    method: "POST",
    headers: {
      Authorization: `KakaoAK ${adminKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ target_id_type: "user_id", target_id: kakaoId }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.ok) return;

  // 응답 본문의 msg에는 회원번호가 들어 있을 수 있어 코드만 남긴다
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  if (body?.code === NOT_CONNECTED) return;
  throw new Error(`카카오 연결 끊기 실패: ${res.status} code=${String(body?.code ?? "없음")}`);
}

// 닉네임 검증 (Firebase 의존성 없는 순수 함수)
// 수정 화면, 가입 화면, userService, 카카오 로그인 API, 푸시 발송이 같은 규칙을 쓴다.
// 보안 규칙(firestore.rules의 validName)도 같은 금지 문자를 막는다.

export const DISPLAY_NAME_MIN = 2;
export const DISPLAY_NAME_MAX = 12;

// 다른 문서에 복사할 이름이 없을 때 쓰는 기본값 (보안 규칙이 이 값만 예외로 허용한다)
export const DEFAULT_COPIED_NAME = "사용자";

// 탈퇴한 사용자의 표시 이름과 대체 ID (docs/features/회원탈퇴.md 3장)
export const WITHDRAWN_NAME = "탈퇴한 사용자";
export const WITHDRAWN_UID_PREFIX = "withdrawn_";

/** 탈퇴 작업이 원래 uid 대신 넣은 대체 ID인지 */
export function isWithdrawnUid(uid: string | null | undefined): boolean {
  return typeof uid === "string" && uid.startsWith(WITHDRAWN_UID_PREFIX);
}

// 예약어와 비교할 때만 지우는 문자: 공백과 화면에 보이지 않는 문자 (저장값은 바꾸지 않는다).
// 유니코드의 White_Space, Default_Ignorable_Code_Point, 제어문자(Cc) 전부에
// 빈칸으로 그려지는 U+2800(점자 빈칸), U+FFF9-FFFC(주석·개체 표시), U+1D159(빈 음표 머리)를 더했다.
// 보안 규칙(firestore.rules의 isReservedName)과 같은 목록이어야 한다 (userRules.test.ts가 비교한다).
const IGNORED_IN_RESERVED_CHECK = new RegExp(
  "[" +
    "\\u{0}-\\u{20}\\u{7F}-\\u{A0}\\u{AD}\\u{34F}\\u{61C}\\u{115F}-\\u{1160}\\u{1680}\\u{17B4}-\\u{17B5}\\u{180B}-\\u{180F}" +
    "\\u{2000}-\\u{200F}\\u{2028}-\\u{202F}\\u{205F}-\\u{206F}\\u{2800}\\u{3000}\\u{3164}" +
    "\\u{FE00}-\\u{FE0F}\\u{FEFF}\\u{FFA0}\\u{FFF0}-\\u{FFFC}" +
    "\\u{1BCA0}-\\u{1BCA3}\\u{1D159}\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}" +
    "]",
  "gu",
);

/**
 * 탈퇴자 행세를 막는 예약어("탈퇴한 사용자")인지.
 * 공백·보이지 않는 문자를 지우고, 자모로 풀어 쓴 한글(NFD)은 합쳐서 비교한다.
 */
export function isReservedDisplayName(value: string): boolean {
  return value.replace(IGNORED_IN_RESERVED_CHECK, "").normalize("NFC") === "탈퇴한사용자";
}

// 제어문자(C0, DEL), 보이지 않는 문자(U+200B, U+2060, U+FEFF), 방향 제어 문자(U+202A-202E, U+2066-2069),
// 일반 공백과 구분되지 않는 공백(U+00A0, U+3000).
// ZWJ(U+200D)는 이모지 조합에 쓰이므로 허용한다.
const FORBIDDEN_CHARS = /[\u0000-\u001F\u007F\u00A0\u200B\u2060\u3000\uFEFF\u202A-\u202E\u2066-\u2069]/;
const FORBIDDEN_CHARS_GLOBAL = new RegExp(FORBIDDEN_CHARS.source, "g");

export type DisplayNameCheck =
  | { ok: true; value: string }
  | { ok: false; reason: "invalid"; message: string }
  | { ok: false; reason: "unchanged" };

// 이모지 등 서로게이트 쌍을 한 글자로 센다
function charCount(value: string): number {
  return Array.from(value).length;
}

export function validateDisplayName(raw: string, current?: string | null): DisplayNameCheck {
  const value = raw.trim();
  const length = charCount(value);

  if (length < DISPLAY_NAME_MIN || length > DISPLAY_NAME_MAX) {
    return {
      ok: false,
      reason: "invalid",
      message: `닉네임은 ${DISPLAY_NAME_MIN}~${DISPLAY_NAME_MAX}자로 입력해 주세요`,
    };
  }
  if (FORBIDDEN_CHARS.test(value)) {
    return {
      ok: false,
      reason: "invalid",
      message: "닉네임에 쓸 수 없는 문자가 들어 있어요",
    };
  }
  if (isReservedDisplayName(value)) {
    return { ok: false, reason: "invalid", message: "쓸 수 없는 닉네임이에요" };
  }
  if (value === current?.trim()) return { ok: false, reason: "unchanged" };

  return { ok: true, value };
}

// 저장된 닉네임이 현재 규칙에 맞는지 (앞뒤 공백 없음, 2~12자, 금지 문자·예약어 아님)
export function isValidDisplayName(value: unknown): value is string {
  if (typeof value !== "string" || value !== value.trim()) return false;
  const length = charCount(value);
  return (
    length >= DISPLAY_NAME_MIN &&
    length <= DISPLAY_NAME_MAX &&
    !FORBIDDEN_CHARS.test(value) &&
    !isReservedDisplayName(value)
  );
}

// 외부(카카오 프로필 등)에서 받은 이름을 최초 닉네임으로 다듬는다.
// 금지 문자를 지우고 앞뒤 공백을 없앤 뒤 12자로 자른다. 그래도 규칙에 맞지 않으면 fallback.
export function toInitialDisplayName(raw: unknown, fallback = "카카오 사용자"): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = Array.from(raw.replace(FORBIDDEN_CHARS_GLOBAL, "").trim())
    .slice(0, DISPLAY_NAME_MAX)
    .join("")
    .trim();
  return isValidDisplayName(cleaned) ? cleaned : fallback;
}

// 모집글·신청·채팅방에 복사할 이름: users 문서의 닉네임 그대로, 없으면 기본값.
// 보안 규칙(copiedNameOf)이 users 문서 닉네임 또는 기본값만 허용한다.
export function nameForCopy(usersDocDisplayName: unknown): string {
  return typeof usersDocDisplayName === "string" && usersDocDisplayName
    ? usersDocDisplayName
    : DEFAULT_COPIED_NAME;
}

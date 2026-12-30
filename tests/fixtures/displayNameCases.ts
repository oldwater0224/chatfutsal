// 닉네임 예약어 검사용 공용 입력 목록.
// userRules.test.ts(클라이언트)와 tests/rules/accountDeletion.test.ts(보안 규칙)가 같은 목록으로 같은 판정을 확인한다.
// 보이지 않는 문자는 소스에 그대로 쓰지 않고 코드로 만든다.

const ch = (code: number) => String.fromCodePoint(code);

export const codeName = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

// 예약어 비교에서 지우는 문자의 대표값 (범위는 양 끝)
export const IGNORED_CODES = [
  0x09, 0x20, 0x7f, 0x85, 0xa0, 0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x1680, 0x17b4, 0x17b5,
  0x180b, 0x180e, 0x180f, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x202f, 0x205f, 0x2060, 0x2064, 0x206f,
  0x2800, 0x3000, 0x3164, 0xfe00, 0xfe0f, 0xfeff, 0xffa0, 0xfff0, 0xfff9, 0xfffc,
  0x1bca0, 0x1bca3, 0x1d159, 0x1d173, 0x1d17a, 0xe0001, 0xe0020, 0xe007f, 0xe0100, 0xe01ef, 0xe0fff,
];

/** 예약어의 가운데, 글자 사이, 끝에 문자를 끼운 이름 */
export const reservedWith = (code: number) => [
  `탈퇴한${ch(code)}사용자`,
  `탈${ch(code)}퇴한 사용${ch(code)}자`,
  `탈퇴한 사용자${ch(code)}`,
];

// 글자마다 완성형과 자모로 풀어 쓴 형태(받침만 분리한 형태 포함)를 섞은 모든 조합. 정규화하면 모두 "탈퇴한사용자"다
const jamo = (...codes: number[]) => String.fromCodePoint(...codes);
const SYLLABLES = [
  ['탈', '타' + jamo(0x11af), jamo(0x1110, 0x1161, 0x11af)],
  ['퇴', jamo(0x1110, 0x116c)],
  ['한', '하' + jamo(0x11ab), jamo(0x1112, 0x1161, 0x11ab)],
  ['사', jamo(0x1109, 0x1161)],
  ['용', '요' + jamo(0x11bc), jamo(0x110b, 0x116d, 0x11bc)],
  ['자', jamo(0x110c, 0x1161)],
];
export const DECOMPOSED_RESERVED = SYLLABLES.reduce<string[]>(
  (acc, forms) => acc.flatMap((head) => forms.map((form) => head + form)),
  [''],
);

// 보이지 않는 문자와 자모 분해를 함께 쓴 이름 (초성과 중성 사이에도 끼운다)
export const MIXED_RESERVED = [
  `탈퇴한${ch(0x200d)}${ch(0x3164)} 사용자`,
  `탈퇴한 사용${jamo(0x110c)}${ch(0x200c)}${jamo(0x1161)}`,
  `타${ch(0x1160)}${jamo(0x11af)}퇴한${ch(0xe0020)}사용자`,
];

export const ALLOWED_NAMES = [
  '풋살러',
  '주말 풋살러',
  '탈퇴한 사용자2',
  '탈퇴한 이용자',
  '탈퇴한',
  '사용자',
  '카카오 사용자',
  `풋살\u{1F468}${ch(0x200d)}\u{1F469}`,
  `\u{1F468}${ch(0x200d)}\u{1F469}${ch(0x200d)}\u{1F467}`,
  `하트\u2764${ch(0xfe0f)}`,
  `\u2764${ch(0xfe0f)}${ch(0x200d)}\u{1F525}`,
  `탈퇴한 사용자\u{1F468}${ch(0x200d)}\u{1F469}`,
  '풋살러'.normalize('NFD'),
  `풋${ch(0x200d)}살러`,
  `풋${ch(0x3164)}살러`,
];

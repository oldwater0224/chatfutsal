// 회원 탈퇴 관련 보안 규칙 (docs/features/회원탈퇴.md 10장, 13-3)
import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  Firestore,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { isValidDisplayName } from '../../src/lib/services/userRules';
import {
  ALLOWED_NAMES,
  codeName,
  DECOMPOSED_RESERVED,
  IGNORED_CODES,
  MIXED_RESERVED,
  reservedWith,
} from '../fixtures/displayNameCases';

let env: RulesTestEnvironment;

const ME = 'kakao_1';
const OTHER = 'bob';
const GONE = 'withdrawn_AAAAAAAAAAAAAAAAAAAA';
const COMPLETED_SEC = 1_790_000_045;

const db = (uid: string, authTimeSec = COMPLETED_SEC + 3600) =>
  env.authenticatedContext(uid, { auth_time: authTimeSec }).firestore() as unknown as Firestore;

async function seed(path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore() as unknown as Firestore, path), data),
  );
}

const post = {
  authorId: OTHER,
  authorName: 'Bob',
  title: '주말 풋살',
  date: '2099-01-01',
  time: '18:00',
  needCount: 5,
  acceptedCount: 0,
  applicantIds: [] as string[],
  status: 'open',
};

const notification = (recipientId: string) => ({
  recipientId,
  type: 'new_message',
  title: 't',
  body: 'b',
  link: '/',
  isRead: false,
  createdAt: serverTimestamp(),
});

const message = (senderId: string) => ({
  senderId,
  senderName: 'n',
  text: '안녕',
  createdAt: serverTimestamp(),
  readBy: [senderId],
});

// 탈퇴 중에 막아야 하는 쓰기. 막지 않으면 원래 uid의 문서가 다시 생긴다
const blockedWrites: [string, (f: Firestore) => Promise<unknown>][] = [
  ['users 생성', (f) => setDoc(doc(f, 'users', ME), { uid: ME, displayName: '나야', provider: 'kakao' })],
  ['fcmTokens 생성', (f) => setDoc(doc(f, 'fcmTokens/new'), { uid: ME, updatedAt: serverTimestamp() })],
  ['fcmTokens 갱신', (f) => setDoc(doc(f, 'fcmTokens/mine'), { uid: ME, updatedAt: serverTimestamp() })],
  [
    'recruitPosts 생성',
    (f) => addDoc(collection(f, 'recruitPosts'), { ...post, authorId: ME, authorName: '사용자' }),
  ],
  ['applicantIds 자기 추가', (f) => updateDoc(doc(f, 'recruitPosts/p1'), { applicantIds: arrayUnion(ME) })],
  [
    'applications 생성',
    (f) => {
      const batch = writeBatch(f);
      batch.set(doc(f, 'applications/new'), {
        postId: 'p1',
        postTitle: post.title,
        applicantId: ME,
        applicantName: '사용자',
        authorId: OTHER,
        message: '',
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(f, 'recruitPosts/p1'), { applicantIds: arrayUnion(ME) });
      batch.set(doc(f, 'notifications/new'), notification(OTHER));
      return batch.commit();
    },
  ],
  [
    'chatRooms 생성',
    (f) =>
      setDoc(doc(f, 'chatRooms/new'), {
        participants: [OTHER, ME],
        participantNames: { [OTHER]: 'Bob', [ME]: '사용자' },
        lastMessage: '',
        lastMessageAt: serverTimestamp(),
        createdAt: serverTimestamp(),
      }),
  ],
  ['messages 생성', (f) => addDoc(collection(f, 'chatRooms/r1/messages'), message(ME))],
  ['readBy 자기 추가', (f) => updateDoc(doc(f, 'chatRooms/r1/messages/m1'), { readBy: arrayUnion(ME) })],
  ['notifications 생성', (f) => addDoc(collection(f, 'notifications'), notification(OTHER))],
];

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-chatfutsal-deletion',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed(`users/${OTHER}`, { displayName: 'Bob' });
  await seed('recruitPosts/p1', post);
  await seed('recruitPosts/p2', { ...post, applicantIds: [ME] });
  await seed('applications/a2', { postId: 'p2', applicantId: ME, authorId: OTHER, status: 'pending' });
  await seed('fcmTokens/mine', { uid: ME });
  await seed('chatRooms/r1', { participants: [OTHER, ME], participantNames: {}, lastMessage: '' });
  await seed('chatRooms/r1/messages/m1', { senderId: OTHER, text: 'hi', readBy: [OTHER] });
});

const marker = (completedAt: Timestamp | null) =>
  seed(`accountDeletions/${ME}`, {
    withdrawnId: completedAt ? null : GONE,
    requestedAt: new Date(),
    lockedAt: null,
    completedAt,
  });

describe('accountDeletions 문서', () => {
  it('본인만 읽고, 아무도 쓰지 못한다', async () => {
    await marker(null);
    await assertSucceeds(getDoc(doc(db(ME), 'accountDeletions', ME)));
    await assertFails(getDoc(doc(db(OTHER), 'accountDeletions', ME)));
    await assertFails(getDocs(collection(db(ME), 'accountDeletions')));
    await assertFails(updateDoc(doc(db(ME), 'accountDeletions', ME), { completedAt: new Date() }));
    await assertFails(deleteDoc(doc(db(ME), 'accountDeletions', ME)));
    await assertFails(setDoc(doc(db(OTHER), 'accountDeletions', OTHER), { completedAt: null }));
  });

  it('문서가 없어도 본인은 읽을 수 있다 (가드의 구독)', async () => {
    await assertSucceeds(getDoc(doc(db(OTHER), 'accountDeletions', OTHER)));
  });
});

describe('탈퇴 중·탈퇴 뒤의 쓰기', () => {
  // 완료 시각에 소수 초를 둬 초 단위 경계를 확인한다
  const completed = Timestamp.fromMillis(COMPLETED_SEC * 1000 + 500);

  describe.each(blockedWrites)('%s', (_name, write) => {
    it('탈퇴 기록이 없으면 허용', async () => {
      await assertSucceeds(write(db(ME)));
    });

    it('탈퇴가 진행 중이면 거부', async () => {
      await marker(null);
      await assertFails(write(db(ME)));
    });

    it('탈퇴 전에 로그인한 세션이면 거부', async () => {
      await marker(completed);
      await assertFails(write(db(ME, COMPLETED_SEC - 600)));
    });

    it('완료 시각과 같은 초에 로그인한 세션이면 거부', async () => {
      await marker(completed);
      await assertFails(write(db(ME, COMPLETED_SEC)));
    });

    it('탈퇴 뒤 새로 로그인한 세션이면 허용', async () => {
      await marker(completed);
      await assertSucceeds(write(db(ME, COMPLETED_SEC + 1)));
    });
  });

  it('신청 취소와 나가기는 탈퇴 중에도 된다', async () => {
    await marker(null);
    const f = db(ME);
    const batch = writeBatch(f);
    batch.delete(doc(f, 'applications/a2'));
    batch.update(doc(f, 'recruitPosts/p2'), { applicantIds: arrayRemove(ME) });
    await assertSucceeds(batch.commit());
    await assertSucceeds(updateDoc(doc(f, 'chatRooms/r1'), { [`leftAt.${ME}`]: serverTimestamp() }));
  });

  it('다른 사람의 탈퇴 기록은 내 쓰기를 막지 않는다', async () => {
    await marker(null);
    await assertSucceeds(addDoc(collection(db(OTHER), 'chatRooms/r1/messages'), message(OTHER)));
  });
});

describe('문서 접근 횟수 한도', () => {
  it('읽음 처리 100개를 한 배치로 쓸 수 있다 (markMessagesAsRead)', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore() as unknown as Firestore;
      const batch = writeBatch(f);
      for (let i = 0; i < 100; i++) batch.set(doc(f, `chatRooms/r1/messages/x${i}`), message(OTHER));
      await batch.commit();
    });
    const f = db(ME);
    const batch = writeBatch(f);
    for (let i = 0; i < 100; i++) {
      batch.update(doc(f, `chatRooms/r1/messages/x${i}`), { readBy: [OTHER, ME] });
    }
    await assertSucceeds(batch.commit());
  });

  it('탈퇴 뒤 다시 가입한 작성자가 신청자 30명인 글을 삭제할 수 있다 (deleteRecruitPost)', async () => {
    await marker(Timestamp.fromMillis(COMPLETED_SEC * 1000));
    await seed('recruitPosts/mine', { ...post, authorId: ME });
    await env.withSecurityRulesDisabled(async (ctx) => {
      const f = ctx.firestore() as unknown as Firestore;
      const batch = writeBatch(f);
      for (let i = 0; i < 30; i++) {
        batch.set(doc(f, `applications/x${i}`), {
          postId: 'mine',
          applicantId: `u${i}`,
          authorId: ME,
          status: 'pending',
        });
      }
      await batch.commit();
    });
    const f = db(ME);
    const batch = writeBatch(f);
    batch.delete(doc(f, 'recruitPosts/mine'));
    for (let i = 0; i < 30; i++) batch.delete(doc(f, `applications/x${i}`));
    for (let i = 0; i < 30; i++) batch.set(doc(f, `notifications/x${i}`), notification(`u${i}`));
    await assertSucceeds(batch.commit());
  });
});

describe('이미 탈퇴한 사람과의 새 채팅방', () => {
  const startChat = (f: Firestore, other: string) =>
    setDoc(doc(f, 'chatRooms/new'), {
      participants: [OTHER, other].sort(),
      participantNames: { [OTHER]: 'Bob', [other]: '사용자' },
      lastMessage: '',
      lastMessageAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    });

  it('상대의 users 문서가 없으면 만들 수 없다 (지운 uid가 다시 남지 않게)', async () => {
    await assertFails(startChat(db(OTHER), ME));
    await assertFails(startChat(db(OTHER), 'aaa')); // 정렬 순서가 반대인 경우
    await seed(`users/${ME}`, { displayName: '나야' });
    await seed('users/aaa', { displayName: '에이' });
    await assertSucceeds(startChat(db(OTHER), ME));
    await env.withSecurityRulesDisabled((ctx) =>
      deleteDoc(doc(ctx.firestore() as unknown as Firestore, 'chatRooms/new')),
    );
    await assertSucceeds(startChat(db(OTHER), 'aaa'));
  });
});

describe('탈퇴자가 있는 방과 알림', () => {
  beforeEach(async () => {
    await seed('chatRooms/gone', {
      participants: [OTHER, GONE],
      participantNames: { [OTHER]: 'Bob', [GONE]: '탈퇴한 사용자' },
      lastMessage: '마지막',
    });
    await seed('chatRooms/gone/messages/m1', { senderId: GONE, text: 'hi', readBy: [GONE] });
  });

  it('읽기, 읽음 처리, 나가기, 삭제는 된다', async () => {
    const f = db(OTHER);
    await assertSucceeds(getDoc(doc(f, 'chatRooms/gone')));
    await assertSucceeds(getDocs(collection(f, 'chatRooms/gone/messages')));
    await assertSucceeds(updateDoc(doc(f, 'chatRooms/gone/messages/m1'), { readBy: arrayUnion(OTHER) }));
    await assertSucceeds(updateDoc(doc(f, 'chatRooms/gone'), { [`leftAt.${OTHER}`]: serverTimestamp() }));
    await assertSucceeds(deleteDoc(doc(f, 'chatRooms/gone/messages/m1')));
    await assertSucceeds(deleteDoc(doc(f, 'chatRooms/gone')));
  });

  it('메시지를 보내거나 마지막 메시지를 바꿀 수 없다', async () => {
    const f = db(OTHER);
    await assertFails(addDoc(collection(f, 'chatRooms/gone/messages'), message(OTHER)));
    await assertFails(updateDoc(doc(f, 'chatRooms/gone'), { lastMessage: '바꿈' }));
    await assertFails(updateDoc(doc(f, 'chatRooms/gone'), { lastMessageAt: serverTimestamp() }));
  });

  it('탈퇴자에게 가는 알림은 만들 수 없다', async () => {
    await assertFails(addDoc(collection(db(OTHER), 'notifications'), notification(GONE)));
  });
});

describe('닉네임 예약어', () => {
  const create = (displayName: string) =>
    setDoc(doc(db('dave'), 'users/dave'), { uid: 'dave', displayName, provider: 'email' });
  const rename = (displayName: string) => updateDoc(doc(db(OTHER), 'users', OTHER), { displayName });

  it.each(['탈퇴한 사용자', '탈퇴한사용자', '탈 퇴한  사용자', '탈퇴한\u00A0사용자', '탈퇴한\u3000사용자'])(
    '%j로 가입하거나 바꿀 수 없다',
    async (name) => {
      await assertFails(create(name));
      await assertFails(rename(name));
    },
  );

  it('비슷하지만 다른 이름은 쓸 수 있다', async () => {
    await assertSucceeds(create('탈퇴한 사용자2'));
    await assertSucceeds(rename('사용자'));
  });

  // 아래 목록은 userRules.test.ts와 같은 입력이다. 클라이언트 판정(isValidDisplayName)과 규칙이 같아야 한다
  const expectRejected = async (name: string) => {
    expect(isValidDisplayName(name)).toBe(false);
    await assertFails(create(name));
    await assertFails(rename(name));
  };

  it.each(IGNORED_CODES.map((code) => [codeName(code), code] as const))('%s을 끼워도 쓸 수 없다', async (_, code) => {
    for (const name of reservedWith(code)) await expectRejected(name);
  });

  it('자모로 풀어 쓰거나 보이지 않는 문자와 섞어도 쓸 수 없다', async () => {
    for (const name of [...DECOMPOSED_RESERVED, ...MIXED_RESERVED]) await expectRejected(name);
  });

  it.each(ALLOWED_NAMES)('%j는 그대로 쓸 수 있다', async (name) => {
    expect(isValidDisplayName(name)).toBe(true);
    await assertSucceeds(create(name));
    await assertSucceeds(rename(name));
  });

  it('이미 저장된 닉네임은 같은 값으로 다시 쓸 수 있다', async () => {
    const name = reservedWith(0x3164)[0];
    await seed(`users/${OTHER}`, { uid: OTHER, displayName: name, provider: 'email' });
    await assertSucceeds(rename(name));
  });
});

// 에뮬레이터에서 탈퇴 작업을 실제 REST 호출로 검증한다 (npm run test:rules)
// 카카오, Firebase Auth, FCM 호출만 가짜로 바꾼다
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  Firestore,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';

const mocks = vi.hoisted(() => ({
  unlink: vi.fn<(id: string) => Promise<void>>(),
  deleteAuth: vi.fn<(uid: string) => Promise<void>>(),
  fcm: vi.fn<(message: unknown) => Promise<string>>(),
}));
vi.mock('../../src/lib/server/kakaoAdmin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/server/kakaoAdmin')>()),
  unlinkKakaoUser: mocks.unlink,
}));
vi.mock('../../src/lib/server/firebaseAuthAdmin', () => ({ deleteAuthUser: mocks.deleteAuth }));
vi.mock('../../src/lib/server/fcm', () => ({ sendFcmMessage: mocks.fcm }));

import {
  deleteAccountData,
  DeletionStepError,
  finishAccountDeletions,
} from '../../src/lib/server/accountDeletionJob';

let env: RulesTestEnvironment;
let errorSpy: ReturnType<typeof vi.spyOn>;

const A = 'kakao_987654321';
const NAME = '탈퇴한 사용자';
const now = new Date('2026-10-21T01:00:00Z'); // KST 10:00
const PAST = { date: '2026-10-20', time: '18:00' };
const FUTURE = { date: '2026-10-21', time: '18:00' };

async function withAdmin<T>(fn: (f: Firestore) => Promise<T>): Promise<T> {
  let out!: T;
  await env.withSecurityRulesDisabled(async (ctx) => {
    out = await fn(ctx.firestore() as unknown as Firestore);
  });
  return out;
}

type Data = Record<string, unknown>;
const seed = (path: string, data: Data) => withAdmin((f) => setDoc(doc(f, path), data));
const read = (path: string) => withAdmin(async (f) => (await getDoc(doc(f, path))).data());
const list = (path: string) =>
  withAdmin(async (f) =>
    Object.fromEntries((await getDocs(collection(f, path))).docs.map((d) => [d.id, d.data() as Data])),
  );

const run = (authTimeSec = Math.floor(Date.now() / 1000)) =>
  deleteAccountData(A, { authTimeSec, deadlineMs: Date.now() + 60_000, now });

const post = (authorId: string, extra: Data) => ({
  authorId,
  authorName: '이름',
  title: '풋살',
  needCount: 2,
  acceptedCount: 0,
  applicantIds: [],
  status: 'open',
  ...extra,
});
const application = (postId: string, applicantId: string, authorId: string, status: string) => ({
  postId,
  postTitle: '풋살',
  applicantId,
  applicantName: '이름',
  authorId,
  message: '저는 김아무개입니다',
  status,
});
const message = (senderId: string, readBy: string[]) => ({
  senderId,
  senderName: '이름',
  text: `${senderId === A ? 'A' : '상대'}의 말`,
  readBy,
  createdAt: new Date(1000),
});
const COLLECTIONS = [
  'users',
  'userConsents',
  'fcmTokens',
  'notifications',
  'recruitPosts',
  'applications',
  'chatRooms',
];

async function snapshotAll(): Promise<Record<string, Record<string, Data>>> {
  const out: Record<string, Record<string, Data>> = {};
  for (const name of COLLECTIONS) out[name] = await list(name);
  for (const roomId of ['ab', 'ac', 'gone', 'aleft']) {
    out[`messages/${roomId}`] = await list(`chatRooms/${roomId}/messages`);
  }
  return out;
}

async function seedAll() {
  await seed(`users/${A}`, { uid: A, displayName: '에이' });
  await seed('users/bob', { uid: 'bob', displayName: '밥' });
  await seed(`userConsents/${A}`, { terms: 'x' });
  await seed('fcmTokens/ta', { uid: A });
  await seed('fcmTokens/tb', { uid: 'bob' });

  await seed('recruitPosts/ownFuture', post(A, { ...FUTURE, applicantIds: ['bob', 'carol'], acceptedCount: 1 }));
  await seed('applications/of1', application('ownFuture', 'bob', A, 'pending'));
  await seed('applications/of2', application('ownFuture', 'carol', A, 'accepted'));
  await seed('applications/of3', application('ownFuture', 'dave', A, 'rejected'));
  await seed('recruitPosts/ownPast', post(A, { ...PAST, applicantIds: ['bob', 'carol'], acceptedCount: 1 }));
  await seed('applications/op1', application('ownPast', 'bob', A, 'pending'));
  await seed('applications/op2', application('ownPast', 'carol', A, 'accepted'));
  await seed('recruitPosts/ownPastEmpty', post(A, PAST));
  await seed('applications/orphan', application('deletedPost', 'bob', A, 'closed'));

  await seed(
    'recruitPosts/bFuture',
    post('bob', { ...FUTURE, applicantIds: ['carol', A], acceptedCount: 2, status: 'closed' }),
  );
  await seed('applications/bf', application('bFuture', A, 'bob', 'accepted'));
  // 거절된 뒤 다시 신청한 글: 신청 문서가 두 개다
  await seed('applications/bfOld', application('bFuture', A, 'bob', 'rejected'));
  await seed('recruitPosts/bPending', post('bob', { ...FUTURE, applicantIds: [A, 'carol'] }));
  await seed('applications/bp', application('bPending', A, 'bob', 'pending'));
  await seed('recruitPosts/bPast', post('bob', { ...PAST, applicantIds: [A, 'carol'], acceptedCount: 2 }));
  await seed('applications/bpast', application('bPast', A, 'bob', 'accepted'));
  await seed('recruitPosts/bRejected', post('bob', FUTURE));
  await seed('applications/brej', application('bRejected', A, 'bob', 'rejected'));
  // 신청 문서 없이 applicantIds에만 남은 글
  await seed('recruitPosts/bStray', post('bob', { ...PAST, applicantIds: [A] }));

  const room = (other: string, extra: Data = {}) => ({
    participants: [A, other].sort(),
    participantNames: { [A]: '에이', [other]: '상대' },
    lastMessage: '마지막 말',
    lastMessageAt: new Date(5000),
    ...extra,
  });
  await seed('chatRooms/ab', room('bob'));
  await seed('chatRooms/ab/messages/m1', message(A, [A, 'bob']));
  await seed('chatRooms/ab/messages/m2', message('bob', ['bob', A]));
  await seed('chatRooms/ab/messages/m3', message('bob', ['bob']));
  await seed('chatRooms/ac', room('carol', { leftAt: { carol: new Date(5000) } }));
  await seed('chatRooms/ac/messages/m1', message(A, [A]));
  await seed('chatRooms/ac/messages/m2', message('carol', ['carol']));
  await seed('chatRooms/gone', room('withdrawn_old'));
  await seed('chatRooms/gone/messages/m1', message('withdrawn_old', ['withdrawn_old']));
  // A만 나갔고 상대는 남아 있는 방
  await seed('chatRooms/aleft', room('dave', { leftAt: { [A]: new Date(5000), dave: new Date(1000) } }));
  await seed('chatRooms/aleft/messages/m1', message('dave', ['dave']));

  const noti = (recipientId: string, senderId: string) => ({
    recipientId,
    senderId,
    type: 'new_message',
    title: `${senderId === A ? '에이' : '상대'}님의 새 메시지`,
    isRead: false,
    createdAt: new Date(),
  });
  await seed('notifications/toA', noti(A, 'bob'));
  await seed('notifications/fromA', noti('bob', A));
  await seed('notifications/other', noti('bob', 'carol'));
}

beforeAll(async () => {
  process.env.FIREBASE_PROJECT_ID = 'demo-chatfutsal';
  vi.stubEnv('KAKAO_ADMIN_KEY', 'fake-admin-key');
  env = await initializeTestEnvironment({ projectId: 'demo-chatfutsal' });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await env?.cleanup();
});
beforeEach(async () => {
  mocks.unlink.mockReset().mockResolvedValue(undefined);
  mocks.deleteAuth.mockReset().mockResolvedValue(undefined);
  mocks.fcm.mockReset().mockResolvedValue('sent');
  errorSpy?.mockRestore();
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  await env.clearFirestore();
});

// 한 번에 끝낸 경우와 중간에 실패했다가 이어서 끝낸 경우가 모두 만족해야 하는 최종 상태
async function expectFinalState() {
  const all = await snapshotAll();
  expect(JSON.stringify(all)).not.toContain('987654321');
  expect(JSON.stringify(all)).not.toContain('에이');

  expect(Object.keys(all.users)).toEqual(['bob']);
  expect(all.userConsents).toEqual({});
  expect(Object.keys(all.fcmTokens)).toEqual(['tb']);

  // 본인 글
  const posts = all.recruitPosts;
  expect(posts.ownFuture).toBeUndefined();
  expect(posts.ownPastEmpty).toBeUndefined();
  const W = posts.ownPast.authorId as string;
  expect(W).toMatch(/^withdrawn_[A-Za-z0-9]{20}$/);
  expect(posts.ownPast).toMatchObject({
    authorName: NAME,
    status: 'closed',
    applicantIds: ['carol'],
    acceptedCount: 1,
  });
  const apps = all.applications;
  expect(apps.of1 ?? apps.of2 ?? apps.of3).toBeUndefined();
  expect(apps.op1).toMatchObject({ applicantId: 'bob', authorId: W, status: 'closed' });
  expect(apps.op2).toMatchObject({ applicantId: 'carol', authorId: W, status: 'accepted' });
  expect(apps.orphan).toMatchObject({ applicantId: 'bob', authorId: W });

  // 본인이 낸 신청
  expect(posts.bFuture).toMatchObject({ applicantIds: ['carol'], acceptedCount: 1, status: 'closed' });
  expect(apps.bf).toBeUndefined();
  const anonymized = { applicantId: W, applicantName: NAME, message: '', authorId: 'bob' };
  expect(apps.bfOld).toMatchObject({ ...anonymized, status: 'rejected' });
  expect(posts.bPending).toMatchObject({ applicantIds: ['carol'], acceptedCount: 0, status: 'open' });
  expect(apps.bp).toBeUndefined();
  expect(posts.bPast).toMatchObject({ applicantIds: [W, 'carol'], acceptedCount: 2 });
  expect(apps.bpast).toMatchObject({ ...anonymized, status: 'accepted' });
  expect(apps.brej).toMatchObject({ ...anonymized, status: 'rejected' });
  expect(posts.bStray.applicantIds).toEqual([W]);

  // 채팅
  expect(Object.keys(all.chatRooms).sort()).toEqual(['ab', 'aleft']);
  expect(all['messages/ac']).toEqual({});
  expect(all['messages/gone']).toEqual({});
  expect(all.chatRooms.ab).toMatchObject({
    participants: ['bob', W],
    participantNames: { bob: '상대', [W]: NAME },
    lastMessage: '마지막 말',
  });
  expect(all.chatRooms.ab.leftAt).toBeUndefined();
  expect(all.chatRooms.aleft.leftAt).toEqual({
    [W]: Timestamp.fromMillis(5000),
    dave: Timestamp.fromMillis(1000),
  });
  expect(all['messages/ab']).toMatchObject({
    m1: { senderId: W, senderName: NAME, text: 'A의 말', readBy: [W, 'bob'] },
    m2: { senderId: 'bob', senderName: '이름', text: '상대의 말', readBy: ['bob', W] },
    m3: { senderId: 'bob', readBy: ['bob'] },
  });

  // 알림
  const created = Object.entries(all.notifications).filter(([id]) => id !== 'other');
  expect(created.map(([, n]) => `${n.recipientId}:${n.type}:${n.link}`).sort()).toEqual([
    'bob:participant_withdrawn:/recruit/bFuture',
    'bob:recruit_closed:/recruit/ownPast',
    'bob:recruit_deleted:/',
    'carol:recruit_deleted:/',
  ]);
  for (const [id, n] of created) {
    expect(id).toMatch(/^wd[A-Za-z0-9]{18}$/);
    expect(n).toMatchObject({ body: '풋살', isRead: false });
    expect(n.senderId).toBeUndefined();
    expect(n.createdAt).toBeInstanceOf(Timestamp);
  }

  const marker = (await read(`accountDeletions/${A}`))!;
  expect(marker).toMatchObject({ withdrawnId: null, lockedAt: null });
  expect(marker.completedAt).toBeInstanceOf(Timestamp);
  return { all, W };
}

describe('deleteAccountData', () => {
  it('4장 표대로 정리하고 원래 uid를 어디에도 남기지 않는다', async () => {
    await seedAll();
    expect(await run()).toBe('completed');
    await expectFinalState();
    expect(mocks.unlink).toHaveBeenCalledWith('987654321');
    expect(mocks.deleteAuth).toHaveBeenCalledWith(A);
    // 푸시 토큰이 있는 bob에게 3건 (carol은 토큰이 없다)
    expect(mocks.fcm).toHaveBeenCalledTimes(3);
  });

  it('지울 데이터가 없는 계정도 성공한다', async () => {
    expect(await run()).toBe('completed');
    expect(mocks.deleteAuth).toHaveBeenCalledTimes(1);
  });

  it('탈퇴 전 세션이 다시 요청하면 아무것도 지우지 않고 완료로 답한다', async () => {
    await seedAll();
    const before = Math.floor(Date.now() / 1000) - 10;
    await run(before);
    await seed(`users/${A}`, { uid: A, displayName: '새 계정' });
    expect(await run(before)).toBe('completed');
    expect(await read(`users/${A}`)).toBeDefined();
    expect(mocks.deleteAuth).toHaveBeenCalledTimes(1);
  });

  it('다시 가입한 계정의 두 번째 탈퇴는 새 대체 ID를 쓴다', async () => {
    await seedAll();
    await run();
    const { W } = await expectFinalState();
    await seed('recruitPosts/second', post(A, { ...PAST, applicantIds: ['bob'], acceptedCount: 1 }));
    await seed('applications/second', application('second', 'bob', A, 'accepted'));
    expect(await run(Math.floor(Date.now() / 1000) + 5)).toBe('completed');
    const second = (await read('recruitPosts/second'))!.authorId;
    expect(second).toMatch(/^withdrawn_/);
    expect(second).not.toBe(W);
  });

  // 콜백의 no_account 정리 (docs/features/회원탈퇴.md 6-5): 로그인하면서 생긴 Auth 계정과 카카오 연결만 있다
  it('이전 완료 표시만 남고 데이터는 없는 uid가 완료 뒤 새로 로그인해 요청하면 카카오 연결과 Auth 계정을 지우고 완료 표시를 남긴다', async () => {
    const completedAt = new Date(Date.now() - 60_000);
    await seed(`accountDeletions/${A}`, {
      withdrawnId: null,
      requestedAt: completedAt,
      lockedAt: null,
      completedAt,
    });

    expect(await run()).toBe('completed');

    expect(mocks.unlink.mock.calls).toEqual([['987654321']]);
    expect(mocks.deleteAuth.mock.calls).toEqual([[A]]);
    const marker = (await read(`accountDeletions/${A}`))!;
    expect(marker).toMatchObject({ withdrawnId: null, lockedAt: null });
    expect(marker.completedAt.toMillis()).toBeGreaterThan(completedAt.getTime());
    expect(await read(`users/${A}`)).toBeUndefined();
  });
});

// n번째 커밋을 실패시키거나 직전에 다른 쓰기를 끼워 넣는다
function interceptCommits(handler: (body: string, index: number) => Promise<Response | void>) {
  const original = globalThis.fetch;
  let index = 0;
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).endsWith(':commit')) {
      const replaced = await handler(String(init?.body), index++);
      if (replaced) return replaced;
    }
    return original(input, init);
  });
  return { restore: () => spy.mockRestore(), count: () => index };
}
const serverError = () => new Response('{"error":{"status":"UNAVAILABLE"}}', { status: 503 });

describe('부분 실패와 재시도', () => {
  it('어느 커밋에서 끊겨도 다시 실행하면 한 번에 끝낸 것과 같은 결과가 된다', async () => {
    await seedAll();
    const counter = interceptCommits(async () => {});
    await run();
    const total = counter.count();
    counter.restore();
    expect(total).toBeGreaterThan(15);

    for (let failAt = 1; failAt < total; failAt++) {
      await env.clearFirestore();
      await seedAll();
      const broken = interceptCommits(async (body, i) => {
        // 푸시 발송 기록과 잠금 해제는 실패를 삼키므로 그 밖의 커밋이 끊긴 경우만 본다
        if (i === failAt && !body.includes('pushedAt')) return serverError();
      });
      const first = await run().catch((e) => e);
      broken.restore();
      if (first !== 'completed') {
        expect(first, `commit ${failAt}`).toBeInstanceOf(DeletionStepError);
        expect((await read(`accountDeletions/${A}`))!.lockedAt).toBeNull();
        expect(await run(), `commit ${failAt}`).toBe('completed');
      }
      await expectFinalState();
    }
  }, 120_000);

  it('실패하면 단계 이름을 알리고, 이어서 할 때 같은 대체 ID를 쓰며, 로그에 uid를 남기지 않는다', async () => {
    await seedAll();
    mocks.unlink.mockRejectedValueOnce(new Error(`실패 ${A} 987654321`));
    const error = await run().catch((e) => e);
    expect(error).toMatchObject({ step: 'kakao_unlink' });
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('987654321');

    const marker = (await read(`accountDeletions/${A}`))!;
    expect(marker).toMatchObject({ lockedAt: null, completedAt: null, withdrawnId: error.withdrawnId });
    expect(await run()).toBe('completed');
    expect((await expectFinalState()).W).toBe(error.withdrawnId);
  });

  it('방의 메시지를 처리하다 실패하면 방은 원래 uid로 남아 다시 찾을 수 있다', async () => {
    await seedAll();
    const broken = interceptCommits(async (body) => {
      if (body.includes('/chatRooms/ab') && body.includes('readBy') && !body.includes('senderName')) {
        return serverError();
      }
    });
    await expect(run()).rejects.toMatchObject({ step: 'chat_rooms' });
    broken.restore();
    expect((await read('chatRooms/ab'))!.participants).toContain(A);
    await run();
    await expectFinalState();
  });

  it('처리 중에 상대가 메시지를 보내면 방을 다시 읽어 새 메시지까지 유지한다', async () => {
    await seedAll();
    let sent = false;
    const racing = interceptCommits(async (body) => {
      if (sent || !body.includes('participantNames')) return;
      sent = true;
      await seed('chatRooms/ab/messages/late', message('bob', ['bob', A]));
      await withAdmin((f) => setDoc(doc(f, 'chatRooms/ab'), { lastMessage: '늦은 말' }, { merge: true }));
    });
    expect(await run()).toBe('completed');
    racing.restore();
    expect(sent).toBe(true);
    expect((await read('chatRooms/ab'))!.lastMessage).toBe('늦은 말');
    const late = (await read('chatRooms/ab/messages/late'))!;
    expect(JSON.stringify(late)).not.toContain('987654321');
  });

  it('작성자가 그 사이 대기 신청을 수락하면 수락 인원까지 다시 계산한다', async () => {
    await seed('recruitPosts/bPending', post('bob', { ...FUTURE, applicantIds: [A] }));
    await seed('applications/bp', application('bPending', A, 'bob', 'pending'));
    let accepted = false;
    const racing = interceptCommits(async (body) => {
      if (accepted || !body.includes('/applications/bp')) return;
      accepted = true;
      await withAdmin(async (f) => {
        const batch = writeBatch(f);
        batch.update(doc(f, 'applications/bp'), { status: 'accepted' });
        batch.update(doc(f, 'recruitPosts/bPending'), { acceptedCount: 1 });
        await batch.commit();
      });
    });
    expect(await run()).toBe('completed');
    racing.restore();
    expect(await read('recruitPosts/bPending')).toMatchObject({ acceptedCount: 0, applicantIds: [] });
    expect(Object.values(await list('notifications')).map((n) => n.type)).toEqual(['participant_withdrawn']);
  });

  it('신청이 500건을 넘는 글도 끊긴 뒤 이어서 끝내고 알림이 중복되지 않는다', async () => {
    const ids = Array.from({ length: 520 }, (_, i) => `u${i}`);
    await seed('recruitPosts/big', post(A, { ...PAST, applicantIds: ids }));
    await withAdmin(async (f) => {
      for (const part of [ids.slice(0, 400), ids.slice(400)]) {
        const batch = writeBatch(f);
        part.forEach((id) => batch.set(doc(f, `applications/${id}`), application('big', id, A, 'pending')));
        await batch.commit();
      }
    });
    // 신청 일부만 마감된 상태에서 끊는다
    let appCommits = 0;
    const broken = interceptCommits(async (body) => {
      if (body.includes('/applications/') && ++appCommits === 2) return serverError();
    });
    await expect(run()).rejects.toMatchObject({ step: 'own_posts' });
    broken.restore();
    expect((await read('recruitPosts/big'))!.authorId).toBe(A);

    expect(await run()).toBe('completed');
    const big = (await read('recruitPosts/big'))!;
    expect(big).toMatchObject({ status: 'closed', applicantIds: [], authorName: NAME });
    expect(Object.keys(await list('notifications'))).toHaveLength(520);
    const apps = Object.values(await list('applications'));
    expect(apps.every((a) => a.status === 'closed' && a.authorId === big.authorId)).toBe(true);
  }, 60_000);
});

describe('카카오 Admin Key가 없을 때', () => {
  beforeEach(() => vi.stubEnv('KAKAO_ADMIN_KEY', ''));
  afterEach(() => vi.stubEnv('KAKAO_ADMIN_KEY', 'fake-admin-key'));

  it('카카오 사용자는 아무것도 바꾸지 않고 멈춘다', async () => {
    await seedAll();
    const before = await snapshotAll();
    await expect(run()).rejects.toMatchObject({ name: 'KakaoAdminKeyMissingError' });
    expect(await snapshotAll()).toEqual(before);
    // 표시가 없어야 계속 서비스를 쓸 수 있다 (가드와 규칙이 탈퇴 중으로 보지 않는다)
    expect(await list('accountDeletions')).toEqual({});
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });

  it('이메일 사용자는 그대로 탈퇴한다', async () => {
    await seed('users/alice', { displayName: '앨리스' });
    const options = { authTimeSec: Math.floor(Date.now() / 1000), deadlineMs: Date.now() + 60_000, now };
    expect(await deleteAccountData('alice', options)).toBe('completed');
    expect(await read('users/alice')).toBeUndefined();
  });

  it('크론도 멈춘 카카오 탈퇴를 더 지우지 않고, 이메일 탈퇴는 끝낸다', async () => {
    const requestedAt = new Date(Date.now() - 2 * 3600_000);
    const stuck = { withdrawnId: 'withdrawn_x', requestedAt, lockedAt: null, completedAt: null };
    await seed(`accountDeletions/${A}`, stuck);
    await seed('accountDeletions/alice', stuck);
    await seed(`users/${A}`, { displayName: '에이' });
    expect(await finishAccountDeletions(Date.now() + 200_000)).toMatchObject({ finished: 1, failed: 1 });
    expect(await read(`users/${A}`)).toBeDefined();
    expect(JSON.stringify(errorSpy.mock.calls)).toContain('KAKAO_ADMIN_KEY');
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('987654321');
  });
});

describe('정리 중에 생긴 데이터', () => {
  it('채팅방을 정리한 뒤 다른 사람이 새 방을 만들어도 원래 uid가 남지 않는다', async () => {
    await seed(`users/${A}`, { displayName: '에이' });
    let created = false;
    const racing = interceptCommits(async (body) => {
      if (created || !body.includes('/userConsents/')) return;
      created = true;
      await seed('chatRooms/late', {
        participants: ['bob', A],
        participantNames: { bob: '밥', [A]: '에이' },
        lastMessage: '',
        lastMessageAt: new Date(),
      });
    });
    expect(await run()).toBe('completed');
    racing.restore();
    expect(created).toBe(true);
    expect(JSON.stringify(await list('chatRooms'))).not.toContain('987654321');
  });

  it('일정을 알 수 없는 예전 글의 수락 기록은 지우지 않는다', async () => {
    await seed('recruitPosts/legacy', post('bob', { applicantIds: [A], acceptedCount: 1 }));
    await seed('applications/legacy', application('legacy', A, 'bob', 'accepted'));
    await run();
    const { applicantIds, acceptedCount } = (await read('recruitPosts/legacy'))!;
    expect(acceptedCount).toBe(1);
    expect(applicantIds).toEqual([expect.stringMatching(/^withdrawn_/)]);
    expect(await read('applications/legacy')).toMatchObject({ applicantName: NAME, status: 'accepted' });
  });
});

describe('잠금', () => {
  const locked = (lockedAt: Date | null, requestedAt = new Date()) =>
    seed(`accountDeletions/${A}`, { withdrawnId: 'withdrawn_same', requestedAt, lockedAt, completedAt: null });
  const request = () =>
    deleteAccountData(A, {
      authTimeSec: Math.floor(Date.now() / 1000),
      deadlineMs: Date.now() + 60_000,
    });

  it('다른 요청이 처리 중이면 in_progress', async () => {
    await locked(new Date());
    expect(await request()).toBe('in_progress');
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });

  it('동시에 처음 요청하면 하나만 처리한다', async () => {
    const results = await Promise.all([request(), request()]);
    expect(results.sort()).toEqual(['completed', 'in_progress']);
    expect(mocks.deleteAuth).toHaveBeenCalledTimes(1);
  });

  it('기한이 지난 잠금을 동시에 넘겨받으려 하면 하나만 성공한다', async () => {
    await locked(new Date(Date.now() - 3 * 60_000));
    const results = await Promise.all([request(), request()]);
    expect(results.sort()).toEqual(['completed', 'in_progress']);
  });

  it('처리 중에 잠금을 빼앗기면 멈추고 새 잠금을 건드리지 않는다', async () => {
    const stolen = new Date(Date.now() + 1000);
    mocks.unlink.mockImplementationOnce(() => locked(stolen));
    expect(await request()).toBe('in_progress');
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
    expect((await read(`accountDeletions/${A}`))!.lockedAt.toMillis()).toBe(stolen.getTime());
  });

  it('시간 예산을 넘기면 잠금을 풀고 멈춘다', async () => {
    await seedAll();
    await expect(
      deleteAccountData(A, { authTimeSec: Date.now() / 1000, deadlineMs: Date.now() - 1, now }),
    ).rejects.toBeInstanceOf(DeletionStepError);
    expect((await read(`accountDeletions/${A}`))!.lockedAt).toBeNull();
    expect(mocks.deleteAuth).not.toHaveBeenCalled();
  });
});

describe('finishAccountDeletions', () => {
  const HOUR = 3600_000;
  const ago = (ms: number) => new Date(Date.now() - ms);
  const marker = (uid: string, data: Data) =>
    seed(`accountDeletions/${uid}`, { withdrawnId: null, lockedAt: null, completedAt: null, ...data });

  it('오래된 완료 표시를 지우고 멈춘 탈퇴를 이어서 끝낸다', async () => {
    await marker('done_old', { requestedAt: ago(4 * HOUR), completedAt: ago(3 * HOUR) });
    await marker('done_new', { requestedAt: ago(2 * HOUR), completedAt: ago(HOUR) });
    await marker('stuck', { requestedAt: ago(2 * HOUR), withdrawnId: 'withdrawn_stuck' });
    await marker('recent', { requestedAt: ago(HOUR / 2), withdrawnId: 'withdrawn_recent' });
    await marker('busy', { requestedAt: ago(2 * HOUR), withdrawnId: 'withdrawn_busy', lockedAt: new Date() });
    await seed('users/stuck', { displayName: '멈춤' });
    await seed('users/recent', { displayName: '최근' });

    expect(await finishAccountDeletions(Date.now() + 200_000)).toEqual({
      removedMarkers: 1,
      finished: 1,
      failed: 0,
      skipped: 1,
    });
    expect(Object.keys(await list('accountDeletions')).sort()).toEqual(['busy', 'done_new', 'recent', 'stuck']);
    expect(Object.keys(await list('users'))).toEqual(['recent']);
    expect((await read('accountDeletions/stuck'))!.completedAt).toBeInstanceOf(Timestamp);
    // 이메일 계정은 카카오 연결 끊기를 부르지 않는다
    expect(mocks.unlink).not.toHaveBeenCalled();
  });

  it('한 사람이 실패해도 다음 사람을 처리하고, 남은 시간이 1분보다 적으면 시작하지 않는다', async () => {
    await marker('s1', { requestedAt: ago(2 * HOUR), withdrawnId: 'withdrawn_1' });
    await marker('s2', { requestedAt: ago(2 * HOUR), withdrawnId: 'withdrawn_2' });
    expect(await finishAccountDeletions(Date.now() + 30_000)).toMatchObject({ finished: 0, skipped: 2 });
    mocks.deleteAuth.mockRejectedValueOnce(new Error('권한 없음'));
    expect(await finishAccountDeletions(Date.now() + 200_000)).toMatchObject({ finished: 1, failed: 1 });
  });
});

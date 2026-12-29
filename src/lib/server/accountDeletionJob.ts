// 회원 탈퇴 작업 (docs/features/회원탈퇴.md 4장, 5-3, 7장)
//
// 모든 단계는 "원래 uid로 남은 문서만 찾아서" 처리하므로 몇 번을 다시 실행해도 결과가 같다.
// 그러려면 찾는 데 쓰는 문서를 마지막에 바꿔야 한다: 메시지 → 방, 신청 → 모집글.
// 로그와 오류에는 원래 uid 대신 대체 ID(withdrawnId)만 남긴다.
import { isLoginAfterDeletion } from "../services/accountRules";
import { applicantsToNotifyOnDelete } from "../services/applicationRules";
import { isWithdrawnUid, WITHDRAWN_NAME } from "../services/userRules";
import type { Application, NotificationType } from "../../types";
import {
  anonymizeChatRoom,
  classifyOwnApplication,
  classifyOwnPost,
  kakaoUserId,
  MatchSchedule,
  newWithdrawnId,
  redactUid,
  replaceInArray,
  shouldDeleteChatRoom,
  withdrawalNotificationId,
} from "./accountDeletion";
import { deleteAuthUser } from "./firebaseAuthAdmin";
import {
  autoId,
  COMMIT_LIMIT,
  commitAtomic,
  commitWriteGroups,
  commitWrites,
  documentPath,
  encodeFields,
  FirestoreRequestError,
  FirestoreValue,
  getDocuments,
  listCollection,
  queryCollection,
  RestDocument,
  RestWrite,
} from "./firestoreRest";
import { kakaoAdminKey, unlinkKakaoUser } from "./kakaoAdmin";
import { sendPushForNotifications } from "./pushJob";

// 처리하던 요청이 죽었다고 보고 잠금을 넘겨받는 시간 (API 함수 제한 60초의 두 배)
export const LOCK_TTL_MS = 2 * 60 * 1000;
const LOCK_REFRESH_MS = 30 * 1000;
const MAX_STEP_ATTEMPTS = 3;
const PAGE_SIZE = COMMIT_LIMIT;

// 완료 표시 보관 시간 (ID 토큰 최대 유효 시간 1시간의 두 배)
export const COMPLETED_MARKER_TTL_MS = 2 * 60 * 60 * 1000;
// 끝나지 않은 탈퇴를 크론이 이어받기까지 기다리는 시간
export const RESUME_AFTER_MS = 60 * 60 * 1000;
const RESUME_BUDGET_MS = 50 * 1000;
const RESUME_MIN_REMAINING_MS = 60 * 1000;

const serverTime = (fieldPath: string) => ({ fieldPath, setToServerValue: "REQUEST_TIME" });

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** 중간 단계 실패. 다시 요청하면 남은 부분부터 이어서 처리된다 */
export class DeletionStepError extends Error {
  constructor(
    readonly step: string,
    readonly withdrawnId: string,
    message: string,
  ) {
    super(message);
    this.name = "DeletionStepError";
  }
}

// 다른 요청이 잠금을 넘겨받았다. 즉시 멈추고 잠금은 건드리지 않는다
class LockLostError extends Error {}
// 시간 예산을 다 썼다. 잠금을 풀고 다음 실행에 넘긴다
class BudgetExceededError extends Error {}

const isConflict = (error: unknown): boolean =>
  error instanceof FirestoreRequestError && error.isWriteConflict;

// ===== 잠금 (accountDeletions/{uid}, 7-2) =====

interface DeletionLock {
  uid: string;
  withdrawnId: string;
  // 마지막으로 쓴 시점의 updateTime. 다음 쓰기의 사전 조건이다
  updateTime: string;
  refreshedAt: number;
}

type AcquireResult =
  | { status: "acquired"; lock: DeletionLock }
  | { status: "in_progress" }
  | { status: "already_completed" };

const deletionPath = (uid: string) => documentPath("accountDeletions", uid);

async function writeLock(
  uid: string,
  withdrawnId: string,
  fields: Record<string, FirestoreValue>,
  timestamps: string[],
  currentDocument: { exists: false } | { updateTime: string },
): Promise<AcquireResult> {
  try {
    const [updateTime] = await commitAtomic([
      {
        update: { name: deletionPath(uid), fields: encodeFields(fields) },
        updateMask: { fieldPaths: Object.keys(fields) },
        updateTransforms: timestamps.map(serverTime),
        currentDocument,
      },
    ]);
    return {
      status: "acquired",
      lock: { uid, withdrawnId, updateTime: updateTime!, refreshedAt: Date.now() },
    };
  } catch (error) {
    // 같은 순간에 다른 요청이 먼저 가져갔다
    if (isConflict(error)) return { status: "in_progress" };
    throw error;
  }
}

function takeLock(doc: RestDocument, now: Date): Promise<AcquireResult> | AcquireResult {
  const { lockedAt, withdrawnId } = doc.data;
  if (lockedAt instanceof Date && now.getTime() - lockedAt.getTime() <= LOCK_TTL_MS) {
    return { status: "in_progress" };
  }
  // 다시 시도할 때도 같은 대체 ID를 써야 한 사람의 기록이 둘로 갈라지지 않는다
  const id = typeof withdrawnId === "string" ? withdrawnId : newWithdrawnId(autoId());
  return writeLock(doc.id, id, { withdrawnId: id }, ["lockedAt"], { updateTime: doc.updateTime! });
}

async function acquireLock(uid: string, authTimeSec: number, now: Date): Promise<AcquireResult> {
  const [doc] = await getDocuments([deletionPath(uid)]);
  const fresh = newWithdrawnId(autoId());

  if (!doc) {
    return writeLock(uid, fresh, { withdrawnId: fresh, completedAt: null }, ["requestedAt", "lockedAt"], {
      exists: false,
    });
  }

  const { completedAt } = doc.data;
  if (completedAt instanceof Date) {
    // 탈퇴 전에 로그인한 세션의 늦은 재요청이다. 새 탈퇴로 처리하면
    // 그 사이 같은 카카오 계정으로 다시 가입한 새 계정을 지우게 된다
    if (!isLoginAfterDeletion(authTimeSec, completedAt.getTime())) return { status: "already_completed" };
    // 다시 가입한 계정의 두 번째 탈퇴. 서로 다른 계정이므로 대체 ID도 새로 발급한다
    return writeLock(uid, fresh, { withdrawnId: fresh, completedAt: null }, ["requestedAt", "lockedAt"], {
      updateTime: doc.updateTime!,
    });
  }

  return takeLock(doc, now);
}

async function refreshLock(lock: DeletionLock): Promise<void> {
  const result = await writeLock(lock.uid, lock.withdrawnId, { withdrawnId: lock.withdrawnId }, ["lockedAt"], {
    updateTime: lock.updateTime,
  });
  if (result.status !== "acquired") throw new LockLostError();
  lock.updateTime = result.lock.updateTime;
  lock.refreshedAt = result.lock.refreshedAt;
}

// 실패해도 LOCK_TTL_MS 뒤에 다른 요청이 넘겨받는다
async function releaseLock(lock: DeletionLock): Promise<void> {
  await writeLock(lock.uid, lock.withdrawnId, { lockedAt: null }, [], {
    updateTime: lock.updateTime,
  }).catch(() => console.error(`탈퇴 잠금 해제 실패 (${lock.withdrawnId})`));
}

// ===== 처리 단계 =====

interface DeletionContext {
  uid: string;
  withdrawnId: string;
  now: Date;
  /** 커밋 사이마다 부른다. 잠금이 오래됐으면 갱신하고, 시간 예산을 넘겼으면 멈춘다 */
  checkpoint: () => Promise<void>;
}

interface NewNotification {
  recipientId: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string;
}

const strings = (value: FirestoreValue | undefined): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const text = (value: FirestoreValue | undefined): string => (typeof value === "string" ? value : "");
const scheduleOf = (post: RestDocument): MatchSchedule => ({
  date: text(post.data.date),
  time: text(post.data.time),
});

function updateWrite(
  name: string,
  fields: Record<string, FirestoreValue>,
  currentDocument: { exists: true } | { updateTime: string },
  updateTransforms: unknown[] = [],
): RestWrite {
  return {
    update: { name, fields: encodeFields(fields) },
    updateMask: { fieldPaths: Object.keys(fields) },
    ...(updateTransforms.length > 0 && { updateTransforms }),
    currentDocument,
  };
}

const deleteExisting = (name: string): RestWrite => ({ delete: name, currentDocument: { exists: true } });

// 앞선 시도가 이미 만든 알림은 빼고 쓰기를 만든다. 묶음에 이미 있는 알림이 하나라도 섞이면
// exists: false 조건 때문에 묶음 전체가 매번 실패하기 때문이다
async function notificationWrites(
  ctx: DeletionContext,
  postId: string,
  notifications: NewNotification[],
): Promise<{ id: string; write: RestWrite }[]> {
  const candidates = notifications
    .filter((n) => n.recipientId && n.recipientId !== ctx.uid && !isWithdrawnUid(n.recipientId))
    .map((n) => ({ ...n, id: withdrawalNotificationId(ctx.withdrawnId, postId, n.recipientId) }));
  const existing = new Set(
    (await getDocuments(candidates.map((n) => documentPath("notifications", n.id)))).map((d) => d.id),
  );
  return candidates
    .filter((n) => !existing.has(n.id))
    .map(({ id, recipientId, type, title, body, link }) => ({
      id,
      write: {
        update: {
          name: documentPath("notifications", id),
          fields: encodeFields({ recipientId, type, title, body, link, isRead: false }),
        },
        updateTransforms: [serverTime("createdAt")],
        currentDocument: { exists: false },
      },
    }));
}

// 인앱 알림은 이미 저장됐으므로 푸시 실패가 탈퇴를 막지 않게 한다
async function push(ctx: DeletionContext, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await sendPushForNotifications(ids, null).catch(() =>
    console.error(`탈퇴 알림 푸시 실패 (${ctx.withdrawnId})`),
  );
}

/**
 * 모집글 하나와 딸린 신청·알림을 한 커밋으로 반영하고 바로 푸시한다.
 * 500개를 넘으면 알림 → 신청 → 글 순서로 나눈다. 글이 남아 있는 동안은 재시도 때 다시 찾을 수 있다.
 */
async function commitPostGroup(
  ctx: DeletionContext,
  postId: string,
  group: { notifications: NewNotification[]; applications: RestWrite[]; post: RestWrite[] },
): Promise<void> {
  const notifications = await notificationWrites(ctx, postId, group.notifications);
  const writes = [...group.applications, ...notifications.map((n) => n.write), ...group.post];

  if (writes.length <= COMMIT_LIMIT) {
    await commitWriteGroups([writes]);
    await push(ctx, notifications.map((n) => n.id));
    return;
  }

  for (const part of chunk(notifications, COMMIT_LIMIT)) {
    await commitAtomic(part.map((n) => n.write));
    await push(ctx, part.map((n) => n.id));
    await ctx.checkpoint();
  }
  for (const part of chunk(group.applications, COMMIT_LIMIT)) {
    await commitAtomic(part);
    await ctx.checkpoint();
  }
  await commitAtomic(group.post);
}

async function processOwnPost(ctx: DeletionContext, post: RestDocument): Promise<void> {
  const apps = await queryCollection("applications", [{ field: "postId", op: "EQUAL", value: post.id }]);
  const kind = classifyOwnPost(scheduleOf(post), apps.length > 0, ctx.now);
  // 조회한 뒤 새 신청·수락·취소가 있었으면 글의 applicantIds가 바뀌므로 updateTime으로 알 수 있다
  const unchanged = { updateTime: post.updateTime! };
  const title = text(post.data.title);

  if (kind !== "anonymize") {
    const recipients = applicantsToNotifyOnDelete(
      apps.map((app) => app.data as unknown as Pick<Application, "applicantId" | "status">),
    );
    await commitPostGroup(ctx, post.id, {
      notifications: recipients.map((recipientId) => ({
        recipientId,
        type: "recruit_deleted",
        title: "모집이 취소되었어요",
        body: title,
        link: "/",
      })),
      applications: apps.map((app) => deleteExisting(app.name)),
      post: [{ delete: post.name, currentDocument: unchanged }],
    });
    return;
  }

  // 경기가 끝난 글: 작성자만 익명화하고, 남은 대기 신청은 expiredPostsJob과 같은 결과로 마감한다
  const pending = apps.filter((app) => app.data.status === "pending");
  // 신청 문서가 있는데 수락 상태가 아니면 applicantIds에서 뺀다. 대기 신청만 보면,
  // 신청만 먼저 마감되고 끊긴 시도를 이어받을 때 이미 마감된 신청자를 빠뜨린다
  const accepted = new Set(
    apps.filter((app) => app.data.status === "accepted").map((app) => app.data.applicantId),
  );
  const removable = new Set(
    apps.map((app) => app.data.applicantId).filter((id) => !accepted.has(id)),
  );
  const applicantIds = strings(post.data.applicantIds);

  await commitPostGroup(ctx, post.id, {
    notifications: applicantsToNotifyOnDelete(
      pending.map((app) => app.data as unknown as Pick<Application, "applicantId" | "status">),
    ).map((recipientId) => ({
      recipientId,
      type: "recruit_closed",
      title: "모집이 마감되었어요",
      body: title,
      link: `/recruit/${post.id}`,
    })),
    applications: apps.map((app) =>
      app.data.status === "pending"
        ? updateWrite(app.name, { authorId: ctx.withdrawnId, status: "closed" }, { exists: true }, [
            serverTime("updatedAt"),
          ])
        : updateWrite(app.name, { authorId: ctx.withdrawnId }, { exists: true }),
    ),
    post: [
      updateWrite(
        post.name,
        {
          authorId: ctx.withdrawnId,
          authorName: WITHDRAWN_NAME,
          status: "closed",
          ...(applicantIds.some((id) => removable.has(id)) && {
            applicantIds: applicantIds.filter((id) => !removable.has(id)),
          }),
        },
        unchanged,
        [serverTime("updatedAt")],
      ),
    ],
  });
}

// 4-1. 본인 글
async function processOwnPosts(ctx: DeletionContext): Promise<void> {
  const posts = await queryCollection("recruitPosts", [
    { field: "authorId", op: "EQUAL", value: ctx.uid },
  ]);
  for (const post of posts) {
    await processOwnPost(ctx, post);
    await ctx.checkpoint();
  }

  // 글은 지워졌는데 신청 문서만 남은 경우(예전 삭제가 중간에 끊김) 원래 uid가 남지 않게 한다
  const orphans = await queryCollection(
    "applications",
    [{ field: "authorId", op: "EQUAL", value: ctx.uid }],
    { select: [] },
  );
  await commitWrites(
    orphans.map((app) => updateWrite(app.name, { authorId: ctx.withdrawnId }, { exists: true })),
  );
}

async function processApplicationsToPost(
  ctx: DeletionContext,
  postId: string,
  post: RestDocument | undefined,
  apps: RestDocument[],
): Promise<void> {
  const schedule = post ? scheduleOf(post) : null;
  let acceptedDeleted = 0;
  let anyDeleted = false;

  const applications = apps.map((app): RestWrite => {
    const kind = classifyOwnApplication({ status: app.data.status }, schedule, ctx.now);
    if (kind === "anonymize") {
      return updateWrite(
        app.name,
        { applicantId: ctx.withdrawnId, applicantName: WITHDRAWN_NAME, message: "" },
        // 대기 신청이 그 사이 처리됐으면 분류가 달라지므로 읽은 시점 그대로일 때만 쓴다
        { updateTime: app.updateTime! },
      );
    }
    anyDeleted = true;
    if (kind === "delete_accepted") acceptedDeleted++;
    return { delete: app.name, currentDocument: { updateTime: app.updateTime! } };
  });

  const postWrites: RestWrite[] = [];
  if (post) {
    const applicantIds = strings(post.data.applicantIds);
    // 어긋난 데이터라도 음수가 되지 않게 한다. 글의 updateTime이 조건이라 읽은 값과 같다
    const decrement = Math.min(acceptedDeleted, Number(post.data.acceptedCount) || 0);
    if (applicantIds.includes(ctx.uid) || decrement > 0) {
      postWrites.push(
        updateWrite(
          post.name,
          {
            applicantIds: anyDeleted
              ? applicantIds.filter((id) => id !== ctx.uid)
              : replaceInArray(applicantIds, ctx.uid, ctx.withdrawnId),
          },
          { updateTime: post.updateTime! },
          decrement > 0 ? [{ fieldPath: "acceptedCount", increment: { integerValue: String(-decrement) } }] : [],
        ),
      );
    }
  }

  await commitPostGroup(ctx, postId, {
    notifications:
      post && acceptedDeleted > 0
        ? [
            {
              recipientId: text(post.data.authorId),
              type: "participant_withdrawn",
              title: "참가자가 탈퇴했어요",
              body: text(post.data.title),
              link: `/recruit/${postId}`,
            },
          ]
        : [],
    applications,
    post: postWrites,
  });
}

// 4-2. 본인이 낸 신청. 신청 문서와 어긋난 글도 빠뜨리지 않게 applicantIds로도 찾는다
async function processOwnApplications(ctx: DeletionContext): Promise<void> {
  const [apps, listedPosts] = await Promise.all([
    queryCollection("applications", [{ field: "applicantId", op: "EQUAL", value: ctx.uid }]),
    queryCollection("recruitPosts", [{ field: "applicantIds", op: "ARRAY_CONTAINS", value: ctx.uid }]),
  ]);

  const posts = new Map(listedPosts.map((post) => [post.id, post]));
  // 거절된 뒤 다시 신청할 수 있어 한 글에 신청 문서가 여러 개일 수 있다
  const appsByPost = new Map<string, RestDocument[]>(listedPosts.map((post) => [post.id, []]));
  for (const app of apps) {
    const postId = text(app.data.postId);
    appsByPost.set(postId, [...(appsByPost.get(postId) ?? []), app]);
  }

  const missing = [...appsByPost.keys()].filter((id) => id && !posts.has(id));
  for (const post of await getDocuments(missing.map((id) => documentPath("recruitPosts", id)))) {
    posts.set(post.id, post);
  }

  for (const [postId, postApps] of appsByPost) {
    await processApplicationsToPost(ctx, postId, posts.get(postId), postApps);
    await ctx.checkpoint();
  }
}

async function deleteMatching(
  ctx: DeletionContext,
  collection: string,
  field: string | null,
  parent?: string,
): Promise<void> {
  for (;;) {
    const docs = await queryCollection(
      collection,
      field ? [{ field, op: "EQUAL", value: ctx.uid }] : [],
      { limit: PAGE_SIZE, select: [], parent },
    );
    if (docs.length === 0) return;
    await commitWrites(docs.map((doc) => ({ delete: doc.name })));
    await ctx.checkpoint();
  }
}

async function anonymizeMessages(ctx: DeletionContext, parent: string): Promise<void> {
  const filters = [
    { field: "senderId", op: "EQUAL", value: ctx.uid },
    { field: "readBy", op: "ARRAY_CONTAINS", value: ctx.uid },
  ] as const;

  for (const filter of filters) {
    for (;;) {
      const messages = await queryCollection("messages", [filter], {
        limit: PAGE_SIZE,
        select: ["senderId", "readBy"],
        parent,
      });
      if (messages.length === 0) break;
      await commitWrites(
        messages.map((message) => {
          const readBy = strings(message.data.readBy);
          return updateWrite(
            message.name,
            {
              ...(message.data.senderId === ctx.uid && {
                senderId: ctx.withdrawnId,
                senderName: WITHDRAWN_NAME,
              }),
              ...(readBy.includes(ctx.uid) && {
                readBy: replaceInArray(readBy, ctx.uid, ctx.withdrawnId),
              }),
            },
            { updateTime: message.updateTime! },
          );
        }),
      );
      await ctx.checkpoint();
    }
  }
}

// 4-3. 채팅방 하나. 메시지를 모두 처리한 뒤 마지막에 방을 바꾼다
async function processChatRoom(ctx: DeletionContext, name: string): Promise<void> {
  const [room] = await getDocuments([name]);
  if (!room) return;
  const participants = strings(room.data.participants);
  if (!participants.includes(ctx.uid)) return;

  const parent = `chatRooms/${room.id}`;
  const leftAt = room.data.leftAt as Record<string, Date> | undefined;
  const lastMessageAt = room.data.lastMessageAt instanceof Date ? room.data.lastMessageAt : new Date(0);
  // 그 사이 상대가 메시지를 보냈으면 방이 바뀌어 이 조건이 실패하고, 방을 다시 읽어 판단한다
  const unchanged = { updateTime: room.updateTime! };

  if (shouldDeleteChatRoom({ participants, leftAt, lastMessageAt }, ctx.uid)) {
    await deleteMatching(ctx, "messages", null, parent);
    await commitAtomic([{ delete: room.name, currentDocument: unchanged }]);
    return;
  }

  await anonymizeMessages(ctx, parent);
  const next = anonymizeChatRoom(
    {
      participants,
      participantNames: room.data.participantNames as Record<string, string> | undefined,
      leftAt,
    },
    ctx.uid,
    ctx.withdrawnId,
  );
  await commitAtomic([
    updateWrite(room.name, next as unknown as Record<string, FirestoreValue>, unchanged),
  ]);
}

// 사전 조건이 맞지 않으면 그 문서만 고치지 않고 단계를 처음부터 다시 조회해 실행한다
async function withConflictRetry(run: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isConflict(error) || attempt >= MAX_STEP_ATTEMPTS) throw error;
    }
  }
}

async function processChatRooms(ctx: DeletionContext): Promise<void> {
  const rooms = await queryCollection(
    "chatRooms",
    [{ field: "participants", op: "ARRAY_CONTAINS", value: ctx.uid }],
    { select: [] },
  );
  for (const room of rooms) {
    await withConflictRetry(() => processChatRoom(ctx, room.name));
    await ctx.checkpoint();
  }
}

// 4-4. 본인만 쓰는 데이터와 닉네임이 들어 있는 보낸 알림
async function deletePrivateData(ctx: DeletionContext): Promise<void> {
  await deleteMatching(ctx, "notifications", "recipientId");
  await deleteMatching(ctx, "notifications", "senderId");
  await deleteMatching(ctx, "fcmTokens", "uid");
  // 가입 동의 기록(docs/features/가입동의.md). 아직 문서가 없어도 삭제는 성공한다
  await commitWrites([{ delete: documentPath("userConsents", ctx.uid) }]);
}

// 순서의 이유는 docs/features/회원탈퇴.md 5-3. users 문서와 Auth 계정은 뒤에 두어 실패해도 다시 요청할 수 있게 한다
const STEPS: { name: string; run: (ctx: DeletionContext) => Promise<void> }[] = [
  { name: "own_posts", run: (ctx) => withConflictRetry(() => processOwnPosts(ctx)) },
  { name: "own_applications", run: (ctx) => withConflictRetry(() => processOwnApplications(ctx)) },
  { name: "chat_rooms", run: processChatRooms },
  { name: "private_data", run: (ctx) => withConflictRetry(() => deletePrivateData(ctx)) },
  {
    name: "user",
    run: async (ctx) => {
      await commitWrites([{ delete: documentPath("users", ctx.uid) }]);
      // 채팅방을 정리한 뒤 다른 사람이 이 uid와 새 방을 만들었을 수 있다.
      // users 문서가 없어진 뒤에는 보안 규칙이 새 방을 거부하므로 여기서 한 번 더 보면 남지 않는다
      await processChatRooms(ctx);
    },
  },
  {
    name: "kakao_unlink",
    run: async (ctx) => {
      const kakaoId = kakaoUserId(ctx.uid);
      if (kakaoId) await unlinkKakaoUser(kakaoId);
    },
  },
  { name: "auth_user", run: (ctx) => deleteAuthUser(ctx.uid) },
];

// 연결 끊기는 뒤쪽 단계라, 설정이 빠졌으면 데이터를 다 지운 뒤에야 멈춘다. 되돌릴 수 없으므로 시작하기 전에 확인한다
function assertCanFinish(uid: string): void {
  if (kakaoUserId(uid)) kakaoAdminKey();
}

async function runDeletion(
  lock: DeletionLock,
  now: Date,
  deadlineMs: number,
): Promise<"completed" | "in_progress"> {
  const ctx: DeletionContext = {
    uid: lock.uid,
    withdrawnId: lock.withdrawnId,
    now,
    checkpoint: async () => {
      if (Date.now() >= deadlineMs) throw new BudgetExceededError("시간 예산을 넘었습니다");
      if (Date.now() - lock.refreshedAt >= LOCK_REFRESH_MS) await refreshLock(lock);
    },
  };

  let step = "";
  try {
    for (const { name, run } of STEPS) {
      step = name;
      if (Date.now() >= deadlineMs) throw new BudgetExceededError("시간 예산을 넘었습니다");
      await run(ctx);
      await refreshLock(lock);
    }
    step = "complete";
    // uid와 대체 ID의 대응을 지우고 완료 표시만 남긴다. 문서는 크론이 지운다 (7-4)
    const done = await writeLock(
      lock.uid,
      lock.withdrawnId,
      { withdrawnId: null, lockedAt: null },
      ["completedAt"],
      { updateTime: lock.updateTime },
    );
    return done.status === "acquired" ? "completed" : "in_progress";
  } catch (error) {
    if (error instanceof LockLostError) return "in_progress";
    await releaseLock(lock);
    const reason = redactUid(error instanceof Error ? error.message : String(error), lock.uid);
    console.error(`회원 탈퇴 중단 (${lock.withdrawnId}, ${step}):`, reason);
    throw new DeletionStepError(step, lock.withdrawnId, reason);
  }
}

/**
 * 탈퇴를 시작하거나 이어서 처리한다. 중간 단계가 실패하면 잠금을 풀고 DeletionStepError를 던진다.
 * 카카오 설정이 없으면 잠금도 만들지 않고 KakaoAdminKeyMissingError를 던진다.
 * in_progress: 다른 요청이 처리 중이다. completed: 모두 끝났다 (탈퇴 전 세션의 재요청 포함).
 */
export async function deleteAccountData(
  uid: string,
  { authTimeSec, deadlineMs, now = new Date() }: { authTimeSec: number; deadlineMs: number; now?: Date },
): Promise<"completed" | "in_progress"> {
  assertCanFinish(uid);
  const acquired = await acquireLock(uid, authTimeSec, now);
  if (acquired.status === "already_completed") return "completed";
  if (acquired.status === "in_progress") return "in_progress";
  return runDeletion(acquired.lock, now, deadlineMs);
}

export interface FinishDeletionsResult {
  // 지운 완료 표시
  removedMarkers: number;
  // 이어서 끝낸 탈퇴
  finished: number;
  // 끝내지 못한 탈퇴 (원인은 로그에 남는다)
  failed: number;
  // 시간이 모자라거나 다른 요청이 처리 중이라 넘긴 탈퇴
  skipped: number;
}

/** 크론: 오래된 완료 표시를 지우고, 중간에 멈춘 탈퇴를 이어서 끝낸다 (7-4) */
export async function finishAccountDeletions(
  deadlineMs: number,
  now = new Date(),
): Promise<FinishDeletionsResult> {
  const result: FinishDeletionsResult = { removedMarkers: 0, finished: 0, failed: 0, skipped: 0 };
  const olderThan = (value: FirestoreValue | undefined, ms: number) =>
    value instanceof Date && now.getTime() - value.getTime() > ms;

  // 문서 수가 "진행 중 + 최근 하루 안에 끝난 탈퇴"뿐이라 전체를 읽어 거른다 (색인 불필요)
  const docs = await listCollection("accountDeletions");

  for (const doc of docs.filter((d) => olderThan(d.data.completedAt, COMPLETED_MARKER_TTL_MS))) {
    try {
      await commitAtomic([{ delete: doc.name, currentDocument: { updateTime: doc.updateTime } }]);
      result.removedMarkers++;
    } catch (error) {
      // 그 사이 같은 uid의 두 번째 탈퇴가 시작됐으면(충돌) 지우지 않는다. 다른 오류면 다음 크론이 다시 지운다
      if (!isConflict(error)) console.error("탈퇴 완료 표시 삭제 실패:", redactUid(String(error), doc.id));
    }
  }

  const unfinished = docs.filter(
    (d) => !d.data.completedAt && olderThan(d.data.requestedAt, RESUME_AFTER_MS),
  );
  for (const doc of unfinished) {
    if (deadlineMs - Date.now() < RESUME_MIN_REMAINING_MS) {
      result.skipped++;
      continue;
    }
    try {
      assertCanFinish(doc.id);
      const acquired = await takeLock(doc, now);
      const outcome =
        acquired.status === "acquired"
          ? await runDeletion(acquired.lock, now, Math.min(deadlineMs, Date.now() + RESUME_BUDGET_MS))
          : "in_progress";
      if (outcome === "completed") result.finished++;
      else result.skipped++;
    } catch (error) {
      // 한 사람의 실패가 다른 사람의 처리를 막지 않게 한다. 단계 실패는 runDeletion이 이미 기록했다
      result.failed++;
      if (!(error instanceof DeletionStepError)) {
        console.error("탈퇴 이어서 처리 실패:", redactUid(String(error), doc.id));
      }
    }
  }

  return result;
}

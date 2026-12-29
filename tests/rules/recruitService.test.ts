import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, Firestore, getDoc, setDoc } from 'firebase/firestore';

// 수정 화면이 만드는 값 → 실제 서비스 → 규칙을 이어서 확인한다
const client = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../src/lib/firebase', () => ({
  auth: {},
  get db() {
    return client.db;
  },
}));

import { omitUnchangedSchedule, RecruitPostError } from '../../src/lib/services/recruitRules';
import { reopenRecruitPost, updateRecruitPost } from '../../src/lib/services/recruitService';

let env: RulesTestEnvironment;

const PATH = 'recruitPosts/p1';
const base = {
  authorId: 'alice',
  authorName: 'Alice',
  title: '주말 풋살',
  content: '',
  date: '2020-01-01',
  location: '풋살장',
  locationCoord: { lat: 37.5, lng: 127, address: '서울' },
  level: 'amateur' as const,
  needCount: 2,
  status: 'open',
};

async function seed(data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled((ctx) =>
    setDoc(doc(ctx.firestore() as unknown as Firestore, PATH), data),
  );
}

const read = async () => (await getDoc(doc(client.db as Firestore, PATH))).data()!;

// 수정 화면이 글을 불러와 만드는 초기값 (edit/page.tsx의 fetchPost와 같다)
async function openEditForm() {
  const data = await read();
  const original = { date: data.date || '', time: data.time || '' };
  const form = {
    title: data.title,
    content: data.content,
    ...original,
    location: data.location,
    locationCoord: data.locationCoord,
    level: data.level,
    needCount: data.needCount,
  };
  const submit = (edits: Partial<typeof form>) =>
    updateRecruitPost('p1', omitUnchangedSchedule({ ...form, ...edits }, original));
  return { submit };
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-chatfutsal-service',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  client.db = env.authenticatedContext('alice').firestore();
});

describe.each([
  ['있는', { time: '18:00' }],
  ['빈 값인', { time: '' }],
  ['null인', { time: null }],
  ['없는', {}],
])('time이 %s 지난 글', (_name, time) => {
  it('제목만 수정할 수 있고 일정 필드는 그대로다', async () => {
    await seed({ ...base, ...time });
    await (await openEditForm()).submit({ title: '수정' });
    const { updatedAt, ...saved } = await read();
    expect(saved).toEqual({ ...base, ...time, title: '수정' });
    expect(updatedAt).toBeDefined();
  });

  it('미래 일정으로는 옮길 수 있고, 시간을 비우거나 과거로는 옮길 수 없다', async () => {
    await seed({ ...base, ...time });
    const { submit } = await openEditForm();
    await expect(submit({ date: '2099-01-01', time: '' })).rejects.toThrow(RecruitPostError);
    await expect(submit({ date: '2020-01-02', time: '18:00' })).rejects.toThrow(RecruitPostError);
    await submit({ date: '2099-01-01', time: '18:00' });
    expect(await read()).toMatchObject({ date: '2099-01-01', time: '18:00' });
  });

  it('다시 열 수 없다', async () => {
    await seed({ ...base, ...time, status: 'closed' });
    await expect(reopenRecruitPost('p1')).rejects.toThrow('경기 시간이 지난');
  });
});

describe('다른 탭이 일정을 먼저 바꾼 경우', () => {
  it.each(['2099-01-01', '2020-01-01'])('제목만 고치면 바뀐 일정을 되돌리지 않는다 (원래 %s)', async (date) => {
    await seed({ ...base, date, time: '18:00' });
    const stale = await openEditForm();
    await (await openEditForm()).submit({ date: '2099-02-02', time: '20:00' });
    await stale.submit({ title: '수정' });
    expect(await read()).toMatchObject({ title: '수정', date: '2099-02-02', time: '20:00' });
  });

  it('시간만 바꿔도 화면에 보인 날짜와 시간을 함께 저장한다', async () => {
    await seed({ ...base, date: '2099-01-01', time: '18:00' });
    const stale = await openEditForm();
    await (await openEditForm()).submit({ date: '2099-02-02' });
    await stale.submit({ time: '19:00' });
    expect(await read()).toMatchObject({ date: '2099-01-01', time: '19:00' });
  });
});

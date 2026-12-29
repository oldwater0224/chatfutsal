// 서버(API Route·Cron)에서 쓰는 최소한의 Firestore REST 클라이언트.
// firebase-admin은 서버리스 런타임에서 ESM 문제(jose)가 있어, 서비스 계정 OAuth 토큰(googleAuth.ts)으로 직접 호출한다.
// 서비스 계정 요청은 보안 규칙을 거치지 않으므로 서버 코드에서만 사용한다.
import { randomInt } from "crypto";
import { accessToken, projectId, SCOPES } from "./googleAuth";

export type FirestoreValue =
  | string
  | number
  | boolean
  | null
  | Date
  | FirestoreValue[]
  | { [key: string]: FirestoreValue };

export interface RestDocument {
  name: string;
  id: string;
  data: Record<string, FirestoreValue>;
  // 쓰기 사전 조건(currentDocument.updateTime)에 쓴다
  updateTime?: string;
}

// REST Write (https://firebase.google.com/docs/firestore/reference/rest/v1/Write)
export type RestWrite = Record<string, unknown>;

export const COMMIT_LIMIT = 500;

function baseUrl(): string {
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  return emulator ? `http://${emulator}/v1` : "https://firestore.googleapis.com/v1";
}

export function databasePath(): string {
  return `projects/${projectId()}/databases/(default)`;
}

export function documentPath(collection: string, id: string): string {
  return `${databasePath()}/documents/${collection}/${id}`;
}

// 에뮬레이터는 "owner" 토큰을 관리자 권한으로 취급한다
async function firestoreToken(): Promise<string> {
  if (process.env.FIRESTORE_EMULATOR_HOST) return "owner";
  return accessToken(SCOPES.datastore);
}

export class FirestoreRequestError extends Error {
  constructor(
    path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Firestore 요청 실패 (${path}): ${status} ${body}`);
  }

  // 쓰기 사전 조건(currentDocument)이 맞지 않음
  get isPreconditionFailure(): boolean {
    return this.body.includes("FAILED_PRECONDITION");
  }

  // 읽은 뒤 문서가 바뀌었거나(updateTime), 이미 지워졌거나(exists: true), 이미 있음(exists: false).
  // 사전 조건의 종류에 따라 상태 코드가 다르다. ABORTED는 다른 트랜잭션과의 경합이다
  get isWriteConflict(): boolean {
    return /"(FAILED_PRECONDITION|NOT_FOUND|ALREADY_EXISTS|ABORTED)"/.test(this.body);
  }
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${baseUrl()}/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${await firestoreToken()}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new FirestoreRequestError(path, res.status, await res.text());
  return (await res.json()) as T;
}

// ===== 값 변환 =====

type RawValue = Record<string, unknown>;

export function encodeValue(value: FirestoreValue): RawValue {
  if (value === null) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  switch (typeof value) {
    case "string":
      return { stringValue: value };
    case "boolean":
      return { booleanValue: value };
    case "number":
      return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    default:
      return { mapValue: { fields: encodeFields(value) } };
  }
}

export function encodeFields(data: Record<string, FirestoreValue>): Record<string, RawValue> {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encodeValue(v)]));
}

export function decodeValue(raw: RawValue): FirestoreValue {
  if ("stringValue" in raw) return raw.stringValue as string;
  if ("integerValue" in raw) return Number(raw.integerValue);
  if ("doubleValue" in raw) return raw.doubleValue as number;
  if ("booleanValue" in raw) return raw.booleanValue as boolean;
  if ("timestampValue" in raw) return new Date(raw.timestampValue as string);
  if ("arrayValue" in raw) {
    const values = (raw.arrayValue as { values?: RawValue[] }).values ?? [];
    return values.map(decodeValue);
  }
  if ("mapValue" in raw) {
    return decodeFields((raw.mapValue as { fields?: Record<string, RawValue> }).fields ?? {});
  }
  return null;
}

export function decodeFields(fields: Record<string, RawValue>): Record<string, FirestoreValue> {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decodeValue(v)]));
}

// ===== 조회·쓰기 =====

type FieldFilter = {
  field: string;
  op: "EQUAL" | "LESS_THAN" | "GREATER_THAN_OR_EQUAL" | "LESS_THAN_OR_EQUAL" | "ARRAY_CONTAINS";
  value: FirestoreValue;
};

export interface QueryOptions {
  // 최대 문서 수
  limit?: number;
  // 받을 필드. 빈 배열이면 문서 이름만 받는다 (삭제 대상 조회 등)
  select?: string[];
  // 하위 컬렉션을 조회할 때 부모 문서 (예: "chatRooms/{roomId}")
  parent?: string;
}

// 컬렉션에서 AND 조건으로 문서를 조회한다. 조건이 없으면 컬렉션 전체다
export async function queryCollection(
  collectionId: string,
  filters: FieldFilter[],
  options: QueryOptions = {},
): Promise<RestDocument[]> {
  const fieldFilters = filters.map((f) => ({
    fieldFilter: { field: { fieldPath: f.field }, op: f.op, value: encodeValue(f.value) },
  }));
  const where =
    fieldFilters.length === 1 ? fieldFilters[0] : { compositeFilter: { op: "AND", filters: fieldFilters } };
  const parentPath = options.parent ? `/${options.parent}` : "";

  const rows = await request<{ document?: RawDocument }[]>(
    `${databasePath()}/documents${parentPath}:runQuery`,
    {
      structuredQuery: {
        from: [{ collectionId }],
        ...(fieldFilters.length > 0 && { where }),
        ...(options.select && {
          select: { fields: options.select.map((fieldPath) => ({ fieldPath })) },
        }),
        ...(options.limit !== undefined && { limit: options.limit }),
      },
    },
  );

  return rows.filter((row) => row.document).map((row) => toRestDocument(row.document!));
}

// 컬렉션 전체를 읽는다. 문서 수가 적은 컬렉션(accountDeletions)에만 쓴다
export async function listCollection(collectionId: string): Promise<RestDocument[]> {
  return queryCollection(collectionId, []);
}

type RawDocument = { name: string; fields?: Record<string, RawValue>; updateTime?: string };

function toRestDocument(raw: RawDocument): RestDocument {
  return {
    name: raw.name,
    id: raw.name.split("/").pop()!,
    data: decodeFields(raw.fields ?? {}),
    updateTime: raw.updateTime,
  };
}

// 문서 경로 목록을 한 번에 읽는다. 없는 문서는 결과에서 빠진다.
export async function getDocuments(names: string[]): Promise<RestDocument[]> {
  if (names.length === 0) return [];
  const rows = await request<{ found?: RawDocument }[]>(`${databasePath()}/documents:batchGet`, {
    documents: names,
  });
  return rows.filter((row) => row.found).map((row) => toRestDocument(row.found!));
}

// 쓰기 전체를 한 커밋으로 반영하고, 쓰기 순서대로 문서의 새 updateTime을 돌려준다 (삭제는 undefined)
export async function commitAtomic(writes: RestWrite[]): Promise<(string | undefined)[]> {
  if (writes.length > COMMIT_LIMIT) {
    throw new Error(`한 커밋에 넣을 수 있는 쓰기는 ${COMMIT_LIMIT}개까지입니다: ${writes.length}개`);
  }
  if (writes.length === 0) return [];
  const res = await request<{ writeResults?: { updateTime?: string }[] }>(
    `${databasePath()}/documents:commit`,
    { writes },
  );
  return writes.map((_, i) => res.writeResults?.[i]?.updateTime);
}

// 묶음을 커밋 사이로 나누지 않고 500개 이하로 채워 커밋한다.
// 한 묶음이 500개를 넘으면 오류다 (어떤 순서로 나눌지는 호출부가 정한다)
export async function commitWriteGroups(groups: RestWrite[][]): Promise<void> {
  const tooLarge = groups.find((group) => group.length > COMMIT_LIMIT);
  if (tooLarge) {
    throw new Error(`쓰기 묶음이 ${COMMIT_LIMIT}개를 넘습니다: ${tooLarge.length}개`);
  }
  let batch: RestWrite[] = [];
  for (const group of groups) {
    if (batch.length + group.length > COMMIT_LIMIT) {
      await commitAtomic(batch);
      batch = [];
    }
    batch = batch.concat(group);
  }
  await commitAtomic(batch);
}

// 500개 단위로 나눠 커밋한다. 앞쪽 쓰기가 먼저 반영된다.
export async function commitWrites(writes: RestWrite[]): Promise<void> {
  for (let i = 0; i < writes.length; i += COMMIT_LIMIT) {
    await request(`${databasePath()}/documents:commit`, { writes: writes.slice(i, i + COMMIT_LIMIT) });
  }
}

// Firestore 자동 ID와 같은 형식(20자)
export function autoId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let id = "";
  for (let i = 0; i < 20; i++) id += chars[randomInt(chars.length)];
  return id;
}

// Firestore users 문서. 다른 사용자도 읽을 수 있으므로 이메일·프로필 사진 같은 개인정보는 두지 않는다
// (보안 규칙 users 참고). 이메일이 필요하면 Firebase Auth의 user.email을 쓴다.
export interface User {
  uid: string;
  displayName: string;
  provider?: "email" | "kakao";
  createdAt: Date;
}

export interface AuthFormProps {
  mode: "login" | "signup";
  onSubmit: (
    email: string,
    password: string,
    displayName?: string,
  ) => Promise<void>;
}


export interface ChatRoom {
  id: string;
  participantNames: Record<string, string>;
  participantName: string;
  participants: string[];
  lastMessage: string;
  lastMessageAt: Date;
  unreadCount: number;
  createdAt: Date;
  // 유저별 나간 시각. 이 시각 이후 메시지만 해당 유저에게 보인다.
  leftAt?: Record<string, Date>;
}

export interface Message {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: Date;
  readBy: string[];
}
export interface RecruitPost {
  id: string;
  authorId: string;
  authorName: string;
  title: string;
  content: string;
  date: string;
  time: string;
  location: string;
  locationCoord : {
    lat : number;
    lng : number;
    address : string;
  },
  level: "beginner" | "amateur" | "semipro" | "pro";
  needCount: number; // 모집 인원
  acceptedCount: number; // 수락된 인원 수
  applicantIds: string[]; // 신청한 유저 ID 목록
  status: "open" | "closed"; // 모집 상태
  createdAt: Date;
  updatedAt: Date;
}

export interface Application {
  id: string;
  postId: string;
  postTitle: string;
  applicantId: string;
  applicantName: string;
  authorId: string;
  message: string;
  status: "pending" | "accepted" | "rejected" | "closed"; // closed: 모집 마감으로 종료
  createdAt: Date;
  updatedAt: Date;
}
export type NotificationType =
  | "new_message"
  | "application_received"
  | "application_accepted"
  | "application_rejected"
  | "recruit_deleted"
  | "recruit_closed"
  // 경기 전 수락된 참가자가 탈퇴함. 탈퇴 작업(서버)만 만든다
  | "participant_withdrawn";

export interface Notification {
  id: string;
  recipientId: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string;
  isRead: boolean;
  createdAt: Date;
}

// Kakao Maps SDK 타입
export interface KakaoLatLng {
  getLat(): number;
  getLng(): number;
}

export interface KakaoMap {
  setCenter(latlng: KakaoLatLng): void;
  setLevel(level: number): void;
}

export interface KakaoMarker {
  setMap(map: KakaoMap | null): void;
}

export interface KakaoPlaceSearchResult {
  place_name: string;
  road_address_name: string;
  address_name: string;
  x: string;
  y: string;
}

export interface KakaoMaps {
  LatLng: new (lat: number, lng: number) => KakaoLatLng;
  Map: new (container: HTMLElement, options: { center: KakaoLatLng; level: number }) => KakaoMap;
  Marker: new (options: { position: KakaoLatLng }) => KakaoMarker;
  InfoWindow: new (options: { content: string }) => { open(map: KakaoMap, marker: KakaoMarker): void };
  load(callback: () => void): void;
  services: {
    Places: new () => {
      keywordSearch(keyword: string, callback: (data: KakaoPlaceSearchResult[], status: string) => void): void;
    };
    Status: { OK: string };
  };
}

export interface KakaoSDK {
  maps: KakaoMaps;
}

// Firestore Timestamp 호환 타입
export interface FirestoreTimestamp {
  seconds: number;
  nanoseconds: number;
  toDate(): Date;
}

export type DateLike = Date | FirestoreTimestamp;

export const LEVEL_LABELS: Record<string, string> = {
  beginner: "비기너",
  amateur: "아마추어",
  semipro: "세미프로",
  pro: "프로",
};

// 레벨은 의미 색 없이 조용한 배지로만 보여준다
export const LEVEL_COLORS: Record<string, string> = {
  beginner: "bg-gray-100 text-gray-600",
  amateur: "bg-gray-100 text-gray-600",
  semipro: "bg-gray-100 text-gray-600",
  pro: "bg-gray-100 text-gray-600",
};

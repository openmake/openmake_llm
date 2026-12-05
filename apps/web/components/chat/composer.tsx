"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUp,
  Sparkles,
  Square,
  Brain,
  SlidersHorizontal,
  Check,
  Paperclip,
  Scissors,
  X,
  Lock,
  Plus,
  FolderOpen, ListPlus, AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { AttachedFileUI } from "@/lib/use-chat-socket";
import { useAppStore } from "@/lib/store";
import { useEnabledWebAddons } from "@/addons/registry";
import { useChatSocket } from "@/lib/use-chat-socket";
import { fetchModels } from "@/lib/models-api";
import { useDefaultModelSync, isFallbackStatus } from "@/lib/default-model-sync";
import { ApiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { canQueueFollowup, FOLLOWUP_QUEUE_MAX } from "@/lib/followup-queue";
import { mergeRestoredAttachments, mergeRestoredText } from "@/lib/composer-restore";
import { detectFileTaskIntent, detectPresentationChatIntent } from "@/lib/file-task-intent";
import { detectReportTaskIntent } from "@/lib/report-task-intent";
import { rerouteTaskToChat } from "@/lib/agent-task-chat-reroute";
import { SLASH_COMMAND_DEBOUNCE_MS } from "@/lib/constants/ui-limits";
import { uuid } from "@/lib/local-id";
import { groupBridgeDevicesByHost } from "@/lib/bridge-devices";
import { CHAT_MAX_IMAGES } from "@/lib/chat-history-wire";
import { isOutside } from "@/lib/outside-pointer";

// 슬래시 스킬 호출: "/" + 공백없는 단일 토큰일 때만 드롭다운 표시.
const SLASH_PATTERN = /^\/(\S*)$/;

// 클라이언트 첨부 캡 — 백엔드 FILE_ATTACH_LIMITS 기본값과 일치(서버가 재절단하므로 advisory).
const MAX_FILES = 50;
const MAX_CHARS_PER_FILE = 2_000_000;
const MAX_TOTAL_CHARS = 10_000_000;
// base64 인라인(채팅 WS 경로 호환) 상한 — 백엔드 DOC_EXTRACT MAX_BYTES_PER_FILE 기본값과 일치.
// 초과 문서는 rawFile 만 유지 → 에이전트 작업 생성 시 multipart 로 원본 스트리밍(크기 무관).
const MAX_INLINE_DOC_BYTES = 30 * 1024 * 1024;
// 모든 파일 타입 허용(accept 미지정). 처리 분기:
//  - 이미지(image/*) → base64 data URL → vision 채널(images)
//  - 문서(EXTRACT_EXTS: PDF/Word/Excel/PowerPoint 등) → base64 원본(data) → 백엔드가 텍스트 추출
//  - 오디오·영상(MEDIA_EXTS) → base64 원본(data) → 백엔드 오케스트레이터(STT/영상 이해)
//  - 그 외 → 텍스트로 읽어 content (바이너리는 깨질 수 있으나 백엔드가 메타로 처리)
// 백엔드가 추출하는 형식 — 이 목록에 없으면 readAsText 로 읽혀 **깨진 바이너리가 content 로**
// 전송되고, 서버는 "이미 content 있음" 으로 추출을 건너뛴다(조용한 실패). hwp/hwpx/hml 은
// kordoc 경로가 생겼는데 여기 누락돼 363KB 문서가 140K 토큰 쓰레기로 들어갔다(2026-08-31 실측).
// ⚠️ 백엔드 DOC_EXTRACT_LIMITS 의 PDF_EXTS·OFFICE_EXTS·HWP_EXTS 와 한 쌍으로 유지할 것.
const EXTRACT_EXTS = ["pdf", "docx", "xlsx", "pptx", "odt", "odp", "ods", "rtf", "hwp", "hwpx", "hml"];
// 오디오·영상 — base64 원본(data)으로 보내 백엔드 오케스트레이터가 STT/영상 이해 capability 로
// 처리한다(텍스트로 읽으면 깨진 바이너리가 content 로 가는 같은 조용한 실패). 서버 STT 상한 25MB.
const MEDIA_EXTS = ["mp3", "wav", "m4a", "ogg", "opus", "flac", "webm", "mp4"];
const BINARY_EXTS = [...EXTRACT_EXTS, ...MEDIA_EXTS];

const extOf = (name: string): string => {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
};

/** 파일을 텍스트로 읽는다(바이너리는 깨질 수 있으나 백엔드가 처리). */
function readFileText(file: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => resolve("");
    r.readAsText(file);
  });
}

/** 이미지를 base64 data URL 로 읽는다(vision 채널 전송용). */
function readFileDataURL(file: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => resolve("");
    r.readAsDataURL(file);
  });
}

/** 문서 바이너리를 순수 base64(data URL prefix 제외)로 읽는다(백엔드 추출용). */
function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => {
      const s = typeof r.result === "string" ? r.result : "";
      const comma = s.indexOf(",");
      resolve(comma >= 0 ? s.slice(comma + 1) : "");
    };
    r.onerror = () => resolve("");
    r.readAsDataURL(file);
  });
}

export function Composer() {
  const t = useTranslations("composer");
  const tSettings = useTranslations("settings");
  const { sendChat, abort, startAgentTask, delegateAgentTask } = useChatSocket();
  const router = useRouter();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<AttachedFileUI[]>([]);
  // 이미지 첨부 — base64 data URL 로 vision 채널 전송. 미리보기/제거를 위해 메타와 함께 보관.
  const [images, setImages] = useState<{ id: string; name: string; dataUrl: string }[]>([]);
  // 드래그앤드롭 오버레이 표시 상태
  const [dragging, setDragging] = useState(false);
  // 모드 시트(모바일 최적화) — 7개 토글을 가로스크롤 칩 대신 '도구' 버튼 + 시트로 수납
  const [modeSheetOpen, setModeSheetOpen] = useState(false);
  const modeSheetRef = useRef<HTMLDivElement>(null);
  const modeButtonRef = useRef<HTMLButtonElement>(null);
  // + 메뉴 — 파일 첨부/폴더 선택 진입점 통합. 폴더 선택은 에이전트 모드+로컬 실행이
  // 전제라 클릭 시 함께 활성화한다(폴더는 로컬 실행 작업에서만 의미가 있음).
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!plusMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) setPlusMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [plusMenuOpen]);
  // add-on 컨텍스트 참조(예: 고정한 노트북) — 선택 시 백엔드가 LLM 전용 메시지 앞에 접두를 주입하고,
  // 해제 전까지 같은 대화 내에서 유지된다. 상태는 store(contextRefs) — 대화 전환/새 대화 리셋은
  // clearChat·대화 로드 지점(sidebar/history)이 담당해 다른 대화로 누수되지 않는다.
  const contextRefs = useAppStore((s) => s.contextRefs);
  const setContextRef = useAppStore((s) => s.setContextRef);
  /** 팝오버가 열린 컨텍스트 선택기의 add-on id */
  const [openContextPicker, setOpenContextPicker] = useState<string | null>(null);
  // 꺼진 add-on 의 진입점은 숨긴다 — 라우트가 없는 배포에서 선택기를 열면 404 가 "미설치" 설치 안내로 보인다.
  const enabledAddons = useEnabledWebAddons();
  const contextAddons = enabledAddons.filter((a) => a.composerContext);
  const modeAddons = enabledAddons.filter((a) => a.chatMode);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // 선택/드롭한 파일들을 타입별로 분기해 첨부 목록에 추가.
  // 이미지 → base64 vision, 그 외 → 텍스트(캡 적용). 모든 파일 타입 허용.
  const addFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const { chatEpoch } = useAppStore.getState();
    const nextFiles = [...files];
    const nextImages = [...images];
    let total = nextFiles.reduce((n, f) => n + (f.content?.length ?? 0), 0);
    for (const file of Array.from(list)) {
      if (file.type.startsWith("image/")) {
        if (nextImages.length >= CHAT_MAX_IMAGES) continue;
        const dataUrl = await readFileDataURL(file);
        if (!dataUrl) continue;
        nextImages.push({ id: uuid(), name: file.name.slice(0, 200), dataUrl });
      } else if (BINARY_EXTS.includes(extOf(file.name))) {
        // 문서(PDF/Word/Excel/PPT 등)·오디오·영상 — File 원본을 유지해 에이전트 작업은 multipart 로
        // 스트리밍 전송. 추출 상한 이하만 base64 를 병행(채팅 WS 경로에서 백엔드 텍스트 추출용).
        if (nextFiles.length >= MAX_FILES) continue;
        const data = file.size <= MAX_INLINE_DOC_BYTES ? await readFileBase64(file) : undefined;
        nextFiles.push({
          id: uuid(),
          name: file.name.slice(0, 200),
          type: file.type || "application/octet-stream",
          ...(data ? { data } : {}),
          size: file.size,
          rawFile: file,
        });
      } else {
        if (nextFiles.length >= MAX_FILES || total >= MAX_TOTAL_CHARS) continue;
        let content = await readFileText(file);
        let truncated = false;
        if (content.length > MAX_CHARS_PER_FILE) {
          content = content.slice(0, MAX_CHARS_PER_FILE);
          truncated = true;
        }
        if (total + content.length > MAX_TOTAL_CHARS) {
          content = content.slice(0, Math.max(0, MAX_TOTAL_CHARS - total));
          truncated = true;
        }
        total += content.length;
        nextFiles.push({
          id: uuid(),
          name: file.name.slice(0, 200),
          type: file.type || "text/plain",
          content,
          size: file.size,
          truncated,
        });
      }
    }
    if (useAppStore.getState().chatEpoch !== chatEpoch) return;
    setFiles(nextFiles);
    setImages(nextImages);
  };

  const removeFile = (id: string) => setFiles((prev) => prev.filter((f) => f.id !== id));
  const removeImage = (id: string) => setImages((prev) => prev.filter((i) => i.id !== id));

  // 보낸 메시지가 소켓이 열리기를 기다리다 보내지 않고 끝났다(시간 초과·그 사이 중단·다른 대화로 전환, use-chat-socket onUnsent) — 그때의 본문·첨부를 입력창에 되돌린다.
  // 그 사이 새로 쓴 글·붙인 첨부는 지우지 않고 되돌린 것 뒤에 잇는다(lib/composer-restore).
  const restoreUnsent = (sent: { text: string; files: AttachedFileUI[]; images: typeof images }) => {
    setText((current) => mergeRestoredText(sent.text, current));
    setFiles((current) => mergeRestoredAttachments(sent.files, current));
    setImages((current) => mergeRestoredAttachments(sent.images, current));
  };


  // 로컬 vLLM + 등록된 외부 LLM(OpenRouter 등) 통합 모델 목록
  // 외부 provider 모델은 인증 사용자에게만 실리므로 사용자 단위로 캐시한다 — 로그아웃/로그인
  // 전환 시 게스트 목록(로컬 1개)이 60초간 재사용돼 아래 보정이 저장 선택을 지우던 결함.
  const currentUserId = useAppStore((s) => s.auth.currentUser?.id ?? null);
  const authResolved = useAppStore((s) => s.authResolved);
  const { data: modelsData } = useQuery({
    queryKey: ["models", "chat", currentUserId ?? "guest"],
    queryFn: () => fetchModels({ chatOnly: true }),
    staleTime: 60_000,
  });
  const {
    isGenerating,
    thinkingEnabled,
    activeChatMode,
    toggleChatMode,
    agentTaskMode,
    agentApprovalMode,
    agentThinkingLevel,
    agentLocalExecutor,
    agentLocalDeviceId,
    agentLocalFolderRel,
    selectedModel,
    style,
    thinkingLevel,
    inputDraft,
    toggle,
    setAgentApprovalMode,
    setAgentThinkingLevel,
    setAgentLocalExecutor,
    setAgentLocalDeviceId,
    setAgentLocalFolderRel,
    cycleStyle,
    cycleThinkingLevel,
    setInputDraft,
    auth,
  } = useAppStore();
  // 게스트(비로그인)는 기본 모델만 사용 가능 — 외부 provider(Ollama/OpenRouter)는 가입 이용자 전용.
  const isGuest = !auth.currentUser;

  // ── 슬래시(/) 메뉴 — 후보 조회·표시·삽입 텍스트는 켜진 add-on 의 slashMenu 가 준다(없으면 메뉴 없음) ──
  const slashExt = enabledAddons.find((a) => a.slashMenu)?.slashMenu;
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashMatch = SLASH_PATTERN.exec(text);
  // 후보 조건: 메뉴를 주는 add-on + "/토큰" 패턴 + Esc/외부클릭으로 닫지 않음 + 생성중 아님
  const slashCandidate = !!slashExt && !!slashMatch && !slashDismissed && !isGenerating;
  const slashQuery = slashMatch?.[1] ?? "";
  // 디바운스된 검색어 (입력 폭주 시 과도한 요청 방지)
  const [slashDebounced, setSlashDebounced] = useState("");
  useEffect(() => {
    if (!slashCandidate) return;
    const timer = setTimeout(() => setSlashDebounced(slashQuery), SLASH_COMMAND_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [slashQuery, slashCandidate]);

  const { data: slashItemsData, isLoading: slashLoading } = useQuery({
    queryKey: [slashExt?.queryKey ?? "slash-menu", slashDebounced],
    queryFn: () => (slashExt ? slashExt.fetch(slashDebounced) : Promise.resolve([])),
    enabled: slashCandidate,
    staleTime: 30_000,
  });
  // Cowork D2: 로컬 브리지(데스크톱 앱) 연결 상태 — 토글 활성 판단. 15s 갱신.
  const { data: bridgeData } = useQuery({
    queryKey: ["local-bridge-status"],
    queryFn: () => ApiClient.get<{ data: { enabled: boolean; connected: boolean; folderName: string | null; devices?: { deviceId: string; hostId?: string; label: string; folderName: string; connectedAt: number }[] } }>("/api/local-bridge/status"),
    enabled: agentTaskMode,
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
  const bridgeConnected = !!bridgeData?.data?.connected;
  const bridgeDevices = bridgeData?.data?.devices ?? [];
  // PC(hostId) 단위 묶음 — 라벨은 "PC이름 · 폴더" 형식이라 앞부분을 PC 이름으로 쓴다. hostId 가 없는 구버전 서버는 연결마다 한 묶음.
  const bridgeHostGroups = groupBridgeDevicesByHost(bridgeDevices);
  // 폴더 선택(102): 연결 루트 하위 폴더 온디맨드 탐색 — 열 때마다 루트부터(서버 세션 캐시가
  // 탐색 경로를 따라 쌓여야 folderRel 검증을 통과한다. 재접속 후 이전 선택 경로 직행 금지).
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [folderBrowsePath, setFolderBrowsePath] = useState("");

  // 같은 URL에서 새 대화로 전환해도 이전 입력과 첨부를 이어받지 않는다.
  useEffect(() => useAppStore.subscribe((state, previous) => {
    if (state.chatEpoch === previous.chatEpoch) return;
    setText("");
    setFiles([]);
    setImages([]);
    setDragging(false);
    setSlashDismissed(false);
    setPlusMenuOpen(false);
    setModeSheetOpen(false);
    setOpenContextPicker(null);
    setFolderPickerOpen(false);
    if (taRef.current) taRef.current.style.height = "auto";
  }), []);

  // 다중 디바이스(101): 선택 디바이스가 있으면 그것, 없으면 최근 접속(마지막) 디바이스로 고정.
  // 선택기가 안 뜨는 단일 디바이스에서도 명시 deviceId 를 작업에 실어 create↔execute 간
  // "최근 접속" 폴백이 다른 디바이스로 튀는 것을 막는다(서버 M3 회귀 차단).
  const selectedBridgeDevice = bridgeDevices.find((d) => d.deviceId === agentLocalDeviceId)
    ?? bridgeDevices[bridgeDevices.length - 1] ?? null;
  const bridgeFolder = selectedBridgeDevice?.folderName ?? bridgeData?.data?.folderName ?? "";
  const { data: bridgeFoldersData, isLoading: bridgeFoldersLoading, isError: bridgeFoldersError } = useQuery({
    queryKey: ["local-bridge-folders", selectedBridgeDevice?.deviceId, folderBrowsePath],
    queryFn: () => ApiClient.get<{ data: { folders: { rel: string; name: string }[]; truncated: boolean } }>(
      `/api/local-bridge/folders?deviceId=${encodeURIComponent(selectedBridgeDevice?.deviceId ?? "")}${folderBrowsePath ? `&path=${encodeURIComponent(folderBrowsePath)}` : ""}`,
    ),
    enabled: agentTaskMode && agentLocalExecutor && folderPickerOpen && !!selectedBridgeDevice,
    staleTime: 10_000,
    retry: false, // 구 디바이스(kind 미지원)는 재시도 무의미 — 즉시 미지원 안내
  });
  // 검색어 없으면("/") add-on 이 묶음 정렬(전체), 있으면 평면 검색 목록
  const slashGrouped = slashDebounced.trim() === "";
  const rawSlashItems: unknown[] = slashCandidate ? slashItemsData ?? [] : [];
  const slashItems: readonly unknown[] = slashGrouped && slashExt?.arrangeGrouped
    ? slashExt.arrangeGrouped(rawSlashItems)
    : rawSlashItems;
  // 메뉴 표시: 후보 상태이며 로딩 중이거나 결과가 있을 때
  const slashMenuOpen = slashCandidate && (slashLoading || slashItems.length > 0);
  // 키보드 순회 길이: 항목 + "전체 보기" 1
  const slashNavCount = slashItems.length + 1;
  const slashViewAllIndex = slashItems.length;

  // 검색 결과가 바뀌면 활성 인덱스 초기화
  useEffect(() => {
    setSlashActiveIndex(0);
  }, [slashDebounced, slashItemsData]);

  // "전체 보기" → add-on 이 정한 화면으로 이동하고 메뉴 닫기
  const goToSlashViewAll = () => {
    setSlashDismissed(true);
    if (slashExt) router.push(slashExt.viewAllHref);
  };

  // 외부 클릭 시 닫기
  useEffect(() => {
    if (!slashMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setSlashDismissed(true);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [slashMenuOpen]);

  // 항목 선택 → add-on 이 준 텍스트로 채우고 포커스 유지 (이후 메시지 이어쓰기)
  const selectSlashItem = (item: unknown) => {
    if (!slashExt) return;
    setText(slashExt.insertText(item));
    setSlashActiveIndex(0);
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
    }
  };

  // 기본 모델 — 서버 판정(defaultModelSelection.effective)만 store 에 적용한다. 저장한 모델의 키가 꺼지면
  // 서버가 'default'(자동)로 내리고, 다시 켜면 저장한 모델로 돌려준다. 종전의 "목록에 없으면 구체 로컬 모델로
  // 바꾸기" 는 조용한 교체·화면마다 다른 값·새로 고침 순서 경쟁을 만들어 지웠다(2026-11-18).
  // ⚠️ 적용은 **인증 확정 + 로그인 사용자의 목록**일 때만 — 게스트/미확정 목록으로 저장된 선택을 덮지 않는다(2026-09-08).
  useDefaultModelSync(modelsData, authResolved && !!currentUserId);
  const fallbackStatus = modelsData?.defaultModelSelection?.status;

  // 재생성 요청(MessageList) 처리 — 소켓은 이 컴포넌트만 보유하므로 여기서 히스토리를
  // fromIndex 이전으로 되돌린 뒤 원 질문을 재전송한다(사용자 말풍선은 sendChat 이 다시 추가).
  // 전송 실패(소켓 닫힘 등) 시 되감은 대화를 원복해 질문·답변 쌍이 증발하지 않게 한다
  // (sendChat 이 남긴 disconnected notice 는 유지).
  const resendRequest = useAppStore((s) => s.resendRequest);
  useEffect(() => {
    if (!resendRequest) return;
    const s = useAppStore.getState();
    s.clearResendRequest();
    if (s.isGenerating) return;
    const snapshot = s.chatHistory;
    s.setChatHistory((prev) => prev.slice(0, resendRequest.fromIndex));
    if (!sendChat(resendRequest.content, resendRequest.images, undefined, undefined, { failIfDisconnected: true })) {
      useAppStore
        .getState()
        .setChatHistory((prev) => [...snapshot, ...prev.slice(resendRequest.fromIndex)]);
    }
  }, [resendRequest, sendChat]);

  // "채팅으로 다시 보내기"(자동 위임 작업 카드) — 소켓은 이 컴포넌트만 가지므로 여기서 처리한다(lib/agent-task-chat-reroute).
  // sendChat 으로 바로 보내 아래 submit() 의 자동 위임 판정을 거치지 않는다 — 같은 문장이 다시 위임되지 않는다.
  // 카드(와 버튼)가 사라지므로 보냈으면 포커스를 입력창으로 옮긴다.
  const chatReroute = useAppStore((s) => s.chatReroute);
  useEffect(() => {
    if (chatReroute?.phase !== "requested") return;
    void rerouteTaskToChat(chatReroute.taskId, (message, rerouteImages, rerouteFiles) => {
      const s = useAppStore.getState();
      return sendChat(message, rerouteImages, rerouteFiles, s.activeChatMode ? undefined : s.contextRefs, { failIfDisconnected: true });
    }).then((outcome) => {
      if (outcome === "sent") taRef.current?.focus();
    });
  }, [chatReroute, sendChat]);

  const followupQueue = useAppStore((s) => s.followupQueue);
  const removeFollowup = useAppStore((s) => s.removeFollowup);
  // 답변 중에 보낸 텍스트 메시지는 대기열에 넣는다 — 답변이 끝나면 순서대로 나간다(lib/followup-queue).
  const queueable = canQueueFollowup({ isGenerating, text, hasAttachments: files.length > 0 || images.length > 0, agentTaskMode });
  const queueFull = followupQueue.length >= FOLLOWUP_QUEUE_MAX;

  const submit = () => {
    if (queueable) {
      if (!useAppStore.getState().enqueueFollowup(text)) return; // 가득 참 — 입력은 그대로 둔다
      setText("");
      if (taRef.current) taRef.current.style.height = "auto";
      return;
    }
    if ((!text.trim() && files.length === 0 && images.length === 0) || isGenerating) return;
    if (agentTaskMode) {
      // 에이전트 토글 ON — 메시지를 목표로 자율 에이전트 작업 실행 (REST).
      // 파일 첨부는 작업 workspace 로, 이미지는 vision 채널로 전달.
      void startAgentTask(
        text.trim(),
        files.length ? files : undefined,
        images.length ? images.map((i) => i.dataUrl) : undefined,
        agentApprovalMode,
        agentLocalExecutor || undefined,
        agentLocalExecutor ? (selectedBridgeDevice?.deviceId ?? null) : null,
        agentLocalExecutor ? agentLocalFolderRel : null,
        agentThinkingLevel,
      );
    } else if (
      !activeChatMode &&
      files.length > 0 && detectFileTaskIntent(text) && !detectPresentationChatIntent(text)
    ) {
      // 발표자료 제작 요청은 위임하지 않고 채팅 유지 — presentation-designer 스킬
      // (open-design 디자인 워크플로우)이 채팅 경로에 배선되어 있다. 단 명시적 pptx
      // 파일 요청은 detectPresentationChatIntent 가 false 라 기존대로 위임된다.
      // 자동 위임(Option B) — 파일 첨부 + 가공/편집/생성/정밀분석 의도면, 스트리밍 채팅 대신
      // 에이전트 작업으로 매끄럽게 위임한다. 샌드박스가 원본 파일을 python
      // (openpyxl/python-docx/reportlab 등)으로 처리 → 진행·결과·생성파일 다운로드는
      // 인라인 AgentTaskCard 가 그대로 렌더(별도 모드 전환 없음). 순수 읽기/요약은 채팅 유지.
      // 승인정책: 자동 위임은 매끄러움 우선으로 high-risk(파일 읽기/쓰기는 자동, bash/python/
      // 파일삭제만 1회 승인). 사용자가 Skip(none, 전부 자동)을 골랐다면 그 의도를 존중.
      // 카드에 위임 까닭과 "채팅으로 다시 보내기" 를 그린다(같은 첨부로 채팅에 다시 보낸다).
      const delegationApproval = agentApprovalMode === "none" ? "none" : "high-risk";
      void delegateAgentTask(
        "file",
        text.trim(),
        delegationApproval,
        files,
        images.length ? images.map((i) => i.dataUrl) : undefined,
      );
    } else if (
      !activeChatMode &&
      files.length === 0 && images.length === 0 && detectReportTaskIntent(text)
    ) {
      // 조사형 보고서 자동 위임(P1 Phase 2) — "X를 조사해서 보고서로" 류 self-contained
      // 요청은 채팅(도구 5턴 예산) 대신 에이전트 작업으로. 백엔드가 goal 의 보고서 의도를
      // 감지해 reportdata 계약 주입 → 완료 시 고정 템플릿 아티팩트가 칩으로 인라인 도착.
      // 승인정책은 Option B 와 동일(high-risk — web_search 등 조사 도구는 자동).
      // 카드에 위임 까닭과 "채팅으로 다시 보내기" 를 그린다 — 문구만 보고 바꾼 경로라 사용자가 되돌릴 수 있게.
      const reportApproval = agentApprovalMode === "none" ? "none" : "high-risk";
      void delegateAgentTask("report", text.trim(), reportApproval);
    } else {
      // add-on 컨텍스트 참조 — 접두 주입은 백엔드(그 add-on 의 채팅 통합)가 한다.
      // 가로채기 모드(토론/딥리서치)는 도구를 우회하므로 미전송 — 칩은 흐림 표시로 안내.
      const contextApplies = !activeChatMode;
      const submitted = { text: text.trim(), files, images };
      const accepted = sendChat(
        submitted.text,
        images.length ? images.map((i) => i.dataUrl) : undefined,
        files.length ? files : undefined,
        contextApplies ? contextRefs : undefined,
        { onUnsent: () => restoreUnsent(submitted) },
      );
      // 보내지 못했으면(끊긴 답변의 이어받기를 기다리는 중 등 — sendChat 이 안내를 붙인다) 입력·첨부를 그대로 둔다
      if (!accepted) return;
    }
    setText("");
    setFiles([]);
    setImages([]);
    if (taRef.current) taRef.current.style.height = "auto";
  };

  // 빠른 시작 카드(message-list)에서 설정한 draft 를 textarea 에 prefill 후 소비.
  useEffect(() => {
    if (!inputDraft) return;
    setText(inputDraft);
    setInputDraft("");
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
    }
  }, [inputDraft, setInputDraft]);

  // 모드 시트: Escape 로 닫기
  useEffect(() => {
    if (!modeSheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModeSheetOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modeSheetOpen]);

  // 모드 시트: 바깥 pointerdown 으로 닫기. 투명 막을 깔면 전송·승인 첫 클릭을 막이 삼킨다 —
  // 막 없이 눌린 대상은 그대로 동작한다. '도구' 버튼은 빼야 pointerdown 닫힘 뒤 click 이 다시 열지 않는다.
  useEffect(() => {
    if (!modeSheetOpen) return;
    const onDown = (e: PointerEvent) => {
      if (isOutside(e.target as Node, [modeSheetRef.current, modeButtonRef.current])) setModeSheetOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [modeSheetOpen]);

  // 토글 = Base 토글 + 켜진 add-on 의 채팅 모드. 모드는 가로채기(intercept) — 백엔드가 전용 파이프라인을 타며
  // 일반 도구·아티팩트를 무시한다(앰버 신호). 자리는 order 로 정한다(모드가 Base 토글 사이에 끼어든다).
  const TOGGLES = [
    { key: "thinkingEnabled", on: thinkingEnabled, icon: Brain, label: t("toggle.thinking"), order: 20, intercept: false, flip: () => toggle("thinkingEnabled") },
    { key: "agentTaskMode", on: agentTaskMode, icon: Sparkles, label: t("toggle.agent"), order: 50, intercept: false, flip: () => toggle("agentTaskMode") },
    ...modeAddons.map((addon) => ({
      key: `mode:${addon.id}`,
      on: activeChatMode === addon.id,
      icon: addon.chatMode!.Icon,
      label: t(addon.chatMode!.labelKey),
      order: addon.chatMode!.toggleOrder,
      intercept: true,
      flip: () => toggleChatMode(addon.id),
    })),
  ].sort((x, y) => x.order - y.order);
  const activeModeCount = TOGGLES.filter((m) => m.on).length;

  // 승인 3모드 세그먼트 — all=Manual, high-risk=Auto, none=Skip (에이전트 작업 위임 시 노출).
  const APPROVAL_MODES = [
    { v: "all" as const, label: t("approvalMode.manual"), hint: t("approvalMode.manualHint") },
    { v: "high-risk" as const, label: t("approvalMode.auto"), hint: t("approvalMode.autoHint") },
    { v: "none" as const, label: t("approvalMode.skip"), hint: t("approvalMode.skipHint") },
  ];
  const THINKING_MODES = [
    { v: "off" as const, label: t("thinkingMode.off"), hint: t("thinkingMode.offHint") },
    { v: "low" as const, label: t("thinkingMode.low"), hint: t("thinkingMode.levelHint") },
    { v: "medium" as const, label: t("thinkingMode.medium"), hint: t("thinkingMode.levelHint") },
    { v: "high" as const, label: t("thinkingMode.high"), hint: t("thinkingMode.highHint") },
  ];

  // 가로채기(bypass) 모드: 켜지면 백엔드가 전용 파이프라인을 타며 일반 도구·아티팩트를 무시.
  // (2026-08-27: 웹·이미지·아티팩트·구조화 답변 토글은 제거 — 모델이 질의에 따라 자동으로
  //  web_search·generate_image·<artifact>·구조 가드를 쓰므로 수동 토글이 이중이었다.)
  const interceptActive = TOGGLES.some((m) => m.on && m.intercept);

  // 외부 provider 모델 판별 — 모델 목록의 provider 필드가 SoT('local-llm' 이 로컬).
  // 목록 미로드 시 fullId prefix('provider:model', local-llm 제외)로 폴백 판별.
  const selectedModelIsExternal = (() => {
    if (!selectedModel || selectedModel === "default") return false;
    const entry = modelsData?.models.find((m) => m.modelId === selectedModel);
    if (entry) return entry.provider !== "local-llm";
    return selectedModel.includes(":") && !selectedModel.startsWith("local-llm:");
  })();
  // 토론·딥 리서치도 선택한 외부 모델로 실행된다(백엔드 mode-external-client). 지정 모델로
  // 돈다는 사실만 안내한다 — 로컬 강제 아님.
  const externalModeNotice = selectedModelIsExternal && !!activeChatMode;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div
        ref={rootRef}
        className={cn(
          "relative rounded-xl border bg-surface shadow-2 transition-colors",
          dragging ? "border-accent ring-2 ring-accent/40" : "border-border",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          // 자식으로의 dragleave 무시 — 컴포저 경계를 실제로 벗어날 때만 해제
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-50 grid place-items-center rounded-xl border-2 border-dashed border-accent bg-surface/85 backdrop-blur-sm">
            <div className="flex items-center gap-2 text-sm font-medium text-accent">
              <Paperclip className="h-4 w-4" />
              {t("dropToAttach")}
            </div>
          </div>
        )}
        {/* 모드 시트 — 컴포저 위로 떠오르는 바텀시트(모바일 최적화). 7개 모드를 세로 리스트로
            수납해 바가 가로 스크롤/넘침 없이 동작한다. (OD openmake-mobile '+' 시트 패턴) */}
        {modeSheetOpen && (
          <>
            <div ref={modeSheetRef} className="absolute bottom-full left-0 right-0 z-40 mb-2 rounded-xl border border-border bg-surface-2 p-1.5 shadow-lg">
              <div className="mx-auto mb-1.5 h-1 w-9 rounded-full bg-border-strong" aria-hidden />
              <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-faint">
                {t("modeHeading")}
              </p>
              {TOGGLES.map((m) => {
                const isIntercept = m.intercept;
                const onColor = isIntercept ? "text-warn" : "text-accent";
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={m.flip}
                    className={cn(
                      "flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 text-sm transition",
                      m.on ? onColor : "text-fg-2 hover:bg-surface-3",
                    )}
                  >
                    <m.icon className="h-[18px] w-[18px] shrink-0" />
                    <span className="flex-1 text-left">
                      {m.label}
                    </span>
                    {m.on && <Check className={cn("h-4 w-4 shrink-0", onColor)} />}
                  </button>
                );
              })}
              {/* add-on 컨텍스트 선택 — 토글이 아닌 선택기(2단): 시트를 닫고 picker 팝오버를 연다.
                  고른 참조는 툴바의 컨텍스트 칩으로 표시·해제. */}
              {contextAddons.length > 0 && <div className="mx-2 my-1 border-t border-border" aria-hidden />}
              {contextAddons.map((addon) => {
                const ext = addon.composerContext!;
                const selected = contextRefs[addon.id];
                return (
                  <button
                    key={addon.id}
                    type="button"
                    onClick={() => {
                      setModeSheetOpen(false);
                      setOpenContextPicker(addon.id);
                    }}
                    className={cn(
                      "flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 text-sm transition",
                      selected ? "text-accent" : "text-fg-2 hover:bg-surface-3",
                    )}
                  >
                    <ext.Icon className="h-[18px] w-[18px] shrink-0" />
                    <span className="flex-1 truncate text-left">
                      {t(ext.labelKey)}
                      {selected && <span className="ml-1.5 text-[11px] text-faint">{selected.title}</span>}
                    </span>
                    {selected && <Check className="h-4 w-4 shrink-0 text-accent" />}
                  </button>
                );
              })}
            </div>
          </>
        )}

        {/* 모드 트리거 '도구' + 활성 모드 칩(flex-wrap) — 가로 스크롤 없음 */}
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5">
          <button
            ref={modeButtonRef}
            type="button"
            onClick={() => setModeSheetOpen((v) => !v)}
            aria-expanded={modeSheetOpen}
            aria-label={t("modeSelect")}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition",
              activeModeCount > 0
                ? "border-accent bg-accent-soft text-accent"
                : "border-border text-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {t("toolsButton")}
            {activeModeCount > 0 && (
              <span className="grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-fg">
                {activeModeCount}
              </span>
            )}
          </button>

          {contextAddons.map((addon) => {
            const Picker = addon.composerContext!.Picker;
            return (
              <Picker
                key={addon.id}
                value={contextRefs[addon.id] ?? null}
                onChange={(ref) => setContextRef(addon.id, ref)}
                open={openContextPicker === addon.id}
                onOpenChange={(open) => setOpenContextPicker(open ? addon.id : null)}
                suppressed={interceptActive || agentTaskMode}
              />
            );
          })}

          {TOGGLES.filter((m) => m.on).map((m) => {
            // 가로채기 모드 칩은 앰버색 — 도구·아티팩트를 무시한다는 시각 신호.
            const isIntercept = m.intercept;
            return (
              <button
                key={m.key}
                type="button"
                onClick={m.flip}
                title={t("toggleOff", { label: m.label })}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition hover:opacity-80",
                  isIntercept
                    ? "border-warn bg-warn-soft text-warn"
                    : "border-accent bg-accent-soft text-accent",
                )}
              >
                <m.icon className="h-3.5 w-3.5" />
                {m.label}
                <X className="h-3 w-3 opacity-70" />
              </button>
            );
          })}
        </div>

        {/* 외부 모델 + 토론/딥리서치 조합 안내 — 이 모드는 선택한 외부 모델로 실행됨. */}
        {externalModeNotice && (
          <p className="px-3 pt-2 text-[11px] text-muted">
            {t("externalModeNotice")}
          </p>
        )}

        {/* Cowork D2 — 로컬 실행: 데스크톱 앱이 연결한 폴더에서 작업 실행. */}
        {agentTaskMode && (
          <div className={cn("flex items-center gap-2 px-3 pt-2 text-xs", !bridgeConnected && "flex-wrap")}>
            <span className="shrink-0 text-muted">{t("localExec.label")}</span>
            <button
              type="button"
              onClick={() => setAgentLocalExecutor(!agentLocalExecutor)}
              disabled={!bridgeConnected}
              className={cn(
                "rounded-md border px-2 py-1 text-xs",
                agentLocalExecutor && bridgeConnected
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-border bg-surface-2 text-fg-1",
                !bridgeConnected && "opacity-50",
              )}
            >
              {!bridgeConnected
                ? t("localExec.disconnected")
                : agentLocalExecutor
                  ? t("localExec.on", { folder: agentLocalFolderRel ? `${bridgeFolder}/${agentLocalFolderRel}` : bridgeFolder })
                  : t("localExec.off")}
            </button>
            {!bridgeConnected && (
              <Link href="/desktop-app" className="shrink-0 whitespace-nowrap text-muted underline hover:text-fg">
                {t("localExec.getApp")}
              </Link>
            )}
            {/* 폴더 선택(102): 연결 루트 하위 폴더 탐색·선택 — CLI 재시작 없이 실행 폴더 변경 */}
            {agentLocalExecutor && bridgeConnected && (
              <button
                type="button"
                onClick={() => { setFolderBrowsePath(""); setFolderPickerOpen((v) => !v); }}
                className="rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-fg-1"
              >
                {t("localExec.folderPick")}
              </button>
            )}
            {/* 다중 디바이스(101): 2대 이상 접속 시 대상 디바이스 선택 — 1대면 현행 토글 UX 유지 */}
            {agentLocalExecutor && bridgeConnected && bridgeDevices.length > 1 && (
              <select
                value={selectedBridgeDevice?.deviceId ?? bridgeDevices[bridgeDevices.length - 1]?.deviceId ?? ""}
                onChange={(e) => setAgentLocalDeviceId(e.target.value || null)}
                className="max-w-[220px] truncate rounded-md border border-border bg-surface-2 px-1.5 py-1 text-xs text-fg-1"
              >
                {/* 같은 PC 의 폴더별 연결은 묶어 보여 준다 — PC 가 한 대뿐이면 묶음 없이 그대로 */}
                {bridgeHostGroups.length > 1
                  ? bridgeHostGroups.map((g) => (
                      <optgroup key={g.hostId} label={g.name}>
                        {g.devices.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>{d.folderName || d.label}</option>
                        ))}
                      </optgroup>
                    ))
                  : bridgeDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
              </select>
            )}
          </div>
        )}
        {/* 폴더 선택(102) 탐색 패널 — 디바이스가 folders 로 열거해 보고한 하위 폴더만 표시 */}
        {agentTaskMode && agentLocalExecutor && bridgeConnected && folderPickerOpen && (
          <div className="mx-3 mt-1 rounded-md border border-border bg-surface-2 p-2 text-xs">
            <div className="flex items-center gap-2 pb-1">
              <span className="min-w-0 flex-1 truncate text-muted">{bridgeFolder}/{folderBrowsePath}</span>
              {folderBrowsePath && (
                <button
                  type="button"
                  onClick={() => setFolderBrowsePath(folderBrowsePath.split("/").slice(0, -1).join("/"))}
                  className="shrink-0 rounded border border-border px-1.5 py-0.5 text-fg-1"
                >
                  {t("localExec.folderUp")}
                </button>
              )}
              <button
                type="button"
                onClick={() => { setAgentLocalFolderRel(folderBrowsePath || null); setFolderPickerOpen(false); }}
                className="shrink-0 rounded border border-accent bg-accent-soft px-1.5 py-0.5 text-accent"
              >
                {t("localExec.folderSelectHere")}
              </button>
            </div>
            {bridgeFoldersError ? (
              <p className="text-muted">{t("localExec.folderUnsupported")}</p>
            ) : bridgeFoldersLoading ? (
              <p className="text-muted">…</p>
            ) : (bridgeFoldersData?.data?.folders?.length ?? 0) === 0 ? (
              <p className="text-muted">{t("localExec.folderEmpty")}</p>
            ) : (
              <div className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">
                {bridgeFoldersData?.data?.folders?.map((f) => (
                  <button
                    key={f.rel}
                    type="button"
                    onClick={() => setFolderBrowsePath(f.rel)}
                    className="rounded border border-border px-1.5 py-0.5 text-fg-1 hover:bg-surface-3"
                  >
                    {f.name}/
                  </button>
                ))}
                {bridgeFoldersData?.data?.truncated && <span className="text-muted">{t("localExec.folderTruncated")}</span>}
              </div>
            )}
          </div>
        )}
        {/* 승인 3모드(Manual/Auto/Skip) — 에이전트 작업 위임 시 이 실행의 도구 승인 정책 선택. */}
        {agentTaskMode && (
          <div className="flex items-center gap-2 px-3 pt-2 text-xs">
            <span className="text-muted">{t("approvalMode.label")}</span>
            <div className="inline-flex overflow-hidden rounded-md border border-border">
              {APPROVAL_MODES.map((m) => (
                <button
                  key={m.v}
                  type="button"
                  onClick={() => setAgentApprovalMode(m.v)}
                  title={m.hint}
                  className={cn(
                    "px-2 py-0.5 font-medium transition",
                    agentApprovalMode === m.v
                      ? "bg-accent text-accent-fg"
                      : "text-muted hover:bg-surface-2",
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {/* 추론 수준(184) — 이 실행의 주 에이전트 턴 thinking. off 가 기본(종전 동작). */}
        {agentTaskMode && (
          <div className="flex items-center gap-2 px-3 pt-2 text-xs">
            <span className="text-muted">{t("thinkingMode.label")}</span>
            <div className="inline-flex overflow-hidden rounded-md border border-border">
              {THINKING_MODES.map((m) => (
                <button
                  key={m.v}
                  type="button"
                  onClick={() => setAgentThinkingLevel(m.v)}
                  title={m.hint}
                  className={cn(
                    "px-2 py-0.5 font-medium transition",
                    agentThinkingLevel === m.v ? "bg-accent text-accent-fg" : "text-muted hover:bg-surface-2",
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 후속 메시지 대기열 — 답변이 끝나면 위에서부터 하나씩 보낸다 */}
        {followupQueue.length > 0 && (
          <div className="px-3 pt-2">
            <p className="mb-1 text-[11px] text-muted">
              {isGenerating ? t("followupQueue.hint") : t("followupQueue.paused")}
            </p>
            <ul className="space-y-1">
              {followupQueue.map((q, i) => (
                <li key={q.id} className="flex items-center gap-2 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-fg-2">
                  <span className="shrink-0 font-mono text-[10px] text-faint">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate" title={q.text}>{q.text}</span>
                  <button
                    type="button"
                    onClick={() => removeFollowup(q.id)}
                    aria-label={t("followupQueue.remove")}
                    title={t("followupQueue.remove")}
                    className="grid h-5 w-5 shrink-0 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* 첨부 칩 — 이미지 썸네일 + 텍스트/파일 칩 */}
        {(files.length > 0 || images.length > 0) && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2">
            {images.map((img) => (
              <span
                key={img.id}
                title={img.name}
                className="relative inline-flex h-12 w-12 shrink-0 overflow-hidden rounded-md border border-border bg-surface-2"
              >
                {/* data URL 미리보기 — next/image 비대상(로컬 base64). eslint-disable 의도적. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.dataUrl} alt={img.name} className="h-full w-full object-cover" />
                <button
                  onClick={() => removeImage(img.id)}
                  aria-label={t("removeAttachment", { name: img.name })}
                  className="absolute right-0 top-0 grid h-4 w-4 place-items-center rounded-bl bg-bg/70 text-muted hover:text-fg"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {files.map((f) => (
              <span
                key={f.id}
                title={f.truncated ? t("attachTruncated", { name: f.name }) : f.name}
                className="inline-flex max-w-[12rem] items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-fg"
              >
                <Paperclip className="h-3 w-3 shrink-0 text-muted" />
                <span className="truncate">{f.name}</span>
                {f.truncated && <Scissors className="h-3 w-3 shrink-0 text-faint" aria-label={t("attachTruncated", { name: f.name })} />}
                <button
                  onClick={() => removeFile(f.id)}
                  aria-label={t("removeAttachment", { name: f.name })}
                  className="shrink-0 text-muted hover:text-fg"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {slashMenuOpen && slashExt && (
          <slashExt.View
            items={slashItems}
            grouped={slashGrouped}
            activeIndex={slashActiveIndex}
            loading={slashLoading}
            onSelect={selectSlashItem}
            onHover={setSlashActiveIndex}
            onViewAll={goToSlashViewAll}
          />
        )}

        <textarea
          ref={taRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            // 사용자가 다시 입력하면 Esc/외부클릭으로 닫았던 메뉴 후보를 재활성화
            if (slashDismissed) setSlashDismissed(false);
            e.target.style.height = "auto";
            e.target.style.height = Math.min(e.target.scrollHeight, 200) + "px";
          }}
          onPaste={(e) => {
            // 클립보드에 파일이 있으면(스크린샷 캡처·Finder 파일 복사) 드롭과 동일하게
            // addFiles 로 첨부한다. preventDefault 로 파일명 텍스트가 입력창에 붙는 것을
            // 막고, 파일이 없는 일반 텍스트 붙여넣기는 기본 동작 그대로 둔다.
            if (e.clipboardData?.files?.length) {
              e.preventDefault();
              void addFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            // 한글 등 IME 조합 중 Enter 는 조합 확정 이벤트가 keydown 을 한 번 더 발생시켜
            // 제출이 2회 실행된다(조합 중이던 음절만 담긴 유령 메시지/작업 생성 실측).
            // keyCode 229 는 isComposing 이 false 로 오는 WebKit 조합 커밋 케이스 보강.
            if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) return;
            // 슬래시 메뉴가 열려 있으면 네비게이션/선택 우선 처리.
            // 활성 인덱스는 항목(0..n-1) + "전체 보기"(n) 를 순회.
            if (slashMenuOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashActiveIndex((i) => (i + 1) % slashNavCount);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashActiveIndex((i) => (i - 1 + slashNavCount) % slashNavCount);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSlashDismissed(true);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                // "전체 보기" 활성 → 그 화면으로 이동
                if (slashActiveIndex === slashViewAllIndex) {
                  e.preventDefault();
                  goToSlashViewAll();
                  return;
                }
                // 항목 활성 → 선택. 없으면 아래 submit 으로 fall-through
                if (slashActiveIndex < slashItems.length) {
                  e.preventDefault();
                  selectSlashItem(slashItems[slashActiveIndex]);
                  return;
                }
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder={t("placeholder")}
          className="block w-full resize-none bg-transparent px-4 pt-2.5 text-sm text-fg outline-none placeholder:text-muted"
        />

        {/* 하단: 첨부 + 스타일 + 모델 칩 + 전송 */}
        <div className="flex items-center gap-1.5 px-2.5 pb-2.5 pt-1">
          {/* 파일 첨부 */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = ""; // 같은 파일 재선택 허용
            }}
          />
          <div ref={plusMenuRef} className="relative">
            <button
              onClick={() => setPlusMenuOpen((v) => !v)}
              className="grid h-8 w-8 place-items-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg disabled:opacity-40"
              title={t("plusMenu.label")}
              aria-label={t("plusMenu.label")}
              aria-expanded={plusMenuOpen}
            >
              <Plus className="h-4 w-4" />
            </button>
            {plusMenuOpen && (
              <div className="absolute bottom-full left-0 z-20 mb-1 w-44 rounded-md border border-border bg-surface-2 p-1 shadow-lg">
                <button
                  type="button"
                  onClick={() => { setPlusMenuOpen(false); fileInputRef.current?.click(); }}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-fg-1 hover:bg-surface-3"
                  title={t("attachFile")}
                >
                  <Paperclip className="h-3.5 w-3.5" />
                  {t("plusMenu.file")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlusMenuOpen(false);
                    if (!agentTaskMode) toggle("agentTaskMode");
                    setAgentLocalExecutor(true);
                    setFolderBrowsePath("");
                    setFolderPickerOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-fg-1 hover:bg-surface-3"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t("plusMenu.folder")}
                </button>
              </div>
            )}
          </div>

          <button
            onClick={cycleStyle}
            className="rounded-md px-2 py-1.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg"
            title={t("responseStyle")}
          >
            {tSettings(`responseStyles.${style}`)}
          </button>

          {/* 추론 강도 — Thinking 토글이 켜진 경우에만 노출. 낮음→보통→높음 순환(스타일 버튼과 동일 패턴).
              모델마다 받는 값이 달라(qwen3.8 은 high 거절) 정규화는 서버가 담당한다. */}
          {thinkingEnabled && (
            <button
              onClick={cycleThinkingLevel}
              className="rounded-md px-2 py-1.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg"
              title={t("thinkingLevel.title")}
            >
              {t(`thinkingLevel.${thinkingLevel}`)}
            </button>
          )}

          {/* 사용 중인 LLM 모델 — 표시 전용 (변경은 설정 → 모델&응답 → 기본 모델).
              '자동' 이면 서버 기본모델명을 병기해 실제 사용 모델을 노출한다.
              게스트는 기본 모델만 사용 가능 → 잠금 아이콘 + 고지 tooltip. */}
          {isGuest && <Lock className="h-3 w-3 shrink-0 text-faint" aria-hidden />}
          {/* 저장한 기본 모델을 못 써(키 꺼짐 등) 자동으로 답하는 중 — 서버 판정 사유를 경고로 보인다 */}
          {!isGuest && isFallbackStatus(fallbackStatus) && (
            <AlertTriangle className="h-3 w-3 shrink-0 text-warning" aria-hidden />
          )}
          <span
            className="max-w-[200px] truncate px-2 py-1.5 text-xs font-medium text-muted"
            title={
              isGuest
                ? tSettings("guestModelNotice")
                : isFallbackStatus(fallbackStatus)
                  ? tSettings(`defaultModel.status.${fallbackStatus}`)
                  : selectedModel === "default" || !selectedModel
                    ? (modelsData?.defaultModel ?? t("modelAuto"))
                    : selectedModel
            }
            aria-label={t("modelLabel")}
          >
            {(() => {
              const nameOf = (fullId: string) =>
                modelsData?.models.find((m) => m.modelId === fullId)?.name ??
                fullId.split(":").slice(1).join(":");
              if (selectedModel === "default" || !selectedModel) {
                return modelsData?.defaultModel
                  ? `${t("modelAuto")} · ${nameOf(modelsData.defaultModel)}`
                  : t("modelAuto");
              }
              return nameOf(selectedModel);
            })()}
          </span>

          {queueable && (
            <button
              onClick={submit}
              disabled={queueFull}
              title={queueFull ? t("followupQueue.full", { max: FOLLOWUP_QUEUE_MAX }) : t("followupQueue.add")}
              aria-label={t("followupQueue.add")}
              className="ml-auto grid h-8 w-8 place-items-center rounded-md bg-accent-soft text-accent transition hover:bg-accent hover:text-accent-fg disabled:opacity-40"
            >
              <ListPlus className="h-4 w-4" />
            </button>
          )}
          {isGenerating ? (
            <button
              onClick={abort}
              aria-label={t("stop")}
              className={cn(!queueable && "ml-auto", "grid h-8 w-8 place-items-center rounded-md bg-surface-3 text-fg transition hover:bg-border-strong")}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              onClick={submit}
              disabled={!text.trim() && files.length === 0 && images.length === 0}
              aria-label={t("send")}
              className="ml-auto grid h-8 w-8 place-items-center rounded-md bg-accent text-accent-fg transition hover:bg-accent-hover disabled:opacity-40"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
      {isGuest && (
        <p className="mt-2 flex items-center justify-center gap-1 text-center text-[11px] text-muted">
          <Lock className="h-3 w-3 shrink-0" aria-hidden />
          {tSettings("guestModelNotice")}
        </p>
      )}
      <p className="mt-2 text-center text-[11px] text-faint">
        {t("disclaimer")}
      </p>
    </div>
  );
}

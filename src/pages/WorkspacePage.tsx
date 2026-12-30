import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Code2,
  Compass,
  Home,
  Network,
  Plus,
  RefreshCw,
  Loader2,
  AlertCircle,
  ExternalLink,
  FolderTree,
  GraduationCap,
  MessageSquare,
  Moon,
  Settings,
  Sun,
  Workflow,
} from 'lucide-react';
import { ChatPanel } from '../components/ChatPanel';
import { FileExplorerPanel } from '../components/FileExplorerPanel';
import { ThemedSelect } from '../components/ThemedSelect';

const SourceCodePanel = lazy(() => import('../components/SourceCodePanel').then((m) => ({ default: m.SourceCodePanel })));
const DiagramExplorerPanel = lazy(() => import('../components/DiagramExplorerPanel').then((m) => ({ default: m.DiagramExplorerPanel })));
const OverviewWalkthroughPanel = lazy(() => import('../components/OverviewWalkthroughPanel').then((m) => ({ default: m.OverviewWalkthroughPanel })));
const InterviewPanel = lazy(() => import('../components/InterviewPanel').then((m) => ({ default: m.InterviewPanel })));
import { useApp } from '../context/AppContext';
import { ApiHtmlFallbackError, apiFetch, safeJson, validateGitHubImportInput } from '../utils/api';
import type {
  AnalyzedFileMeta,
  ChatCitation,
  ChatContext,
  ChatMessageCursor,
  ChatMessage,
  ChatProgress,
  ChatRecord,
  CodeAttachment,
  DiagramType,
  DiagramVisualEdge,
  DiagramVisualNode,
  ExtractedSymbol,
  FileContentResponse,
  FileTreeNode,
  GraphNode,
  KnowledgeGraph,
  RepositoryRecord,
} from '../types/codebase';

type ExplorationMode = 'overview' | 'code' | 'diagrams';

function formatRepoIdLabel(repoId: string): string {
  const parts = repoId.split('__');
  if (parts.length >= 3) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  }
  return repoId.replace('__', '/');
}

export function WorkspacePage({ readOnly = false }: { readOnly?: boolean }) {
  const { repositoryId } = useParams<{ repositoryId?: string }>();
  const navigate = useNavigate();
  const { preferences, user, setCredentialStatus, appTheme, setAppTheme } = useApp();

  const targetRepoId = repositoryId || 'dietrichgebert__ponytail';
  const [hasCustomGeminiKey, setHasCustomGeminiKey] = useState(false);
  const [geminiKeyStatusError, setGeminiKeyStatusError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!user || readOnly) {
      setHasCustomGeminiKey(false);
      setGeminiKeyStatusError(null);
      return;
    }
    setGeminiKeyStatusError(null);
    void Promise.all([apiFetch('/api/settings/keys'), apiFetch('/api/settings/status')])
      .then(async ([keysRes, statusRes]) => {
        const payload = await safeJson<{ keys?: Array<{ provider: string }> }>(keysRes);
        if (!keysRes.ok) throw new Error('Unable to load saved API key status.');
        let hasUsableKey = payload.keys?.some((key) => key.provider === 'gemini') ?? false;
        let warning: string | null = null;
        if (statusRes.ok) {
          const statusPayload = await safeJson<{
            geminiQuota?: { userKeyUndecryptable?: boolean };
          }>(statusRes);
          if (statusPayload.geminiQuota?.userKeyUndecryptable) {
            hasUsableKey = false;
            warning =
              'Saved Gemini key could not be decrypted on this server — re-save your Gemini key below or in Settings.';
          }
        }
        if (!cancelled) {
          setHasCustomGeminiKey(hasUsableKey);
          setGeminiKeyStatusError(warning);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setGeminiKeyStatusError(
            error instanceof TypeError
              ? 'The server is unavailable; saved key status could not be loaded.'
              : error instanceof Error
                ? error.message
                : 'Unable to load saved API key status.'
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user, readOnly]);

  const [repositories, setRepositories] = useState<RepositoryRecord[]>([]);
  const [repository, setRepository] = useState<RepositoryRecord | null>(null);
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [filesMeta, setFilesMeta] = useState<AnalyzedFileMeta[]>([]);
  const [graphNodes, setGraphNodes] = useState<GraphNode[]>([]);
  const fileContentCacheRef = useRef<Map<string, FileContentResponse>>(new Map());

  // Workspace selection & synchronized state
  const [explorationMode, setExplorationMode] = useState<ExplorationMode>('diagrams');
  const [activeDiagramType, setActiveDiagramType] = useState<DiagramType>(preferences.defaultDiagramType);
  const hasManuallyChangedDiagramRef = useRef(false);

  useEffect(() => {
    if (!hasManuallyChangedDiagramRef.current) {
      setActiveDiagramType(preferences.defaultDiagramType);
    }
  }, [preferences.defaultDiagramType]);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileData, setFileData] = useState<FileContentResponse | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [highlightRange, setHighlightRange] = useState<{ start_line: number; end_line: number } | null>(null);
  const [selectedSymbolId, setSelectedSymbolId] = useState<string | null>(null);
  const [selectedSymbolName, setSelectedSymbolName] = useState<string | undefined>(undefined);
  const [selectedGraphNodeId, setSelectedGraphNodeId] = useState<string | null>(null);
  const [selectedNodeName, setSelectedNodeName] = useState<string | undefined>(undefined);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | undefined>(undefined);

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [attachedCode, setAttachedCode] = useState<CodeAttachment | undefined>(undefined);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [loadingChats, setLoadingChats] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextMessageCursor, setNextMessageCursor] = useState<ChatMessageCursor | undefined>();
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [exploredItemIds, setExploredItemIds] = useState<Set<string>>(new Set());
  const [completedTourSteps, setCompletedTourSteps] = useState<Set<number>>(new Set());
  const [progressError, setProgressError] = useState<string | null>(null);
  const [workspaceHistoryLoaded, setWorkspaceHistoryLoaded] = useState(false);
  const activeChatIdRef = useRef<string | null>(null);

  // Quick import modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    if (!showImportModal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowImportModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showImportModal]);

  // Resizable panel widths (percentages)
  const [leftWidth, setLeftWidth] = useState(26);
  const [midWidth, setMidWidth] = useState(20);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [leftPanelMode, setLeftPanelMode] = useState<'chat' | 'interview'>(() => {
    try {
      const saved = window.sessionStorage.getItem(
        `plupus_left_panel:${repositoryId || 'dietrichgebert__ponytail'}`
      );
      return saved === 'interview' ? 'interview' : 'chat';
    } catch {
      return 'chat';
    }
  });

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(`plupus_left_panel:${targetRepoId}`);
      setLeftPanelMode(saved === 'interview' ? 'interview' : 'chat');
    } catch {
      setLeftPanelMode('chat');
    }
  }, [targetRepoId]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(`plupus_left_panel:${targetRepoId}`, leftPanelMode);
    } catch {
      // ignore storage errors
    }
  }, [leftPanelMode, targetRepoId]);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [nodesCollapsed, setNodesCollapsed] = useState(false);
  const [isMockTestActive, setIsMockTestActive] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingDivider = useRef<'left' | 'mid' | null>(null);

  const startDraggingDivider = (divider: 'left' | 'mid', e: React.MouseEvent) => {
    e.preventDefault();
    draggingDivider.current = divider;
    document.body.classList.add('ct-dragging-panels');
  };

  useEffect(() => {
    let rafId = 0;
    const clearDragState = () => {
      draggingDivider.current = null;
      document.body.classList.remove('ct-dragging-panels');
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!draggingDivider.current || !containerRef.current) return;
      const clientX = e.clientX;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!draggingDivider.current || !containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = ((clientX - rect.left) / rect.width) * 100;
        if (draggingDivider.current === 'left') {
          setLeftWidth(Math.min(42, Math.max(18, pct)));
        } else {
          const chatWidthPct = chatCollapsed ? 0 : leftWidth;
          const nextMid = pct - chatWidthPct;
          setMidWidth(Math.min(34, Math.max(14, nextMid)));
        }
      });
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', clearDragState);
    window.addEventListener('blur', clearDragState);
    return () => {
      clearDragState();
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', clearDragState);
      window.removeEventListener('blur', clearDragState);
    };
  }, [chatCollapsed, leftWidth]);

  // Load repository list
  const loadRepoList = useCallback(async () => {
    try {
      const res = await apiFetch('/api/repositories');
      if (res.ok) {
        const json = await safeJson<{ repositories: RepositoryRecord[] }>(res);
        setRepositories(json.repositories);
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  // Poll target repository analysis until ready
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    // Reset selection when switching repo
    setRepository(null);
    setSelectedFilePath(null);
    setFileData(null);
    setHighlightRange(null);
    setSelectedSymbolId(null);
    setSelectedGraphNodeId(null);
    setGraphNodes([]);
    fileContentCacheRef.current.clear();
    setMessages([]);
    setAttachedCode(undefined);
    setChats([]);
    setActiveChatId(null);
    activeChatIdRef.current = null;
    setHasMoreMessages(false);
    setNextMessageCursor(undefined);
    setChatError(null);
    setExploredItemIds(new Set());
    setCompletedTourSteps(new Set());
    setProgressError(null);
    setWorkspaceHistoryLoaded(false);

    let eventSource: EventSource | null = null;

    async function loadReadyAssets(repoRecord: RepositoryRecord) {
      const [filesRes, graphRes] = await Promise.all([
        apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/files`),
        apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/graph`),
      ]);
      if (filesRes.ok && !cancelled) {
        const filesJson = await safeJson<{
          tree: FileTreeNode[];
          files: AnalyzedFileMeta[];
        }>(filesRes);
        setTree(filesJson.tree);
        setFilesMeta(filesJson.files);

        // Auto-select primary entry point or README
        const defaultFile =
          repoRecord.overview?.entryPoints[0]?.file_path ||
          filesJson.files.find((f) => f.path.toLowerCase() === 'readme.md')?.path ||
          filesJson.files[0]?.path;
        if (defaultFile) {
          setSelectedFilePath(defaultFile);
        }
      }
      if (graphRes.ok && !cancelled) {
        try {
          const gJson = await safeJson<{ graph?: KnowledgeGraph }>(graphRes);
          if (gJson.graph?.nodes) {
            setGraphNodes(gJson.graph.nodes);
          }
        } catch {
          // ignore graph load error
        }
      }
      void loadRepoList();
    }

    async function loadAnalysis() {
      try {
        const res = await apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/analysis`);
        if (res.ok) {
          const json = await safeJson<{ repository: RepositoryRecord }>(res);
          if (cancelled) return;
          setRepository(json.repository);

          if (json.repository.stage === 'ready') {
            await loadReadyAssets(json.repository);
            return;
          }
          if (json.repository.stage !== 'error') {
            if (typeof EventSource !== 'undefined' && !eventSource) {
              eventSource = new EventSource(
                `/api/repositories/${encodeURIComponent(targetRepoId)}/events`,
                { withCredentials: true }
              );
              eventSource.onmessage = (evt) => {
                if (cancelled) return;
                try {
                  const data = JSON.parse(evt.data) as { repository?: RepositoryRecord };
                  if (!data.repository) return;
                  setRepository(data.repository);
                  if (data.repository.stage === 'ready') {
                    eventSource?.close();
                    eventSource = null;
                    void loadReadyAssets(data.repository);
                  } else if (data.repository.stage === 'error') {
                    eventSource?.close();
                    eventSource = null;
                  }
                } catch {
                  // ignore malformed SSE event
                }
              };
              eventSource.onerror = () => {
                eventSource?.close();
                eventSource = null;
                if (!cancelled) timer = setTimeout(() => void loadAnalysis(), 1500);
              };
            } else {
              timer = setTimeout(() => void loadAnalysis(), 1200);
            }
          }
        } else {
          timer = setTimeout(() => void loadAnalysis(), 1200);
        }
      } catch {
        timer = setTimeout(() => void loadAnalysis(), 1500);
      }
    }

    void loadRepoList();
    void loadAnalysis();

    return () => {
      cancelled = true;
      eventSource?.close();
      if (timer) clearTimeout(timer);
    };
  }, [targetRepoId, loadRepoList, apiFetch]);

  const loadChatMessages = useCallback(
    async (chatId: string, cursor?: ChatMessageCursor, prepend = false) => {
      const params = new URLSearchParams({ limit: '50' });
      if (cursor) {
        params.set('beforeCreatedAt', String(cursor.createdAt));
        params.set('beforeId', cursor.id);
      }
      const res = await apiFetch(`/api/chats/${encodeURIComponent(chatId)}/messages?${params}`);
      const payload = await safeJson<{
        messages: ChatMessage[];
        hasMore: boolean;
        nextCursor?: ChatMessageCursor;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(payload.error || 'Unable to load chat messages.');
      if (activeChatIdRef.current === chatId) {
        setMessages((current) => (prepend ? [...payload.messages, ...current] : payload.messages));
        setHasMoreMessages(payload.hasMore);
        setNextMessageCursor(payload.nextCursor);
        setChatError(null);
      }
    },
    []
  );

  useEffect(() => {
    if (readOnly || repository?.id !== targetRepoId || repository.stage !== 'ready') return;
    let cancelled = false;
    setLoadingChats(true);
    async function loadWorkspaceHistory() {
      try {
        const [chatsResult, progressResult] = await Promise.allSettled([
          apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/chats`),
          apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/progress`),
        ]);
        if (chatsResult.status === 'rejected') throw chatsResult.reason;
        const chatsRes = chatsResult.value;
        const chatsPayload = await safeJson<{ chats?: ChatRecord[]; error?: string }>(chatsRes);
        if (!chatsRes.ok || !chatsPayload.chats) {
          throw new Error(chatsPayload.error || 'Unable to load repository chats.');
        }
        if (cancelled) return;
        setChats(chatsPayload.chats);
        if (progressResult.status === 'rejected') {
          setProgressError(
            progressResult.reason instanceof Error
              ? progressResult.reason.message
              : 'Unable to load learning progress.'
          );
        } else {
          try {
            const progressPayload = await safeJson<ChatProgress & { error?: string }>(progressResult.value);
            if (!progressResult.value.ok) {
              throw new Error(progressPayload.error || 'Unable to load learning progress.');
            }
            setExploredItemIds(new Set(progressPayload.exploredItems));
            setCompletedTourSteps(
              new Set(progressPayload.tourProgress.filter((item) => item.tourId === 'overview').map((item) => item.stepIndex))
            );
            setProgressError(null);
          } catch (error) {
            setProgressError(error instanceof Error ? error.message : 'Unable to load learning progress.');
          }
        }
        const activeChat = chatsPayload.chats[0];
        setActiveChatId(activeChat?.id ?? null);
        activeChatIdRef.current = activeChat?.id ?? null;
        if (activeChat) await loadChatMessages(activeChat.id);
        else setMessages([]);
        if (!cancelled) setWorkspaceHistoryLoaded(true);
      } catch (error) {
        if (!cancelled) {
          setChatError(error instanceof Error ? error.message : 'Unable to load saved workspace data.');
        }
      } finally {
        if (!cancelled) setLoadingChats(false);
      }
    }
    void loadWorkspaceHistory();
    return () => {
      cancelled = true;
    };
  }, [readOnly, repository?.id, repository?.stage, targetRepoId, loadChatMessages]);

  const loadOlderMessages = useCallback(async () => {
    if (!activeChatId || !nextMessageCursor || loadingOlderMessages) return;
    setLoadingOlderMessages(true);
    try {
      await loadChatMessages(activeChatId, nextMessageCursor, true);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : 'Unable to load older messages.');
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [activeChatId, nextMessageCursor, loadingOlderMessages, loadChatMessages]);

  const markFileExplored = useCallback(
    async (filePath: string) => {
      const nodeId = `file:${filePath}`;
      if (readOnly || exploredItemIds.has(nodeId)) return;
      setExploredItemIds((current) => new Set(current).add(nodeId));
      setProgressError(null);
      try {
        const res = await apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/progress/explored`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nodeId }),
        });
        const payload = await safeJson<{ error?: string }>(res);
        if (!res.ok) throw new Error(payload.error || 'Unable to save file progress.');
      } catch (error) {
        setProgressError(error instanceof Error ? error.message : 'Unable to save file progress.');
      }
    },
    [readOnly, exploredItemIds, targetRepoId, apiFetch]
  );

  const markTourStepComplete = useCallback(
    async (stepIndex: number) => {
      if (readOnly || completedTourSteps.has(stepIndex)) return;
      setCompletedTourSteps((current) => new Set(current).add(stepIndex));
      setProgressError(null);
      try {
        const res = await apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/progress/tours`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tourId: 'overview', stepIndex }),
        });
        const payload = await safeJson<{ error?: string }>(res);
        if (!res.ok) throw new Error(payload.error || 'Unable to save walkthrough progress.');
      } catch (error) {
        setProgressError(error instanceof Error ? error.message : 'Unable to save walkthrough progress.');
      }
    },
    [readOnly, completedTourSteps, targetRepoId, apiFetch]
  );

  useEffect(() => {
    if (selectedFilePath && repository?.stage === 'ready' && (readOnly || workspaceHistoryLoaded)) {
      void markFileExplored(selectedFilePath);
    }
  }, [selectedFilePath, repository?.stage, readOnly, workspaceHistoryLoaded, markFileExplored]);

  const createChat = useCallback(async (): Promise<ChatRecord | null> => {
    setChatError(null);
    try {
      const res = await apiFetch('/api/chats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repositoryId: targetRepoId, title: 'New chat' }),
      });
      const payload = await safeJson<{ chat?: ChatRecord; error?: string }>(res);
      if (!res.ok || !payload.chat) throw new Error(payload.error || 'Unable to create chat.');
      setChats((current) => [payload.chat!, ...current]);
      setActiveChatId(payload.chat.id);
      activeChatIdRef.current = payload.chat.id;
      setMessages([]);
      setHasMoreMessages(false);
      setNextMessageCursor(undefined);
      return payload.chat;
    } catch (error) {
      setChatError(error instanceof Error ? error.message : 'Unable to create chat.');
      return null;
    }
  }, [targetRepoId, apiFetch]);

  const selectChat = useCallback(
    async (chatId: string) => {
      setActiveChatId(chatId);
      activeChatIdRef.current = chatId;
      setMessages([]);
      setChatError(null);
      try {
        await loadChatMessages(chatId);
      } catch (error) {
        setChatError(error instanceof Error ? error.message : 'Unable to load chat.');
      }
    },
    [loadChatMessages]
  );

  const renameChat = useCallback(
    async (chatId: string, title: string) => {
      try {
        const res = await apiFetch(`/api/chats/${encodeURIComponent(chatId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title }),
        });
        const payload = await safeJson<{ chat?: ChatRecord; error?: string }>(res);
        if (!res.ok || !payload.chat) throw new Error(payload.error || 'Unable to rename chat.');
        setChats((current) => current.map((chat) => (chat.id === chatId ? payload.chat! : chat)));
        setChatError(null);
      } catch (error) {
        setChatError(error instanceof Error ? error.message : 'Unable to rename chat.');
      }
    },
    [apiFetch]
  );

  const deleteChat = useCallback(
    async (chatId: string) => {
      try {
        const res = await apiFetch(`/api/chats/${encodeURIComponent(chatId)}`, { method: 'DELETE' });
        const payload = await safeJson<{ error?: string }>(res);
        if (!res.ok) throw new Error(payload.error || 'Unable to delete chat.');
        const remaining = chats.filter((chat) => chat.id !== chatId);
        setChats(remaining);
        if (activeChatIdRef.current === chatId) {
          const nextChat = remaining[0];
          setActiveChatId(nextChat?.id ?? null);
          activeChatIdRef.current = nextChat?.id ?? null;
          setMessages([]);
          setHasMoreMessages(false);
          setNextMessageCursor(undefined);
          if (nextChat) await loadChatMessages(nextChat.id);
        }
        setChatError(null);
      } catch (error) {
        setChatError(error instanceof Error ? error.message : 'Unable to delete chat.');
      }
    },
    [chats, loadChatMessages, apiFetch]
  );

  const clearChats = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/chats`, {
        method: 'DELETE',
      });
      const payload = await safeJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(payload.error || 'Unable to clear repository chats.');
      setChats([]);
      setActiveChatId(null);
      activeChatIdRef.current = null;
      setMessages([]);
      setHasMoreMessages(false);
      setNextMessageCursor(undefined);
      setChatError(null);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : 'Unable to clear repository chats.');
    }
  }, [targetRepoId, apiFetch]);

  const exportChat = useCallback(
    async (chatId: string, format: 'json' | 'markdown') => {
      try {
        const res = await apiFetch(`/api/chats/${encodeURIComponent(chatId)}/export?format=${format}`);
        const payload = await safeJson<{ fileName: string; contentType: string; content: string; error?: string }>(res);
        if (!res.ok) throw new Error(payload.error || 'Unable to export chat.');
        const url = URL.createObjectURL(new Blob([payload.content], { type: payload.contentType }));
        const link = document.createElement('a');
        link.href = url;
        link.download = payload.fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setChatError(null);
      } catch (error) {
        setChatError(error instanceof Error ? error.message : 'Unable to export chat.');
      }
    },
    [apiFetch]
  );

  // Fetch file content whenever selectedFilePath changes
  useEffect(() => {
    if (!selectedFilePath || repository?.stage !== 'ready') return;
    let cancelled = false;

    const cached = fileContentCacheRef.current.get(selectedFilePath);
    if (cached) {
      setFileData(cached);
      setFileLoading(false);
      return;
    }

    async function fetchContent() {
      setFileLoading(true);
      try {
        const res = await apiFetch(
          `/api/repositories/${encodeURIComponent(targetRepoId)}/files/content?path=${encodeURIComponent(selectedFilePath!)}`
        );
        if (res.ok) {
          const json = await safeJson<FileContentResponse>(res);
          fileContentCacheRef.current.set(selectedFilePath!, json);
          if (!cancelled) {
            setFileData(json);
          }
        } else if (!cancelled) {
          setFileData(null);
        }
      } catch {
        if (!cancelled) setFileData(null);
      } finally {
        if (!cancelled) setFileLoading(false);
      }
    }

    void fetchContent();
    return () => {
      cancelled = true;
    };
  }, [targetRepoId, selectedFilePath, repository?.stage, apiFetch]);

  const openCodeLocation = useCallback(
    (filePath: string, startLine?: number, endLine?: number, symbolId?: string) => {
      const cleanPath = filePath.replace(/\\/g, '/').replace(/^\.?\//, '').trim();
      const canonical =
        filesMeta.find((f) => f.path === cleanPath)?.path ||
        filesMeta.find((f) => f.path.toLowerCase() === cleanPath.toLowerCase())?.path ||
        filesMeta.find((f) => f.path.toLowerCase().endsWith(`/${cleanPath.toLowerCase()}`))?.path ||
        cleanPath;

      setSelectedFilePath(canonical);
      setExplorationMode('code');
      if (startLine) {
        setHighlightRange({ start_line: startLine, end_line: endLine ?? startLine });
      } else {
        setHighlightRange(null);
      }
      if (symbolId) {
        setSelectedSymbolId(symbolId);
        setSelectedGraphNodeId((prev) => prev ?? symbolId);
      }
    },
    [filesMeta]
  );

  const loadFileContentCached = useCallback(
    async (filePath: string): Promise<FileContentResponse | null> => {
      const cached = fileContentCacheRef.current.get(filePath);
      if (cached) return cached;
      try {
        const res = await apiFetch(
          `/api/repositories/${encodeURIComponent(targetRepoId)}/files/content?path=${encodeURIComponent(filePath)}`
        );
        if (!res.ok) return null;
        const json = await safeJson<FileContentResponse>(res);
        fileContentCacheRef.current.set(filePath, json);
        return json;
      } catch {
        return null;
      }
    },
    [targetRepoId, apiFetch]
  );

  const handleTraceCode = useCallback(
    async (rawToken: string, citations?: ChatCitation[]): Promise<boolean> => {
      const token = rawToken.trim().replace(/^['"]|['"]$/g, '').replace(/[–—]/g, '-');
      if (!token) return false;

      // Support context labels like "Snippet path/to/file.ts:L10-25" or "A · B"
      const primaryToken = token.includes(' · ') ? token.split(' · ').pop()!.trim() : token;
      const cleaned = primaryToken.replace(/^Snippet\s+/i, '').trim();

      const citationFiles = new Set((citations ?? []).map((c) => c.file_path));

      const findFileMatch = (candidatePath: string): AnalyzedFileMeta | undefined => {
        const norm = candidatePath.replace(/\\/g, '/').replace(/^\.?\//, '').trim();
        if (!norm) return undefined;
        const exact = filesMeta.find((f) => f.path === norm);
        if (exact) return exact;
        const lower = norm.toLowerCase();
        const suffixMatches = filesMeta.filter(
          (f) => f.path.toLowerCase().endsWith(`/${lower}`) || f.name.toLowerCase() === lower
        );
        if (suffixMatches.length === 1) return suffixMatches[0];
        if (suffixMatches.length > 1) {
          return (
            suffixMatches.find((f) => f.path === selectedFilePath) ||
            suffixMatches.find((f) => citationFiles.has(f.path)) ||
            suffixMatches[0]
          );
        }
        return undefined;
      };

      // 0. Standalone line references like "L10-25", "lines 10-25", "line 42"
      const standaloneLineMatch = cleaned.match(/^(?:lines?|L)\s*(\d+)(?:\s*-\s*L?(\d+))?$/i);
      if (standaloneLineMatch) {
        const targetFile = selectedFilePath || citations?.[0]?.file_path;
        if (targetFile) {
          const start = Math.max(1, Number(standaloneLineMatch[1]));
          const end = standaloneLineMatch[2] ? Math.max(start, Number(standaloneLineMatch[2])) : start;
          openCodeLocation(targetFile, start, end);
          return true;
        }
      }

      // 1. Check explicit path + optional line range:
      // Handles "src/foo.ts:10-25", "foo.ts:L12", "foo.ts#L10-25", "foo.ts (lines 10-25)", "foo.ts line 10"
      const pathLineMatch = cleaned.match(
        /^([^\s:#()]+?)(?:\s*(?::|#|\(\s*(?:lines?\s*)?|\s+lines?\s+)L?(\d+)(?:\s*-\s*L?(\d+))?\s*\)?)?$/i
      );
      if (pathLineMatch) {
        const pathCandidate = pathLineMatch[1];
        const startStr = pathLineMatch[2];
        const endStr = pathLineMatch[3];
        const matchedFile = findFileMatch(pathCandidate);
        if (matchedFile) {
          if (startStr) {
            const start = Math.max(1, Number(startStr));
            const end = endStr ? Math.max(start, Number(endStr)) : start;
            openCodeLocation(matchedFile.path, start, end);
            return true;
          }
          const cit = citations?.find((c) => c.file_path === matchedFile.path);
          openCodeLocation(
            matchedFile.path,
            cit?.start_line ?? 1,
            cit?.end_line ?? Math.min(30, matchedFile.lineCount || 30)
          );
          return true;
        }
      }

      // 2. Check file#symbol (e.g. personalities.ts#getScore)
      if (cleaned.includes('#')) {
        const [leftPath, rightSym] = cleaned.split('#');
        const matchedFile = findFileMatch(leftPath);
        if (matchedFile) {
          const fc = await loadFileContentCached(matchedFile.path);
          if (fc) {
            const targetSym = rightSym.replace(/\(\)$/, '').trim().toLowerCase();
            const sym = fc.symbols.find((s) => s.name.toLowerCase() === targetSym);
            if (sym) {
              openCodeLocation(matchedFile.path, sym.start_line, sym.end_line, sym.id);
              return true;
            }
          }
        }
      }

      // Build symbol / identifier search candidates (strip keywords like export/const/function, parens, and prefixes)
      const withoutKeywords = cleaned
        .replace(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|var|type|interface|class|enum|def)\s+/i, '')
        .trim();
      const noParens = withoutKeywords.replace(/\([^)]*\)$/, '').trim();
      const baseIdent = noParens.includes('.') ? noParens.split('.').pop()!.trim() : noParens;
      const identCandidates = Array.from(
        new Set([noParens, baseIdent, withoutKeywords, cleaned].filter((s) => s.length >= 2))
      );

      // 3. Check symbols in currently open file
      if (fileData) {
        const localSym = fileData.symbols.find((s) =>
          identCandidates.some((c) => s.name === c || s.name.toLowerCase() === c.toLowerCase())
        );
        if (localSym) {
          openCodeLocation(fileData.file.path, localSym.start_line, localSym.end_line, localSym.id);
          return true;
        }
      }

      // 4. Check Knowledge Graph nodes across entire repository (functions, classes, routes, files)
      let nodesToSearch = graphNodes;
      if (nodesToSearch.length === 0) {
        try {
          const gRes = await apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/graph`);
          if (gRes.ok) {
            const gJson = await safeJson<{ graph?: KnowledgeGraph }>(gRes);
            if (gJson.graph?.nodes) {
              nodesToSearch = gJson.graph.nodes;
              setGraphNodes(nodesToSearch);
            }
          }
        } catch {
          // ignore
        }
      }

      if (nodesToSearch.length > 0) {
        const matchingNodes = nodesToSearch.filter((n) => {
          if (!n.file_path) return false;
          return identCandidates.some(
            (c) => n.name === c || n.name.toLowerCase() === c.toLowerCase()
          );
        });
        if (matchingNodes.length > 0) {
          const best =
            matchingNodes.find((n) => n.file_path === selectedFilePath) ||
            matchingNodes.find((n) => n.file_path && citationFiles.has(n.file_path)) ||
            matchingNodes.find((n) => n.type !== 'file') ||
            matchingNodes[0];
          if (best.file_path) {
            openCodeLocation(
              best.file_path,
              best.start_line ?? 1,
              best.end_line ?? best.start_line ?? 25,
              best.type === 'file' ? undefined : best.id
            );
            return true;
          }
        }
      }

      // 5. Search declarations in currently open file and cited files
      const searchDeclInContent = (content: string, needles: string[]): number | null => {
        const lines = content.split('\n');
        for (const needle of needles) {
          if (needle.length < 2) continue;
          const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (!/^[A-Za-z0-9_$-]+$/.test(needle)) continue;
          const declRe = new RegExp(
            `\\b(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?(?:function|const|let|var|type|interface|class|enum|def)\\s+${escaped}\\b`,
            'i'
          );
          for (let i = 0; i < lines.length; i += 1) {
            if (declRe.test(lines[i])) return i + 1;
          }
        }
        return null;
      };

      const searchLineInContent = (content: string, needles: string[]): number | null => {
        const lines = content.split('\n');
        for (const needle of needles) {
          if (needle.length < 2) continue;
          const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const wordRe = /^[A-Za-z0-9_$-]+$/.test(needle) ? new RegExp(`\\b${escaped}\\b`, 'i') : null;
          for (let i = 0; i < lines.length; i += 1) {
            if (wordRe ? wordRe.test(lines[i]) : lines[i].includes(needle)) {
              return i + 1;
            }
          }
        }
        return null;
      };

      if (fileData) {
        const declLine = searchDeclInContent(fileData.content, identCandidates);
        if (declLine) {
          openCodeLocation(fileData.file.path, declLine, Math.min(fileData.file.lineCount || declLine + 15, declLine + 15));
          return true;
        }
      }

      const loadedCitedFiles: FileContentResponse[] = [];
      for (const cit of citations ?? []) {
        const fc = await loadFileContentCached(cit.file_path);
        if (!fc) continue;
        loadedCitedFiles.push(fc);
        const sym = fc.symbols.find((s) =>
          identCandidates.some((c) => s.name === c || s.name.toLowerCase() === c.toLowerCase())
        );
        if (sym) {
          openCodeLocation(fc.file.path, sym.start_line, sym.end_line, sym.id);
          return true;
        }
        const declLine = searchDeclInContent(fc.content, identCandidates);
        if (declLine) {
          openCodeLocation(fc.file.path, declLine, Math.min(fc.file.lineCount || declLine + 15, declLine + 15));
          return true;
        }
      }

      // 6. Full-repository backend trace search across every analyzed file (declarations, types, constants, snippets)
      const traceQuery = baseIdent || noParens || cleaned;
      if (traceQuery.length >= 2) {
        try {
          const preferred = selectedFilePath || citations?.[0]?.file_path || '';
          const traceRes = await apiFetch(
            `/api/repositories/${encodeURIComponent(targetRepoId)}/trace?q=${encodeURIComponent(traceQuery)}&preferredFile=${encodeURIComponent(preferred)}`
          );
          if (traceRes.ok) {
            const traceJson = await safeJson<{
              match: {
                file_path: string;
                start_line: number;
                end_line: number;
                symbol_id?: string;
              } | null;
            }>(traceRes);
            if (traceJson.match) {
              openCodeLocation(
                traceJson.match.file_path,
                traceJson.match.start_line,
                traceJson.match.end_line,
                traceJson.match.symbol_id
              );
              return true;
            }
          }
        } catch {
          // ignore if trace endpoint unavailable
        }
      }

      // 6b. Local / cited usage line fallback if backend returned no match
      if (fileData) {
        const hitLine = searchLineInContent(fileData.content, identCandidates);
        if (hitLine) {
          openCodeLocation(fileData.file.path, hitLine, hitLine);
          return true;
        }
      }
      for (const fc of loadedCitedFiles) {
        const hitLine = searchLineInContent(fc.content, identCandidates);
        if (hitLine) {
          openCodeLocation(fc.file.path, hitLine, hitLine);
          return true;
        }
      }

      // 7. Fallback: partial filename match if a single clear file matches (e.g. "personalities")
      if (baseIdent.length >= 4) {
        const lower = baseIdent.toLowerCase();
        const fileHit =
          filesMeta.find((f) => f.name.toLowerCase().replace(/\.[^.]+$/, '') === lower) ||
          filesMeta.find((f) => f.path.toLowerCase().includes(lower));
        if (fileHit) {
          openCodeLocation(fileHit.path, 1, Math.min(30, fileHit.lineCount || 30));
          return true;
        }
      }

      return false;
    },
    [
      filesMeta,
      selectedFilePath,
      fileData,
      graphNodes,
      targetRepoId,
      openCodeLocation,
      loadFileContentCached,
      apiFetch,
    ]
  );

  const handleSelectFile = useCallback((filePath: string) => {
    setSelectedFilePath(filePath);
    setHighlightRange(null);
    setSelectedSymbolId(null);
    setSelectedSymbolName(undefined);
    setSelectedGraphNodeId(`file:${filePath}`);
    setExplorationMode('code');
  }, []);

  const handleSelectSymbol = useCallback((sym: ExtractedSymbol) => {
    setSelectedSymbolId(sym.id);
    setSelectedSymbolName(sym.name);
    setSelectedGraphNodeId(sym.id);
    setHighlightRange({ start_line: sym.start_line, end_line: sym.end_line });
  }, []);

  const handleSelectDiagramNode = useCallback((node: DiagramVisualNode | null) => {
    if (!node) {
      setSelectedGraphNodeId(null);
      setSelectedNodeName(undefined);
      setSelectedEdgeId(undefined);
      return;
    }
    setSelectedGraphNodeId(node.graphNodeId);
    setSelectedNodeName(node.label);
    setSelectedEdgeId(undefined);
    if (node.file_path) {
      setSelectedFilePath(node.file_path);
      if (node.start_line) {
        setHighlightRange({ start_line: node.start_line, end_line: node.end_line ?? node.start_line });
      }
    }
  }, []);

  const currentChatContext: ChatContext = {
    selectedFilePath: selectedFilePath ?? undefined,
    selectedSymbolId: selectedSymbolId ?? undefined,
    selectedSymbolName,
    selectedCodeRange: highlightRange ?? undefined,
    selectedDiagramType: explorationMode === 'diagrams' ? activeDiagramType : undefined,
    selectedNodeId: selectedGraphNodeId ?? undefined,
    selectedNodeName,
    selectedEdgeId,
    attachedCode,
  };

  const sendQuestion = useCallback(
    async (
      question: string,
      overrideContext?: ChatContext
    ) => {
      if (readOnly) {
        navigate('/login');
        return;
      }
      const ctxToUse = overrideContext ?? currentChatContext;
      const contextLabels: string[] = [];
      if (ctxToUse.selectedNodeName) contextLabels.push(ctxToUse.selectedNodeName);
      if (ctxToUse.selectedSymbolName) contextLabels.push(ctxToUse.selectedSymbolName);
      if (ctxToUse.selectedFilePath) contextLabels.push(ctxToUse.selectedFilePath);
      if (ctxToUse.attachedCode) {
        contextLabels.push(
          `Snippet ${ctxToUse.attachedCode.file_path}:L${ctxToUse.attachedCode.start_line}-${ctxToUse.attachedCode.end_line}`
        );
      }

      const userMsg: ChatMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: question,
        timestamp: new Date().toISOString(),
        contextLabel: contextLabels.join(' · ') || undefined,
      };

      setMessages((current) => [...current, userMsg]);
      setChatLoading(true);
      let chatId = activeChatIdRef.current;

      try {
        if (!chatId) {
          const createdChat = await createChat();
          if (!createdChat) throw new Error('Unable to create a chat for this question.');
          chatId = createdChat.id;
        }
        let json: {
          answer?: string;
          citations?: ChatMessage['citations'];
          confidenceSummary?: ChatMessage['confidenceSummary'];
          modelUsed?: string;
          userMessage?: ChatMessage;
          assistantMessage?: ChatMessage;
          error?: string;
        } = {};

        const reqInit: RequestInit = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question,
            contextLabel: contextLabels.join(' · '),
            context: ctxToUse,
          }),
        };

        let streamRes: Response | null = null;
        try {
          streamRes = await apiFetch(
            `/api/chats/${encodeURIComponent(chatId)}/messages/stream`,
            reqInit
          );
          if (streamRes.status === 404) {
            streamRes = null;
          }
        } catch (streamErr) {
          if (!(streamErr instanceof ApiHtmlFallbackError)) {
            throw streamErr;
          }
          streamRes = null;
        }

        if (!streamRes) {
          streamRes = await apiFetch(`/api/chats/${encodeURIComponent(chatId)}/messages`, reqInit);
        }

        const isSse =
          Boolean(
            streamRes.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
          ) && Boolean(streamRes.body);
        if (isSse && streamRes.ok) {
          const streamMsgId = `stream_${Date.now()}`;
          if (activeChatIdRef.current === chatId) {
            setMessages((current) => [
              ...current,
              {
                id: streamMsgId,
                role: 'assistant',
                content: '',
                timestamp: new Date().toISOString(),
              },
            ]);
          }
          const reader = streamRes.body!.getReader();
          const decoder = new TextDecoder();
          let sseBuffer = '';
          let streamedText = '';

          try {
            const processFrame = (frame: string) => {
              let evtName = 'message';
              const dataLines: string[] = [];
              for (const rawLine of frame.split(/\r?\n/)) {
                if (rawLine.startsWith('event:')) evtName = rawLine.slice(6).trim();
                else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trim());
              }
              if (dataLines.length === 0) return;
              const payload = JSON.parse(dataLines.join('\n')) as typeof json & { text?: string };
              if (evtName === 'delta' && payload.text) {
                streamedText += payload.text;
                if (activeChatIdRef.current === chatId) {
                  const snapshot = streamedText;
                  setMessages((current) =>
                    current.map((m) => (m.id === streamMsgId ? { ...m, content: snapshot } : m))
                  );
                }
              } else if (evtName === 'done') {
                json = payload;
              } else if (evtName === 'error') {
                throw new Error(payload.error || 'Unable to generate explanation.');
              }
            };

            while (true) {
              const { value, done } = await reader.read();
              if (done) {
                sseBuffer += decoder.decode();
                if (sseBuffer.trim()) processFrame(sseBuffer);
                break;
              }
              sseBuffer += decoder.decode(value, { stream: true });
              const frames = sseBuffer.split(/\r?\n\r?\n/);
              sseBuffer = frames.pop() ?? '';
              for (const frame of frames) {
                processFrame(frame);
              }
            }
          } finally {
            setMessages((current) => current.filter((m) => m.id !== streamMsgId));
          }
        } else {
          json = await safeJson<typeof json>(streamRes);
          if (!streamRes.ok) {
            throw new Error(json.error || 'Unable to generate explanation.');
          }
        }

        if (!json.userMessage || !json.assistantMessage) {
          throw new Error('The server returned an incomplete chat response.');
        }

        if (activeChatIdRef.current === chatId) {
          setMessages((current) => [
            ...current.filter((message) => message.id !== userMsg.id),
            json.userMessage!,
            json.assistantMessage!,
          ]);
        }
        setChats((current) =>
          current.map((chat) =>
            chat.id === chatId
              ? { ...chat, title: chat.title === 'New chat' ? question.slice(0, 80) : chat.title, updatedAt: Date.now() }
              : chat
          )
        );

        // Automatically highlight primary cited code if user is in code mode or no lines highlighted
        if (activeChatIdRef.current === chatId && json.citations && json.citations[0] && explorationMode === 'code') {
          setSelectedFilePath(json.citations[0].file_path);
          setHighlightRange({
            start_line: json.citations[0].start_line,
            end_line: json.citations[0].end_line,
          });
        }
      } catch (err) {
        if (!chatId || activeChatIdRef.current === chatId) {
          setMessages((prev) => [
            ...prev,
            {
              id: `err_${Date.now()}`,
              role: 'assistant',
              content: '',
              timestamp: new Date().toISOString(),
              error: err instanceof Error ? err.message : 'Chat request failed.',
            },
          ]);
        }
      } finally {
        setChatLoading(false);
      }
    },
    [
      currentChatContext,
      explorationMode,
      readOnly,
      navigate,
      createChat,
      apiFetch,
    ]
  );

  const handleQuickApplyGeminiKey = useCallback(
    async (apiKey: string, retryQuestion?: string): Promise<string | null> => {
      try {
        const model = 'gemini-2.5-flash';
        const res = await apiFetch('/api/settings/keys/gemini/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            value: apiKey,
            model,
          }),
        });
        const json = await safeJson<{
          valid?: boolean;
          model?: string;
          error?: string;
          note?: string;
        }>(res);
        if (!res.ok) {
          return json.error || 'Failed to verify Gemini API key.';
        }
        if (!json.valid) {
          return json.error || 'Gemini API key verification failed.';
        }
        const resolvedModel = json.model || model;
        const saveResponse = await apiFetch('/api/settings/keys/gemini', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ value: apiKey, model: resolvedModel }),
        });
        const saved = await safeJson<{ error?: string }>(saveResponse);
        if (!saveResponse.ok) return saved.error || 'Gemini API key could not be saved.';
        setHasCustomGeminiKey(true);
        setCredentialStatus({
          geminiVerified: true,
          geminiMessage: `Verified (${resolvedModel})`,
          githubVerified: null,
        });
        if (retryQuestion) {
          setMessages((current) => {
            if (current.length === 0) return current;
            const last = current[current.length - 1];
            if (last?.error) {
              const prev = current[current.length - 2];
              if (prev?.id.startsWith('u_') && prev.content === retryQuestion) {
                return current.slice(0, -2);
              }
              return current.slice(0, -1);
            }
            return current;
          });
          void sendQuestion(retryQuestion);
        }
        return null;
      } catch (err) {
        return err instanceof TypeError
          ? 'Unable to reach the server. Your key was not saved; check the connection and try again.'
          : err instanceof Error
            ? err.message
            : 'Verification failed.';
      }
    },
    [setCredentialStatus, sendQuestion]
  );

  const handleQuickImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) {
      navigate('/login');
      return;
    }
    setImportError(null);
    const targetInput = importUrl.trim();
    const validationError = validateGitHubImportInput(targetInput);
    if (validationError) {
      setImportError(validationError);
      return;
    }
    try {
      const res = await apiFetch('/api/repositories/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetInput }),
      });
      const json = await safeJson<{ repository?: RepositoryRecord; error?: string }>(res);
      if (!res.ok || !json.repository) {
        throw new Error(json.error || 'Failed to import repository.');
      }
      setShowImportModal(false);
      setImportUrl('');
      navigate(`/workspace/${encodeURIComponent(json.repository.id)}`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed.');
    }
  };

  const handleRetryAnalysis = async () => {
    if (readOnly) {
      navigate('/login');
      return;
    }
    if (!repository) return;
    try {
      const analyzeRes = await apiFetch('/api/repositories/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: repository.url, forceRefresh: true }),
      });
      const analyzeJson = await safeJson<{ repository?: RepositoryRecord; error?: string }>(analyzeRes);
      if (!analyzeRes.ok) {
        throw new Error(analyzeJson.error || 'Failed to retry repository analysis.');
      }
      const res = await apiFetch(`/api/repositories/${encodeURIComponent(targetRepoId)}/analysis`);
      if (res.ok) {
        const json = await safeJson<{ repository: RepositoryRecord }>(res);
        setRepository(json.repository);
      } else if (analyzeJson.repository) {
        setRepository(analyzeJson.repository);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to retry repository analysis.';
      setRepository((prev) => (prev ? { ...prev, stage: 'error', error: msg, stageMessage: msg } : prev));
    }
  };

  const handleAttachCode = useCallback(
    async (att: CodeAttachment) => {
      setAttachedCode(att);
      if (att.file_path && att.start_line && att.end_line) {
        // If dragged from Diagram Explorer, fetch the actual line range when fileData isn't already open for it
        if (fileData?.file.path === att.file_path) {
          const lines = fileData.content
            .split('\n')
            .slice(att.start_line - 1, att.end_line)
            .join('\n');
          if (lines.trim()) {
            setAttachedCode({ ...att, code: lines.slice(0, 2500) });
          }
          return;
        }
        try {
          const res = await apiFetch(
            `/api/repositories/${encodeURIComponent(targetRepoId)}/files/content?path=${encodeURIComponent(att.file_path)}`
          );
          if (res.ok) {
            const json = await safeJson<FileContentResponse>(res);
            const lines = json.content
              .split('\n')
              .slice(att.start_line - 1, att.end_line)
              .join('\n');
            if (lines.trim()) {
              setAttachedCode({ ...att, code: lines.slice(0, 2500) });
            }
          }
        } catch {
          // keep initial attachment
        }
      }
    },
    [fileData, targetRepoId, apiFetch]
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0B0D10] text-[#E6E9EF]">
      {/* Workspace Header Bar */}
      <header className="relative z-30 mx-2 mt-2 flex h-12 shrink-0 items-center justify-between gap-4 rounded-2xl border border-[#232832] bg-[#111419] px-4">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            to="/"
            aria-label="Plupus home"
            className="flex items-center gap-2 whitespace-nowrap shrink-0 hover:text-sky-400 transition-colors"
          >
            <img src="/brand/plupus-logo.png" alt="" className="brand-octopus h-7 w-7" />
            <span className="brand-wordmark text-xl leading-none">PLUPUS</span>
          </Link>
          <span className="text-[#323947]">/</span>

          {/* Repository Switcher */}
          <ThemedSelect
            ariaLabel="Select repository"
            value={targetRepoId}
            onChange={(nextRepoId) => navigate(`/workspace/${encodeURIComponent(nextRepoId)}`)}
            options={[
              ...repositories.map((r) => ({
                value: r.id,
                label: `${r.fullName}${r.isFeaturedDemo ? ' (Demo)' : ''}`,
              })),
              ...(!repositories.some((r) => r.id === targetRepoId)
                ? [{ value: targetRepoId, label: formatRepoIdLabel(targetRepoId) }]
                : []),
            ]}
            className="w-[220px] max-w-[240px]"
            buttonClassName="px-2.5 py-1 font-mono text-xs"
          />

          {!readOnly && <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="inline-flex items-center gap-1 rounded border border-[#232832] bg-[#161A21] px-2 py-1 text-[11px] font-medium text-[#D1D5DB] hover:border-sky-500/50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="h-3 w-3" />
            <span>Import Repo</span>
          </button>}

          {repository?.commitSha && (
            <span className="hidden lg:inline font-mono text-[11px] tabular-nums text-[#6B7280] whitespace-nowrap">
              {repository.defaultBranch} · {repository.commitSha.slice(0, 7)}
            </span>
          )}
        </div>

        {/* Right Header Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {repository && (
            <a
              href={repository.url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open repository on GitHub"
              aria-label="Open repository on GitHub"
              className="rounded border border-[#232832] p-1.5 text-[#9CA3AF] hover:text-[#E6E9EF]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </header>

      {/* Main Content: Loading / Error OR Three Resizable Panels */}
      {!repository || (repository.stage !== 'ready' && repository.stage !== 'error') ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-sky-400 mb-3" />
          <h2 className="text-sm font-semibold text-[#F3F4F6]">
            Analyzing {repository?.fullName ?? formatRepoIdLabel(targetRepoId)}...
          </h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            {repository?.stageMessage ?? 'Fetching repository and running static analysis...'}
          </p>
          {repository && (
            <div className="mt-4 w-64 overflow-hidden rounded-full bg-[#1A1F28] h-1.5">
              <div
                className="h-full bg-sky-500 transition-all duration-300"
                style={{ width: `${repository.progress}%` }}
              />
            </div>
          )}
        </div>
      ) : repository.stage === 'error' ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center space-y-3">
          <AlertCircle className="h-7 w-7 text-rose-400" />
          <h2 className="text-sm font-semibold text-[#F3F4F6]">
            Failed to analyze {repository.fullName}
          </h2>
          <p className="max-w-md text-xs text-rose-300">{repository.error || repository.stageMessage}</p>
          <div className="flex items-center gap-3">
            {!readOnly && <button
              type="button"
              onClick={() => void handleRetryAnalysis()}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-500 px-3.5 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Analysis</span>
            </button>}
            <Link
              to="/"
              className="rounded-md border border-[#232832] px-3.5 py-2 text-xs text-[#D1D5DB] hover:text-[#E6E9EF]"
            >
              Back to Explore
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 gap-2 overflow-hidden p-2 select-text">
          <nav aria-label="Workspace navigation" className="flex h-full w-11 shrink-0 flex-col items-center gap-1 rounded-2xl border border-[#232832] bg-[#111419] py-2 select-none">
            <button
              type="button"
              onClick={() => setFilesCollapsed((collapsed) => !collapsed)}
              title={filesCollapsed ? 'Show File Explorer' : 'Hide File Explorer'}
              aria-label="File Explorer"
              aria-pressed={!filesCollapsed}
              className={`rounded-md p-2 transition-colors ${
                filesCollapsed
                  ? 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
                  : 'bg-sky-500/15 text-sky-300'
              }`}
            >
              <FolderTree className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (leftPanelMode !== 'chat' || chatCollapsed) {
                  setLeftPanelMode('chat');
                  setChatCollapsed(false);
                } else {
                  setChatCollapsed(true);
                }
              }}
              title={chatCollapsed || leftPanelMode !== 'chat' ? 'Show Plupus Chat' : 'Hide Plupus Chat'}
              aria-label="Plupus Chat"
              aria-pressed={!chatCollapsed && leftPanelMode === 'chat'}
              className={`rounded-md p-2 transition-colors cursor-pointer ${
                !chatCollapsed && leftPanelMode === 'chat'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
              }`}
            >
              <MessageSquare className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (leftPanelMode === 'interview' && !chatCollapsed) {
                  setLeftPanelMode('chat');
                } else {
                  setLeftPanelMode('interview');
                  setChatCollapsed(false);
                }
              }}
              title={leftPanelMode === 'interview' && !chatCollapsed ? 'Return to Plupus Chat' : 'Interview Mode'}
              aria-label="Interview Mode"
              aria-pressed={!chatCollapsed && leftPanelMode === 'interview'}
              className={`rounded-md p-2 transition-colors cursor-pointer ${
                !chatCollapsed && leftPanelMode === 'interview'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
              }`}
            >
              <GraduationCap className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setNodesCollapsed((collapsed) => !collapsed)}
              title={nodesCollapsed ? 'Show Nodes Panel' : 'Hide Nodes Panel'}
              aria-label="Nodes Panel"
              aria-pressed={!nodesCollapsed}
              className={`rounded-md p-2 transition-colors cursor-pointer ${
                nodesCollapsed
                  ? 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
                  : 'bg-sky-500/15 text-sky-300'
              }`}
            >
              <Workflow className="h-4 w-4" />
            </button>
            <div className="my-1 h-px w-6 bg-[#232832]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setExplorationMode('diagrams')}
              title="Architecture & Diagrams"
              aria-label="Architecture & Diagrams"
              aria-pressed={explorationMode === 'diagrams'}
              className={`rounded-md p-2 transition-colors cursor-pointer ${
                explorationMode === 'diagrams'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
              }`}
            >
              <Network className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setExplorationMode('code')}
              title="Source Code"
              aria-label="Source Code"
              aria-pressed={explorationMode === 'code'}
              className={`rounded-md p-2 transition-colors cursor-pointer ${
                explorationMode === 'code'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
              }`}
            >
              <Code2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setExplorationMode('overview')}
              title="Overview & Walkthrough"
              aria-label="Overview & Walkthrough"
              aria-pressed={explorationMode === 'overview'}
              className={`rounded-md p-2 transition-colors cursor-pointer ${
                explorationMode === 'overview'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300'
              }`}
            >
              <Compass className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setAppTheme(appTheme === 'dark' ? 'light' : 'dark')}
              title={appTheme === 'dark' ? 'Switch to Light Mode (Icy Glass)' : 'Switch to Dark Mode'}
              aria-label={appTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="mt-auto rounded-md p-2 text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300 transition-colors cursor-pointer"
            >
              {appTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Link
              to="/settings"
              title="Settings"
              aria-label="Settings"
              className="rounded-md p-2 text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300"
            >
              <Settings className="h-4 w-4" />
            </Link>
            <Link
              to="/"
              title="Home"
              aria-label="Home"
              className="rounded-md p-2 text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-sky-300"
            >
              <Home className="h-4 w-4" />
            </Link>
          </nav>

          <div ref={containerRef} className="flex min-w-0 flex-1 overflow-hidden">

          {/* Panel A: Chat */}
          {!chatCollapsed && (
            <div style={{ width: `${leftWidth}%` }} className="h-full min-w-[240px] shrink-0 overflow-hidden rounded-2xl border border-[#232832]">
              {readOnly ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#111419] p-6 text-center">
                  <MessageSquare className="h-6 w-6 text-sky-400" />
                  <h2 className="text-sm font-semibold text-[#F3F4F6]">Explore the featured demo</h2>
                  <p className="text-xs leading-relaxed text-[#9CA3AF]">
                    Sign in to ask questions, import repositories, and use your own API keys.
                  </p>
                  <Link
                    to="/login"
                    className="rounded-md bg-sky-500 px-3.5 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400"
                  >
                    Sign in
                  </Link>
                </div>
              ) : leftPanelMode === 'interview' ? (
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center bg-[#111419] text-xs text-[#9CA3AF]">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
                      Loading Interview Prep...
                    </div>
                  }
                >
                  <InterviewPanel
                    repositoryId={repository.id}
                    repositoryName={repository.name}
                    context={currentChatContext}
                    hasCustomGeminiKey={hasCustomGeminiKey}
                    onQuickApplyGeminiKey={(key) => handleQuickApplyGeminiKey(key)}
                    onCollapse={() => setChatCollapsed(true)}
                    onOpenCitation={(fp, s, e) => openCodeLocation(fp, s, e)}
                    onTraceCode={handleTraceCode}
                    onActiveMockTestChange={setIsMockTestActive}
                    filePaths={filesMeta.map((f) => f.path)}
                    currentFilePath={selectedFilePath ?? undefined}
                    currentSymbols={(fileData?.symbols ?? []).map((s) => s.name)}
                    graphNodes={graphNodes}
                    moduleNames={(repository.overview?.majorModules ?? []).map((m) => m.name)}
                    libraries={[
                      ...(repository.overview?.frameworks ?? []),
                      ...(repository.overview?.infrastructureTools ?? []),
                    ]}
                  />
                </Suspense>
              ) : <ChatPanel
                repositoryName={repository.name}
                onCollapse={() => setChatCollapsed(true)}
                messages={messages}
                loading={chatLoading}
                context={currentChatContext}
                hasCustomGeminiKey={hasCustomGeminiKey}
                keyStatusError={geminiKeyStatusError ?? undefined}
                onQuickApplyGeminiKey={handleQuickApplyGeminiKey}
                onClearAttachedCode={() => setAttachedCode(undefined)}
                onAttachCode={(att) => void handleAttachCode(att)}
                onSendMessage={(q) => void sendQuestion(q)}
                onClearChat={() => void clearChats()}
                chats={chats}
                activeChatId={activeChatId}
                loadingChats={loadingChats}
                chatError={chatError}
                hasMoreMessages={hasMoreMessages}
                loadingOlderMessages={loadingOlderMessages}
                onCreateChat={() => void createChat()}
                onSelectChat={(chatId) => void selectChat(chatId)}
                onRenameChat={(chatId, title) => void renameChat(chatId, title)}
                onDeleteChat={(chatId) => void deleteChat(chatId)}
                onExportChat={(chatId, format) => void exportChat(chatId, format)}
                onLoadOlderMessages={() => void loadOlderMessages()}
                onOpenCitation={(fp, s, e) => openCodeLocation(fp, s, e)}
                onTraceCode={handleTraceCode}
              />}
            </div>
          )}

          {/* Resize Handle 1 */}
          {!chatCollapsed && (
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startDraggingDivider('left', e)}
              className="w-2 shrink-0 cursor-col-resize select-none rounded-full bg-transparent hover:bg-sky-500/40 transition-colors"
            />
          )}

          {/* Panel B: File Explorer */}
          {!filesCollapsed && (
            <div style={{ width: `${midWidth}%` }} className="flex h-full min-w-[200px] shrink-0 flex-col overflow-hidden rounded-l-2xl border-y border-l border-r border-[#232832]">
              {progressError && (
                <p role="alert" className="border-b border-rose-900/50 bg-rose-950/30 px-3 py-2 text-[11px] text-rose-300">
                  {progressError}
                </p>
              )}
              <div className="min-h-0 flex-1">
              <FileExplorerPanel
                tree={tree}
                filesMeta={filesMeta}
                selectedFilePath={selectedFilePath}
                exploredItemIds={exploredItemIds}
                exploredCount={exploredItemIds.size}
                onSelectFile={handleSelectFile}
                onCollapse={() => setFilesCollapsed(true)}
                incomingDeps={fileData?.incomingDependencies ?? []}
                outgoingDeps={fileData?.outgoingDependencies ?? []}
              />
              </div>
            </div>
          )}

          {/* Resize Handle 2 */}
          {!filesCollapsed && (
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startDraggingDivider('mid', e)}
              className="relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize select-none bg-transparent hover:bg-sky-500/40 transition-colors"
            />
          )}

          {/* Panel C: Code & Visual Exploration */}
          <div className={`flex-1 h-full min-w-[360px] overflow-hidden border-[#232832] ${filesCollapsed ? 'rounded-2xl border' : 'rounded-r-2xl border-y border-r'}`}>
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center bg-[#0B0D10] text-xs text-[#9CA3AF]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
                  Loading panel...
                </div>
              }
            >
              <DiagramExplorerPanel
                repositoryId={repository.id}
                filesMeta={filesMeta}
                showMinimap={preferences.showMinimap}
                activeDiagramType={activeDiagramType}
                onChangeDiagramType={(type) => {
                  hasManuallyChangedDiagramRef.current = true;
                  setActiveDiagramType(type);
                  setSelectedGraphNodeId(null);
                }}
                selectedGraphNodeId={selectedGraphNodeId}
                onSelectGraphNode={handleSelectDiagramNode}
                onOpenCodeLocation={openCodeLocation}
                onAskAboutDiagramItem={(q, node?: DiagramVisualNode, edge?: DiagramVisualEdge) => {
                  const overrideCtx: ChatContext = {
                    ...currentChatContext,
                    selectedDiagramType: activeDiagramType,
                    selectedNodeId: node?.id ?? currentChatContext.selectedNodeId,
                    selectedNodeName: node?.label ?? currentChatContext.selectedNodeName,
                    selectedEdgeId: edge?.id,
                  };
                  void sendQuestion(q, overrideCtx);
                }}
                displayMode={explorationMode}
                nodesCollapsed={nodesCollapsed}
                onToggleNodes={() => setNodesCollapsed((collapsed) => !collapsed)}
                onOpenNodes={() => setNodesCollapsed(false)}
                hideAskTutor={isMockTestActive}
                codePanel={
                  explorationMode === 'code' ? (
                    <SourceCodePanel
                      fileData={fileData}
                      loading={fileLoading}
                      repoUrl={repository.url}
                      highlightRange={highlightRange}
                      selectedSymbolId={selectedSymbolId}
                      onSelectSymbol={handleSelectSymbol}
                      onAttachCodeToChat={(att) => setAttachedCode(att)}
                      hideAskTutor={isMockTestActive}
                      onAskAboutCode={(att, q) => {
                        setAttachedCode(att);
                        void sendQuestion(q, {
                          ...currentChatContext,
                          selectedFilePath: att.file_path,
                          selectedCodeRange: { start_line: att.start_line, end_line: att.end_line },
                          attachedCode: att,
                        });
                      }}
                    />
                  ) : (
                    <OverviewWalkthroughPanel
                      repository={repository}
                      onOpenCodeLocation={openCodeLocation}
                      onOpenDiagram={(type) => {
                        hasManuallyChangedDiagramRef.current = true;
                        setActiveDiagramType(type);
                        setExplorationMode('diagrams');
                      }}
                      onAskQuestion={(q) => void sendQuestion(q)}
                      completedSteps={completedTourSteps}
                      onCompleteStep={(stepIndex) => void markTourStepComplete(stepIndex)}
                      hideAskTutor={isMockTestActive}
                    />
                  )
                }
              />
            </Suspense>
          </div>
          </div>
        </div>
      )}

      {/* Quick Import Modal */}
      {showImportModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowImportModal(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-import-title"
            className="w-full max-w-md rounded-xl border border-[#232832] bg-[#111419] p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 id="quick-import-title" className="text-sm font-semibold text-[#F3F4F6]">
                Import GitHub Repository
              </h3>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                aria-label="Close import modal"
                className="text-xs text-[#9CA3AF] hover:text-[#E6E9EF] cursor-pointer"
              >
                Close
              </button>
            </div>
            <form onSubmit={handleQuickImport} className="space-y-3">
              <input
                type="text"
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
                placeholder="https://github.com/owner/repository"
                autoFocus
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3 py-2 font-mono text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
              {importError && <p className="text-xs text-rose-400">{importError}</p>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  className="rounded-md border border-[#232832] px-3 py-1.5 text-xs text-[#9CA3AF] hover:text-[#E6E9EF] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 cursor-pointer"
                >
                  Analyze & Open
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

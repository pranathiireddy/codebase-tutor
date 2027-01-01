import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileCode2,
  GraduationCap,
  KeyRound,
  Loader2,
  Mic,
  MicOff,
  PanelLeft,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  INTERVIEW_QUESTION_SECTIONS,
  type InterviewBankQuestion,
} from '../data/interviewQuestions';
import { MermaidDiagram } from './MermaidDiagram';
import { ThemedSelect, type ThemedSelectOption } from './ThemedSelect';
import { apiFetch, safeJson } from '../utils/api';
import {
  formatInterviewFocusLabel,
  MOCK_INTERVIEW_FOCUS_OPTIONS,
  type ChatCitation,
  type ChatContext,
  type ChatMessage,
  type GraphNode,
  type InterviewFocus,
  type InterviewLevel,
  type InterviewSessionRecord,
} from '../types/codebase';

export interface AnsweredInterviewItem {
  questionId: number;
  category: string;
  resolvedQuestion: string;
  answer: string;
  citations: ChatCitation[];
  confidenceSummary?: string;
  modelUsed?: string;
  answeredAt: string;
}

interface IdealAnswerEntry {
  answer: string;
  citations: ChatCitation[];
  modelUsed?: string;
}

interface BrowserSpeechRecognitionAlternative {
  transcript: string;
}

interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: BrowserSpeechRecognitionResult;
  };
}

interface BrowserSpeechRecognitionErrorEvent {
  error: string;
}

interface BrowserSpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognitionInstance;

function getBrowserSpeechRecognition(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

interface InterviewPanelProps {
  repositoryId: string;
  repositoryName: string;
  context: ChatContext;
  hasCustomGeminiKey: boolean;
  onQuickApplyGeminiKey?: (apiKey: string) => Promise<string | null>;
  onCollapse: () => void;
  onOpenCitation: (filePath: string, startLine?: number, endLine?: number) => void;
  onTraceCode?: (token: string, citations?: ChatCitation[]) => void;
  onActiveMockTestChange?: (active: boolean) => void;
  filePaths: string[];
  currentFilePath?: string;
  currentSymbols: string[];
  graphNodes?: GraphNode[];
  moduleNames: string[];
  libraries: string[];
}

function renderInlineText(
  text: string,
  citations: ChatCitation[],
  onTraceCode?: (token: string, citations?: ChatCitation[]) => void
): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      const code = part.slice(1, -1);
      if (onTraceCode) {
        return (
          <button
            key={idx}
            type="button"
            onClick={() => onTraceCode(code, citations)}
            title={`Click to trace "${code}" in code`}
            className="inline font-mono text-[11px] text-sky-400 underline decoration-sky-500/50 underline-offset-2 hover:text-sky-300 cursor-pointer text-left"
          >
            {code}
          </button>
        );
      }
      return (
        <code key={idx} className="rounded bg-[#141820] px-1 py-0.5 font-mono text-[11px] text-sky-400">
          {code}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#F3F4F6]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function AnswerMarkdown({
  content,
  citations,
  onTraceCode,
}: {
  content: string;
  citations: ChatCitation[];
  onTraceCode?: (token: string, citations?: ChatCitation[]) => void;
}) {
  const blocks = content.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-2 text-xs leading-relaxed text-[#D1D5DB]">
      {blocks.map((block, bIdx) => {
        if (block.startsWith('```') && block.endsWith('```')) {
          const inner = block.slice(3, -3).trim();
          const firstNewline = inner.indexOf('\n');
          const lang = firstNewline >= 0 ? inner.slice(0, firstNewline).trim().toLowerCase() : '';
          const codeBody = firstNewline >= 0 ? inner.slice(firstNewline + 1) : inner;
          if (lang === 'mermaid') {
            return (
              <div key={bIdx} className="rounded-lg border border-[#232832] bg-[#0B0D10] p-2">
                <MermaidDiagram code={codeBody} />
              </div>
            );
          }
          return (
            <pre
              key={bIdx}
              className="overflow-x-auto rounded-md border border-[#232832] bg-[#0B0D10] p-2.5 font-mono text-[11px] text-[#E6E9EF]"
            >
              <code>{codeBody}</code>
            </pre>
          );
        }

        const lines = block
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        return lines.map((line, lIdx) => {
          if (line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')) {
            const heading = line.replace(/^#{1,3}\s+/, '');
            return (
              <h4 key={`${bIdx}-${lIdx}`} className="pt-1 text-xs font-semibold text-[#F3F4F6]">
                {renderInlineText(heading, citations, onTraceCode)}
              </h4>
            );
          }
          if (line.startsWith('- ') || line.startsWith('* ')) {
            return (
              <div key={`${bIdx}-${lIdx}`} className="flex items-start gap-1.5 pl-1">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-sky-400" />
                <span>{renderInlineText(line.slice(2), citations, onTraceCode)}</span>
              </div>
            );
          }
          return (
            <p key={`${bIdx}-${lIdx}`}>{renderInlineText(line, citations, onTraceCode)}</p>
          );
        });
      })}
    </div>
  );
}

function buildMarkdownExport(repositoryName: string, items: AnsweredInterviewItem[]): string {
  const lines: string[] = [
    `# ${repositoryName} — Interview Prep Notes`,
    '',
    `Exported: ${new Date().toISOString()}`,
    `Answered questions: ${items.length}`,
    '',
  ];
  for (const item of items) {
    lines.push(`## [${item.category}] ${item.resolvedQuestion}`, '');
    lines.push(item.answer, '');
    if (item.citations.length > 0) {
      lines.push('**Referenced code:**');
      for (const c of item.citations) {
        const range = c.start_line ? `:L${c.start_line}${c.end_line ? `-${c.end_line}` : ''}` : '';
        lines.push(`- \`${c.file_path}${range}\``);
      }
      lines.push('');
    }
    lines.push('---', '');
  }
  return lines.join('\n');
}

function dedupeOptions(options: ThemedSelectOption[]): ThemedSelectOption[] {
  const seen = new Set<string>();
  const result: ThemedSelectOption[] = [];
  for (const opt of options) {
    if (!opt.value || seen.has(opt.value)) continue;
    seen.add(opt.value);
    result.push(opt);
  }
  return result;
}

function formatSessionTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function readSavedInterviewUiState(repositoryId: string): {
  subMode?: 'qa' | 'mock';
  activeMockChatId?: string | null;
  mockAnswerDraft?: string;
} {
  try {
    const raw = window.sessionStorage.getItem(`plupus_interview_ui:${repositoryId}`);
    if (!raw) return {};
    return JSON.parse(raw) as {
      subMode?: 'qa' | 'mock';
      activeMockChatId?: string | null;
      mockAnswerDraft?: string;
    };
  } catch {
    return {};
  }
}

function writeSavedInterviewUiState(
  repositoryId: string,
  state: { subMode: 'qa' | 'mock'; activeMockChatId: string | null; mockAnswerDraft: string }
): void {
  try {
    window.sessionStorage.setItem(`plupus_interview_ui:${repositoryId}`, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export function InterviewPanel({
  repositoryId,
  repositoryName,
  context,
  hasCustomGeminiKey,
  onQuickApplyGeminiKey,
  onCollapse,
  onOpenCitation,
  onTraceCode,
  onActiveMockTestChange,
  filePaths,
  currentFilePath,
  currentSymbols,
  graphNodes = [],
  moduleNames,
  libraries,
}: InterviewPanelProps) {
  const initialUi = useMemo(() => readSavedInterviewUiState(repositoryId), [repositoryId]);
  const [subMode, setSubMode] = useState<'qa' | 'mock'>(initialUi.subMode === 'mock' ? 'mock' : 'qa');
  const [searchQuery, setSearchQuery] = useState('');
  const [openCategories, setOpenCategories] = useState<Set<string>>(() => new Set(['Orientation']));
  const [expandedQuestionId, setExpandedQuestionId] = useState<number | null>(null);
  const [placeholderValues, setPlaceholderValues] = useState<Record<number, Record<string, string>>>({});
  const [answers, setAnswers] = useState<Record<number, AnsweredInterviewItem>>({});
  const [loadingQuestionId, setLoadingQuestionId] = useState<number | null>(null);
  const [questionErrors, setQuestionErrors] = useState<Record<number, string>>({});
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  // Inline Gemini key input
  const [inlineKey, setInlineKey] = useState('');
  const [inlineSubmitting, setInlineSubmitting] = useState(false);
  const [inlineKeyError, setInlineKeyError] = useState<string | null>(null);

  // Dedicated Mock Test state (persisted across /settings navigation via sessionStorage + DB)
  const [mockFocus, setMockFocus] = useState<InterviewFocus>('mixed');
  const [mockLevel, setMockLevel] = useState<InterviewLevel>('mid');
  const [mockMaxQuestions, setMockMaxQuestions] = useState<number>(5);
  const [mockSessions, setMockSessions] = useState<InterviewSessionRecord[]>([]);
  const [mockTestLimit, setMockTestLimit] = useState<{
    used: number;
    limit: number;
    reached: boolean;
    unlimited?: boolean;
  } | null>(null);
  const [loadingMockHistory, setLoadingMockHistory] = useState(false);
  const [activeMockSession, setActiveMockSession] = useState<InterviewSessionRecord | null>(null);
  const [pendingRestoreChatId, setPendingRestoreChatId] = useState<string | null>(
    initialUi.activeMockChatId ?? null
  );
  const [mockMessages, setMockMessages] = useState<ChatMessage[]>([]);
  const [loadingMockMessages, setLoadingMockMessages] = useState(false);
  const [mockBusy, setMockBusy] = useState(false);
  const [mockError, setMockError] = useState<string | null>(null);
  const [mockAnswerDraft, setMockAnswerDraft] = useState(initialUi.mockAnswerDraft ?? '');
  const [idealAnswers, setIdealAnswers] = useState<Record<string, IdealAnswerEntry>>({});
  const [loadingIdealMessageId, setLoadingIdealMessageId] = useState<string | null>(null);
  const [idealErrors, setIdealErrors] = useState<Record<string, string>>({});
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const recognitionRef = useRef<BrowserSpeechRecognitionInstance | null>(null);
  const interimTranscriptRef = useRef('');
  const mockScrollEndRef = useRef<HTMLDivElement | null>(null);
  const speechSupported = useMemo(() => getBrowserSpeechRecognition() !== null, []);

  const stopVoiceInput = useCallback((flushInterim = true) => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // ignore stop errors if already ended
      }
    }
    setIsListening(false);
    const leftover = interimTranscriptRef.current.trim();
    interimTranscriptRef.current = '';
    setInterimTranscript('');
    if (flushInterim && leftover) {
      setMockAnswerDraft((prev) => {
        const base = prev.trimEnd();
        return base ? `${base} ${leftover}` : leftover;
      });
    }
  }, []);

  const toggleVoiceInput = useCallback(() => {
    if (isListening) {
      stopVoiceInput(true);
      return;
    }
    const SpeechRec = getBrowserSpeechRecognition();
    if (!SpeechRec) {
      setMockError('Voice input is not supported in this browser. Try Chrome, Edge, or Safari.');
      return;
    }
    setMockError(null);
    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';
      rec.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result?.[0]?.transcript ?? '';
          if (!text) continue;
          if (result.isFinal) {
            finalChunk += text;
          } else {
            interimChunk += text;
          }
        }
        const cleanedFinal = finalChunk.trim();
        if (cleanedFinal) {
          setMockAnswerDraft((prev) => {
            const base = prev.trimEnd();
            return base ? `${base} ${cleanedFinal}` : cleanedFinal;
          });
        }
        interimTranscriptRef.current = interimChunk;
        setInterimTranscript(interimChunk);
      };
      rec.onerror = (event) => {
        stopVoiceInput(true);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setMockError('Microphone permission was blocked. Allow microphone access in your browser to speak answers.');
        } else if (event.error === 'audio-capture') {
          setMockError('No working microphone was detected.');
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
          setMockError(`Voice input stopped (${event.error}).`);
        }
      };
      rec.onend = () => {
        recognitionRef.current = null;
        setIsListening(false);
        const leftover = interimTranscriptRef.current.trim();
        interimTranscriptRef.current = '';
        setInterimTranscript('');
        if (leftover) {
          setMockAnswerDraft((prev) => {
            const base = prev.trimEnd();
            return base ? `${base} ${leftover}` : leftover;
          });
        }
      };
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
    } catch {
      stopVoiceInput(false);
      setMockError('Unable to start microphone voice input.');
    }
  }, [isListening, stopVoiceInput]);

  useEffect(() => {
    return () => {
      stopVoiceInput(false);
    };
  }, [stopVoiceInput]);

  const isLiveMockInterview = subMode === 'mock' && activeMockSession?.status === 'active';

  useEffect(() => {
    onActiveMockTestChange?.(isLiveMockInterview);
    if (!isLiveMockInterview && isListening) {
      stopVoiceInput(false);
    }
  }, [isLiveMockInterview, isListening, onActiveMockTestChange, stopVoiceInput]);

  useEffect(() => {
    return () => {
      onActiveMockTestChange?.(false);
    };
  }, [onActiveMockTestChange]);

  const loadMockHistory = useCallback(async (): Promise<InterviewSessionRecord[]> => {
    setLoadingMockHistory(true);
    try {
      const res = await apiFetch(
        `/api/repositories/${encodeURIComponent(repositoryId)}/interviews`
      );
      if (res.ok) {
        const json = await safeJson<{
          sessions?: InterviewSessionRecord[];
          mockTestLimit?: { used: number; limit: number; reached: boolean; unlimited?: boolean };
        }>(res);
        const list = json.sessions ?? [];
        setMockSessions(list);
        if (json.mockTestLimit) setMockTestLimit(json.mockTestLimit);
        return list;
      }
    } catch {
      // ignore transient error
    } finally {
      setLoadingMockHistory(false);
    }
    return [];
  }, [repositoryId]);

  useEffect(() => {
    const saved = readSavedInterviewUiState(repositoryId);
    setSubMode(saved.subMode === 'mock' ? 'mock' : 'qa');
    setPendingRestoreChatId(saved.activeMockChatId ?? null);
    setMockAnswerDraft(saved.mockAnswerDraft ?? '');
    setActiveMockSession(null);
    setMockMessages([]);
    setMockError(null);
    setIdealAnswers({});
    setIdealErrors({});
  }, [repositoryId]);

  useEffect(() => {
    writeSavedInterviewUiState(repositoryId, {
      subMode,
      activeMockChatId: activeMockSession?.chatId ?? pendingRestoreChatId,
      mockAnswerDraft,
    });
  }, [repositoryId, subMode, activeMockSession?.chatId, pendingRestoreChatId, mockAnswerDraft]);

  useEffect(() => {
    if (subMode !== 'mock') return;
    let cancelled = false;
    void loadMockHistory().then((sessions) => {
      if (cancelled || !pendingRestoreChatId) return;
      const target = sessions.find((s) => s.chatId === pendingRestoreChatId);
      setPendingRestoreChatId(null);
      if (target) {
        void handleOpenMockSession(target);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subMode, loadMockHistory, pendingRestoreChatId]);

  useEffect(() => {
    if (subMode === 'mock' && activeMockSession) {
      mockScrollEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
    }
  }, [subMode, activeMockSession, mockMessages.length, activeMockSession?.scorecard]);

  // Build repo-wide selectable options for placeholders (prioritizing currently open file)
  const repoOptionsByType = useMemo(() => {
    const fnNodes = graphNodes.filter((n) => n.type === 'function');
    const classNodes = graphNodes.filter((n) => n.type === 'class');
    const apiNodes = graphNodes.filter((n) => n.type === 'api');
    const dbNodes = graphNodes.filter((n) => n.type === 'database');
    const modNodes = graphNodes.filter((n) => n.type === 'module');
    const extNodes = graphNodes.filter((n) => n.type === 'external');

    const sortCurrentFileFirst = <T extends { file_path?: string; name: string }>(items: T[]) =>
      [...items].sort((a, b) => {
        const aCur = currentFilePath && a.file_path === currentFilePath ? 0 : 1;
        const bCur = currentFilePath && b.file_path === currentFilePath ? 0 : 1;
        if (aCur !== bCur) return aCur - bCur;
        return a.name.localeCompare(b.name);
      });

    const fnOptions = dedupeOptions([
      ...currentSymbols.map((name) => ({
        value: currentFilePath ? `${name} (${currentFilePath})` : name,
        label: currentFilePath ? `${name} · ${currentFilePath}` : name,
      })),
      ...sortCurrentFileFirst(fnNodes).map((n) => ({
        value: n.file_path ? `${n.name} (${n.file_path})` : n.name,
        label: n.file_path ? `${n.name} · ${n.file_path}` : n.name,
      })),
    ]);

    const classOptions = dedupeOptions(
      sortCurrentFileFirst(classNodes).map((n) => ({
        value: n.file_path ? `${n.name} (${n.file_path})` : n.name,
        label: n.file_path ? `${n.name} · ${n.file_path}` : n.name,
      }))
    );

    const endpointOptions = dedupeOptions(
      apiNodes.map((n) => ({
        value: n.name,
        label: n.file_path ? `${n.name} · ${n.file_path}` : n.name,
      }))
    );

    const tableOptions = dedupeOptions(
      dbNodes.map((n) => ({ value: n.name, label: n.name }))
    );

    const fileOptions = dedupeOptions([
      ...(currentFilePath ? [{ value: currentFilePath, label: `${currentFilePath} (open)` }] : []),
      ...filePaths.map((fp) => ({ value: fp, label: fp })),
    ]);

    const moduleOptions = dedupeOptions([
      ...moduleNames.map((m) => ({ value: m, label: m })),
      ...modNodes.map((n) => ({ value: n.name, label: n.name })),
    ]);

    const libraryOptions = dedupeOptions([
      ...libraries.map((lib) => ({ value: lib, label: lib })),
      ...extNodes.map((n) => ({ value: n.name, label: n.name })),
    ]);

    return {
      function: fnOptions,
      function_2: fnOptions,
      class: classOptions.length > 0 ? classOptions : fnOptions,
      file: fileOptions,
      module: moduleOptions,
      endpoint: endpointOptions,
      table: tableOptions,
      entity: dedupeOptions([...classOptions, ...tableOptions]),
      library: libraryOptions,
      external_service: libraryOptions,
    } as Record<string, ThemedSelectOption[]>;
  }, [graphNodes, currentFilePath, currentSymbols, filePaths, moduleNames, libraries]);

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!normalizedSearch) return INTERVIEW_QUESTION_SECTIONS;
    return INTERVIEW_QUESTION_SECTIONS.map((sec) => ({
      ...sec,
      questions: sec.questions.filter(
        (q) =>
          q.question.toLowerCase().includes(normalizedSearch) ||
          sec.category.toLowerCase().includes(normalizedSearch)
      ),
    })).filter((sec) => sec.questions.length > 0);
  }, [normalizedSearch]);

  const answeredList = useMemo(
    () =>
      Object.values(answers).sort((a, b) => a.answeredAt.localeCompare(b.answeredAt)),
    [answers]
  );

  const toggleCategory = (category: string) => {
    setOpenCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  };

  const getDefaultPlaceholderValue = (placeholder: string): string => {
    const opts = repoOptionsByType[placeholder];
    if (!opts || opts.length === 0) return '';
    if (placeholder === 'function_2' && opts.length > 1) return opts[1].value;
    return opts[0].value;
  };

  const resolveQuestionText = (q: InterviewBankQuestion): { resolved: string; missing: string[] } => {
    const values = placeholderValues[q.id] ?? {};
    const missing: string[] = [];
    let resolved = q.question;
    for (const key of q.placeholders) {
      const raw = (values[key] ?? getDefaultPlaceholderValue(key)).trim();
      if (!raw) {
        missing.push(key);
      } else {
        resolved = resolved.replace(`{${key}}`, raw);
      }
    }
    return { resolved, missing };
  };

  const generateAnswerForQuestion = async (q: InterviewBankQuestion) => {
    setSessionNotice(null);
    if (!hasCustomGeminiKey) {
      setQuestionErrors((prev) => ({
        ...prev,
        [q.id]: 'Add your Google Gemini API key above before generating an answer.',
      }));
      return;
    }
    const { resolved, missing } = resolveQuestionText(q);
    if (missing.length > 0) {
      setQuestionErrors((prev) => ({
        ...prev,
        [q.id]: `Fill in ${missing.map((m) => `{${m}}`).join(', ')} first.`,
      }));
      return;
    }

    setLoadingQuestionId(q.id);
    setQuestionErrors((prev) => {
      const next = { ...prev };
      delete next[q.id];
      return next;
    });
    try {
      const res = await apiFetch(
        `/api/repositories/${encodeURIComponent(repositoryId)}/interview-qa/answer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: resolved, context }),
        }
      );
      const json = await safeJson<{
        answer?: string;
        citations?: ChatCitation[];
        confidenceSummary?: string;
        modelUsed?: string;
        error?: string;
      }>(res);
      if (!res.ok || !json.answer) {
        throw new Error(json.error || 'Failed to generate interview answer.');
      }
      setAnswers((prev) => ({
        ...prev,
        [q.id]: {
          questionId: q.id,
          category: q.category,
          resolvedQuestion: resolved,
          answer: json.answer!,
          citations: json.citations ?? [],
          confidenceSummary: json.confidenceSummary,
          modelUsed: json.modelUsed,
          answeredAt: new Date().toISOString(),
        },
      }));
    } catch (err) {
      setQuestionErrors((prev) => ({
        ...prev,
        [q.id]: err instanceof Error ? err.message : 'Unable to generate answer.',
      }));
    } finally {
      setLoadingQuestionId((current) => (current === q.id ? null : current));
    }
  };

  const handleQuestionClick = (q: InterviewBankQuestion) => {
    setSessionNotice(null);
    const isCurrentlyExpanded = expandedQuestionId === q.id;
    if (isCurrentlyExpanded) {
      setExpandedQuestionId(null);
      return;
    }
    setExpandedQuestionId(q.id);

    if (q.placeholders.length > 0) {
      setPlaceholderValues((prev) => {
        if (prev[q.id]) return prev;
        const defaults: Record<string, string> = {};
        for (const p of q.placeholders) {
          defaults[p] = getDefaultPlaceholderValue(p);
        }
        return { ...prev, [q.id]: defaults };
      });
      return;
    }

    if (!answers[q.id] && loadingQuestionId !== q.id) {
      void generateAnswerForQuestion(q);
    }
  };

  const handleDownloadAndClear = () => {
    if (answeredList.length === 0) return;
    const markdown = buildMarkdownExport(repositoryName, answeredList);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${repositoryName.replace(/[^a-z0-9_.-]/gi, '_')}-interview-prep.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    setAnswers({});
    setQuestionErrors({});
    setExpandedQuestionId(null);
    setSessionNotice('Session downloaded and cleared. Nothing is retained on our servers.');
  };

  const handleClearSession = () => {
    setAnswers({});
    setQuestionErrors({});
    setExpandedQuestionId(null);
    setSessionNotice('Session answers cleared.');
  };

  // --- Dedicated Mock Test Handlers (stay 100% inside InterviewPanel) ---

  const handleOpenMockSession = async (session: InterviewSessionRecord) => {
    setMockError(null);
    setActiveMockSession(session);
    setMockMessages([]);
    setIdealAnswers({});
    setIdealErrors({});
    setLoadingMockMessages(true);
    try {
      const res = await apiFetch(
        `/api/chats/${encodeURIComponent(session.chatId)}/messages?limit=50`
      );
      const json = await safeJson<{ messages?: ChatMessage[]; error?: string }>(res);
      if (!res.ok) {
        throw new Error(json.error || 'Unable to load mock test transcript.');
      }
      setMockMessages(json.messages ?? []);
    } catch (err) {
      setMockError(err instanceof Error ? err.message : 'Unable to load mock test transcript.');
    } finally {
      setLoadingMockMessages(false);
    }
  };

  const handleStartMockTest = async () => {
    if (!hasCustomGeminiKey || mockBusy || mockTestLimit?.reached) return;
    setMockBusy(true);
    setMockError(null);
    try {
      const res = await apiFetch('/api/interviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repositoryId,
          focus: mockFocus,
          level: mockLevel,
          maxQuestions: mockMaxQuestions,
        }),
      });
      const json = await safeJson<{
        session?: InterviewSessionRecord;
        openingMessage?: ChatMessage;
        mockTestLimit?: { used: number; limit: number; reached: boolean };
        error?: string;
      }>(res);
      if (json.mockTestLimit) setMockTestLimit(json.mockTestLimit);
      if (!res.ok || !json.session) {
        throw new Error(json.error || 'Unable to start mock test.');
      }
      setMockSessions((prev) => [
        json.session!,
        ...prev.filter((s) => s.id !== json.session!.id),
      ]);
      setActiveMockSession(json.session);
      setMockMessages(json.openingMessage ? [json.openingMessage] : []);
      setIdealAnswers({});
      setIdealErrors({});
      setMockAnswerDraft('');
    } catch (err) {
      setMockError(err instanceof Error ? err.message : 'Unable to start mock test.');
    } finally {
      setMockBusy(false);
    }
  };

  const handleSubmitMockAnswer = async (e: React.FormEvent) => {
    e.preventDefault();
    const pendingVoice = interimTranscriptRef.current.trim();
    if (isListening || recognitionRef.current) {
      stopVoiceInput(false);
    }
    const answerText = [mockAnswerDraft.trim(), pendingVoice].filter(Boolean).join(' ').trim();
    if (!activeMockSession || !answerText || mockBusy || !hasCustomGeminiKey) return;
    setMockBusy(true);
    setMockError(null);
    try {
      const res = await apiFetch(
        `/api/interviews/${encodeURIComponent(activeMockSession.chatId)}/answer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer: answerText }),
        }
      );
      const json = await safeJson<{
        session?: InterviewSessionRecord;
        userMessage?: ChatMessage;
        assistantMessage?: ChatMessage;
        error?: string;
      }>(res);
      if (!res.ok || !json.session) {
        throw new Error(json.error || 'Unable to submit mock test answer.');
      }
      setMockAnswerDraft('');
      setActiveMockSession(json.session);
      setMockSessions((prev) => [
        json.session!,
        ...prev.filter((s) => s.id !== json.session!.id),
      ]);
      setMockMessages((prev) => [
        ...prev,
        ...(json.userMessage ? [json.userMessage] : []),
        ...(json.assistantMessage ? [json.assistantMessage] : []),
      ]);
    } catch (err) {
      setMockError(err instanceof Error ? err.message : 'Unable to submit mock test answer.');
    } finally {
      setMockBusy(false);
    }
  };

  const handleGradeMockTest = async () => {
    if (!activeMockSession || mockBusy || !hasCustomGeminiKey) return;
    setMockBusy(true);
    setMockError(null);
    try {
      const res = await apiFetch(
        `/api/interviews/${encodeURIComponent(activeMockSession.chatId)}/grade`,
        { method: 'POST' }
      );
      const json = await safeJson<{
        session?: InterviewSessionRecord;
        error?: string;
      }>(res);
      if (!res.ok || !json.session) {
        throw new Error(json.error || 'Unable to grade mock test.');
      }
      setActiveMockSession(json.session);
      setMockSessions((prev) => [
        json.session!,
        ...prev.filter((s) => s.id !== json.session!.id),
      ]);
    } catch (err) {
      setMockError(err instanceof Error ? err.message : 'Unable to grade mock test.');
    } finally {
      setMockBusy(false);
    }
  };

  const handleDeleteMockSession = async (session: InterviewSessionRecord) => {
    setMockError(null);
    try {
      const res = await apiFetch(`/api/chats/${encodeURIComponent(session.chatId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const json = await safeJson<{ error?: string }>(res);
        throw new Error(json.error || 'Unable to delete mock test.');
      }
      setMockSessions((prev) => prev.filter((s) => s.id !== session.id));
      if (activeMockSession?.id === session.id) {
        setActiveMockSession(null);
        setMockMessages([]);
      }
    } catch (err) {
      setMockError(err instanceof Error ? err.message : 'Unable to delete mock test.');
    }
  };

  const handleGenerateIdealAnswer = async (msg: ChatMessage) => {
    if (activeMockSession?.status !== 'completed') return;
    if (!hasCustomGeminiKey) {
      setIdealErrors((prev) => ({
        ...prev,
        [msg.id]: 'Add your Google Gemini API key above to generate the ideal answer.',
      }));
      return;
    }
    setLoadingIdealMessageId(msg.id);
    setIdealErrors((prev) => {
      const next = { ...prev };
      delete next[msg.id];
      return next;
    });
    try {
      const prompt = `Provide a clear, thorough, codebase-grounded ideal interview answer for this mock interview question:\n\n${msg.content}`;
      const res = await apiFetch(
        `/api/repositories/${encodeURIComponent(repositoryId)}/interview-qa/answer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: prompt.slice(0, 3900), context }),
        }
      );
      const json = await safeJson<{
        answer?: string;
        citations?: ChatCitation[];
        modelUsed?: string;
        error?: string;
      }>(res);
      if (!res.ok || !json.answer) {
        throw new Error(json.error || 'Unable to generate ideal answer.');
      }
      setIdealAnswers((prev) => ({
        ...prev,
        [msg.id]: {
          answer: json.answer!,
          citations: json.citations ?? [],
          modelUsed: json.modelUsed,
        },
      }));
    } catch (err) {
      setIdealErrors((prev) => ({
        ...prev,
        [msg.id]: err instanceof Error ? err.message : 'Unable to generate ideal answer.',
      }));
    } finally {
      setLoadingIdealMessageId((cur) => (cur === msg.id ? null : cur));
    }
  };

  const handleInlineKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onQuickApplyGeminiKey || !inlineKey.trim() || inlineSubmitting) return;
    setInlineSubmitting(true);
    setInlineKeyError(null);
    const err = await onQuickApplyGeminiKey(inlineKey.trim());
    setInlineSubmitting(false);
    if (err) {
      setInlineKeyError(err);
    } else {
      setInlineKey('');
      setQuestionErrors({});
      setIdealErrors({});
      setMockError(null);
    }
  };

  const mockCompletedAllQuestions =
    activeMockSession != null &&
    activeMockSession.status === 'active' &&
    activeMockSession.questionsAsked > activeMockSession.maxQuestions;

  return (
    <div className="flex h-full flex-col bg-[#111419]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#232832] px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <GraduationCap className="h-4 w-4 shrink-0 text-sky-400" />
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold text-[#F3F4F6]">Interview Prep</h2>
            <p className="truncate text-[10px] text-[#6B7280]">{repositoryName}</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {isLiveMockInterview ? (
            <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-400">
              Live Interview
            </span>
          ) : (
            <div className="flex rounded-md border border-[#232832] bg-[#0B0D10] p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => setSubMode('qa')}
                className={`rounded px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                  subMode === 'qa'
                    ? 'bg-sky-500/15 text-sky-400'
                    : 'text-[#9CA3AF] hover:text-[#E6E9EF]'
                }`}
              >
                Q&amp;A Bank
              </button>
              <button
                type="button"
                onClick={() => setSubMode('mock')}
                className={`rounded px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                  subMode === 'mock'
                    ? 'bg-sky-500/15 text-sky-400'
                    : 'text-[#9CA3AF] hover:text-[#E6E9EF]'
                }`}
              >
                Mock Interview
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={onCollapse}
            title="Collapse Interview Prep"
            aria-label="Collapse Interview Prep"
            className="rounded p-1 text-[#6B7280] hover:bg-[#1A1F28] hover:text-[#E6E9EF] cursor-pointer"
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mandatory user Gemini key banner */}
      {!hasCustomGeminiKey && (
        <div className="border-b border-sky-500/30 bg-sky-500/10 px-3 py-2.5 space-y-2">
          <div className="flex items-start gap-2 text-[11px] text-[#E6E9EF]">
            <KeyRound className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-400" />
            <span>
              Add your Google Gemini API key to generate answers or run mock interviews. Only selected questions use tokens.
            </span>
          </div>
          {onQuickApplyGeminiKey ? (
            <form onSubmit={handleInlineKeySubmit} className="flex gap-1.5">
              <input
                type="password"
                value={inlineKey}
                onChange={(e) => setInlineKey(e.target.value)}
                placeholder="Paste AIza... Gemini key"
                aria-label="Gemini API key"
                className="min-w-0 flex-1 rounded border border-[#232832] bg-[#0B0D10] px-2.5 py-1 font-mono text-[11px] text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={inlineSubmitting || !inlineKey.trim()}
                className="shrink-0 rounded bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
              >
                {inlineSubmitting ? 'Saving...' : 'Save Key'}
              </button>
            </form>
          ) : (
            <Link to="/settings" className="inline-block text-[11px] text-sky-400 underline">
              Open Settings to add Gemini key
            </Link>
          )}
          {inlineKeyError && <p className="text-[11px] text-rose-400">{inlineKeyError}</p>}
        </div>
      )}

      {subMode === 'mock' ? (
        activeMockSession ? (
          /* Active or Reviewed Mock Test (runs completely inside InterviewPanel) */
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-[#232832] bg-[#141820] px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveMockSession(null);
                    setPendingRestoreChatId(null);
                    setMockError(null);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#232832] bg-[#111419] px-2 py-1 text-[11px] font-medium text-[#E6E9EF] hover:bg-[#1A1F28] cursor-pointer"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>History</span>
                </button>
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-semibold text-[#F3F4F6]">
                    {formatInterviewFocusLabel(activeMockSession.focus)} ·{' '}
                    <span className="capitalize">{activeMockSession.level}</span>
                  </div>
                  <div className="font-mono text-[10px] text-[#9CA3AF]">
                    {activeMockSession.status === 'completed'
                      ? 'Completed'
                      : `Question ${Math.min(activeMockSession.questionsAsked, activeMockSession.maxQuestions)} / ${activeMockSession.maxQuestions}`}
                  </div>
                </div>
              </div>
              {activeMockSession.status === 'active' ? (
                <button
                  type="button"
                  disabled={mockBusy || !hasCustomGeminiKey}
                  onClick={() => void handleGradeMockTest()}
                  className="shrink-0 inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
                >
                  <Award className="h-3 w-3" />
                  <span>End &amp; Grade</span>
                </button>
              ) : activeMockSession.scorecard ? (
                <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-400">
                  {activeMockSession.scorecard.overallScore.toFixed(1)} / 10
                </span>
              ) : null}
            </div>

            {mockError && (
              <div className="mx-3 mt-2 flex items-start gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-400">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{mockError}</span>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 space-y-3">
              {loadingMockMessages ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#9CA3AF]">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>Loading mock test history...</span>
                </div>
              ) : (
                mockMessages.map((msg) => {
                  const isAssistant = msg.role === 'assistant';
                  const ideal = idealAnswers[msg.id];
                  const idealLoading = loadingIdealMessageId === msg.id;
                  const idealErr = idealErrors[msg.id];

                  if (!isAssistant) {
                    return (
                      <div
                        key={msg.id}
                        className="ml-6 rounded-xl border border-sky-500/30 bg-sky-500/10 p-2.5 space-y-1"
                      >
                        <div className="text-[10px] font-medium text-sky-400">
                          {msg.contextLabel || 'Your answer'}
                        </div>
                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#E6E9EF]">
                          {msg.content}
                        </p>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={msg.id}
                      className="rounded-xl border border-[#232832] bg-[#141820] p-3 space-y-2.5"
                    >
                      {msg.contextLabel && (
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-sky-400">
                          {msg.contextLabel}
                        </div>
                      )}
                      <AnswerMarkdown
                        content={msg.content}
                        citations={msg.citations ?? []}
                        onTraceCode={onTraceCode}
                      />
                      {msg.citations && msg.citations.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 border-t border-[#232832] pt-2">
                          {msg.citations.map((c, idx) => (
                            <button
                              key={`${c.file_path}-${idx}`}
                              type="button"
                              onClick={() => onOpenCitation(c.file_path, c.start_line, c.end_line)}
                              className="inline-flex items-center gap-1 rounded border border-[#232832] bg-[#111419] px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:border-sky-500/50 cursor-pointer"
                            >
                              <FileCode2 className="h-3 w-3 shrink-0" />
                              <span>
                                {c.file_path}
                                {c.start_line
                                  ? `:L${c.start_line}${c.end_line ? `-${c.end_line}` : ''}`
                                  : ''}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* On-demand Ideal Answer — unlocked only once the mock interview is completed */}
                      {activeMockSession.status === 'completed' && (
                        <div className="border-t border-[#232832] pt-2 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              disabled={idealLoading || !hasCustomGeminiKey}
                              onClick={() => void handleGenerateIdealAnswer(msg)}
                              className="inline-flex items-center gap-1.5 rounded border border-[#232832] bg-[#111419] px-2.5 py-1 text-[11px] font-medium text-sky-400 hover:bg-[#1A1F28] disabled:opacity-50 cursor-pointer"
                            >
                              {idealLoading ? (
                                <>
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  <span>Generating ideal answer...</span>
                                </>
                              ) : (
                                <>
                                  <Sparkles className="h-3 w-3" />
                                  <span>{ideal ? 'Regenerate Ideal Answer' : 'Get Ideal Answer'}</span>
                                </>
                              )}
                            </button>
                            {ideal?.modelUsed && (
                              <span className="font-mono text-[10px] text-[#6B7280]">
                                {ideal.modelUsed}
                              </span>
                            )}
                          </div>

                          {idealErr && (
                            <p className="text-[11px] text-rose-400">{idealErr}</p>
                          )}

                          {ideal && (
                            <div className="rounded-lg border border-emerald-500/30 bg-[#0E1116] p-2.5 space-y-2">
                              <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400">
                                Grounded Ideal Answer
                              </div>
                              <AnswerMarkdown
                                content={ideal.answer}
                                citations={ideal.citations}
                                onTraceCode={onTraceCode}
                              />
                              {ideal.citations.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 border-t border-[#232832] pt-2">
                                  {ideal.citations.map((c, idx) => (
                                    <button
                                      key={`${c.file_path}-ideal-${idx}`}
                                      type="button"
                                      onClick={() =>
                                        onOpenCitation(c.file_path, c.start_line, c.end_line)
                                      }
                                      className="inline-flex items-center gap-1 rounded border border-[#232832] bg-[#141820] px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:border-sky-500/50 cursor-pointer"
                                    >
                                      <FileCode2 className="h-3 w-3 shrink-0" />
                                      <span>
                                        {c.file_path}
                                        {c.start_line
                                          ? `:L${c.start_line}${c.end_line ? `-${c.end_line}` : ''}`
                                          : ''}
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* Completed Mock Test Scorecard */}
              {activeMockSession.status === 'completed' && activeMockSession.scorecard && (
                <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-[#141820] p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-[#F3F4F6]">
                      <Award className="h-4 w-4 text-emerald-400" />
                      <span>Interview Scorecard</span>
                    </div>
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-400">
                      {activeMockSession.scorecard.overallScore.toFixed(1)} / 10
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-[#D1D5DB]">
                    {activeMockSession.scorecard.summary}
                  </p>
                  <div className="space-y-2">
                    {activeMockSession.scorecard.criteria.map((c) => (
                      <div key={c.name} className="rounded-md border border-[#232832] bg-[#111419] p-2">
                        <div className="flex items-center justify-between text-[11px] font-medium text-[#E6E9EF]">
                          <span>{c.name}</span>
                          <span className="font-mono text-sky-400">{c.score}/10</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#9CA3AF]">{c.feedback}</p>
                      </div>
                    ))}
                  </div>
                  {activeMockSession.scorecard.strengths.length > 0 && (
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400">
                        Strengths
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-[#D1D5DB]">
                        {activeMockSession.scorecard.strengths.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {activeMockSession.scorecard.gaps.length > 0 && (
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-sky-400">
                        Gaps to review
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-[#D1D5DB]">
                        {activeMockSession.scorecard.gaps.map((g, idx) => (
                          <li key={idx}>{g}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {activeMockSession.scorecard.citations.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 border-t border-[#232832] pt-2">
                      {activeMockSession.scorecard.citations.map((cit, idx) => (
                        <button
                          key={`${cit.file_path}-${idx}`}
                          type="button"
                          onClick={() => onOpenCitation(cit.file_path, cit.start_line, cit.end_line)}
                          className="inline-flex items-center gap-1 rounded border border-[#232832] bg-[#111419] px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:border-sky-500/50 cursor-pointer"
                        >
                          <FileCode2 className="h-3 w-3 shrink-0" />
                          <span>{cit.file_path}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div ref={mockScrollEndRef} />
            </div>

            {/* Mock Test Answer Composer */}
            {activeMockSession.status === 'active' && (
              <form
                onSubmit={handleSubmitMockAnswer}
                className="border-t border-[#232832] bg-[#141820] p-2.5"
              >
                {mockCompletedAllQuestions ? (
                  <p className="text-center text-[11px] text-[#9CA3AF]">
                    All questions answered — click <strong className="text-emerald-400">End &amp; Grade</strong> above for your scorecard.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {isListening && (
                      <div className="flex items-center justify-between gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300">
                        <span className="truncate">
                          <strong className="font-semibold text-rose-400">Listening:</strong>{' '}
                          {interimTranscript.trim() || 'Speak your answer naturally...'}
                        </span>
                        <button
                          type="button"
                          onClick={() => stopVoiceInput(true)}
                          className="shrink-0 font-medium text-rose-300 underline hover:text-rose-200 cursor-pointer"
                        >
                          Done
                        </button>
                      </div>
                    )}
                    <div className="relative rounded-lg border border-[#232832] bg-[#0B0D10]">
                      <textarea
                        rows={2}
                        value={mockAnswerDraft}
                        disabled={mockBusy || !hasCustomGeminiKey}
                        onChange={(e) => setMockAnswerDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSubmitMockAnswer(e);
                          }
                        }}
                        placeholder={
                          hasCustomGeminiKey
                            ? isListening
                              ? 'Listening — speak or type your answer...'
                              : 'Type or tap the mic to speak your interview answer...'
                            : 'Add your Gemini API key above to continue...'
                        }
                        className="w-full resize-none bg-transparent py-2 pl-3 pr-20 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:outline-none disabled:opacity-50"
                      />
                      <div className="absolute bottom-2 right-2 flex items-center gap-1">
                        <button
                          type="button"
                          disabled={mockBusy || !hasCustomGeminiKey || !speechSupported}
                          onClick={toggleVoiceInput}
                          aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
                          aria-pressed={isListening}
                          title={
                            !speechSupported
                              ? 'Voice input requires Chrome, Edge, or Safari'
                              : isListening
                                ? 'Stop voice input'
                                : 'Speak your answer (Voice Input)'
                          }
                          className={`rounded p-1.5 transition-colors cursor-pointer disabled:opacity-40 ${
                            isListening
                              ? 'border border-rose-500/40 bg-rose-500/15 text-rose-400 animate-pulse'
                              : 'border border-[#232832] bg-[#141820] text-[#9CA3AF] hover:border-sky-500/50 hover:text-sky-300'
                          }`}
                        >
                          {isListening ? (
                            <MicOff className="h-3.5 w-3.5" />
                          ) : (
                            <Mic className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="submit"
                          disabled={
                            mockBusy ||
                            (!mockAnswerDraft.trim() && !interimTranscript.trim()) ||
                            !hasCustomGeminiKey
                          }
                          aria-label="Submit mock answer"
                          className="rounded bg-sky-500 p-1.5 text-[#0B0D10] hover:bg-sky-400 disabled:opacity-40 cursor-pointer"
                        >
                          {mockBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </form>
            )}
          </div>
        ) : (
          /* Mock Interview Launcher + Stored Mock Test History */
          <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-3">
            <div className="rounded-lg border border-[#232832] bg-[#141820] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#F3F4F6]">Start Mock Interview</h3>
                <span className="shrink-0 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-400">
                  {mockTestLimit?.unlimited
                    ? 'Admin · Unlimited'
                    : `${mockTestLimit ? `${Math.min(mockTestLimit.used, mockTestLimit.limit)}/${mockTestLimit.limit}` : '0/1'} free test`}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-[#9CA3AF]">
                Take a codebase mock interview right here. Your session is saved below so you can revisit any question and generate ideal answers later with your Gemini key.
              </p>
              {mockTestLimit?.reached && (
                <div className="flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-[#E6E9EF]">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-400" />
                  <span>
                    Free plan includes 1 mock test ({mockTestLimit.limit}/{mockTestLimit.limit} used). Pro subscription is required for additional mock tests — coming soon.
                  </span>
                </div>
              )}
              <div className="space-y-2">
                <div className="space-y-1">
                  <span className="block text-[10px] text-[#9CA3AF]">Focus</span>
                  <ThemedSelect
                    ariaLabel="Mock Quiz Focus"
                    value={mockFocus}
                    onChange={(v) => setMockFocus(v as InterviewFocus)}
                    buttonClassName="px-2.5 py-1.5 text-[11px]"
                    options={MOCK_INTERVIEW_FOCUS_OPTIONS.map((opt) => ({
                      value: opt.value,
                      label: opt.label,
                    }))}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <span className="block text-[10px] text-[#9CA3AF]">Level</span>
                    <ThemedSelect
                      ariaLabel="Mock Quiz Level"
                      value={mockLevel}
                      onChange={(v) => setMockLevel(v as InterviewLevel)}
                      buttonClassName="px-2.5 py-1.5 text-[11px]"
                      options={[
                        { value: 'junior', label: 'Junior' },
                        { value: 'mid', label: 'Mid' },
                        { value: 'senior', label: 'Senior' },
                      ]}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="block text-[10px] text-[#9CA3AF]">Questions</span>
                    <ThemedSelect
                      ariaLabel="Mock Quiz Question Count"
                      value={String(mockMaxQuestions)}
                      onChange={(v) => setMockMaxQuestions(Number(v))}
                      buttonClassName="px-2.5 py-1.5 text-[11px]"
                      options={[
                        { value: '3', label: '3' },
                        { value: '5', label: '5' },
                        { value: '8', label: '8' },
                      ]}
                    />
                  </div>
                </div>
              </div>
              {mockError && (
                <div className="flex items-start gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{mockError}</span>
                </div>
              )}
              <button
                type="button"
                disabled={!hasCustomGeminiKey || mockBusy || Boolean(mockTestLimit?.reached)}
                onClick={() => void handleStartMockTest()}
                className="flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-500 px-3 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {mockBusy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Preparing Question 1...</span>
                  </>
                ) : mockTestLimit?.reached ? (
                  <span>Free Limit Reached (1/1) · Pro Required</span>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Start Mock Interview</span>
                  </>
                )}
              </button>
            </div>

            {/* Stored Mock Test History */}
            <div className="rounded-lg border border-[#232832] bg-[#141820] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F3F4F6]">
                  <Clock className="h-3.5 w-3.5 text-sky-400" />
                  <span>Mock Test History</span>
                </div>
                <span className="font-mono text-[10px] text-[#6B7280]">
                  {mockSessions.length} saved
                </span>
              </div>

              {loadingMockHistory ? (
                <div className="flex items-center gap-2 py-3 text-xs text-[#9CA3AF]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  <span>Loading history...</span>
                </div>
              ) : mockSessions.length === 0 ? (
                <p className="py-2 text-[11px] text-[#6B7280]">
                  No mock interviews saved yet for {repositoryName}. Start one above — your questions and answers will be stored here so you can generate ideal answers later.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {mockSessions.map((session) => (
                    <div
                      key={session.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#232832] bg-[#111419] px-2.5 py-2 hover:bg-[#1A1F28] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenMockSession(session)}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-[#E6E9EF]">
                            {formatInterviewFocusLabel(session.focus)} ·{' '}
                            <span className="capitalize">{session.level}</span>
                          </span>
                          {session.status === 'completed' && session.scorecard ? (
                            <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                              {session.scorecard.overallScore.toFixed(1)}/10
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-full border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
                              Q{Math.min(session.questionsAsked, session.maxQuestions)}/{session.maxQuestions}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[#6B7280]">
                          {formatSessionTimestamp(session.updatedAt)} ·{' '}
                          {session.status === 'completed'
                            ? 'Click to review & get ideal answers'
                            : 'In progress · Click to resume interview'}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteMockSession(session)}
                        title="Delete mock test"
                        aria-label={`Delete ${session.focus} mock test`}
                        className="shrink-0 rounded p-1 text-[#6B7280] hover:bg-rose-500/10 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      ) : (
        <>
          {/* Search Bar */}
          <div className="border-b border-[#232832] px-3 py-2 space-y-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search interview questions..."
                aria-label="Search interview questions"
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] py-1.5 pl-8 pr-2.5 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
            </div>
            {sessionNotice && (
              <div className="flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{sessionNotice}</span>
              </div>
            )}
          </div>

          {/* Accordion Sections */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2 space-y-1.5">
            {filteredSections.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#6B7280]">No questions match "{searchQuery}".</p>
            ) : (
              filteredSections.map((section) => {
                const isOpen = normalizedSearch.length > 0 || openCategories.has(section.category);
                const answeredInCat = section.questions.filter((q) => Boolean(answers[q.id])).length;
                return (
                  <div
                    key={section.category}
                    className="rounded-lg border border-[#232832] bg-[#141820]"
                  >
                    <button
                      type="button"
                      onClick={() => toggleCategory(section.category)}
                      aria-expanded={isOpen}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-[#E6E9EF] hover:bg-[#1A1F28] transition-colors cursor-pointer ${
                        isOpen ? 'rounded-t-lg' : 'rounded-lg'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {isOpen ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#6B7280]" />
                        )}
                        <span className="truncate">{section.category}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-[#6B7280]">
                        {answeredInCat > 0
                          ? `${answeredInCat}/${section.questions.length}`
                          : section.questions.length}
                      </span>
                    </button>

                    {isOpen && (
                      <div className="rounded-b-lg border-t border-[#232832] divide-y divide-[#232832]">
                        {section.questions.map((q, qIdx) => {
                          const isLast = qIdx === section.questions.length - 1;
                          const isExpanded = expandedQuestionId === q.id;
                          const itemAnswer = answers[q.id];
                          const isLoading = loadingQuestionId === q.id;
                          const itemError = questionErrors[q.id];

                          return (
                            <div
                              key={q.id}
                              className={`bg-[#111419] ${isLast ? 'rounded-b-lg' : ''}`}
                            >
                              <button
                                type="button"
                                onClick={() => handleQuestionClick(q)}
                                aria-expanded={isExpanded}
                                className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left text-[11.5px] leading-snug text-[#D1D5DB] hover:bg-[#1A1F28] hover:text-[#F3F4F6] transition-colors cursor-pointer ${
                                  isLast && !isExpanded ? 'rounded-b-lg' : ''
                                }`}
                              >
                                <span className="min-w-0 flex-1">{q.question}</span>
                                <span className="mt-0.5 shrink-0">
                                  {isLoading ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                                  ) : itemAnswer ? (
                                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                  ) : (
                                    <ChevronRight
                                      className={`h-3.5 w-3.5 text-[#6B7280] transition-transform ${
                                        isExpanded ? 'rotate-90 text-sky-400' : ''
                                      }`}
                                    />
                                  )}
                                </span>
                              </button>

                              {isExpanded && (
                                <div
                                  className={`border-t border-[#232832] bg-[#0E1116] px-3 py-2.5 space-y-2.5 ${
                                    isLast ? 'rounded-b-lg' : ''
                                  }`}
                                >
                                  {q.placeholders.length > 0 && (
                                    <form
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        void generateAnswerForQuestion(q);
                                      }}
                                      className="space-y-2.5 rounded-md border border-[#232832] bg-[#141820] p-2.5"
                                    >
                                      {q.placeholders.map((ph) => {
                                        const inputId = `interview-ph-${q.id}-${ph}`;
                                        const allOpts = repoOptionsByType[ph] ?? [];
                                        const val =
                                          placeholderValues[q.id]?.[ph] ?? getDefaultPlaceholderValue(ph);
                                        const needle = val.trim().toLowerCase();
                                        const isExactOption = allOpts.some((o) => o.value === val);
                                        const filteredOpts =
                                          needle && !isExactOption
                                            ? allOpts.filter((o) => o.label.toLowerCase().includes(needle))
                                            : allOpts;
                                        const dropdownOpts = (filteredOpts.length > 0 ? filteredOpts : allOpts).slice(
                                          0,
                                          120
                                        );

                                        return (
                                          <div key={ph} className="space-y-1.5">
                                            <div className="flex items-center justify-between gap-2">
                                              <label
                                                htmlFor={inputId}
                                                className="block font-mono text-[10px] font-medium text-[#9CA3AF]"
                                              >
                                                {`{${ph}}`}
                                              </label>
                                              {allOpts.length > 0 && (
                                                <span className="font-mono text-[10px] text-[#6B7280]">
                                                  {allOpts.length} in repo
                                                </span>
                                              )}
                                            </div>
                                            {allOpts.length > 0 && (
                                              <ThemedSelect
                                                ariaLabel={`Select ${ph}`}
                                                value={isExactOption ? val : ''}
                                                placeholder={`Pick ${ph.replace('_', ' ')} from repo...`}
                                                options={dropdownOpts}
                                                buttonClassName="px-2.5 py-1.5 text-[11px] font-mono"
                                                onChange={(selected) =>
                                                  setPlaceholderValues((prev) => ({
                                                    ...prev,
                                                    [q.id]: {
                                                      ...(prev[q.id] ?? {}),
                                                      [ph]: selected,
                                                    },
                                                  }))
                                                }
                                              />
                                            )}
                                            <input
                                              id={inputId}
                                              type="text"
                                              value={val}
                                              onChange={(e) =>
                                                setPlaceholderValues((prev) => ({
                                                  ...prev,
                                                  [q.id]: {
                                                    ...(prev[q.id] ?? {}),
                                                    [ph]: e.target.value,
                                                  },
                                                }))
                                              }
                                              placeholder={
                                                allOpts.length > 0
                                                  ? `Or type to filter / enter custom ${ph.replace('_', ' ')}...`
                                                  : `Enter ${ph.replace('_', ' ')}...`
                                              }
                                              className="w-full rounded border border-[#232832] bg-[#0B0D10] px-2.5 py-1.5 font-mono text-[11px] text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
                                            />
                                          </div>
                                        );
                                      })}
                                      <button
                                        type="submit"
                                        disabled={isLoading || !hasCustomGeminiKey}
                                        className="inline-flex items-center gap-1.5 rounded bg-sky-500 px-2.5 py-1.5 text-[11px] font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
                                      >
                                        {isLoading ? (
                                          <>
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                            <span>Generating...</span>
                                          </>
                                        ) : (
                                          <>
                                            <Sparkles className="h-3 w-3" />
                                            <span>Generate Answer</span>
                                          </>
                                        )}
                                      </button>
                                    </form>
                                  )}

                                  {isLoading && q.placeholders.length === 0 && (
                                    <div className="flex items-center gap-2 py-1 text-xs text-sky-400">
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      <span>Analyzing {repositoryName} with your Gemini key...</span>
                                    </div>
                                  )}

                                  {itemError && (
                                    <div className="flex items-start gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-400">
                                      <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                                      <span>{itemError}</span>
                                    </div>
                                  )}

                                  {itemAnswer && (
                                    <div className="space-y-2.5">
                                      <AnswerMarkdown
                                        content={itemAnswer.answer}
                                        citations={itemAnswer.citations}
                                        onTraceCode={onTraceCode}
                                      />
                                      {itemAnswer.citations.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5 border-t border-[#232832] pt-2">
                                          {itemAnswer.citations.map((c, idx) => (
                                            <button
                                              key={`${c.file_path}-${idx}`}
                                              type="button"
                                              onClick={() =>
                                                onOpenCitation(c.file_path, c.start_line, c.end_line)
                                              }
                                              className="inline-flex items-center gap-1 rounded border border-[#232832] bg-[#141820] px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:border-sky-500/50 cursor-pointer"
                                            >
                                              <FileCode2 className="h-3 w-3 shrink-0" />
                                              <span>
                                                {c.file_path}
                                                {c.start_line
                                                  ? `:L${c.start_line}${c.end_line ? `-${c.end_line}` : ''}`
                                                  : ''}
                                              </span>
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                      <div className="flex items-center justify-between pt-0.5 text-[10px] text-[#6B7280]">
                                        <span>{itemAnswer.modelUsed ?? 'Gemini'}</span>
                                        <button
                                          type="button"
                                          disabled={isLoading}
                                          onClick={() => void generateAnswerForQuestion(q)}
                                          className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-sky-400 disabled:opacity-50 cursor-pointer"
                                        >
                                          <RefreshCw className="h-2.5 w-2.5" />
                                          <span>Regenerate</span>
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Ephemeral Free Session Footer: Download & Clear */}
          <div className="border-t border-[#232832] bg-[#141820] px-3 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[10px] text-[#9CA3AF]">
              <span>
                {answeredList.length} answered · not saved on server
              </span>
              <span className="text-sky-400">Premium saves in-app (soon)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={answeredList.length === 0}
                onClick={handleDownloadAndClear}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download &amp; Clear Session</span>
              </button>
              <button
                type="button"
                disabled={answeredList.length === 0}
                onClick={handleClearSession}
                title="Clear session answers"
                aria-label="Clear session answers"
                className="rounded-md border border-[#232832] bg-[#111419] p-1.5 text-[#9CA3AF] hover:border-rose-500/40 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

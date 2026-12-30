import React, { useEffect, useState } from 'react';
import {
  PlayCircle,
  ArrowRight,
  Layers,
  FolderTree,
  Compass,
  ShieldAlert,
  CheckCircle2,
  BookOpen,
  Sparkles,
  Loader2,
  FileCode2,
  MessageSquarePlus,
} from 'lucide-react';
import type {
  DiagramType,
  RepositoryRecord,
  WikiChapterPage,
  WikiChapterSummary,
} from '../types/codebase';
import { apiFetch, safeJson } from '../utils/api';
import { useApp } from '../context/AppContext';
import { MermaidDiagram } from './MermaidDiagram';

function renderWikiInline(
  text: string,
  knownFiles: Set<string>,
  onOpenCodeLocation: (filePath: string, startLine?: number, endLine?: number) => void
): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-[#F3F4F6]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      const token = part.slice(1, -1);
      const cleanPath = token.replace(/:L?\d+(?:-\d+)?$/, '');
      if (knownFiles.has(cleanPath)) {
        return (
          <button
            key={idx}
            type="button"
            onClick={() => onOpenCodeLocation(cleanPath, 1, 40)}
            className="inline font-mono text-[11px] text-sky-400 underline decoration-sky-500/50 underline-offset-2 hover:text-sky-300 cursor-pointer"
          >
            {token}
          </button>
        );
      }
      return (
        <code key={idx} className="font-mono text-[11px] text-sky-300">
          {token}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function WikiMarkdown({
  markdown,
  knownFiles,
  onOpenCodeLocation,
}: {
  markdown: string;
  knownFiles: Set<string>;
  onOpenCodeLocation: (filePath: string, startLine?: number, endLine?: number) => void;
}) {
  const lines = markdown.split('\n');
  return (
    <div className="space-y-2.5 text-xs leading-relaxed text-[#D1D5DB]">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (trimmed.startsWith('### ')) {
          return (
            <h4 key={i} className="pt-2 text-xs font-semibold text-[#F3F4F6]">
              {trimmed.slice(4)}
            </h4>
          );
        }
        if (trimmed.startsWith('## ')) {
          return (
            <h3 key={i} className="pt-3 text-sm font-semibold text-[#F9FAFB] border-b border-[#232832] pb-1">
              {trimmed.slice(3)}
            </h3>
          );
        }
        if (trimmed.startsWith('# ')) {
          return (
            <h2 key={i} className="pt-1 text-base font-semibold text-[#F9FAFB]">
              {trimmed.slice(2)}
            </h2>
          );
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
              <span>{renderWikiInline(trimmed.slice(2), knownFiles, onOpenCodeLocation)}</span>
            </div>
          );
        }
        return <p key={i}>{renderWikiInline(trimmed, knownFiles, onOpenCodeLocation)}</p>;
      })}
    </div>
  );
}

interface OverviewWalkthroughPanelProps {
  repository: RepositoryRecord;
  onOpenCodeLocation: (filePath: string, startLine?: number, endLine?: number) => void;
  onOpenDiagram: (type: DiagramType) => void;
  onAskQuestion: (q: string) => void;
  completedSteps: ReadonlySet<number>;
  onCompleteStep: (stepIndex: number) => void;
  hideAskTutor?: boolean;
}

export function OverviewWalkthroughPanel({
  repository,
  onOpenCodeLocation,
  onOpenDiagram,
  onAskQuestion,
  completedSteps,
  onCompleteStep,
  hideAskTutor = false,
}: OverviewWalkthroughPanelProps) {
  const { user } = useApp();
  const [activeTab, setActiveTab] = useState<'overview' | 'wiki'>('overview');
  const [wikiChapters, setWikiChapters] = useState<WikiChapterSummary[]>([]);
  const [activeChapterId, setActiveChapterId] = useState<string>('overview');
  const [wikiPage, setWikiPage] = useState<WikiChapterPage | null>(null);
  const [wikiLoading, setWikiLoading] = useState(false);
  const [wikiGenerating, setWikiGenerating] = useState(false);
  const [wikiError, setWikiError] = useState<string | null>(null);

  useEffect(() => {
    setWikiChapters([]);
    setActiveChapterId('overview');
    setWikiPage(null);
    setWikiError(null);
  }, [repository.id]);

  useEffect(() => {
    if (activeTab !== 'wiki' || wikiChapters.length > 0) return;
    let cancelled = false;
    setWikiLoading(true);
    setWikiError(null);
    void apiFetch(`/api/repositories/${encodeURIComponent(repository.id)}/wiki`)
      .then(async (res) => {
        const json = await safeJson<{ chapters?: WikiChapterSummary[]; error?: string }>(res);
        if (!res.ok || !json.chapters) throw new Error(json.error || 'Unable to load Code Wiki.');
        if (!cancelled) {
          setWikiChapters(json.chapters);
          if (json.chapters[0]) setActiveChapterId(json.chapters[0].id);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setWikiError(err instanceof Error ? err.message : 'Unable to load Code Wiki.');
      })
      .finally(() => {
        if (!cancelled) setWikiLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, repository.id, wikiChapters.length]);

  useEffect(() => {
    if (activeTab !== 'wiki' || !activeChapterId) return;
    let cancelled = false;
    setWikiLoading(true);
    setWikiError(null);
    void apiFetch(
      `/api/repositories/${encodeURIComponent(repository.id)}/wiki/${encodeURIComponent(activeChapterId)}`
    )
      .then(async (res) => {
        const json = await safeJson<{ page?: WikiChapterPage; error?: string }>(res);
        if (!res.ok || !json.page) throw new Error(json.error || 'Unable to load wiki chapter.');
        if (!cancelled) setWikiPage(json.page);
      })
      .catch((err: unknown) => {
        if (!cancelled) setWikiError(err instanceof Error ? err.message : 'Unable to load wiki chapter.');
      })
      .finally(() => {
        if (!cancelled) setWikiLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, activeChapterId, repository.id]);

  const handleGenerateAiChapter = async () => {
    if (!activeChapterId || wikiGenerating) return;
    setWikiGenerating(true);
    setWikiError(null);
    try {
      const res = await apiFetch(
        `/api/repositories/${encodeURIComponent(repository.id)}/wiki/${encodeURIComponent(activeChapterId)}/generate`,
        { method: 'POST' }
      );
      const json = await safeJson<{
        chapter?: WikiChapterSummary;
        page?: WikiChapterPage;
        error?: string;
      }>(res);
      if (!res.ok || !json.page) throw new Error(json.error || 'Unable to generate AI wiki chapter.');
      setWikiPage(json.page);
      if (json.chapter) {
        setWikiChapters((prev) => prev.map((c) => (c.id === json.chapter!.id ? json.chapter! : c)));
      }
    } catch (err) {
      setWikiError(err instanceof Error ? err.message : 'Unable to generate AI wiki chapter.');
    } finally {
      setWikiGenerating(false);
    }
  };

  const overview = repository.overview;
  if (!overview) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-[#9CA3AF]">
        Overview metadata unavailable.
      </div>
    );
  }

  const knownFiles = new Set<string>([
    ...overview.entryPoints.map((e) => e.file_path),
    ...(wikiPage?.citations.map((c) => c.file_path) ?? []),
    ...wikiChapters.flatMap((c) => c.filePaths),
  ]);

  return (
    <div className="flex h-full flex-col bg-[#0B0D10]">
      <div className="flex items-center justify-between gap-2 border-b border-[#232832] bg-[#111419] px-4 py-2 shrink-0">
        <div className="flex items-center gap-1 rounded-md border border-[#232832] bg-[#0B0D10] p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'overview' ? 'bg-sky-500/15 text-sky-300' : 'text-[#9CA3AF] hover:text-[#E6E9EF]'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            <span>Overview</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('wiki')}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'wiki' ? 'bg-sky-500/15 text-sky-300' : 'text-[#9CA3AF] hover:text-[#E6E9EF]'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Code Wiki</span>
          </button>
        </div>
        <span className="hidden sm:inline font-mono text-[11px] tabular-nums text-[#9CA3AF]">
          {repository.fullName} · {repository.commitSha.slice(0, 7)}
        </span>
      </div>

      {activeTab === 'wiki' ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside className="w-56 shrink-0 overflow-y-auto border-r border-[#232832] bg-[#111419] p-3 space-y-1">
            <div className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#6B7280]">
              Wiki Chapters
            </div>
            {wikiChapters.map((ch) => {
              const active = ch.id === activeChapterId;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActiveChapterId(ch.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                    active
                      ? 'bg-sky-500/15 font-medium text-sky-300'
                      : 'text-[#D1D5DB] hover:bg-[#1A1F28] hover:text-[#F3F4F6]'
                  }`}
                >
                  <span className="truncate">{ch.title}</span>
                  {ch.aiCached && <Sparkles className="h-3 w-3 shrink-0 text-sky-400" />}
                </button>
              );
            })}
          </aside>

          <div className="min-w-0 flex-1 overflow-y-auto p-6">
            {wikiError && (
              <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {wikiError}
              </div>
            )}
            {wikiLoading && !wikiPage ? (
              <div className="flex h-48 items-center justify-center gap-2 text-xs text-[#9CA3AF]">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>Loading wiki chapter...</span>
              </div>
            ) : wikiPage ? (
              <article className="mx-auto max-w-3xl space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#232832] pb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-[#F9FAFB]">{wikiPage.title}</h2>
                    <p className="mt-1 text-xs text-[#9CA3AF]">{wikiPage.subtitle}</p>
                  </div>
                  {!hideAskTutor && (
                    <div className="flex items-center gap-2">
                      {wikiPage.generatedBy === 'gemini' ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-400">
                          <Sparkles className="h-3 w-3" />
                          <span>AI Deep Dive</span>
                        </span>
                      ) : user ? (
                        <button
                          type="button"
                          disabled={wikiGenerating}
                          onClick={() => void handleGenerateAiChapter()}
                          className="inline-flex items-center gap-1.5 rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
                        >
                          {wikiGenerating ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" />
                          )}
                          <span>{wikiGenerating ? 'Generating...' : 'Deepen with AI'}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => onAskQuestion(`Explain the "${wikiPage.title}" part of this codebase in detail.`)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#232832] bg-[#141820] px-2.5 py-1.5 text-xs text-[#D1D5DB] hover:border-sky-500/50 hover:text-sky-300 cursor-pointer"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                        <span>Ask Tutor</span>
                      </button>
                    </div>
                  )}
                </div>

                <WikiMarkdown
                  markdown={wikiPage.markdown}
                  knownFiles={knownFiles}
                  onOpenCodeLocation={onOpenCodeLocation}
                />

                {wikiPage.mermaidCode && (
                  <div className="space-y-2 pt-2">
                    <div className="text-xs font-semibold text-[#F3F4F6]">Architecture Diagram</div>
                    <MermaidDiagram code={wikiPage.mermaidCode} />
                  </div>
                )}

                {wikiPage.citations.length > 0 && (
                  <div className="border-t border-[#232832] pt-4">
                    <div className="mb-2 text-[11px] font-semibold text-[#9CA3AF]">Referenced Source Files</div>
                    <div className="flex flex-wrap gap-3">
                      {wikiPage.citations.map((cit, idx) => (
                        <button
                          key={`${cit.file_path}-${idx}`}
                          type="button"
                          onClick={() => onOpenCodeLocation(cit.file_path, cit.start_line, cit.end_line)}
                          className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-400 underline decoration-sky-500/50 underline-offset-2 hover:text-sky-300 cursor-pointer"
                        >
                          <FileCode2 className="h-3 w-3 shrink-0" />
                          <span>{cit.file_path}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            ) : null}
          </div>
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-4xl space-y-8">
        {/* Project Summary */}
        <section className="space-y-2 border-b border-[#232832] pb-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-[#F3F4F6]">{repository.fullName}</h2>
            <span className="font-mono text-xs tabular-nums text-[#9CA3AF]">
              Commit {repository.commitSha.slice(0, 8)} · Branch {repository.defaultBranch}
            </span>
          </div>
          <p className="text-sm leading-relaxed text-[#D1D5DB]">{overview.summary}</p>
          <p className="text-xs text-[#6B7280]">{overview.purposeEvidence}</p>

          {/* Detected Stack Breakdown */}
          <div className="mt-4 grid grid-cols-1 gap-4 pt-2 sm:grid-cols-3">
            <div className="rounded-lg border border-[#232832] bg-[#111419] p-3.5">
              <div className="text-xs font-medium text-[#9CA3AF] mb-2">Detected Languages</div>
              <div className="space-y-1.5">
                {overview.languages.slice(0, 5).map((lang) => (
                  <div key={lang.name} className="flex items-center justify-between text-xs">
                    <span className="text-[#E6E9EF]">{lang.name}</span>
                    <span className="font-mono tabular-nums text-[#9CA3AF]">
                      {lang.files} files · {lang.percentage}%
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#232832] bg-[#111419] p-3.5">
              <div className="text-xs font-medium text-[#9CA3AF] mb-2">Frameworks & Tooling</div>
              <div className="space-y-1 text-xs text-[#E6E9EF]">
                {overview.frameworks.length > 0 ? (
                  overview.frameworks.map((f) => <div key={f}>{f}</div>)
                ) : (
                  <div className="text-[#6B7280]">No specific framework detected</div>
                )}
                {overview.packageManagers.map((pm) => (
                  <div key={pm} className="text-[#9CA3AF]">{pm}</div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#232832] bg-[#111419] p-3.5">
              <div className="text-xs font-medium text-[#9CA3AF] mb-2">Testing & Infrastructure</div>
              <div className="space-y-1 text-xs text-[#E6E9EF]">
                {overview.testFrameworks.length === 0 && overview.infrastructureTools.length === 0 ? (
                  <div className="text-[#6B7280]">None detected in manifests</div>
                ) : (
                  <>
                    {overview.testFrameworks.map((t) => (
                      <div key={t}>Tests: {t}</div>
                    ))}
                    {overview.infrastructureTools.map((tool) => (
                      <div key={tool}>Infra: {tool}</div>
                    ))}
                  </>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Guided Walkthrough */}
        {overview.walkthrough.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-[#F3F4F6]">
                Guided Repository Walkthrough · {completedSteps.size}/{overview.walkthrough.length} complete
              </h3>
            </div>
            <div className="space-y-2">
              {overview.walkthrough.map((step, index) => (
                <div
                  key={step.id}
                  className="flex flex-col gap-2 rounded-lg border border-[#232832] bg-[#111419] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs font-semibold text-[#F3F4F6]">{step.title}</div>
                    <p className="text-xs text-[#9CA3AF] leading-relaxed">{step.summary}</p>
                    <div className="font-mono text-[11px] text-sky-400">{step.file_path}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {completedSteps.has(index) && (
                      <CheckCircle2 aria-label="Completed" className="h-4 w-4 text-emerald-400" />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onOpenCodeLocation(step.file_path, step.start_line, step.end_line);
                        onCompleteStep(index);
                      }}
                      className="rounded border border-[#232832] bg-[#161A21] px-2.5 py-1.5 text-xs font-medium text-[#E6E9EF] hover:border-sky-500/50 cursor-pointer whitespace-nowrap"
                    >
                      Open Code
                    </button>
                    {step.diagram_type && (
                      <button
                        type="button"
                        onClick={() => onOpenDiagram(step.diagram_type!)}
                        className="flex items-center gap-1 rounded bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 cursor-pointer whitespace-nowrap"
                      >
                        <span>View Diagram</span>
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Entry Points with Evidence */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <PlayCircle className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-[#F3F4F6]">Verified Entry Points</h3>
          </div>
          <div className="divide-y divide-[#232832] rounded-lg border border-[#232832] bg-[#111419]">
            {overview.entryPoints.map((ep) => (
              <div key={ep.file_path} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpenCodeLocation(ep.file_path, 1, 40)}
                    className="font-mono text-xs font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
                  >
                    {ep.file_path}
                  </button>
                  <p className="mt-0.5 text-xs text-[#9CA3AF]">{ep.reason}</p>
                </div>
                {!hideAskTutor && (
                  <button
                    type="button"
                    onClick={() => onAskQuestion(`Where does execution start in ${ep.file_path} and what does it trigger?`)}
                    className="text-xs text-[#9CA3AF] hover:text-[#E6E9EF] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Ask Tutor →
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Major Modules & Important Folders */}
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-[#F3F4F6]">Logical Modules</h3>
            </div>
            <div className="space-y-2">
              {overview.majorModules.slice(0, 6).map((mod) => (
                <div key={mod.id} className="rounded-lg border border-[#232832] bg-[#111419] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#E6E9EF]">{mod.name}</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                      {mod.fileCount} files
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[#9CA3AF]">{mod.description}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <FolderTree className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-[#F3F4F6]">Top Directories</h3>
            </div>
            <div className="divide-y divide-[#232832] rounded-lg border border-[#232832] bg-[#111419]">
              {overview.importantFolders.map((folder) => (
                <div key={folder.path} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                  <span className="font-mono text-[#E6E9EF]">{folder.path}</span>
                  <span className="text-[#9CA3AF]">
                    {folder.role} · <span className="font-mono tabular-nums">{folder.fileCount}</span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Coverage & Limitations */}
        <section className="rounded-lg border border-[#232832] bg-[#111419] p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#E6E9EF]">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            <span>Analysis Coverage & Limitations</span>
          </div>
          <ul className="list-disc pl-5 space-y-1 text-xs text-[#9CA3AF]">
            {overview.coverageNotes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </section>
      </div>
      </div>
      )}
    </div>
  );
}

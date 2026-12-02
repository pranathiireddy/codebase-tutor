import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  KeyRound,
  GitBranch,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { TopNav } from '../components/TopNav';
import { useApp } from '../context/AppContext';
import { apiFetch, safeJson, validateGitHubImportInput } from '../utils/api';
import type { AnalysisStage, RepositoryRecord } from '../types/codebase';

const STAGE_STEPS: { stage: AnalysisStage; label: string }[] = [
  { stage: 'validating', label: 'Validating repository' },
  { stage: 'fetching', label: 'Fetching repository metadata' },
  { stage: 'reading_tree', label: 'Reading file structure' },
  { stage: 'detecting_stack', label: 'Detecting languages and frameworks' },
  { stage: 'detecting_entrypoints', label: 'Identifying entry points' },
  { stage: 'extracting_symbols', label: 'Extracting functions and classes' },
  { stage: 'building_graph', label: 'Building knowledge graph' },
  { stage: 'generating_diagrams', label: 'Generating architecture and diagrams' },
];

export function LandingPage() {
  const navigate = useNavigate();
  const { user } = useApp();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const geminiInputRef = useRef<HTMLInputElement | null>(null);

  const [repoUrl, setRepoUrl] = useState('');
  const [repositories, setRepositories] = useState<RepositoryRecord[]>([]);
  const [repoLimit, setRepoLimit] = useState<{ used: number; limit: number; reached: boolean } | null>(null);
  const [activeImport, setActiveImport] = useState<RepositoryRecord | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Google Gemini & GitHub quick setup state
  const [keysLoading, setKeysLoading] = useState(false);
  const [savedGeminiLast4, setSavedGeminiLast4] = useState<string | null>(null);
  const [savedGithubLast4, setSavedGithubLast4] = useState<string | null>(null);
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [githubTokenInput, setGithubTokenInput] = useState('');
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [showGithubToken, setShowGithubToken] = useState(false);
  const [savingGemini, setSavingGemini] = useState(false);
  const [savingGithub, setSavingGithub] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupSuccess, setSetupSuccess] = useState<string | null>(null);

  const loadSavedKeys = useCallback(async () => {
    if (!user) {
      setSavedGeminiLast4(null);
      setSavedGithubLast4(null);
      return;
    }
    setKeysLoading(true);
    try {
      const res = await apiFetch('/api/settings/keys');
      if (res.ok) {
        const json = await safeJson<{
          keys?: Array<{ provider: string; last4: string }>;
        }>(res);
        const gemini = json.keys?.find((k) => k.provider === 'gemini');
        const github = json.keys?.find((k) => k.provider === 'github');
        setSavedGeminiLast4(gemini?.last4 ?? null);
        setSavedGithubLast4(github?.last4 ?? null);
      }
    } catch {
      // ignore transient error
    } finally {
      setKeysLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadSavedKeys();
  }, [loadSavedKeys]);

  const fetchRepositories = useCallback(async () => {
    try {
      const res = await apiFetch('/api/repositories');
      if (res.ok) {
        const json = await safeJson<{
          repositories: RepositoryRecord[];
          repoLimit?: { used: number; limit: number; reached: boolean };
        }>(res);
        setRepositories(json.repositories);
        setRepoLimit(json.repoLimit ?? null);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const hasPendingRepos =
    repositories.length === 0 ||
    repositories.some((repo) => repo.stage !== 'ready' && repo.stage !== 'error');

  useEffect(() => {
    void fetchRepositories();
  }, [fetchRepositories]);

  useEffect(() => {
    if (!hasPendingRepos) return;
    const timer = setInterval(() => {
      void fetchRepositories();
    }, 1800);
    return () => clearInterval(timer);
  }, [fetchRepositories, hasPendingRepos]);

  // Stream active import progress via SSE (with polling fallback if SSE fails)
  useEffect(() => {
    if (!activeImport || activeImport.stage === 'ready' || activeImport.stage === 'error') return;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const startFallbackPoll = () => {
      if (pollTimer || cancelled) return;
      pollTimer = setInterval(async () => {
        try {
          const res = await apiFetch(`/api/repositories/${encodeURIComponent(activeImport.id)}/analysis`);
          if (res.ok && !cancelled) {
            const json = await safeJson<{ repository: RepositoryRecord }>(res);
            setActiveImport(json.repository);
            if (json.repository.stage === 'ready') {
              navigate(`/workspace/${encodeURIComponent(json.repository.id)}`);
            }
          }
        } catch {
          // ignore transient poll error
        }
      }, 1500);
    };

    let source: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      source = new EventSource(`/api/repositories/${encodeURIComponent(activeImport.id)}/events`, {
        withCredentials: true,
      });
      source.onmessage = (event) => {
        if (cancelled) return;
        try {
          const json = JSON.parse(event.data) as { repository?: RepositoryRecord };
          if (!json.repository) return;
          setActiveImport(json.repository);
          if (json.repository.stage === 'ready') {
            source?.close();
            navigate(`/workspace/${encodeURIComponent(json.repository.id)}`);
          } else if (json.repository.stage === 'error') {
            source?.close();
          }
        } catch {
          // ignore malformed SSE packet
        }
      };
      source.onerror = () => {
        source?.close();
        source = null;
        startFallbackPoll();
      };
    } else {
      startFallbackPoll();
    }

    return () => {
      cancelled = true;
      source?.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [activeImport?.id, activeImport?.stage, navigate]);

  const handleSaveGeminiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = geminiKeyInput.trim();
    if (!trimmed) return;
    setSavingGemini(true);
    setSetupError(null);
    setSetupSuccess(null);
    try {
      const verifyRes = await apiFetch('/api/settings/verify-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'gemini', value: trimmed }),
      });
      const verifyJson = await safeJson<{ valid?: boolean; model?: string; error?: string }>(verifyRes);
      if (!verifyRes.ok || !verifyJson.valid) {
        throw new Error(verifyJson.error || 'Gemini API key verification failed.');
      }
      const saveRes = await apiFetch('/api/settings/keys/gemini', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: trimmed, model: verifyJson.model || 'gemini-2.5-flash' }),
      });
      const saveJson = await safeJson<{ error?: string }>(saveRes);
      if (!saveRes.ok) {
        throw new Error(saveJson.error || 'Unable to save Gemini API key.');
      }
      setGeminiKeyInput('');
      setSetupSuccess(`Google Gemini API key verified & saved (${verifyJson.model ?? 'Gemini'}). You can now analyze any repository.`);
      setSubmitError(null);
      await loadSavedKeys();
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Unable to save Gemini API key.');
    } finally {
      setSavingGemini(false);
    }
  };

  const handleSaveGithubToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = githubTokenInput.trim();
    if (!trimmed) return;
    setSavingGithub(true);
    setSetupError(null);
    setSetupSuccess(null);
    try {
      const verifyRes = await apiFetch('/api/settings/verify-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'github', value: trimmed }),
      });
      const verifyJson = await safeJson<{ valid?: boolean; username?: string; error?: string }>(verifyRes);
      if (!verifyRes.ok || !verifyJson.valid) {
        throw new Error(verifyJson.error || 'GitHub token verification failed.');
      }
      const saveRes = await apiFetch('/api/settings/keys/github', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: trimmed }),
      });
      const saveJson = await safeJson<{ error?: string }>(saveRes);
      if (!saveRes.ok) {
        throw new Error(saveJson.error || 'Unable to save GitHub token.');
      }
      setGithubTokenInput('');
      setSetupSuccess(
        `GitHub token verified & saved${verifyJson.username ? ` (@${verifyJson.username})` : ''}.`
      );
      await loadSavedKeys();
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Unable to save GitHub token.');
    } finally {
      setSavingGithub(false);
    }
  };

  const handleAnalyzeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!user) {
      navigate('/login');
      return;
    }
    if (!savedGeminiLast4) {
      setSubmitError('Enter and save your Google Gemini API key below before exploring a new repository.');
      geminiInputRef.current?.focus();
      return;
    }
    const trimmed = repoUrl.trim();
    const validationError = validateGitHubImportInput(trimmed);
    if (validationError) {
      setSubmitError(validationError);
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/repositories/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      const json = await safeJson<{ repository?: RepositoryRecord; error?: string }>(res);
      if (!res.ok || !json.repository) {
        throw new Error(json.error || 'Failed to start repository analysis.');
      }
      setActiveImport(json.repository);
      if (json.repository.stage === 'ready') {
        navigate(`/workspace/${encodeURIComponent(json.repository.id)}`);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to import repository.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExploreDemo = (repo: RepositoryRecord) => {
    if (repo.stage === 'error') {
      setSubmitError('The featured demo is currently unavailable. Please try again later.');
    } else {
      navigate(`/workspace/${encodeURIComponent(repo.id)}`);
    }
  };

  const ponytail = repositories.find((r) => r.isFeaturedDemo);
  const otherRepos = repositories.filter((r) => !r.isFeaturedDemo);
  const freeRepoUsed = repoLimit?.used ?? otherRepos.filter((r) => r.stage !== 'error').length;
  const freeRepoLimit = repoLimit?.limit ?? 1;
  const repoLimitReached = repoLimit?.reached ?? freeRepoUsed >= freeRepoLimit;
  const importLockedByLimit = repoLimitReached && otherRepos.length > 0;

  const currentStageIndex = activeImport
    ? STAGE_STEPS.findIndex((s) => s.stage === activeImport.stage)
    : -1;

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#E6E9EF]">
      <TopNav />

      {!user ? (
        <main className="guest-main flex min-h-[calc(100vh-3.5rem)] items-center justify-center px-6 py-6">
          <section className="guest-landing-card w-full max-w-[560px] rounded-[2rem] border border-[#C4DCE8] px-8 py-7 text-center sm:px-11 sm:py-8">
            <div className="flex flex-col items-center">
              <img src="/brand/plupus-logo.png" alt="" className="brand-octopus h-9 w-11" />
              <h1 className="brand-wordmark text-[2.15rem] leading-none">PLUPUS</h1>
              <p className="mt-1.5 text-sm text-[#526D7C]">Interactive Codebase Understanding</p>
            </div>

            <Link to="/login" className="guest-sign-in font-sans font-semibold mt-7 inline-flex items-center justify-center rounded-full border border-[#B8D3E0] px-6 py-2 text-sm text-[#172D3A]">
              Sign in
            </Link>

            <div className="guest-demo-card mt-6 rounded-[1.5rem] border border-white/60 px-6 py-5 text-left sm:px-7">
              <h2 className="text-sm font-semibold text-[#172D3A]">Try Plupus on a real repository</h2>
              <p className="mt-1.5 truncate text-[13px] font-semibold text-[#263F4D]">
                ponytail · github.com/DietrichGebert/ponytail ·{' '}
                {ponytail?.stage === 'ready'
                  ? `Ready (commit ${ponytail.commitSha.slice(0, 7)})`
                  : ponytail?.stage === 'error'
                    ? 'Temporarily unavailable'
                    : 'Preparing demo'}
              </p>
              <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-[#526D7C]">
                {ponytail?.overview?.summary ||
                  ponytail?.description ||
                  'Explore a real open-source codebase with interactive diagrams, connected source code, and guided explanations.'}
              </p>
              {submitError && <p className="mt-2 text-xs text-rose-700">{submitError}</p>}
              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => ponytail ? handleExploreDemo(ponytail) : navigate('/workspace/dietrichgebert__ponytail')}
                  className="guest-explore-button font-sans font-semibold rounded-full border border-[#B8D3E0] px-4 py-2 text-[13px] text-[#172D3A] cursor-pointer"
                >
                  Explore Repository
                </button>
              </div>
            </div>
          </section>
        </main>
      ) : (
      <main className="mx-auto max-w-[1200px] px-6 pt-6 pb-10 space-y-12">
        {/* Hero + Importer */}
        <section className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:items-start">
          <div className="lg:col-span-7 space-y-6">
            <p className="text-xs font-medium text-sky-400">
              PLUPUS · Interactive Codebase Understanding
            </p>
            <h1
              className="text-4xl font-semibold tracking-tight text-[#F9FAFB] sm:text-5xl leading-[1.12]"
              style={{ textWrap: 'balance' }}
            >
              Understand any codebase. Not just read it.
            </h1>
            <p className="max-w-2xl text-base leading-relaxed text-[#9CA3AF]">
              Explore real-world repositories through interactive architecture maps, connected source code, execution flows, and context-aware explanations grounded in actual files and line numbers.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => inputRef.current?.focus()}
                className="inline-flex items-center gap-2 rounded-md bg-sky-500 px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Explore a repository</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (ponytail) {
                    handleExploreDemo(ponytail);
                  } else {
                    setSubmitError('The featured demo is currently unavailable. Please try again later.');
                  }
                }}
                className="inline-flex items-center gap-2 rounded-md border border-[#232832] bg-[#141820] px-4 py-2.5 text-sm font-medium text-[#E6E9EF] hover:border-[#3A4354] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Try the demo</span>
              </button>
            </div>

            {/* Recently Imported Repositories right below Explore & Demo buttons */}
            {otherRepos.length > 0 && (
              <div className="pt-4 space-y-2.5">
                <div className="text-xs font-medium text-[#9CA3AF]">Your imported repositories</div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {otherRepos.map((repo) => (
                    <div
                      key={repo.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-[#232832] bg-[#111419] px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-semibold text-[#E6E9EF] truncate">
                          {repo.fullName}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#9CA3AF] truncate">
                          {repo.stage === 'ready'
                            ? `${repo.overview?.languages[0]?.name ?? 'Analyzed'} · commit ${repo.commitSha.slice(0, 7)}`
                            : repo.stageMessage}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate(`/workspace/${encodeURIComponent(repo.id)}`)}
                        className="rounded border border-[#232832] bg-[#161A21] px-3 py-1.5 text-xs font-medium text-[#E6E9EF] hover:border-sky-500/50 cursor-pointer shrink-0"
                      >
                        Open
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Repository Importer + Mandatory Google API & GitHub Setup */}
          <div className="lg:col-span-5 space-y-5">
          <div className="rounded-xl border border-[#232832] bg-[#111419] p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#F3F4F6]">Import a GitHub repository</h2>
                <p className="mt-1 text-xs text-[#9CA3AF]">
                  Static analysis runs safely on the server without executing repository code.
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                  repoLimitReached
                    ? 'border-[#323947] bg-[#141820] text-[#E6E9EF]'
                    : 'border-sky-500/30 bg-sky-500/10 text-sky-400'
                }`}
              >
                {freeRepoUsed}/{freeRepoLimit} free repo
              </span>
            </div>

            {repoLimitReached ? (
              <div className="flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-[#E6E9EF]">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-400" />
                <span>
                  Free plan includes 1 custom repository ({freeRepoUsed}/{freeRepoLimit} used). Open your imported
                  repository or explore the Ponytail demo — subscriptions for more repositories are coming soon.
                </span>
              </div>
            ) : !keysLoading && !savedGeminiLast4 ? (
              <div className="flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-[#E6E9EF]">
                <KeyRound className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-400" />
                <span>
                  A Google Gemini API key is required before analyzing a new repository. Set it up directly below.
                </span>
              </div>
            ) : null}

            <form onSubmit={handleAnalyzeSubmit} className="space-y-3">
              <div>
                <label htmlFor="github-url" className="sr-only">
                  GitHub Repository URL
                </label>
                <input
                  ref={inputRef}
                  id="github-url"
                  type="text"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  disabled={!user || importLockedByLimit}
                  placeholder={
                    importLockedByLimit
                      ? 'Free 1-repo limit reached — subscriptions coming soon'
                      : 'https://github.com/username/repository or owner/repository'
                  }
                  className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3.5 py-2.5 font-mono text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || keysLoading || importLockedByLimit || !savedGeminiLast4}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-sky-500 px-4 py-2.5 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Starting analysis...</span>
                  </>
                ) : importLockedByLimit ? (
                  <span>Free Limit Reached (1/1) · Subscriptions Coming Soon</span>
                ) : !savedGeminiLast4 && !keysLoading ? (
                  <span>Add Gemini API Key Below to Analyze</span>
                ) : (
                  <span>Analyze repository</span>
                )}
              </button>
            </form>

            {submitError && (
              <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            {/* Real Analysis Progress Tracker */}
            {activeImport && (
              <div className="border-t border-[#232832] pt-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-medium text-[#E6E9EF] truncate">
                    {activeImport.fullName}
                  </span>
                  <span className="font-mono tabular-nums text-sky-400">
                    {activeImport.progress}%
                  </span>
                </div>

                {activeImport.stage === 'error' ? (
                  <div className="space-y-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                    <p>{activeImport.error || activeImport.stageMessage}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setRepoUrl(activeImport.url);
                        setActiveImport(null);
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#F3F4F6] underline cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {STAGE_STEPS.map((step, idx) => {
                      const isDone =
                        activeImport.stage === 'ready' || (currentStageIndex > idx && currentStageIndex !== -1);
                      const isCurrent = activeImport.stage === step.stage;
                      return (
                        <div key={step.stage} className="flex items-center gap-2 text-xs">
                          {isDone ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                          ) : isCurrent ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400 shrink-0" />
                          ) : (
                            <span className="h-3.5 w-3.5 rounded-full border border-[#323947] shrink-0" />
                          )}
                          <span className={isCurrent ? 'text-[#F3F4F6] font-medium' : isDone ? 'text-[#9CA3AF]' : 'text-[#6B7280]'}>
                            {step.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Google Gemini API & GitHub Setup Card */}
          <div className="rounded-xl border border-[#232832] bg-[#111419] p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#F3F4F6]">Google API &amp; GitHub Setup</h2>
                <p className="mt-0.5 text-[11px] text-[#9CA3AF]">
                  Encrypted on the server. Gemini key is required to analyze new repositories.
                </p>
              </div>
              <Link to="/settings" className="shrink-0 text-[11px] text-sky-400 hover:text-sky-300">
                Full Settings
              </Link>
            </div>

            {setupError && (
              <div className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{setupError}</span>
              </div>
            )}

            {setupSuccess && (
              <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{setupSuccess}</span>
              </div>
            )}

            {/* Google Gemini Key Form */}
            <form onSubmit={handleSaveGeminiKey} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="explore-gemini-key" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#E6E9EF]">
                  <KeyRound className="h-3.5 w-3.5 text-sky-400" />
                  <span>Google Gemini API Key</span>
                </label>
                {savedGeminiLast4 ? (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                    Saved (...{savedGeminiLast4})
                  </span>
                ) : (
                  <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-400">
                    Required
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <input
                    ref={geminiInputRef}
                    id="explore-gemini-key"
                    type={showGeminiKey ? 'text' : 'password'}
                    value={geminiKeyInput}
                    onChange={(e) => setGeminiKeyInput(e.target.value)}
                    placeholder={savedGeminiLast4 ? 'Enter new key to replace...' : 'Paste AIza... Gemini API key'}
                    className="w-full rounded-md border border-[#232832] bg-[#0B0D10] py-2 pl-3 pr-8 font-mono text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowGeminiKey((v) => !v)}
                    aria-label={showGeminiKey ? 'Hide Gemini key' : 'Show Gemini key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#E6E9EF] cursor-pointer"
                  >
                    {showGeminiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={savingGemini || !geminiKeyInput.trim()}
                  className="shrink-0 rounded-md bg-sky-500 px-3 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
                >
                  {savingGemini ? 'Verifying...' : 'Save'}
                </button>
              </div>
              <p className="text-[11px] text-[#6B7280]">
                Get a free key at{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
                >
                  Google AI Studio
                </a>
                .
              </p>
            </form>

            {/* GitHub Token / Private Access Form */}
            <form onSubmit={handleSaveGithubToken} className="space-y-2 border-t border-[#232832] pt-3.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="explore-github-token" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#E6E9EF]">
                  <GitBranch className="h-3.5 w-3.5 text-sky-400" />
                  <span>GitHub Access Token</span>
                </label>
                {savedGithubLast4 ? (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                    Saved (...{savedGithubLast4})
                  </span>
                ) : (
                  <span className="text-[10px] text-[#6B7280]">Optional (private repos)</span>
                )}
              </div>
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <input
                    id="explore-github-token"
                    type={showGithubToken ? 'text' : 'password'}
                    value={githubTokenInput}
                    onChange={(e) => setGithubTokenInput(e.target.value)}
                    placeholder={savedGithubLast4 ? 'Enter new token to replace...' : 'ghp_... or fine-grained PAT'}
                    className="w-full rounded-md border border-[#232832] bg-[#0B0D10] py-2 pl-3 pr-8 font-mono text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowGithubToken((v) => !v)}
                    aria-label={showGithubToken ? 'Hide GitHub token' : 'Show GitHub token'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#E6E9EF] cursor-pointer"
                  >
                    {showGithubToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={savingGithub || !githubTokenInput.trim()}
                  className="shrink-0 rounded-md border border-[#232832] bg-[#141820] px-3 py-2 text-xs font-medium text-[#E6E9EF] hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50 cursor-pointer"
                >
                  {savingGithub ? 'Verifying...' : 'Save'}
                </button>
              </div>
              <p className="text-[11px] text-[#6B7280]">
                Or connect read-only GitHub App / OAuth in{' '}
                <Link to="/settings" className="text-sky-400 underline underline-offset-2 hover:text-sky-300">
                  Settings
                </Link>
                .
              </p>
            </form>
          </div>
          </div>
        </section>
      </main>
      )}
    </div>
  );
}

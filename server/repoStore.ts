import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  downloadAndExtractGitHubRepo,
  fetchGitHubRepoMetadata,
  parseGitHubUrl,
} from './github.ts';
import { config } from './config.ts';
import type { AnalysisResult } from './analyzer.ts';
import { runAnalysisPipelineInWorker } from './analysisWorker.ts';
import { getPublicRepositoryOwner, setPublicRepositoryOwner } from './db/index.ts';
import type {
  AnalysisStage,
  DiagramPayload,
  DiagramType,
  KnowledgeGraph,
  RepositoryRecord,
} from '../src/types/codebase.ts';

export const PONYTAIL_REPO_URL = 'https://github.com/DietrichGebert/ponytail';
export const PONYTAIL_REPO_ID = 'dietrichgebert__ponytail';

export interface AnalyzedRepoData {
  record: RepositoryRecord;
  analysis: AnalysisResult;
  graph: KnowledgeGraph;
  diagrams: Record<DiagramType, DiagramPayload>;
  ownerUserId?: string;
}

const CACHE_DIR = path.resolve(process.cwd(), '.codebase-tutor-cache');
const MAX_REPOS_IN_RAM = config.maxReposInRam;
const repoStore = new Map<string, AnalyzedRepoData>();
const recordStore = new Map<string, RepositoryRecord>();
const ownerByRepositoryId = new Map<string, string | undefined>();
const inFlightJobs = new Map<string, Promise<RepositoryRecord>>();
const privateLastAccessedAt = new Map<string, number>();
const repoEventListeners = new Map<string, Set<(record: RepositoryRecord) => void>>();
let privateEvictionTimer: ReturnType<typeof setInterval> | undefined;
let workerRuns = 0;
let workerFallbacks = 0;

function setRepoInRam(id: string, data: AnalyzedRepoData): void {
  repoStore.delete(id);
  repoStore.set(id, data);
  while (repoStore.size > MAX_REPOS_IN_RAM) {
    let evicted = false;
    for (const candidateId of repoStore.keys()) {
      if (candidateId === PONYTAIL_REPO_ID || inFlightJobs.has(candidateId)) continue;
      repoStore.delete(candidateId);
      evicted = true;
      break;
    }
    if (!evicted) break;
  }
}

function emitRepoUpdate(id: string): void {
  const record = recordStore.get(id);
  const listeners = repoEventListeners.get(id);
  if (!record || !listeners) return;
  for (const listener of listeners) {
    try {
      listener(record);
    } catch {
      // ignore closed listener errors
    }
  }
}

export function subscribeRepositoryEvents(
  id: string,
  listener: (record: RepositoryRecord) => void
): () => void {
  let set = repoEventListeners.get(id);
  if (!set) {
    set = new Set();
    repoEventListeners.set(id, set);
  }
  set.add(listener);
  return () => {
    const current = repoEventListeners.get(id);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) repoEventListeners.delete(id);
  };
}

export function getRepoStoreStats() {
  let sseSubscribers = 0;
  for (const set of repoEventListeners.values()) sseSubscribers += set.size;
  return {
    reposInRam: repoStore.size,
    maxReposInRam: MAX_REPOS_IN_RAM,
    knownRecords: recordStore.size,
    inFlightJobs: inFlightJobs.size,
    sseSubscribers,
    workerRuns,
    workerFallbacks,
  };
}

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function makeRepoId(owner: string, name: string, userId?: string): string {
  const repositoryPart = `${owner.toLowerCase()}__${name.toLowerCase()}`;
  if (repositoryPart === PONYTAIL_REPO_ID) return PONYTAIL_REPO_ID;
  return userId ? `${userId}__${repositoryPart}` : repositoryPart;
}

function getCacheObjectKey(repoId: string, commitSha: string): string {
  const safeId = repoId.replace(/[^a-z0-9_.-]/gi, '_');
  const safeSha = commitSha.replace(/[^a-z0-9_.-]/gi, '_');
  return `${safeId}__${safeSha}.json.gz`;
}

function getCacheFilePath(repoId: string, commitSha: string, compressed = true): string {
  const safeId = repoId.replace(/[^a-z0-9_.-]/gi, '_');
  const safeSha = commitSha.replace(/[^a-z0-9_.-]/gi, '_');
  return path.resolve(CACHE_DIR, `${safeId}__${safeSha}${compressed ? '.json.gz' : '.json'}`);
}

function parseSnapshotBuffer(buf: Buffer, compressed: boolean): AnalyzedRepoData {
  const raw = compressed ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  const parsed = JSON.parse(raw) as AnalyzedRepoData;
  parsed.record.fromCache = true;
  return parsed;
}

function loadFromDiskCache(repoId: string, commitSha: string): AnalyzedRepoData | null {
  try {
    const gzPath = getCacheFilePath(repoId, commitSha, true);
    if (gzPath.startsWith(CACHE_DIR + path.sep) && fs.existsSync(gzPath)) {
      return parseSnapshotBuffer(fs.readFileSync(gzPath), true);
    }
    const jsonPath = getCacheFilePath(repoId, commitSha, false);
    if (jsonPath.startsWith(CACHE_DIR + path.sep) && fs.existsSync(jsonPath)) {
      return parseSnapshotBuffer(fs.readFileSync(jsonPath), false);
    }
    return null;
  } catch {
    return null;
  }
}

function supabaseStorageAuthHeaders(): Record<string, string> {
  const key = config.supabaseServiceRoleKey!;
  if (key.startsWith('sb_secret_')) {
    return { apikey: key };
  }
  return {
    Authorization: `Bearer ${key}`,
    apikey: key,
  };
}

async function uploadSnapshotToSupabase(objectKey: string, gzBuffer: Buffer): Promise<void> {
  if (!config.supabaseStorageConfigured || !config.supabaseUrl || !config.supabaseServiceRoleKey) return;
  try {
    const url = `${config.supabaseUrl}/storage/v1/object/${encodeURIComponent(config.supabaseStorageBucket)}/${encodeURIComponent(objectKey)}`;
    await fetch(url, {
      method: 'POST',
      headers: {
        ...supabaseStorageAuthHeaders(),
        'Content-Type': 'application/gzip',
        'x-upsert': 'true',
      },
      body: new Uint8Array(gzBuffer),
    });
  } catch {
    // Non-fatal remote cache upload failure
  }
}

async function downloadSnapshotFromSupabase(repoId: string, commitSha: string): Promise<AnalyzedRepoData | null> {
  if (!config.supabaseStorageConfigured || !config.supabaseUrl || !config.supabaseServiceRoleKey) return null;
  try {
    const objectKey = getCacheObjectKey(repoId, commitSha);
    const url = `${config.supabaseUrl}/storage/v1/object/${encodeURIComponent(config.supabaseStorageBucket)}/${encodeURIComponent(objectKey)}`;
    const res = await fetch(url, {
      headers: supabaseStorageAuthHeaders(),
    });
    if (!res.ok) return null;
    const gzBuffer = Buffer.from(await res.arrayBuffer());
    const parsed = parseSnapshotBuffer(gzBuffer, true);
    // Warm local disk cache so subsequent RAM evictions load locally
    ensureCacheDir();
    const gzPath = getCacheFilePath(repoId, commitSha, true);
    if (gzPath.startsWith(CACHE_DIR + path.sep)) {
      fs.writeFileSync(gzPath, gzBuffer);
    }
    return parsed;
  } catch {
    return null;
  }
}

async function listSupabaseSnapshotObjects(prefix = ''): Promise<string[]> {
  if (
    config.nodeEnv === 'test' ||
    !config.supabaseStorageConfigured ||
    !config.supabaseUrl ||
    !config.supabaseServiceRoleKey
  ) {
    return [];
  }
  try {
    const url = `${config.supabaseUrl}/storage/v1/object/list/${encodeURIComponent(config.supabaseStorageBucket)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        ...supabaseStorageAuthHeaders(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prefix, limit: 200, offset: 0 }),
    });
    if (!res.ok) return [];
    const items = (await res.json()) as Array<{ name?: unknown }>;
    return items
      .map((item) => (typeof item.name === 'string' ? item.name : ''))
      .filter((name) => name.endsWith('.json.gz') && !name.includes('/') && !name.includes('\\'));
  } catch {
    return [];
  }
}

async function deleteUserSnapshotsFromSupabase(userId: string): Promise<void> {
  const safePrefix = `${userId.replace(/[^a-z0-9_.-]/gi, '_')}__`;
  const names = await listSupabaseSnapshotObjects(safePrefix);
  if (names.length === 0 || !config.supabaseUrl || !config.supabaseServiceRoleKey) return;
  await Promise.allSettled(
    names.map((name) =>
      fetch(
        `${config.supabaseUrl}/storage/v1/object/${encodeURIComponent(config.supabaseStorageBucket)}/${encodeURIComponent(name)}`,
        {
          method: 'DELETE',
          headers: supabaseStorageAuthHeaders(),
        }
      )
    )
  );
}

export async function restoreSnapshotsFromSupabase(): Promise<void> {
  const names = await listSupabaseSnapshotObjects('');
  if (names.length === 0 || !config.supabaseUrl || !config.supabaseServiceRoleKey) return;
  ensureCacheDir();
  await Promise.allSettled(
    names.map(async (name) => {
      const targetPath = path.resolve(CACHE_DIR, name);
      if (!targetPath.startsWith(CACHE_DIR + path.sep) || fs.existsSync(targetPath)) return;
      const url = `${config.supabaseUrl}/storage/v1/object/${encodeURIComponent(config.supabaseStorageBucket)}/${encodeURIComponent(name)}`;
      const res = await fetch(url, {
        headers: supabaseStorageAuthHeaders(),
      });
      if (!res.ok) return;
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(targetPath, buf);
    })
  );
}

function saveToDiskCache(data: AnalyzedRepoData): void {
  try {
    ensureCacheDir();
    const gzPath = getCacheFilePath(data.record.id, data.record.commitSha, true);
    if (!gzPath.startsWith(CACHE_DIR + path.sep)) return;
    const gzBuffer = zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf8'));
    fs.writeFileSync(gzPath, gzBuffer);
    void uploadSnapshotToSupabase(getCacheObjectKey(data.record.id, data.record.commitSha), gzBuffer);
  } catch {
    // Non-fatal cache write failure
  }
}

function updateStage(id: string, stage: AnalysisStage, progress: number, stageMessage: string, extra?: Partial<RepositoryRecord>): void {
  const current = recordStore.get(id);
  if (!current) return;
  recordStore.set(id, {
    ...current,
    ...extra,
    stage,
    progress,
    stageMessage,
  });
  emitRepoUpdate(id);
}

export async function startRepositoryAnalysis(
  rawUrl: string,
  options?: { forceRefresh?: boolean; githubToken?: string; userId?: string }
): Promise<RepositoryRecord> {
  const parsed = parseGitHubUrl(rawUrl);
  const canonicalId = makeRepoId(parsed.owner, parsed.name);
  const isFeaturedDemo = canonicalId === PONYTAIL_REPO_ID;
  if (!isFeaturedDemo && !options?.userId) {
    throw new Error('Sign in is required to analyze repositories.');
  }
  const id = makeRepoId(parsed.owner, parsed.name, options?.userId);

  // Return existing in-flight job if already running
  const running = inFlightJobs.get(id);
  if (running && !options?.forceRefresh) {
    return recordStore.get(id)!;
  }

  // Initialize record immediately
  const initialRecord: RepositoryRecord = {
    id,
    owner: parsed.owner,
    name: parsed.name,
    fullName: parsed.fullName,
    url: parsed.canonicalUrl,
    description: recordStore.get(id)?.description ?? '',
    defaultBranch: recordStore.get(id)?.defaultBranch ?? 'main',
    commitSha: recordStore.get(id)?.commitSha ?? '',
    stars: recordStore.get(id)?.stars,
    isFeaturedDemo,
    stage: 'validating',
    progress: 8,
    stageMessage: 'Validating GitHub repository URL...',
  };
  recordStore.set(id, initialRecord);
  ownerByRepositoryId.set(id, isFeaturedDemo ? undefined : options?.userId);

  let jobPromise!: Promise<RepositoryRecord>;
  const isCurrentJob = (): boolean => inFlightJobs.get(id) === jobPromise;

  jobPromise = (async (): Promise<RepositoryRecord> => {
    try {
      if (!isCurrentJob()) return recordStore.get(id)!;
      updateStage(id, 'fetching', 18, `Fetching metadata for ${parsed.fullName} from GitHub...`);
      const meta = await fetchGitHubRepoMetadata(parsed, options?.githubToken);
      if (!isCurrentJob()) return recordStore.get(id)!;
      if (meta.isPrivate && options?.userId) {
        privateLastAccessedAt.set(id, Date.now());
      }

      updateStage(id, 'fetching', 25, `Resolved commit ${meta.commitSha.slice(0, 7)} on branch ${meta.defaultBranch}`, {
        description: meta.description,
        defaultBranch: meta.defaultBranch,
        commitSha: meta.commitSha,
        stars: meta.stars,
      });

      // Check commit-SHA cache unless forceRefresh or private repository
      if (!options?.forceRefresh && !meta.isPrivate) {
        const memExisting = repoStore.get(id);
        if (memExisting && memExisting.record.commitSha === meta.commitSha && memExisting.record.stage === 'ready') {
          const cachedRec = { ...memExisting.record, fromCache: true };
          setRepoInRam(id, memExisting);
          recordStore.set(id, cachedRec);
          emitRepoUpdate(id);
          return cachedRec;
        }
        const diskCached = loadFromDiskCache(id, meta.commitSha);
        if (diskCached) {
          setRepoInRam(id, diskCached);
          recordStore.set(id, diskCached.record);
          emitRepoUpdate(id);
          return diskCached.record;
        }
        const remoteCached = await downloadSnapshotFromSupabase(id, meta.commitSha);
        if (remoteCached) {
          setRepoInRam(id, remoteCached);
          recordStore.set(id, remoteCached.record);
          emitRepoUpdate(id);
          return remoteCached.record;
        }
      }

      updateStage(id, 'reading_tree', 38, 'Downloading repository archive and reading file structure...');
      const { files, truncatedByLimit } = await downloadAndExtractGitHubRepo(meta, options?.githubToken);
      if (!isCurrentJob()) return recordStore.get(id)!;

      updateStage(id, 'detecting_stack', 54, `Detecting languages and frameworks across ${files.length} files...`);
      updateStage(id, 'extracting_symbols', 72, 'Running AST, knowledge graph, and ELK layout pipeline in background worker...');
      const { result: pipeline, usedWorker } = await runAnalysisPipelineInWorker({
        id,
        fullName: meta.fullName,
        repoName: meta.name,
        description: meta.description,
        commitSha: meta.commitSha,
        truncatedByLimit,
        files,
      });
      if (usedWorker) workerRuns += 1;
      else workerFallbacks += 1;
      if (!isCurrentJob()) return recordStore.get(id)!;
      const { analysis, graph, majorModules, importantFolders, diagrams, walkthrough } = pipeline;
      updateStage(id, 'generating_diagrams', 96, 'Finalizing architecture, flow, sequence, CI/CD, and class diagrams...');

      const finalRecord: RepositoryRecord = {
        id,
        owner: meta.owner,
        name: meta.name,
        fullName: meta.fullName,
        url: meta.url,
        description: meta.description || analysis.readmeSummary,
        defaultBranch: meta.defaultBranch,
        commitSha: meta.commitSha,
        stars: meta.stars,
        isFeaturedDemo,
        stage: 'ready',
        progress: 100,
        stageMessage: 'Repository analysis complete.',
        analyzedAt: new Date().toISOString(),
        fromCache: false,
        overview: {
          summary: analysis.readmeSummary,
          purposeEvidence: meta.description
            ? 'Sourced from GitHub repository description and README.md.'
            : 'Extracted from repository README.md and package manifests.',
          languages: analysis.languages,
          frameworks: analysis.frameworks,
          packageManagers: analysis.packageManagers,
          testFrameworks: analysis.testFrameworks,
          infrastructureTools: analysis.infrastructureTools,
          entryPoints: analysis.entryPoints,
          importantFolders,
          majorModules,
          coverageNotes: analysis.coverageNotes,
          walkthrough,
        },
      };

      const fullData: AnalyzedRepoData = {
        record: finalRecord,
        analysis,
        graph,
        diagrams,
        ownerUserId: isFeaturedDemo ? undefined : options?.userId,
      };

      if (!isCurrentJob()) return recordStore.get(id)!;
      setRepoInRam(id, fullData);
      recordStore.set(id, finalRecord);
      ownerByRepositoryId.set(id, fullData.ownerUserId);
      emitRepoUpdate(id);
      if (!meta.isPrivate) {
        if (options?.userId) setPublicRepositoryOwner(id, options.userId);
        saveToDiskCache(fullData);
      }
      return finalRecord;
    } catch (err) {
      if (!isCurrentJob()) return recordStore.get(id)!;
      const msg = err instanceof Error ? err.message : 'Repository analysis failed unexpectedly.';
      updateStage(id, 'error', 0, msg, { error: msg });
      return recordStore.get(id)!;
    } finally {
      if (inFlightJobs.get(id) === jobPromise) {
        inFlightJobs.delete(id);
      }
    }
  })();

  inFlightJobs.set(id, jobPromise);
  return recordStore.get(id)!;
}

export function listRepositories(userId?: string): RepositoryRecord[] {
  const list = Array.from(recordStore.values()).filter(
    (record) => record.isFeaturedDemo || (userId && ownerByRepositoryId.get(record.id) === userId)
  );
  // Ensure Ponytail featured demo is always first
  return list.sort((a, b) => {
    if (a.isFeaturedDemo !== b.isFeaturedDemo) return a.isFeaturedDemo ? -1 : 1;
    return (b.analyzedAt ?? '').localeCompare(a.analyzedAt ?? '');
  });
}

export function getRepositoryRecord(id: string, userId?: string): RepositoryRecord | undefined {
  const record = recordStore.get(id);
  if (!record) return undefined;
  const ownerUserId = ownerByRepositoryId.get(id);
  if (!record.isFeaturedDemo && (!userId || ownerUserId !== userId)) return undefined;
  if (privateLastAccessedAt.has(id)) privateLastAccessedAt.set(id, Date.now());
  return record;
}

export function getAnalyzedRepo(id: string, userId?: string): AnalyzedRepoData | undefined {
  let data = repoStore.get(id);
  if (!data) {
    const rec = recordStore.get(id);
    if (!rec || rec.stage !== 'ready' || !rec.commitSha) return undefined;
    const ownerUserId = ownerByRepositoryId.get(id);
    if (!rec.isFeaturedDemo && (!userId || ownerUserId !== userId)) return undefined;
    const diskCached = loadFromDiskCache(id, rec.commitSha);
    if (!diskCached) return undefined;
    data = diskCached;
    setRepoInRam(id, data);
  } else {
    if (!data.record.isFeaturedDemo && (!userId || data.ownerUserId !== userId)) return undefined;
    setRepoInRam(id, data);
  }
  if (privateLastAccessedAt.has(id)) privateLastAccessedAt.set(id, Date.now());
  return data;
}

export function clearRepositoryCache(userId: string): number {
  let cleared = 0;
  for (const [id, owner] of Array.from(ownerByRepositoryId.entries())) {
    if (owner !== userId || inFlightJobs.has(id)) continue;
    const hadInMemory = repoStore.delete(id) || recordStore.delete(id);
    ownerByRepositoryId.delete(id);
    privateLastAccessedAt.delete(id);
    if (hadInMemory) cleared++;
  }
  if (fs.existsSync(CACHE_DIR)) {
    let diskCleared = 0;
    for (const file of fs.readdirSync(CACHE_DIR)) {
      if (file.endsWith('.json') || file.endsWith('.json.gz')) {
        const filePath = path.join(CACHE_DIR, file);
        try {
          if (file.startsWith(`${userId}__`)) {
            fs.unlinkSync(filePath);
            diskCleared++;
            continue;
          }
          const parsed = parseSnapshotBuffer(fs.readFileSync(filePath), file.endsWith('.json.gz'));
          if (parsed.ownerUserId === userId) {
            fs.unlinkSync(filePath);
            diskCleared++;
          }
        } catch {
          continue;
        }
      }
    }
    cleared = Math.max(cleared, diskCleared);
  }
  void deleteUserSnapshotsFromSupabase(userId);
  return cleared;
}

export function initializeFeaturedDemo(): void {
  // Register cached snapshot metadata lazily without bloating RAM or rewriting disk blobs on startup.
  try {
    if (fs.existsSync(CACHE_DIR)) {
      for (const file of fs.readdirSync(CACHE_DIR)) {
        if (!file.endsWith('.json') && !file.endsWith('.json.gz')) continue;
        try {
          const parsed = parseSnapshotBuffer(
            fs.readFileSync(path.join(CACHE_DIR, file)),
            file.endsWith('.json.gz')
          );
          const isFeaturedDemo = parsed?.record?.id === PONYTAIL_REPO_ID && parsed.record.isFeaturedDemo;
          const ownerUserId = parsed?.ownerUserId;
          const hasPersistedOwner =
            typeof ownerUserId === 'string' &&
            getPublicRepositoryOwner(parsed.record.id) === ownerUserId;
          if (parsed?.record?.id && parsed.record.stage === 'ready' && (isFeaturedDemo || hasPersistedOwner)) {
            parsed.record.fromCache = true;
            recordStore.set(parsed.record.id, parsed.record);
            ownerByRepositoryId.set(parsed.record.id, ownerUserId);
            if (isFeaturedDemo) {
              setRepoInRam(parsed.record.id, parsed);
            }
          }
        } catch {
          // ignore corrupted cache entry
        }
      }
    }
  } catch {
    // ignore cache dir read errors
  }

  // Check if any cached snapshot exists for ponytail first for instant availability,
  // and always trigger generic pipeline check/run so it stays fresh with commit SHA.
  if (!recordStore.has(PONYTAIL_REPO_ID)) {
    recordStore.set(PONYTAIL_REPO_ID, {
      id: PONYTAIL_REPO_ID,
      owner: 'DietrichGebert',
      name: 'ponytail',
      fullName: 'DietrichGebert/ponytail',
      url: PONYTAIL_REPO_URL,
      description: '',
      defaultBranch: 'main',
      commitSha: '',
      isFeaturedDemo: true,
      stage: 'queued',
      progress: 0,
      stageMessage: 'Ready to analyze via Plupus pipeline...',
    });
  }
  // Only run live GitHub analysis if no cached snapshot was restored from disk/Supabase Storage.
  if (recordStore.get(PONYTAIL_REPO_ID)?.stage !== 'ready') {
    void startRepositoryAnalysis(PONYTAIL_REPO_URL);
  }
}

function evictIdlePrivateAnalyses(now = Date.now()): void {
  const idleLimitMs = 2 * 60 * 60 * 1000;
  for (const [id, lastAccessedAt] of privateLastAccessedAt) {
    if (now - lastAccessedAt < idleLimitMs || inFlightJobs.has(id)) continue;
    privateLastAccessedAt.delete(id);
    repoStore.delete(id);
    recordStore.delete(id);
    ownerByRepositoryId.delete(id);
  }
}

export function startPrivateAnalysisEviction(): void {
  if (privateEvictionTimer) return;
  privateEvictionTimer = setInterval(evictIdlePrivateAnalyses, 60_000);
  privateEvictionTimer.unref();
}

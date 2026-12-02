import type {
  ChatCitation,
  WikiChapterPage,
  WikiChapterSummary,
} from '../src/types/codebase.ts';
import type { AnalyzedRepoData } from './repoStore.ts';
import { generateWikiChapterNarrative } from './gemini.ts';

const MAX_WIKI_CACHE_PAGES = 120;
const MAX_WIKI_EVIDENCE_CHARS = 7_000;
const wikiAiCache = new Map<string, WikiChapterPage>();

function cacheKey(repo: AnalyzedRepoData, chapterId: string): string {
  return `${repo.record.id}:${repo.record.commitSha}:${chapterId}`;
}

function setCachedWikiPage(key: string, page: WikiChapterPage): void {
  if (wikiAiCache.has(key)) wikiAiCache.delete(key);
  wikiAiCache.set(key, page);
  while (wikiAiCache.size > MAX_WIKI_CACHE_PAGES) {
    const oldest = wikiAiCache.keys().next().value;
    if (!oldest) break;
    wikiAiCache.delete(oldest);
  }
}

function sliceLines(content: string, start: number, end: number): string {
  const lines = content.split('\n');
  const s = Math.max(0, start - 1);
  const e = Math.min(lines.length, end);
  return lines
    .slice(s, e)
    .map((line, i) => `${s + i + 1}: ${line}`)
    .join('\n');
}

export function buildWikiToc(repo: AnalyzedRepoData): WikiChapterSummary[] {
  const chapters: WikiChapterSummary[] = [];
  const overviewFiles = [
    ...repo.analysis.entryPoints.map((e) => e.file_path),
    ...repo.analysis.filesMeta
      .filter((f) => f.path.toLowerCase() === 'readme.md' || f.path === 'package.json')
      .map((f) => f.path),
  ];
  const uniqueOverviewFiles = Array.from(new Set(overviewFiles)).slice(0, 6);

  chapters.push({
    id: 'overview',
    title: 'Architecture Overview',
    subtitle: 'High-level purpose, stack, and system layout',
    kind: 'overview',
    filePaths: uniqueOverviewFiles,
    aiCached: wikiAiCache.has(cacheKey(repo, 'overview')),
  });

  if (repo.analysis.entryPoints.length > 0) {
    chapters.push({
      id: 'entrypoints',
      title: 'Entry Points & Startup',
      subtitle: 'Where execution begins and how the app boots',
      kind: 'entrypoints',
      filePaths: repo.analysis.entryPoints.map((e) => e.file_path).slice(0, 6),
      aiCached: wikiAiCache.has(cacheKey(repo, 'entrypoints')),
    });
  }

  const flowFiles = Array.from(
    new Set(
      repo.diagrams.data_flow.nodes
        .map((n) => n.file_path)
        .filter((p): p is string => Boolean(p))
    )
  ).slice(0, 6);
  if (flowFiles.length > 0) {
    chapters.push({
      id: 'dataflow',
      title: 'Data & Request Flows',
      subtitle: 'How requests, calls, and data move through the codebase',
      kind: 'dataflow',
      filePaths: flowFiles,
      aiCached: wikiAiCache.has(cacheKey(repo, 'dataflow')),
    });
  }

  const majorModules = repo.record.overview?.majorModules ?? [];
  const moduleNodesById = new Map(
    repo.diagrams.system_architecture.nodes.map((n) => [n.id, n])
  );

  for (const mod of majorModules.slice(0, 7)) {
    const visual = moduleNodesById.get(mod.id);
    const modFiles = visual?.associatedFiles?.length
      ? visual.associatedFiles.slice(0, 8)
      : repo.graph.edges
          .filter((e) => e.source === mod.id && e.relationship === 'contains')
          .map((e) => e.target.replace(/^file:/, ''))
          .slice(0, 8);
    if (modFiles.length === 0) continue;
    const id = `module:${mod.id}`;
    chapters.push({
      id,
      title: mod.name,
      subtitle: mod.description || `${mod.fileCount} files in this module`,
      kind: 'module',
      filePaths: modFiles,
      aiCached: wikiAiCache.has(cacheKey(repo, id)),
    });
  }

  return chapters;
}

function buildChapterEvidence(
  repo: AnalyzedRepoData,
  chapter: WikiChapterSummary
): { evidenceBlocks: string[]; citations: ChatCitation[] } {
  const evidenceBlocks: string[] = [];
  const citations: ChatCitation[] = [];
  let usedChars = 0;

  for (const filePath of chapter.filePaths.slice(0, 4)) {
    const content = repo.analysis.fileContents[filePath];
    if (!content) continue;
    const totalLines = content.split('\n').length;
    const endLine = Math.min(totalLines, 75);
    const block = `### File: ${filePath}:L1-${endLine}\n\`\`\`\n${sliceLines(content, 1, endLine)}\n\`\`\``;
    if (usedChars + block.length > MAX_WIKI_EVIDENCE_CHARS && evidenceBlocks.length > 0) break;
    usedChars += block.length;
    evidenceBlocks.push(block);
    citations.push({
      file_path: filePath,
      start_line: 1,
      end_line: endLine,
      label: `${filePath}:L1-${endLine}`,
    });
  }

  return { evidenceBlocks, citations };
}

function pickMermaidForChapter(repo: AnalyzedRepoData, chapter: WikiChapterSummary): string | undefined {
  if (chapter.kind === 'overview') return repo.diagrams.system_architecture.mermaidCode;
  if (chapter.kind === 'dataflow') return repo.diagrams.data_flow.mermaidCode;
  if (chapter.kind === 'entrypoints') {
    return repo.diagrams.sequence.scenarios?.[0]?.mermaidCode ?? repo.diagrams.sequence.mermaidCode;
  }
  return undefined;
}

export function buildStaticWikiChapter(
  repo: AnalyzedRepoData,
  chapter: WikiChapterSummary
): WikiChapterPage {
  const metaByPath = new Map(repo.analysis.filesMeta.map((f) => [f.path, f]));
  const symbolsByFile = new Map<string, string[]>();
  for (const sym of repo.analysis.symbols) {
    const list = symbolsByFile.get(sym.file_path) ?? [];
    if (list.length < 8) list.push(sym.name);
    symbolsByFile.set(sym.file_path, list);
  }

  const lines: string[] = [];
  lines.push(`## ${chapter.title}`);
  lines.push('');
  lines.push(chapter.subtitle);
  lines.push('');

  if (chapter.kind === 'overview') {
    if (repo.record.overview?.summary) {
      lines.push(repo.record.overview.summary);
      lines.push('');
    }
    const langs = repo.analysis.languages.map((l) => `${l.name} (${l.percentage}%)`).join(', ');
    const fws = repo.analysis.frameworks.join(', ') || 'None detected';
    lines.push('## Tech Stack');
    lines.push(`- **Languages:** ${langs || 'Unknown'}`);
    lines.push(`- **Frameworks & Libraries:** ${fws}`);
    if (repo.analysis.testFrameworks.length > 0) {
      lines.push(`- **Testing:** ${repo.analysis.testFrameworks.join(', ')}`);
    }
    if (repo.analysis.infrastructureTools.length > 0) {
      lines.push(`- **Infrastructure:** ${repo.analysis.infrastructureTools.join(', ')}`);
    }
    lines.push('');
  }

  lines.push('## Key Files & Symbols');
  const citations: ChatCitation[] = [];
  for (const filePath of chapter.filePaths) {
    const meta = metaByPath.get(filePath);
    const syms = symbolsByFile.get(filePath) ?? [];
    const symPart = syms.length > 0 ? ` — exports/defines ${syms.map((s) => `\`${s}\``).join(', ')}` : '';
    const summaryPart = meta?.summary ? ` ${meta.summary}` : '';
    lines.push(`- \`${filePath}\` (${meta?.lineCount ?? 0} lines):${summaryPart}${symPart}`);
    citations.push({
      file_path: filePath,
      start_line: 1,
      end_line: Math.min(meta?.lineCount ?? 30, 40),
      label: `${filePath}:L1-${Math.min(meta?.lineCount ?? 30, 40)}`,
    });
  }

  if (chapter.kind === 'entrypoints' && repo.analysis.entryPoints.length > 0) {
    lines.push('');
    lines.push('## Entry Point Detection');
    for (const ep of repo.analysis.entryPoints.slice(0, 6)) {
      lines.push(`- \`${ep.file_path}\` (${ep.confidence}): ${ep.reason}`);
    }
  }

  return {
    id: chapter.id,
    title: chapter.title,
    subtitle: chapter.subtitle,
    markdown: lines.join('\n'),
    mermaidCode: pickMermaidForChapter(repo, chapter),
    citations: citations.slice(0, 6),
    generatedBy: 'static',
    generatedAt: new Date().toISOString(),
  };
}

export function getWikiChapter(
  repo: AnalyzedRepoData,
  chapterId: string
): { chapter: WikiChapterSummary; page: WikiChapterPage } | null {
  const toc = buildWikiToc(repo);
  const chapter = toc.find((c) => c.id === chapterId);
  if (!chapter) return null;
  const cached = wikiAiCache.get(cacheKey(repo, chapterId));
  if (cached) return { chapter, page: cached };
  return { chapter, page: buildStaticWikiChapter(repo, chapter) };
}

export async function generateAiWikiChapter(
  repo: AnalyzedRepoData,
  chapterId: string,
  options?: { apiKeyOverride?: string; modelOverride?: string }
): Promise<{ chapter: WikiChapterSummary; page: WikiChapterPage } | null> {
  const toc = buildWikiToc(repo);
  const chapter = toc.find((c) => c.id === chapterId);
  if (!chapter) return null;

  const key = cacheKey(repo, chapterId);
  const cached = wikiAiCache.get(key);
  if (cached) return { chapter, page: cached };

  const { evidenceBlocks, citations } = buildChapterEvidence(repo, chapter);
  const result = await generateWikiChapterNarrative(
    repo,
    {
      chapterTitle: chapter.title,
      chapterSubtitle: chapter.subtitle,
      evidenceBlocks,
      candidateCitations: citations,
    },
    options
  );

  const page: WikiChapterPage = {
    id: chapter.id,
    title: chapter.title,
    subtitle: chapter.subtitle,
    markdown: result.markdown,
    mermaidCode: pickMermaidForChapter(repo, chapter),
    citations: result.citations.length > 0 ? result.citations : citations.slice(0, 5),
    generatedBy: 'gemini',
    modelUsed: result.modelUsed,
    generatedAt: new Date().toISOString(),
  };
  setCachedWikiPage(key, page);
  return { chapter: { ...chapter, aiCached: true }, page };
}

import type { AnalyzedRepoData } from './repoStore.ts';
import type { ChatCitation, ChatContext, InterviewFocus } from '../src/types/codebase.ts';

export interface RetrievedEvidence {
  contextSummary: string;
  evidenceBlocks: string[];
  candidateCitations: ChatCitation[];
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'this', 'that', 'what', 'does', 'how', 'where', 'why', 'with', 'from',
  'into', 'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'will', 'would', 'could',
  'should', 'can', 'about', 'which', 'when', 'there', 'their', 'they', 'them', 'then', 'than',
]);

const MAX_EVIDENCE_CHARS = 24_000;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function sliceLines(content: string, startLine: number, endLine: number): string {
  const lines = content.split('\n');
  const s = Math.max(1, startLine);
  const e = Math.min(lines.length, endLine);
  return lines
    .slice(s - 1, e)
    .map((line, idx) => `${s + idx}: ${line}`)
    .join('\n');
}

export function retrieveRepositoryEvidence(
  repo: AnalyzedRepoData,
  question: string,
  ctx: ChatContext
): RetrievedEvidence {
  const blocks: string[] = [];
  const citations: ChatCitation[] = [];
  const seenFiles = new Set<string>();
  let usedChars = 0;

  const pushBlock = (block: string): boolean => {
    if (usedChars > 0 && usedChars + block.length > MAX_EVIDENCE_CHARS) {
      return false;
    }
    blocks.push(block);
    usedChars += block.length;
    return true;
  };

  const addFileSnippet = (filePath: string, startLine: number, endLine: number, reason: string): boolean => {
    const content = repo.analysis.fileContents[filePath];
    if (!content) return false;
    const cappedEnd = Math.min(endLine, startLine + 80);
    const key = `${filePath}:${startLine}-${cappedEnd}`;
    if (seenFiles.has(key)) return true;

    const numbered = sliceLines(content, startLine, cappedEnd);
    const block = `FILE: ${filePath} (lines ${startLine}-${cappedEnd}) [${reason}]\n${numbered}`;
    if (!pushBlock(block)) return false;

    seenFiles.add(key);
    citations.push({
      file_path: filePath,
      start_line: startLine,
      end_line: cappedEnd,
      label: `${filePath}:${startLine}-${cappedEnd}`,
    });
    return true;
  };

  // 1. Repository overview summary
  const overview = repo.record.overview;
  const overviewText = [
    `Repository: ${repo.record.fullName} (commit ${repo.record.commitSha.slice(0, 8)})`,
    `Description: ${overview?.summary ?? repo.record.description}`,
    `Languages: ${(overview?.languages ?? []).map((l) => `${l.name} (${l.percentage}%)`).join(', ') || 'Unknown'}`,
    `Frameworks/Patterns: ${(overview?.frameworks ?? []).join(', ') || 'None detected'}`,
    `Entry points: ${(overview?.entryPoints ?? []).map((e) => `${e.file_path} (${e.reason})`).join('; ') || 'None verified'}`,
    `Major modules: ${(overview?.majorModules ?? []).slice(0, 8).map((m) => `${m.name} (${m.fileCount} files)`).join(', ')}`,
  ].join('\n');

  // 2. Attached code block from drag-and-drop or editor selection
  if (ctx.attachedCode) {
    pushBlock(
      `USER ATTACHED CODE BLOCK (${ctx.attachedCode.file_path}:${ctx.attachedCode.start_line}-${ctx.attachedCode.end_line}):\n${ctx.attachedCode.code}`
    );
    citations.push({
      file_path: ctx.attachedCode.file_path,
      start_line: ctx.attachedCode.start_line,
      end_line: ctx.attachedCode.end_line,
      label: `${ctx.attachedCode.file_path}:${ctx.attachedCode.start_line}-${ctx.attachedCode.end_line}`,
    });
  }

  // 3. Selected symbol & graph neighbors
  const hopSeedNodeIds = new Set<string>();
  if (ctx.selectedSymbolId) {
    const sym = repo.analysis.symbols.find((s) => s.id === ctx.selectedSymbolId);
    if (sym) {
      hopSeedNodeIds.add(sym.id);
      hopSeedNodeIds.add(`file:${sym.file_path}`);
      addFileSnippet(sym.file_path, sym.start_line, sym.end_line, `Selected ${sym.kind} ${sym.name}`);
      const relatedEdges = repo.graph.edges.filter((e) => e.source === sym.id || e.target === sym.id).slice(0, 10);
      if (relatedEdges.length > 0) {
        const edgeDesc = relatedEdges
          .map((e) => `${e.source} --[${e.relationship} (${e.confidence})]--> ${e.target}`)
          .join('\n');
        pushBlock(`GRAPH NEIGHBORS FOR ${sym.name}:\n${edgeDesc}`);
      }
    }
  }

  // 4. Selected diagram node / edge
  if (ctx.selectedDiagramType && ctx.selectedNodeId) {
    const diag = repo.diagrams[ctx.selectedDiagramType];
    const node = diag?.nodes.find((n) => n.id === ctx.selectedNodeId || n.graphNodeId === ctx.selectedNodeId);
    if (node) {
      hopSeedNodeIds.add(node.graphNodeId);
      pushBlock(
        `SELECTED DIAGRAM NODE (${diag.title}): ${node.label} (${node.category})\nDescription: ${node.description}\nAssociated files: ${(node.associatedFiles ?? []).join(', ') || node.file_path || 'None'}`
      );
      if (node.file_path) {
        hopSeedNodeIds.add(`file:${node.file_path}`);
        addFileSnippet(
          node.file_path,
          node.start_line ?? 1,
          node.end_line ?? 55,
          `Diagram node ${node.label}`
        );
      }
      const nodeEdges = diag.edges
        .filter((e) => e.source === node.id || e.target === node.id)
        .slice(0, 10);
      if (nodeEdges.length > 0) {
        pushBlock(
          `CONNECTED EDGES FOR NODE ${node.label}:\n` +
            nodeEdges.map((e) => `${e.source} --[${e.label} | ${e.confidence}]--> ${e.target}`).join('\n')
        );
      }
    }
  }

  // 5. Selected file in explorer / code viewer
  if (ctx.selectedFilePath) {
    hopSeedNodeIds.add(`file:${ctx.selectedFilePath}`);
    const start = ctx.selectedCodeRange?.start_line ?? 1;
    const end = ctx.selectedCodeRange?.end_line ?? 75;
    addFileSnippet(ctx.selectedFilePath, start, end, 'Currently open file');
    const fileEdges = repo.graph.edges
      .filter((e) => e.source === `file:${ctx.selectedFilePath}` || e.target === `file:${ctx.selectedFilePath}`)
      .slice(0, 12);
    if (fileEdges.length > 0) {
      pushBlock(
        `FILE DEPENDENCIES FOR ${ctx.selectedFilePath}:\n` +
          fileEdges.map((e) => `${e.source} --[${e.relationship}]--> ${e.target}`).join('\n')
      );
    }
  }

  // 6. BM25 retrieval across symbols & files + 1-hop graph proximity expansion
  const queryTokens = Array.from(new Set(tokenize(question)));
  if (queryTokens.length > 0) {
    const k1 = 1.5;
    const b = 0.75;

    // 6a. BM25 symbol scoring
    const symDocs = repo.analysis.symbols.map((sym) => {
      const terms = tokenize(`${sym.name} ${sym.name.replace(/[._]/g, ' ')} ${sym.file_path} ${sym.description}`);
      const tf = new Map<string, number>();
      for (const term of terms) tf.set(term, (tf.get(term) ?? 0) + 1);
      return { sym, len: terms.length, tf };
    });
    const avgSymLen = symDocs.reduce((acc, d) => acc + d.len, 0) / Math.max(1, symDocs.length);
    const symDf = new Map<string, number>();
    for (const qTok of queryTokens) {
      let count = 0;
      for (const doc of symDocs) if (doc.tf.has(qTok)) count++;
      symDf.set(qTok, count);
    }

    const rankedSymbols = symDocs
      .map((doc) => {
        let score = 0;
        for (const qTok of queryTokens) {
          const df = symDf.get(qTok) ?? 0;
          const freq = doc.tf.get(qTok) ?? 0;
          if (freq === 0) continue;
          const idf = Math.log(1 + (symDocs.length - df + 0.5) / (df + 0.5));
          const norm = freq + k1 * (1 - b + (b * doc.len) / Math.max(1, avgSymLen));
          score += idf * ((freq * (k1 + 1)) / norm);
        }
        if (doc.sym.name.toLowerCase() === question.trim().toLowerCase()) score += 5;
        return { sym: doc.sym, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, bScore) => bScore.score - a.score)
      .slice(0, 6);

    for (const { sym } of rankedSymbols) {
      hopSeedNodeIds.add(sym.id);
      hopSeedNodeIds.add(`file:${sym.file_path}`);
      addFileSnippet(sym.file_path, sym.start_line, sym.end_line, `BM25 symbol match: ${sym.name}`);
    }

    // 6b. BM25 file scoring
    const eligibleFiles = repo.analysis.filesMeta.filter((f) => f.role !== 'asset');
    const fileDocs = eligibleFiles.map((file) => {
      const content = repo.analysis.fileContents[file.path] ?? '';
      const terms = tokenize(
        `${file.path} ${file.path} ${file.summary} ${file.exports.join(' ')} ${content.slice(0, 8000)}`
      );
      const tf = new Map<string, number>();
      for (const term of terms) tf.set(term, (tf.get(term) ?? 0) + 1);
      return { file, len: terms.length, tf };
    });
    const avgFileLen = fileDocs.reduce((acc, d) => acc + d.len, 0) / Math.max(1, fileDocs.length);
    const fileDf = new Map<string, number>();
    for (const qTok of queryTokens) {
      let count = 0;
      for (const doc of fileDocs) if (doc.tf.has(qTok)) count++;
      fileDf.set(qTok, count);
    }

    const rankedFiles = fileDocs
      .map((doc) => {
        let score = 0;
        for (const qTok of queryTokens) {
          const df = fileDf.get(qTok) ?? 0;
          const freq = doc.tf.get(qTok) ?? 0;
          if (freq === 0) continue;
          const idf = Math.log(1 + (fileDocs.length - df + 0.5) / (df + 0.5));
          const norm = freq + k1 * (1 - b + (b * doc.len) / Math.max(1, avgFileLen));
          score += idf * ((freq * (k1 + 1)) / norm);
        }
        return { file: doc.file, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, bScore) => bScore.score - a.score)
      .slice(0, 6);

    for (const { file } of rankedFiles) {
      hopSeedNodeIds.add(`file:${file.path}`);
      addFileSnippet(file.path, 1, 65, 'BM25 file relevance match');
    }
  }

  // 7. 1-hop graph proximity expansion (callers, callees, and direct imports)
  if (hopSeedNodeIds.size > 0 && usedChars < MAX_EVIDENCE_CHARS * 0.85) {
    const nodeById = new Map(repo.graph.nodes.map((n) => [n.id, n]));
    const neighborEdges = repo.graph.edges.filter(
      (e) =>
        (e.relationship === 'calls' || e.relationship === 'imports' || e.relationship === 'inherits') &&
        (hopSeedNodeIds.has(e.source) || hopSeedNodeIds.has(e.target))
    );
    const addedNeighbors = new Set<string>();
    for (const edge of neighborEdges) {
      const neighborId = hopSeedNodeIds.has(edge.source) ? edge.target : edge.source;
      if (addedNeighbors.has(neighborId) || hopSeedNodeIds.has(neighborId)) continue;
      addedNeighbors.add(neighborId);
      const node = nodeById.get(neighborId);
      if (!node?.file_path) continue;
      const start = node.start_line ?? 1;
      const end = node.end_line ?? Math.min(start + 45, 55);
      if (!addFileSnippet(node.file_path, start, end, `1-hop ${edge.relationship} neighbor (${node.name})`)) {
        break;
      }
      if (addedNeighbors.size >= 5) break;
    }
  }

  // 8. Always include README & primary entry point for repository-wide grounding if blocks are sparse
  if (blocks.length < 3) {
    const readme = repo.analysis.filesMeta.find((f) => f.path.toLowerCase() === 'readme.md');
    if (readme) addFileSnippet(readme.path, 1, 70, 'Repository README');
    const ep = repo.analysis.entryPoints[0];
    if (ep) addFileSnippet(ep.file_path, 1, 65, `Entry point (${ep.reason})`);
    const pkg = repo.analysis.filesMeta.find((f) => f.path === 'package.json');
    if (pkg) addFileSnippet(pkg.path, 1, 60, 'Package manifest');
  }

  return {
    contextSummary: overviewText,
    evidenceBlocks: blocks,
    candidateCitations: citations,
  };
}

const MAX_INTERVIEW_EVIDENCE_CHARS = 6_000;

export function selectInterviewEvidence(
  repo: AnalyzedRepoData,
  focus: InterviewFocus,
  existingFocusFiles?: string[]
): RetrievedEvidence & { focusFiles: string[] } {
  const codeFiles = repo.analysis.filesMeta.filter(
    (f) => f.role !== 'asset' && f.role !== 'documentation' && f.lineCount > 0 && Boolean(repo.analysis.fileContents[f.path])
  );
  const rolePriority: Partial<Record<InterviewFocus, string[]>> = {
    mixed: ['entry_point', 'api_route', 'backend', 'service', 'database', 'frontend', 'component'],
    orientation: ['entry_point', 'backend', 'frontend', 'service', 'component'],
    functions_and_classes: ['service', 'backend', 'component', 'entry_point', 'api_route'],
    request_and_data_flow: ['api_route', 'backend', 'service', 'database', 'entry_point'],
    database_and_data: ['database', 'backend', 'service', 'api_route', 'entry_point'],
    auth_and_security: ['backend', 'api_route', 'service', 'config', 'entry_point'],
    error_handling_and_logging: ['api_route', 'backend', 'service', 'entry_point', 'component'],
    config_and_environment: ['config', 'infrastructure', 'entry_point', 'backend'],
    dependencies_and_libraries: ['config', 'entry_point', 'backend', 'frontend', 'service'],
    performance: ['backend', 'database', 'service', 'api_route', 'frontend'],
    concurrency_and_async: ['backend', 'service', 'api_route', 'database', 'entry_point'],
    testing: ['test', 'service', 'api_route', 'backend', 'component'],
    debugging: ['api_route', 'service', 'backend', 'component', 'entry_point'],
    refactoring_and_quality: ['service', 'backend', 'component', 'api_route', 'entry_point'],
    adding_features: ['api_route', 'service', 'backend', 'component', 'frontend'],
    architecture_and_design: ['entry_point', 'backend', 'api_route', 'service', 'frontend', 'component'],
    diagrams: ['entry_point', 'backend', 'api_route', 'service', 'database', 'frontend'],
    deployment_and_operations: ['infrastructure', 'config', 'entry_point', 'backend'],
    learning_mode: ['entry_point', 'service', 'component', 'backend', 'frontend'],
    interview_bridge: ['entry_point', 'backend', 'api_route', 'service', 'database', 'frontend'],
    architecture: ['entry_point', 'backend', 'api_route', 'service', 'frontend', 'component'],
    scaling: ['backend', 'database', 'service', 'api_route', 'infrastructure', 'entry_point'],
    walkthrough: ['entry_point', 'frontend', 'backend', 'service', 'component'],
  };
  const preferredRoles = rolePriority[focus] ?? ['entry_point', 'backend', 'api_route', 'service', 'frontend', 'component'];

  let pickedPaths: string[] = [];
  if (existingFocusFiles && existingFocusFiles.length > 0) {
    pickedPaths = existingFocusFiles.filter((p) => Boolean(repo.analysis.fileContents[p])).slice(0, 3);
  }
  if (pickedPaths.length === 0) {
    const scored = codeFiles
      .map((f) => {
        const roleIdx = preferredRoles.indexOf(f.role);
        const roleScore = roleIdx >= 0 ? (preferredRoles.length - roleIdx) * 10 : 0;
        const symbolScore = Math.min(f.symbolIds.length, 8) * 2;
        const entryBonus = f.isEntryPoint ? 8 : 0;
        return { path: f.path, score: roleScore + symbolScore + entryBonus };
      })
      .sort((a, b) => b.score - a.score);
    pickedPaths = scored.slice(0, 3).map((s) => s.path);
  }
  if (pickedPaths.length === 0) {
    pickedPaths = repo.analysis.filesMeta
      .filter((f) => Boolean(repo.analysis.fileContents[f.path]))
      .slice(0, 2)
      .map((f) => f.path);
  }

  const evidenceBlocks: string[] = [];
  const candidateCitations: ChatCitation[] = [];
  let usedChars = 0;

  for (const filePath of pickedPaths) {
    const content = repo.analysis.fileContents[filePath];
    if (!content) continue;
    const lines = content.split('\n');
    const endLine = Math.min(lines.length, 75);
    const snippet = sliceLines(content, 1, endLine);
    const block = `### Focus File: ${filePath}:L1-${endLine}\n\`\`\`\n${snippet}\n\`\`\``;
    if (usedChars + block.length > MAX_INTERVIEW_EVIDENCE_CHARS && evidenceBlocks.length > 0) break;
    usedChars += block.length;
    evidenceBlocks.push(block);
    candidateCitations.push({
      file_path: filePath,
      start_line: 1,
      end_line: endLine,
      label: `${filePath}:L1-${endLine}`,
    });
  }

  const entryPaths = repo.analysis.entryPoints.map((e) => e.file_path).slice(0, 3).join(', ') || 'none';
  const contextSummary = [
    `Repository: ${repo.record.fullName}`,
    `Languages: ${repo.analysis.languages.map((l) => l.name).slice(0, 4).join(', ')}`,
    `Frameworks: ${repo.analysis.frameworks.slice(0, 4).join(', ') || 'none'}`,
    `Entry points: ${entryPaths}`,
    `Interview focus files: ${pickedPaths.join(', ')}`,
  ].join('\n');

  return {
    contextSummary,
    evidenceBlocks,
    candidateCitations,
    focusFiles: pickedPaths,
  };
}

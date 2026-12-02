import { describe, expect, it } from 'vitest';
import { parseGitHubUrl } from '../server/github.ts';
import { analyzeRepositoryFiles } from '../server/analyzer.ts';
import { buildKnowledgeGraph } from '../server/graph.ts';
import { buildModuleDrilldownDiagram, generateAllDiagrams, generateAllDiagramsAsync } from '../server/diagrams.ts';
import { retrieveRepositoryEvidence, selectInterviewEvidence } from '../server/retriever.ts';
import type { AnalyzedRepoData } from '../server/repoStore.ts';

describe('repository parsing, graph, diagrams, and retrieval pipeline', () => {
  it('validates and canonicalizes GitHub URLs and owner/repo shorthands', () => {
    expect(parseGitHubUrl('https://github.com/DietrichGebert/ponytail/')).toEqual({
      owner: 'DietrichGebert',
      name: 'ponytail',
      fullName: 'DietrichGebert/ponytail',
      canonicalUrl: 'https://github.com/DietrichGebert/ponytail',
    });
    expect(parseGitHubUrl('octocat/hello-world.git')).toEqual({
      owner: 'octocat',
      name: 'hello-world',
      fullName: 'octocat/hello-world',
      canonicalUrl: 'https://github.com/octocat/hello-world',
    });
    expect(() => parseGitHubUrl('https://gitlab.com/a/b')).toThrow(/github\.com/i);
    expect(() => parseGitHubUrl('http://github.com/a/b')).toThrow(/HTTPS/i);
    expect(() => parseGitHubUrl('https://github.com/a/b/issues')).toThrow();
    expect(() => parseGitHubUrl('https://github.com/settings/profile')).toThrow();
    expect(() => parseGitHubUrl('https://user:pass@github.com/a/b')).toThrow();
    expect(() => parseGitHubUrl('../bad/repo')).toThrow();
  });

  it('analyzes TypeScript/Python files, builds knowledge graph, diagrams, and retrieves evidence', () => {
    const files = [
      {
        path: 'package.json',
        size: 120,
        isBinary: false,
        content: JSON.stringify({
          name: 'sample-app',
          main: 'src/index.ts',
          dependencies: { express: '^4.21.0' },
          devDependencies: { vitest: '^5.0.0' },
        }),
      },
      {
        path: 'README.md',
        size: 80,
        isBinary: false,
        content: '# Sample App\n\nA small Express service demonstrating symbol extraction and graph links.',
      },
      {
        path: 'src/helper.ts',
        size: 120,
        isBinary: false,
        content: [
          'export class Greeter {',
          '  greet(name: string) {',
          '    return `Hello, ${name}`;',
          '  }',
          '}',
          'export function formatGreeting(name: string) {',
          '  return name.trim();',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/index.ts',
        size: 180,
        isBinary: false,
        content: [
          "import express from 'express';",
          "import { formatGreeting } from './helper';",
          'const app = express();',
          "app.get('/hello', (_req, res) => {",
          "  res.send(formatGreeting('world'));",
          '});',
          'export function boot() {',
          "  return formatGreeting('boot');",
          '}',
        ].join('\n'),
      },
    ];

    const analysis = analyzeRepositoryFiles(files, 'sample-app', 'Sample service', false);
    expect(analysis.frameworks).toContain('Express');
    expect(analysis.testFrameworks).toContain('Vitest');
    expect(analysis.entryPoints[0]?.file_path).toBe('src/index.ts');
    expect(analysis.symbols.some((s) => s.name === 'Greeter' && s.kind === 'class')).toBe(true);
    expect(analysis.symbols.some((s) => s.name === 'GET /hello' && s.kind === 'api_route')).toBe(true);

    const { graph, majorModules, fileToModuleId } = buildKnowledgeGraph(
      'sample__repo',
      'owner/sample-app',
      'deadbeef',
      analysis
    );
    expect(graph.stats.totalFiles).toBe(4);
    expect(graph.edges.some((e) => e.relationship === 'imports' && e.target === 'file:src/helper.ts')).toBe(true);
    expect(graph.edges.some((e) => e.relationship === 'calls')).toBe(true);

    const diagrams = generateAllDiagrams('sample__repo', analysis, graph, majorModules, fileToModuleId);
    expect(diagrams.system_architecture.available).toBe(true);
    expect(diagrams.class_diagram.available).toBe(true);
    expect(diagrams.sequence.available).toBe(true);
    expect(diagrams.cicd_pipeline.available).toBe(false);

    const repoData: AnalyzedRepoData = {
      record: {
        id: 'sample__repo',
        owner: 'owner',
        name: 'sample-app',
        fullName: 'owner/sample-app',
        url: 'https://github.com/owner/sample-app',
        description: 'Sample service',
        defaultBranch: 'main',
        commitSha: 'deadbeef',
        isFeaturedDemo: false,
        stage: 'ready',
        progress: 100,
        stageMessage: 'Ready',
      },
      analysis,
      graph,
      diagrams,
    };

    const evidence = retrieveRepositoryEvidence(repoData, 'How does formatGreeting work?', {
      selectedFilePath: 'src/index.ts',
    });
    expect(evidence.contextSummary).toContain('owner/sample-app');
    expect(evidence.evidenceBlocks.some((b) => b.includes('src/helper.ts'))).toBe(true);
    expect(evidence.candidateCitations.length).toBeGreaterThan(0);
  });

  it('resolves tsconfig @/* aliases, parses JSX/re-exports/Go, builds traceIndex, runs ELK layout + drilldown, and retrieves 1-hop neighbors', async () => {
    const rawFiles = [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'multi-lang', dependencies: { react: '^19.0.0' } }),
      },
      {
        path: 'tsconfig.json',
        content: JSON.stringify({
          compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } },
        }),
      },
      {
        path: 'src/lib/banner.ts',
        content: [
          'export function formatBanner(label: string) {',
          '  return `[${label}]`;',
          '}',
        ].join('\n'),
      },
      {
        path: 'src/lib/index.ts',
        content: "export { formatBanner } from '@/lib/banner';\n",
      },
      {
        path: 'src/App.tsx',
        content: [
          "import { formatBanner } from '@/lib/index';",
          'export function WelcomeCard({ name }: { name: string }) {',
          '  return formatBanner(name);',
          '}',
          'export function App() {',
          '  return <WelcomeCard name="plupus" />;',
          '}',
        ].join('\n'),
      },
      {
        path: 'cmd/worker.go',
        content: [
          'package main',
          'func RunWorker(job string) string {',
          '  return job',
          '}',
        ].join('\n'),
      },
    ];
    const files = rawFiles.map((file) => ({ ...file, size: file.content.length, isBinary: false }));

    const analysis = analyzeRepositoryFiles(files, 'multi-lang', 'Alias and multi-language repo', false);
    const appMeta = analysis.filesMeta.find((f) => f.path === 'src/App.tsx');
    expect(appMeta?.imports.some((i) => i.resolvedPath === 'src/lib/index.ts')).toBe(true);
    expect(analysis.symbols.some((s) => s.name === 'WelcomeCard')).toBe(true);
    expect(analysis.symbols.some((s) => s.name === 'RunWorker' && s.language === 'Go')).toBe(true);
    expect(analysis.traceIndex?.formatbanner?.length).toBeGreaterThan(0);

    const { graph, majorModules, fileToModuleId } = buildKnowledgeGraph(
      'alias__repo',
      'owner/multi-lang',
      'cafebabe',
      analysis
    );
    const diagrams = await generateAllDiagramsAsync('alias__repo', analysis, graph, majorModules, fileToModuleId);
    expect(diagrams.system_architecture.available).toBe(true);
    expect(diagrams.system_architecture.nodes.length).toBeGreaterThan(0);
    expect(diagrams.system_architecture.mermaidCode).toContain('flowchart TD');
    expect(diagrams.system_architecture.edges.every((e) => (e.waypoints?.length ?? 0) >= 2)).toBe(true);
    if (diagrams.data_flow.available) {
      expect(diagrams.data_flow.mermaidCode).toContain('flowchart LR');
    }

    const coreNodes = diagrams.system_architecture.nodes.filter((n) => n.category !== 'external');
    const extNodes = diagrams.system_architecture.nodes.filter((n) => n.category === 'external');
    if (coreNodes.length > 0 && extNodes.length > 0) {
      const coreMaxX = Math.max(...coreNodes.map((n) => n.x + 240));
      expect(extNodes.every((n) => n.x > coreMaxX)).toBe(true);
    }

    const moduleNode = diagrams.system_architecture.nodes.find((n) => n.id.startsWith('mod:'));
    expect(moduleNode).toBeDefined();
    const drilldown = await buildModuleDrilldownDiagram('alias__repo', moduleNode!.id, analysis, graph);
    expect(drilldown?.available).toBe(true);
    expect(drilldown?.nodes.length).toBeGreaterThan(0);
    expect(drilldown?.mermaidCode).toContain('flowchart TD');
    expect(await buildModuleDrilldownDiagram('alias__repo', 'mod:does_not_exist', analysis, graph)).toBeNull();

    const repoData: AnalyzedRepoData = {
      record: {
        id: 'alias__repo',
        owner: 'owner',
        name: 'multi-lang',
        fullName: 'owner/multi-lang',
        url: 'https://github.com/owner/multi-lang',
        description: 'Alias and multi-language repo',
        defaultBranch: 'main',
        commitSha: 'cafebabe',
        isFeaturedDemo: false,
        stage: 'ready',
        progress: 100,
        stageMessage: 'Ready',
      },
      analysis,
      graph,
      diagrams,
    };

    const retrieved = retrieveRepositoryEvidence(repoData, 'How does App render WelcomeCard?', {
      selectedFilePath: 'src/App.tsx',
    });
    expect(retrieved.evidenceBlocks.some((b) => b.includes('WelcomeCard'))).toBe(true);
    expect(retrieved.candidateCitations.some((c) => c.file_path === 'src/App.tsx')).toBe(true);

    const interviewSlice = selectInterviewEvidence(repoData, 'architecture');
    expect(interviewSlice.focusFiles.length).toBeGreaterThan(0);
    expect(interviewSlice.evidenceBlocks.join('\n').length).toBeLessThanOrEqual(6_500);
  });
});

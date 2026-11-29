import { describe, expect, it } from 'vitest';
import { parseGitHubUrl } from '../server/github.ts';
import { analyzeRepositoryFiles } from '../server/analyzer.ts';
import { buildKnowledgeGraph } from '../server/graph.ts';
import { generateAllDiagrams } from '../server/diagrams.ts';
import { retrieveRepositoryEvidence } from '../server/retriever.ts';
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
});

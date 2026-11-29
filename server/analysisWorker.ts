import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { analyzeRepositoryFiles, type AnalysisResult } from './analyzer.ts';
import { buildKnowledgeGraph } from './graph.ts';
import { generateAllDiagramsAsync, generateWalkthrough } from './diagrams.ts';
import type { IngestedFile } from './github.ts';
import type {
  DiagramPayload,
  DiagramType,
  KnowledgeGraph,
  RepositoryOverview,
  WalkthroughStep,
} from '../src/types/codebase.ts';

export interface AnalysisPipelineInput {
  id: string;
  fullName: string;
  repoName: string;
  description: string;
  commitSha: string;
  truncatedByLimit: boolean;
  files: IngestedFile[];
}

export interface AnalysisPipelineOutput {
  analysis: AnalysisResult;
  graph: KnowledgeGraph;
  majorModules: RepositoryOverview['majorModules'];
  importantFolders: RepositoryOverview['importantFolders'];
  diagrams: Record<DiagramType, DiagramPayload>;
  walkthrough: WalkthroughStep[];
}

export async function executeAnalysisPipeline(input: AnalysisPipelineInput): Promise<AnalysisPipelineOutput> {
  const analysis = analyzeRepositoryFiles(
    input.files,
    input.repoName,
    input.description,
    input.truncatedByLimit
  );
  const { graph, majorModules, importantFolders, fileToModuleId } = buildKnowledgeGraph(
    input.id,
    input.fullName,
    input.commitSha,
    analysis
  );
  const diagrams = await generateAllDiagramsAsync(
    input.id,
    analysis,
    graph,
    majorModules,
    fileToModuleId
  );
  const walkthrough = generateWalkthrough(analysis, diagrams);
  return {
    analysis,
    graph,
    majorModules,
    importantFolders,
    diagrams,
    walkthrough,
  };
}

if (!isMainThread && parentPort) {
  parentPort.once('message', async (input: AnalysisPipelineInput) => {
    try {
      const result = await executeAnalysisPipeline(input);
      parentPort!.postMessage({ ok: true, result });
    } catch (error) {
      parentPort!.postMessage({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export async function runAnalysisPipelineInWorker(
  input: AnalysisPipelineInput
): Promise<{ result: AnalysisPipelineOutput; usedWorker: boolean }> {
  try {
    const result = await new Promise<AnalysisPipelineOutput>((resolve, reject) => {
      let settled = false;
      const worker = new Worker(new URL('./analysisWorker.ts', import.meta.url), {
        execArgv: process.execArgv.filter((arg) => !arg.startsWith('--inspect')),
      });
      const finish = (err?: Error, value?: AnalysisPipelineOutput) => {
        if (settled) return;
        settled = true;
        worker.removeAllListeners();
        void worker.terminate().catch(() => undefined);
        if (err) reject(err);
        else resolve(value!);
      };
      worker.once('message', (msg: { ok: boolean; result?: AnalysisPipelineOutput; error?: string }) => {
        if (msg.ok && msg.result) {
          finish(undefined, msg.result);
        } else {
          finish(new Error(msg.error || 'Worker analysis failed.'));
        }
      });
      worker.once('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
      worker.once('exit', (code) => {
        if (!settled && code !== 0) {
          finish(new Error(`Analysis worker exited with code ${code}.`));
        }
      });
      worker.postMessage(input);
    });
    return { result, usedWorker: true };
  } catch {
    // Fallback to async main-thread pipeline when TS loader is unavailable in worker (e.g. test/embedded hosts).
    const result = await executeAnalysisPipeline(input);
    return { result, usedWorker: false };
  }
}

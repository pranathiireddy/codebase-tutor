// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemedSelect } from '../src/components/ThemedSelect';
import { ChatPanel } from '../src/components/ChatPanel';
import { InterviewPanel } from '../src/components/InterviewPanel';
import { MermaidDiagram } from '../src/components/MermaidDiagram';
import { DiagramExplorerPanel } from '../src/components/DiagramExplorerPanel';
import { FileExplorerPanel } from '../src/components/FileExplorerPanel';
import { OverviewWalkthroughPanel } from '../src/components/OverviewWalkthroughPanel';
import { LandingPage } from '../src/pages/LandingPage';
import { LoginPage } from '../src/pages/AuthPages';
import { AppProvider, useApp } from '../src/context/AppContext';
import type {
  ChatMessage,
  ChatRecord,
  InterviewSessionRecord,
  RepositoryRecord,
} from '../src/types/codebase';

const mermaidMocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({ svg: '<svg data-testid="mock-mermaid-svg"><text>Graph</text></svg>' })),
}));

vi.mock('mermaid', () => ({
  default: mermaidMocks,
}));

vi.mock('@xyflow/react', () => {
  const ReactFlow = ({
    nodes = [],
    nodeTypes = {},
    onNodeClick,
    onNodeMouseEnter,
    onPaneClick,
    children,
  }: {
    nodes?: Array<{ id: string; type?: string; data: unknown }>;
    nodeTypes?: Record<string, React.ComponentType<{ data: unknown }>>;
    onNodeClick?: (evt: unknown, node: { id: string; data: unknown }) => void;
    onNodeMouseEnter?: (evt: unknown, node: { id: string; data: unknown }) => void;
    onPaneClick?: () => void;
    children?: React.ReactNode;
  }) => (
    <div data-testid="mock-react-flow">
      <button type="button" data-testid="mock-rf-pane" onClick={() => onPaneClick?.()}>
        Pane
      </button>
      {nodes.map((node) => {
        const Comp = node.type ? nodeTypes[node.type] : undefined;
        return (
          <div
            key={node.id}
            data-testid={`rf-node-${node.id}`}
            onClick={(e) => onNodeClick?.(e, node)}
            onMouseEnter={(e) => onNodeMouseEnter?.(e, node)}
          >
            {Comp ? <Comp data={node.data} /> : node.id}
          </div>
        );
      })}
      {children}
    </div>
  );
  return {
    ReactFlow,
    BaseEdge: () => null,
    Controls: () => null,
    MiniMap: () => null,
    Handle: () => null,
    Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
    MarkerType: { ArrowClosed: 'arrowclosed' },
    getSmoothStepPath: () => ['M 0 0 L 10 10'],
  };
});

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeDemoRepo(overrides: Partial<RepositoryRecord> = {}): RepositoryRecord {
  return {
    id: 'dietrichgebert__ponytail',
    owner: 'DietrichGebert',
    name: 'ponytail',
    fullName: 'DietrichGebert/ponytail',
    url: 'https://github.com/DietrichGebert/ponytail',
    description: 'Lazy senior dev skill plugin',
    defaultBranch: 'main',
    commitSha: '1234567890abcdef',
    isFeaturedDemo: true,
    stage: 'ready',
    progress: 100,
    stageMessage: 'Ready',
    overview: {
      summary: 'A focused skill plugin repository.',
      purposeEvidence: 'Extracted from README.md.',
      languages: [{ name: 'TypeScript', files: 4, percentage: 100 }],
      frameworks: ['React'],
      packageManagers: ['npm'],
      testFrameworks: ['Vitest'],
      infrastructureTools: [],
      entryPoints: [
        { file_path: 'src/index.ts', reason: 'Main entry', confidence: 'verified', role: 'entry_point' },
      ],
      importantFolders: [{ path: 'src', fileCount: 4, role: 'frontend' }],
      majorModules: [
        { id: 'mod:core', name: 'Core Logic', fileCount: 3, description: 'Main module' },
      ],
      coverageNotes: ['Static analysis completed.'],
      walkthrough: [],
    },
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.documentElement.classList.remove('dark', 'theme-switching');
  delete document.documentElement.dataset.theme;
  // jsdom doesn't implement scrollIntoView
  Element.prototype.scrollIntoView = vi.fn();
  mermaidMocks.initialize.mockClear();
  mermaidMocks.render.mockClear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Frontend component and UI flow tests', () => {
  it('ThemedSelect opens listbox, selects an option, and closes on Escape', () => {
    const onChange = vi.fn();
    render(
      <ThemedSelect
        ariaLabel="Theme Picker"
        value="light"
        onChange={onChange}
        options={[
          { value: 'light', label: 'Light (Icy Glass)' },
          { value: 'dark', label: 'Dark (Black & Grey)' },
        ]}
      />
    );

    const trigger = screen.getByRole('button', { name: 'Theme Picker' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox', { name: 'Theme Picker' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: 'Dark (Black & Grey)' }));
    expect(onChange).toHaveBeenCalledWith('dark');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('AppContext toggles Light/Dark appTheme on documentElement and localStorage', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) return mockJsonResponse({ error: 'Unauthorized' }, 401);
      return mockJsonResponse({});
    });

    function ThemeHarness() {
      const { appTheme, setAppTheme } = useApp();
      return (
        <button type="button" onClick={() => setAppTheme(appTheme === 'dark' ? 'light' : 'dark')}>
          Theme: {appTheme}
        </button>
      );
    }

    render(
      <AppProvider>
        <ThemeHarness />
      </AppProvider>
    );

    const btn = screen.getByRole('button', { name: /Theme: light/i });
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByRole('button', { name: /Theme: dark/i })).toBeInTheDocument());
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('plupus_app_theme')).toBe('dark');
  });

  it('ChatPanel opens the slide-out drawer and traces underlined files and citations', () => {
    const onSelectChat = vi.fn();
    const onCreateChat = vi.fn();
    const onExportChat = vi.fn();
    const onOpenCitation = vi.fn();
    const onTraceCode = vi.fn(() => true);

    const chats: ChatRecord[] = [
      { id: 'c1', userId: 'u1', repositoryId: 'r1', title: 'Architecture Q&A', createdAt: 1, updatedAt: 2 },
      { id: 'c2', userId: 'u1', repositoryId: 'r1', title: 'Auth Deep Dive', createdAt: 3, updatedAt: 4 },
    ];
    const messages: ChatMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        content: 'Check `server/app.ts` for route registration.',
        timestamp: new Date().toISOString(),
        citations: [{ file_path: 'server/app.ts', start_line: 10, end_line: 25, label: 'server/app.ts:L10-25' }],
      },
    ];

    render(
      <MemoryRouter>
        <ChatPanel
          repositoryName="ponytail"
          onCollapse={vi.fn()}
          messages={messages}
          loading={false}
          context={{}}
          onClearAttachedCode={vi.fn()}
          onAttachCode={vi.fn()}
          onSendMessage={vi.fn()}
          onClearChat={vi.fn()}
          chats={chats}
          activeChatId="c1"
          loadingChats={false}
          chatError={null}
          hasMoreMessages={false}
          loadingOlderMessages={false}
          onCreateChat={onCreateChat}
          onSelectChat={onSelectChat}
          onRenameChat={vi.fn()}
          onDeleteChat={vi.fn()}
          onExportChat={onExportChat}
          onLoadOlderMessages={vi.fn()}
          onOpenCitation={onOpenCitation}
          onTraceCode={onTraceCode}
        />
      </MemoryRouter>
    );

    // Open Claude-style slide-out drawer via 3-line menu button
    fireEvent.click(screen.getByRole('button', { name: /Chat history and options/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Auth Deep Dive' }));
    expect(onSelectChat).toHaveBeenCalledWith('c2');

    // Re-open drawer and test New Chat & Download JSON
    fireEvent.click(screen.getByRole('button', { name: /Chat history and options/i }));
    fireEvent.click(screen.getByRole('button', { name: 'New Chat' }));
    expect(onCreateChat).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Chat history and options/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Download chat (JSON)' }));
    expect(onExportChat).toHaveBeenCalledWith('c1', 'json');

    // Inline code token trace & citation click
    fireEvent.click(screen.getByTitle('Click to trace "server/app.ts" in code'));
    expect(onTraceCode).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /server\/app\.ts:L10-25/i }));
    expect(onOpenCitation).toHaveBeenCalledWith('server/app.ts', 10, 25);
  });

  it('MermaidDiagram zooms in/out/resets and applies dark theme variables in dark mode', async () => {
    window.localStorage.setItem('plupus_app_theme', 'dark');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(mockJsonResponse({ error: 'Unauthorized' }, 401));

    render(
      <AppProvider>
        <MermaidDiagram code={'sequenceDiagram\n  A->>B: hello'} />
      </AppProvider>
    );

    await waitFor(() => expect(mermaidMocks.render).toHaveBeenCalled());
    expect(mermaidMocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        themeVariables: expect.objectContaining({ darkMode: true }),
      })
    );

    expect(screen.getByText('100%')).toBeInTheDocument();
    const svgEl = screen.getByTestId('mock-mermaid-svg');
    const scrollContainer = svgEl.parentElement?.parentElement;
    expect(scrollContainer).toBeTruthy();
    // Small touchpad pinch wheel delta should adjust zoom gently (~2%), not jump 20%
    fireEvent.wheel(scrollContainer!, { deltaY: -9, ctrlKey: true });
    expect(screen.getByText('102%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Reset Mermaid zoom/i }));
    expect(screen.getByText('100%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Zoom in Mermaid diagram/i }));
    expect(screen.getByText('120%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Reset Mermaid zoom/i }));
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy Mermaid source/i })).toBeInTheDocument();
  });

  it('OverviewWalkthroughPanel switches to Code Wiki, renders chapter markdown, and triggers Deepen with AI', async () => {
    const onOpenCodeLocation = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return mockJsonResponse({ user: { id: 'u1', name: 'Dev', email: 'dev@example.com', role: 'Student' } });
      }
      if (url.includes('/api/auth/csrf')) return mockJsonResponse({ csrfToken: 'tok123' });
      if (url.includes('/api/preferences')) {
        return mockJsonResponse({
          preferences: { editorFontSize: 13, defaultDiagramType: 'system_architecture', showMinimap: true, chatRetentionDays: 0 },
        });
      }
      if (url.endsWith('/wiki')) {
        return mockJsonResponse({
          chapters: [
            { id: 'overview', title: 'Architecture Overview', subtitle: 'System summary', kind: 'overview', filePaths: ['src/index.ts'], aiCached: false },
          ],
        });
      }
      if (url.endsWith('/wiki/overview') && (!init?.method || init.method === 'GET')) {
        return mockJsonResponse({
          chapter: { id: 'overview', title: 'Architecture Overview', subtitle: 'System summary', kind: 'overview', filePaths: ['src/index.ts'], aiCached: false },
          page: {
            id: 'overview',
            title: 'Architecture Overview',
            subtitle: 'System summary',
            markdown: '## Architecture Overview\nSee `src/index.ts` for startup.',
            citations: [{ file_path: 'src/index.ts', start_line: 1, end_line: 20, label: 'src/index.ts:L1-20' }],
            generatedBy: 'static',
            generatedAt: new Date().toISOString(),
          },
        });
      }
      if (url.endsWith('/wiki/overview/generate') && init?.method === 'POST') {
        return mockJsonResponse({
          chapter: { id: 'overview', title: 'Architecture Overview', subtitle: 'System summary', kind: 'overview', filePaths: ['src/index.ts'], aiCached: true },
          page: {
            id: 'overview',
            title: 'Architecture Overview',
            subtitle: 'System summary',
            markdown: '## AI Deep Architecture\nGenerated narrative referencing `src/index.ts`.',
            citations: [{ file_path: 'src/index.ts', start_line: 1, end_line: 20, label: 'src/index.ts:L1-20' }],
            generatedBy: 'gemini',
            generatedAt: new Date().toISOString(),
          },
        });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter>
        <AppProvider>
          <OverviewWalkthroughPanel
            repository={makeDemoRepo()}
            onOpenCodeLocation={onOpenCodeLocation}
            onOpenDiagram={vi.fn()}
            onAskQuestion={vi.fn()}
            completedSteps={new Set()}
            onCompleteStep={vi.fn()}
          />
        </AppProvider>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /Code Wiki/i }));
    await waitFor(() => expect(screen.getByText(/See/i)).toBeInTheDocument());

    const deepDiveBtn = await screen.findByRole('button', { name: /Deepen with AI/i });
    fireEvent.click(deepDiveBtn);
    await waitFor(() => expect(screen.getByText('AI Deep Dive')).toBeInTheDocument());

    const refButtons = screen.getAllByRole('button', { name: 'src/index.ts' });
    fireEvent.click(refButtons[0]);
    expect(onOpenCodeLocation).toHaveBeenCalledWith('src/index.ts', 1, expect.any(Number));
  });

  it('LandingPage allows analyzing a new repository without a Gemini API key while prompting key setup for AI features', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return mockJsonResponse({ user: { id: 'u1', name: 'Dev', email: 'dev@example.com', role: 'Student' } });
      }
      if (url.includes('/api/preferences')) {
        return mockJsonResponse({
          preferences: { editorFontSize: 13, defaultDiagramType: 'system_architecture', showMinimap: true, chatRetentionDays: 0 },
        });
      }
      if (url.includes('/api/settings/keys')) {
        return mockJsonResponse({ keys: [] });
      }
      if (url.includes('/api/repositories')) {
        return mockJsonResponse({
          repositories: [makeDemoRepo()],
          repoLimit: { used: 0, limit: 1, reached: false },
        });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppProvider>
          <LandingPage />
        </AppProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('Google API & GitHub Setup')).toBeInTheDocument());
    expect(screen.getByText('0/1 free repo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Analyze repository/i })).toBeEnabled();
    expect(screen.getByText(/Explore any repository with no API key/i)).toBeInTheDocument();
  });

  it('LandingPage shows imported repo and locks new imports after the 1-free-repo limit is reached', async () => {
    const importedRepo = makeDemoRepo({
      id: 'u1__octocat__hello',
      owner: 'octocat',
      name: 'hello',
      fullName: 'octocat/hello',
      isFeaturedDemo: false,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) {
        return mockJsonResponse({ user: { id: 'u1', name: 'Dev', email: 'dev@example.com', role: 'Student' } });
      }
      if (url.includes('/api/preferences')) {
        return mockJsonResponse({
          preferences: { editorFontSize: 13, defaultDiagramType: 'system_architecture', showMinimap: true, chatRetentionDays: 0 },
        });
      }
      if (url.includes('/api/settings/keys')) {
        return mockJsonResponse({ keys: [{ provider: 'gemini', last4: '1234' }] });
      }
      if (url.includes('/api/repositories')) {
        return mockJsonResponse({
          repositories: [makeDemoRepo(), importedRepo],
          repoLimit: { used: 1, limit: 1, reached: true },
        });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AppProvider>
          <LandingPage />
        </AppProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByText('octocat/hello')).toBeInTheDocument());
    expect(screen.getByText('1/1 free repo')).toBeInTheDocument();
    expect(screen.getByText(/subscriptions for more repositories are coming soon/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Free Limit Reached \(1\/1\)/i })).toBeDisabled();
  });

  it('LoginPage starts Google OAuth via JSON fetch mode instead of a prefetchable anchor', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) return mockJsonResponse({ error: 'Unauthorized' }, 401);
      if (url.includes('/api/auth/google/config')) return mockJsonResponse({ enabled: true });
      if (url.includes('/api/auth/github/config')) return mockJsonResponse({ enabled: false });
      if (url.includes('/api/auth/google/start?mode=json')) {
        return mockJsonResponse({ authorizationUrl: '#google-oauth-ok' });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AppProvider>
          <LoginPage />
        </AppProvider>
      </MemoryRouter>
    );

    const googleBtn = await screen.findByRole('button', { name: /Continue with Google/i });
    fireEvent.click(googleBtn);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/auth/google/start?mode=json&redirect_after=%2F'),
        expect.objectContaining({ credentials: 'include' })
      )
    );
  });

  it('InterviewPanel generates answers only on clicked questions, handles placeholders, and downloads & clears', async () => {
    const onOpenCitation = vi.fn();
    const createObjectURLSpy = vi.fn(() => 'blob:mock-interview');
    const revokeObjectURLSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURLSpy, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURLSpy, configurable: true });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/csrf')) return mockJsonResponse({ csrfToken: 'tok-qa' });
      if (url.includes('/interview-qa/answer')) {
        return mockJsonResponse({
          answer: 'Plupus analyzes repositories via `server/analyzer.ts`.',
          citations: [{ file_path: 'server/analyzer.ts', start_line: 1, end_line: 30 }],
          modelUsed: 'gemini-2.5-flash',
        });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter>
        <InterviewPanel
          repositoryId="dietrichgebert__ponytail"
          repositoryName="ponytail"
          context={{}}
          hasCustomGeminiKey={true}
          onCollapse={vi.fn()}
          onOpenCitation={onOpenCitation}
          onTraceCode={vi.fn()}
          filePaths={['server/analyzer.ts', 'server/app.ts']}
          currentFilePath="server/analyzer.ts"
          currentSymbols={['analyzeFiles']}
          graphNodes={[
            {
              id: 'fn:readMode',
              type: 'function',
              name: 'readMode',
              file_path: '.opencode/plugins/ponytail.mjs',
              description: 'Reads ponytail mode',
            },
          ]}
          moduleNames={['server']}
          libraries={['express']}
        />
      </MemoryRouter>
    );

    // Zero API calls on initial render
    expect(fetchMock).not.toHaveBeenCalled();

    // Clicking a plain question generates an answer once
    fireEvent.click(screen.getByRole('button', { name: /Give me an overview of this project/i }));
    await waitFor(() => expect(screen.getByText(/Plupus analyzes repositories/i)).toBeInTheDocument());
    expect(screen.getByText(/1 answered · not saved on server/i)).toBeInTheDocument();

    // Clicking citation opens source code
    fireEvent.click(screen.getByRole('button', { name: /server\/analyzer\.ts:L1-30/i }));
    expect(onOpenCitation).toHaveBeenCalledWith('server/analyzer.ts', 1, 30);

    // Learning mode placeholder question opens repo-wide function dropdown without calling fetch until Generate Answer is clicked
    const callsBeforePlaceholder = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Learning mode/i }));
    fireEvent.click(screen.getByRole('button', { name: /Explain \{function\} like I'm new to this language\./i }));
    expect(fetchMock.mock.calls.length).toBe(callsBeforePlaceholder);
    fireEvent.click(screen.getByRole('button', { name: 'Select function' }));
    fireEvent.click(screen.getByRole('option', { name: /readMode · \.opencode\/plugins\/ponytail\.mjs/i }));
    expect(screen.getByDisplayValue('readMode (.opencode/plugins/ponytail.mjs)')).toBeInTheDocument();

    // Download & Clear exports Markdown and wipes answers from the session
    fireEvent.click(screen.getByRole('button', { name: /Download & Clear Session/i }));
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/0 answered · not saved on server/i)).toBeInTheDocument();
    expect(screen.getByText(/Session downloaded and cleared/i)).toBeInTheDocument();

    // Mock Interview tab lives inside InterviewPanel separately from Tutor Chat
    fireEvent.click(screen.getByRole('button', { name: 'Mock Interview' }));
    await waitFor(() => expect(screen.getByText('Mock Test History')).toBeInTheDocument());
  });

  it('InterviewPanel loads saved Mock Test history, renders scorecard, and generates Ideal Answers with Gemini key', async () => {
    const savedSession: InterviewSessionRecord = {
      id: 'int_saved_1',
      chatId: 'chat_mock_1',
      repositoryId: 'dietrichgebert__ponytail',
      focus: 'architecture',
      level: 'mid',
      maxQuestions: 3,
      questionsAsked: 4,
      status: 'completed',
      focusFiles: ['server/app.ts'],
      scorecard: {
        overallScore: 8.5,
        summary: 'Strong architectural clarity.',
        criteria: [{ name: 'Code Accuracy', score: 9, feedback: 'Accurate citations.' }],
        strengths: ['Clear flow explanation'],
        gaps: ['Mention rate limits'],
        citations: [{ file_path: 'server/app.ts', start_line: 1, end_line: 20, label: 'server/app.ts:L1-20' }],
      },
      createdAt: 1700000000000,
      updatedAt: 1700000005000,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/csrf')) return mockJsonResponse({ csrfToken: 'tok-mock' });
      if (url.endsWith('/interviews')) return mockJsonResponse({ sessions: [savedSession] });
      if (url.includes('/api/chats/chat_mock_1/messages')) {
        return mockJsonResponse({
          messages: [
            {
              id: 'qm1',
              role: 'assistant',
              content: 'Walk through how `server/app.ts` isolates user repositories.',
              contextLabel: 'Interview Q1/3 · Architecture',
              timestamp: new Date().toISOString(),
              citations: [{ file_path: 'server/app.ts', start_line: 10, end_line: 25 }],
            },
            {
              id: 'um1',
              role: 'user',
              content: 'Each repository id is prefixed with userId.',
              contextLabel: 'Answer to Q1',
              timestamp: new Date().toISOString(),
            },
          ],
        });
      }
      if (url.includes('/interview-qa/answer')) {
        return mockJsonResponse({
          answer: 'Ideal answer: `makeRepoId` prefixes custom repos with `userId__` and checks ownership.',
          citations: [{ file_path: 'server/repoStore.ts', start_line: 108, end_line: 112 }],
          modelUsed: 'gemini-2.5-flash',
        });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter>
        <InterviewPanel
          repositoryId="dietrichgebert__ponytail"
          repositoryName="ponytail"
          context={{}}
          hasCustomGeminiKey={true}
          onCollapse={vi.fn()}
          onOpenCitation={vi.fn()}
          onTraceCode={vi.fn()}
          filePaths={['server/app.ts']}
          currentSymbols={[]}
          moduleNames={['server']}
          libraries={[]}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Mock Interview' }));
    expect(screen.queryByText(/Separate from Chat/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mock Quiz Focus' }));
    expect(screen.getByRole('option', { name: 'Mixed (All Topics)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Authentication and security' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Mixed (All Topics)' }));

    const historyItem = await screen.findByRole('button', { name: /Architecture · mid/i });
    fireEvent.click(historyItem);

    await waitFor(() => expect(screen.getByText('Interview Scorecard')).toBeInTheDocument());
    expect(screen.getAllByText('8.5 / 10').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: /Get Ideal Answer/i }));
    await waitFor(() => expect(screen.getByText('Grounded Ideal Answer')).toBeInTheDocument());
    expect(screen.getByText(/prefixes custom repos/i)).toBeInTheDocument();

    // Unmounting and remounting (e.g. navigating to /settings and returning) restores the open mock interview
    cleanup();
    render(
      <MemoryRouter>
        <InterviewPanel
          repositoryId="dietrichgebert__ponytail"
          repositoryName="ponytail"
          context={{}}
          hasCustomGeminiKey={true}
          onCollapse={vi.fn()}
          onOpenCitation={vi.fn()}
          onTraceCode={vi.fn()}
          filePaths={['server/app.ts']}
          currentSymbols={[]}
          moduleNames={['server']}
          libraries={[]}
        />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Interview Scorecard')).toBeInTheDocument());
  });

  it('InterviewPanel hides Ideal Answer AI button while mock interview questions are active and supports voice input answers', async () => {
    let lastRecognition: {
      onresult: ((event: unknown) => void) | null;
      onend: (() => void) | null;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    } | null = null;

    class MockSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = 'en-US';
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        lastRecognition = this;
      }
    }

    const win = window as unknown as { SpeechRecognition?: unknown };
    const prevSpeechRecognition = win.SpeechRecognition;
    win.SpeechRecognition = MockSpeechRecognition;

    const activeSession: InterviewSessionRecord = {
      id: 'int_active_1',
      chatId: 'chat_active_1',
      repositoryId: 'dietrichgebert__ponytail',
      focus: 'architecture',
      level: 'mid',
      maxQuestions: 3,
      questionsAsked: 1,
      status: 'active',
      focusFiles: ['server/app.ts'],
      createdAt: 1700000000000,
      updatedAt: 1700000005000,
    };

    let submittedAnswer = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/csrf')) return mockJsonResponse({ csrfToken: 'tok-live' });
      if (url.endsWith('/interviews')) return mockJsonResponse({ sessions: [activeSession] });
      if (url.includes('/api/chats/chat_active_1/messages')) {
        return mockJsonResponse({
          messages: [
            {
              id: 'qm_live_1',
              role: 'assistant',
              content: 'Explain how `server/app.ts` authenticates incoming requests.',
              contextLabel: 'Interview Q1/3 · Architecture',
              timestamp: new Date().toISOString(),
            },
          ],
        });
      }
      if (url.includes('/api/interviews/chat_active_1/answer') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as { answer: string };
        submittedAnswer = parsed.answer;
        return mockJsonResponse({
          session: { ...activeSession, questionsAsked: 2 },
          userMessage: {
            id: 'um_live_1',
            role: 'user',
            content: parsed.answer,
            contextLabel: 'Answer to Q1',
            timestamp: new Date().toISOString(),
          },
          assistantMessage: {
            id: 'qm_live_2',
            role: 'assistant',
            content: 'Follow-up: how are sessions revoked?',
            contextLabel: 'Interview Q2/3 · Architecture',
            timestamp: new Date().toISOString(),
          },
        });
      }
      return mockJsonResponse({});
    });

    const onActiveMockTestChange = vi.fn();
    try {
      render(
        <MemoryRouter>
          <InterviewPanel
            repositoryId="dietrichgebert__ponytail"
            repositoryName="ponytail"
            context={{}}
            hasCustomGeminiKey={true}
            onCollapse={vi.fn()}
            onOpenCitation={vi.fn()}
            onTraceCode={vi.fn()}
            onActiveMockTestChange={onActiveMockTestChange}
            filePaths={['server/app.ts']}
            currentSymbols={[]}
            moduleNames={['server']}
            libraries={[]}
          />
        </MemoryRouter>
      );

      fireEvent.click(screen.getByRole('button', { name: 'Mock Interview' }));
      const historyItem = await screen.findByRole('button', { name: /Architecture · mid/i });
      fireEvent.click(historyItem);

      await waitFor(() =>
        expect(screen.getByText(/authenticates incoming requests/i)).toBeInTheDocument()
      );

      // AI answer generation button & Q&A Bank tab must NOT appear while questions are being asked
      expect(screen.queryByRole('button', { name: /Get Ideal Answer/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Q&A Bank/i })).not.toBeInTheDocument();
      expect(onActiveMockTestChange).toHaveBeenCalledWith(true);

      // Voice input transcribes spoken words into the answer composer and submits cleanly
      const micBtn = screen.getByRole('button', { name: 'Start voice input' });
      fireEvent.click(micBtn);
      expect(lastRecognition).not.toBeNull();
      expect(lastRecognition!.start).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Stop voice input' })).toHaveAttribute('aria-pressed', 'true');

      const spokenResult = Object.assign([{ transcript: 'It validates signed session cookies via auth middleware.' }], {
        isFinal: true,
      });
      await waitFor(() => {
        lastRecognition!.onresult?.({
          resultIndex: 0,
          results: [spokenResult],
        });
      });

      await waitFor(() =>
        expect(
          screen.getByDisplayValue('It validates signed session cookies via auth middleware.')
        ).toBeInTheDocument()
      );

      fireEvent.click(screen.getByRole('button', { name: 'Submit mock answer' }));
      await waitFor(() =>
        expect(submittedAnswer).toBe('It validates signed session cookies via auth middleware.')
      );
      expect(await screen.findByText(/Follow-up: how are sessions revoked/i)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Get Ideal Answer/i })).not.toBeInTheDocument();
    } finally {
      win.SpeechRecognition = prevSpeechRecognition;
    }
  });

  it('ChatPanel disables chat input and prompts for a Gemini API key when hasCustomGeminiKey is false', () => {
    render(
      <MemoryRouter>
        <ChatPanel
          repositoryName="ponytail"
          onCollapse={vi.fn()}
          messages={[]}
          loading={false}
          context={{}}
          hasCustomGeminiKey={false}
          onClearAttachedCode={vi.fn()}
          onAttachCode={vi.fn()}
          onSendMessage={vi.fn()}
          onClearChat={vi.fn()}
          chats={[]}
          activeChatId={null}
          loadingChats={false}
          chatError={null}
          hasMoreMessages={false}
          loadingOlderMessages={false}
          onCreateChat={vi.fn()}
          onSelectChat={vi.fn()}
          onRenameChat={vi.fn()}
          onDeleteChat={vi.fn()}
          onExportChat={vi.fn()}
          onLoadOlderMessages={vi.fn()}
          onOpenCitation={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(/Add your Google Gemini API key to use chat/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Add your Gemini API key above to use chat/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send question' })).toBeDisabled();
  });

  it('DiagramExplorerPanel keeps selected and connected nodes visible (not dimmed) even when hovering other nodes', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) return mockJsonResponse({ error: 'Unauthorized' }, 401);
      if (url.includes('/diagrams/system_architecture/nodes/')) {
        return mockJsonResponse({ symbols: [], incoming: [], outgoing: [] });
      }
      if (url.includes('/diagrams/system_architecture')) {
        return mockJsonResponse({
          diagram: {
            id: 'diag:test:sys',
            repositoryId: 'test__repo',
            type: 'system_architecture',
            title: 'System Architecture',
            subtitle: 'Test',
            available: true,
            summary: 'Test diagram',
            coverageNotes: [],
            nodes: [
              { id: 'n_entry', graphNodeId: 'file:index.ts', label: 'index.ts', category: 'file', layer: 0, x: 40, y: 40, description: 'Entry', confidence: 'verified' },
              { id: 'n_mod', graphNodeId: 'mod:core', label: 'Core Module', category: 'module', layer: 1, x: 40, y: 240, description: 'Core', confidence: 'verified' },
              { id: 'n_other', graphNodeId: 'mod:other', label: 'Other Module', category: 'module', layer: 1, x: 360, y: 240, description: 'Unrelated', confidence: 'verified' },
              { id: 'n_ext', graphNodeId: 'ext:fs', label: 'fs', category: 'external', layer: 2, x: 700, y: 40, description: 'External', confidence: 'verified' },
            ],
            edges: [
              { id: 'e1', source: 'n_entry', target: 'n_mod', relationship: 'imports', label: 'imports', confidence: 'verified' },
              { id: 'e2', source: 'n_mod', target: 'n_ext', relationship: 'uses', label: 'uses', confidence: 'verified' },
            ],
          },
        });
      }
      return mockJsonResponse({});
    });

    render(
      <MemoryRouter>
        <AppProvider>
          <DiagramExplorerPanel
            repositoryId="test__repo"
            filesMeta={[]}
            showMinimap={false}
            activeDiagramType="system_architecture"
            onChangeDiagramType={vi.fn()}
            selectedGraphNodeId={null}
            onSelectGraphNode={vi.fn()}
            onOpenCodeLocation={vi.fn()}
            onAskAboutDiagramItem={vi.fn()}
          />
        </AppProvider>
      </MemoryRouter>
    );

    const entryWrapper = await screen.findByTestId('rf-node-n_entry');
    const modWrapper = screen.getByTestId('rf-node-n_mod');
    const otherWrapper = screen.getByTestId('rf-node-n_other');

    // Click entry node: selected + connected stay visible, unrelated dims
    fireEvent.click(entryWrapper);
    await waitFor(() =>
      expect(entryWrapper.firstElementChild).toHaveAttribute('data-selected', 'true')
    );
    expect(entryWrapper.firstElementChild).toHaveAttribute('data-dimmed', 'false');
    expect(modWrapper.firstElementChild).toHaveAttribute('data-connected', 'true');
    expect(modWrapper.firstElementChild).toHaveAttribute('data-dimmed', 'false');
    expect(otherWrapper.firstElementChild).toHaveAttribute('data-dimmed', 'true');

    // Hovering an unrelated node must NOT override selection or dim selected/connected nodes
    fireEvent.mouseEnter(otherWrapper);
    expect(entryWrapper.firstElementChild).toHaveAttribute('data-selected', 'true');
    expect(entryWrapper.firstElementChild).toHaveAttribute('data-dimmed', 'false');
    expect(modWrapper.firstElementChild).toHaveAttribute('data-dimmed', 'false');

    // Clicking Externals toggle hides external node without breaking selection
    fireEvent.click(screen.getByRole('button', { name: /Externals \(1\)/i }));
    expect(screen.queryByTestId('rf-node-n_ext')).not.toBeInTheDocument();

    // Clicking empty pane clears selection and un-dims all nodes
    fireEvent.click(screen.getByTestId('mock-rf-pane'));
    expect(otherWrapper.firstElementChild).toHaveAttribute('data-dimmed', 'false');
  });

  it('DiagramExplorerPanel keeps Node Explanation open alongside Source Code and collapses/expands the Nodes panel', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/auth/me')) return mockJsonResponse({ error: 'Unauthorized' }, 401);
      if (url.includes('/diagrams/system_architecture/nodes/')) {
        return mockJsonResponse({ symbols: [], incoming: [], outgoing: [] });
      }
      if (url.includes('/diagrams/system_architecture')) {
        return mockJsonResponse({
          diagram: {
            id: 'diag:test:persist',
            repositoryId: 'test__repo',
            type: 'system_architecture',
            title: 'System Architecture',
            subtitle: 'Test',
            available: true,
            summary: 'Test diagram',
            coverageNotes: [],
            nodes: [
              {
                id: 'n_entry',
                graphNodeId: 'file:src/index.ts',
                label: 'src/index.ts',
                category: 'file',
                layer: 0,
                x: 40,
                y: 40,
                file_path: 'src/index.ts',
                start_line: 1,
                end_line: 25,
                description: 'Primary entry point explaining bootstrap flow.',
                confidence: 'verified',
              },
            ],
            edges: [],
            mermaidCode: 'flowchart TD\n  N0["src/index.ts"]',
          },
        });
      }
      return mockJsonResponse({});
    });

    mermaidMocks.render.mockResolvedValueOnce({
      svg: '<svg data-testid="mock-mermaid-clickable"><g class="node" id="flowchart-N0-0"><text class="nodeLabel">src/index.ts</text></g></svg>',
    });

    function SplitHarness() {
      const [mode, setMode] = React.useState<'diagrams' | 'code'>('diagrams');
      const [collapsed, setCollapsed] = React.useState(false);
      return (
        <div>
          <nav aria-label="Workspace navigation">
            <button
              type="button"
              aria-label="Nodes Panel"
              aria-pressed={!collapsed}
              onClick={() => setCollapsed((c) => !c)}
            >
              Nodes Panel
            </button>
            <button
              type="button"
              aria-label="Architecture & Diagrams"
              aria-pressed={mode === 'diagrams'}
              onClick={() => setMode('diagrams')}
            >
              Architecture & Diagrams
            </button>
            <button
              type="button"
              aria-label="Source Code"
              aria-pressed={mode === 'code'}
              onClick={() => setMode('code')}
            >
              Source Code
            </button>
          </nav>
          <DiagramExplorerPanel
            repositoryId="test__repo"
            filesMeta={[]}
            showMinimap={false}
            activeDiagramType="system_architecture"
            onChangeDiagramType={vi.fn()}
            selectedGraphNodeId={null}
            onSelectGraphNode={vi.fn()}
            onOpenCodeLocation={() => setMode('code')}
            onAskAboutDiagramItem={vi.fn()}
            displayMode={mode}
            nodesCollapsed={collapsed}
            onToggleNodes={() => setCollapsed((c) => !c)}
            onOpenNodes={() => setCollapsed(false)}
            codePanel={
              <div data-testid="mock-source-code-panel">
                <span>Read-only source viewer</span>
              </div>
            }
          />
        </div>
      );
    }

    render(
      <MemoryRouter>
        <AppProvider>
          <SplitHarness />
        </AppProvider>
      </MemoryRouter>
    );

    const entryWrapper = await screen.findByTestId('rf-node-n_entry');
    fireEvent.click(entryWrapper);

    expect(await screen.findByText('Node Explanation')).toBeInTheDocument();
    expect(screen.getByText('Primary entry point explaining bootstrap flow.')).toBeInTheDocument();

    // Opening source code from the Node Explanation panel keeps the exact panel mounted alongside the code
    fireEvent.click(screen.getByRole('button', { name: /Open Source Code/i }));
    expect(screen.getByTestId('mock-source-code-panel')).toBeInTheDocument();
    expect(screen.getByText('Node Explanation')).toBeInTheDocument();
    expect(screen.getByText('Primary entry point explaining bootstrap flow.')).toBeInTheDocument();

    // Collapse via the header icon, then re-open and re-collapse via the left-bar Nodes Panel icon
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Nodes Panel' }));
    expect(screen.queryByText('Node Explanation')).not.toBeInTheDocument();

    const leftBarNodesBtn = screen.getByRole('button', { name: 'Nodes Panel' });
    expect(leftBarNodesBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(leftBarNodesBtn);
    expect(leftBarNodesBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Node Explanation')).toBeInTheDocument();
    expect(screen.getByText('Primary entry point explaining bootstrap flow.')).toBeInTheDocument();

    fireEvent.click(leftBarNodesBtn);
    expect(screen.queryByText('Node Explanation')).not.toBeInTheDocument();

    // Switching back to diagrams while Nodes panel is collapsed and clicking a node pops open the Nodes panel automatically
    fireEvent.click(screen.getByRole('button', { name: 'Architecture & Diagrams' }));
    fireEvent.click(await screen.findByTestId('rf-node-n_entry'));
    expect(await screen.findByText('Node Explanation')).toBeInTheDocument();
    expect(leftBarNodesBtn).toHaveAttribute('aria-pressed', 'true');

    // Collapsing again and clicking a node inside a Mermaid diagram also pops open the Nodes panel
    fireEvent.click(leftBarNodesBtn);
    expect(screen.queryByText('Node Explanation')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mermaid' }));
    const mermaidSvg = await screen.findByTestId('mock-mermaid-clickable');
    const mermaidNode = mermaidSvg.querySelector('g.node')!;
    fireEvent.click(mermaidNode);
    expect(await screen.findByText('Node Explanation')).toBeInTheDocument();
    expect(leftBarNodesBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('FileExplorerPanel auto-expands ancestor folders and highlights selected nested file', async () => {
    const tree = [
      {
        name: '.opencode',
        path: '.opencode',
        type: 'tree' as const,
        children: [
          {
            name: 'plugins',
            path: '.opencode/plugins',
            type: 'tree' as const,
            children: [
              {
                name: 'ponytail.mjs',
                path: '.opencode/plugins/ponytail.mjs',
                type: 'blob' as const,
                role: 'entry_point' as const,
              },
            ],
          },
        ],
      },
    ];

    render(
      <FileExplorerPanel
        onCollapse={vi.fn()}
        tree={tree}
        filesMeta={[
          {
            path: '.opencode/plugins/ponytail.mjs',
            name: 'ponytail.mjs',
            size: 1024,
            language: 'JavaScript',
            role: 'entry_point',
            summary: 'Plugin entry',
            lineCount: 100,
            isEntryPoint: true,
            imports: [],
            exports: [],
            symbolIds: [],
          },
        ]}
        selectedFilePath=".opencode/plugins/ponytail.mjs"
        exploredItemIds={new Set()}
        exploredCount={0}
        onSelectFile={vi.fn()}
        incomingDeps={[]}
        outgoingDeps={[]}
      />
    );

    const fileBtn = await screen.findByTitle('.opencode/plugins/ponytail.mjs');
    expect(fileBtn).toBeInTheDocument();
    expect(fileBtn.className).toContain('bg-sky-500/15');
  });
});

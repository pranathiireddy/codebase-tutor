import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import request from 'supertest';
import nock from 'nock';
import type { AnalyzedRepoData } from '../server/repoStore.ts';

const origin = 'http://localhost:5173';
const databasePath = path.join(os.tmpdir(), `codebase-tutor-test-${crypto.randomUUID()}.sqlite`);
const appPrivateKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  .export({ type: 'pkcs8', format: 'pem' }).toString();

let app: Express;
let database: typeof import('../server/db/index.ts');
let auth: typeof import('../server/auth.ts');

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_PATH = databasePath;
  process.env.ALLOW_SERVER_KEY = 'false';
  process.env.ALLOWED_ORIGINS = 'http://localhost:3000,http://localhost:5173,http://127.0.0.1:5173';
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 2).toString('base64');
  process.env.GITHUB_OAUTH_CLIENT_ID = 'oauth-client-id-for-tests';
  process.env.GITHUB_OAUTH_CLIENT_SECRET = 'oauth-client-secret-for-tests';
  process.env.GITHUB_REDIRECT_URI = 'http://localhost:3000/api/auth/github/callback';
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'google-client-id-for-tests';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'google-client-secret-for-tests';
  process.env.GOOGLE_REDIRECT_URI = 'http://localhost:3000/api/auth/google/callback';
  process.env.GITHUB_APP_ID = '123456';
  process.env.GITHUB_APP_SLUG = 'codebase-tutor-test';
  process.env.GITHUB_APP_PRIVATE_KEY = appPrivateKey;
  process.env.GITHUB_APP_SETUP_URI = 'http://localhost:3000/api/auth/github-app/callback';
  const [appModule, databaseModule, authModule] = await Promise.all([
    import('../server/app.ts'),
    import('../server/db/index.ts'),
    import('../server/auth.ts'),
  ]);
  app = appModule.createApp();
  database = databaseModule;
  auth = authModule;
  database.initializeDatabase();
});

afterAll(() => {
  database.closeDatabase();
  for (const suffix of ['', '-wal', '-shm']) {
    const filePath = `${databasePath}${suffix}`;
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

afterEach(() => {
  nock.cleanAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function csrfToken(agent: ReturnType<typeof request.agent>): Promise<string> {
  const response = await agent.get('/api/auth/csrf').set('Origin', origin);
  expect(response.status).toBe(200);
  return response.body.csrfToken as string;
}

async function postWithCsrf(
  agent: ReturnType<typeof request.agent>,
  route: string,
  body?: Record<string, unknown>
) {
  const token = await csrfToken(agent);
  const response = await agent
    .post(route)
    .set('Origin', origin)
    .set('X-CSRF-Token', token)
    .send(body ?? {});
  return response;
}

async function insertTestUser(email: string, password = 'Test-Account-Password-27!') {
  const user = {
    id: crypto.randomUUID(),
    email,
    name: 'Test Student',
    role: 'Student',
    passwordHash: await auth.hashPassword(password),
  };
  expect(database.insertUser(user)).toBe(true);
  return { ...user, password };
}

function createStoredSession(userId: string, token: string, overrides: { now?: number; expiresAt?: number } = {}) {
  const now = overrides.now ?? Date.now();
  database.createSession({
    idHash: crypto.createHash('sha256').update(token).digest('hex'),
    userId,
    now,
    expiresAt: overrides.expiresAt ?? now + 60 * 60 * 1000,
    ip: null,
    userAgent: null,
  });
  return crypto.createHash('sha256').update(token).digest('hex');
}

function mockGitHubIdentity(options: {
  providerUserId: number;
  login: string;
  email: string;
  accessToken?: string;
  verified?: boolean;
}) {
  const accessToken = options.accessToken ?? `gho-test-access-${options.providerUserId}`;
  const oauth = nock('https://github.com')
    .post('/login/oauth/access_token', (body) =>
      body.client_id === 'oauth-client-id-for-tests' &&
      body.client_secret === 'oauth-client-secret-for-tests' &&
      typeof body.code_verifier === 'string' &&
      body.redirect_uri === 'http://localhost:3000/api/auth/github/callback'
    )
    .reply(200, { access_token: accessToken, token_type: 'bearer' });
  const api = nock('https://api.github.com')
    .get('/user')
    .matchHeader('authorization', `Bearer ${accessToken}`)
    .reply(200, {
      id: options.providerUserId,
      login: options.login,
      name: options.login,
      avatar_url: `https://avatars.githubusercontent.com/u/${options.providerUserId}`,
    })
    .get('/user/emails')
    .matchHeader('authorization', `Bearer ${accessToken}`)
    .reply(200, [{
      email: options.email,
      primary: true,
      verified: options.verified ?? true,
    }]);
  return { accessToken, scopes: [oauth, api] };
}

async function startGitHubOAuth(
  agent: ReturnType<typeof request.agent>,
  redirectAfter = '/workspace',
  purpose: 'login' | 'link' = 'login'
): Promise<string> {
  const response = purpose === 'link'
    ? await postWithCsrf(agent, '/api/auth/github/link/start', { redirectAfter })
    : await agent
        .get(`/api/auth/github/start?redirect_after=${encodeURIComponent(redirectAfter)}`)
        .set('Origin', origin);
  expect(response.status).toBe(purpose === 'link' ? 200 : 302);
  const authorizationUrl = new URL(
    purpose === 'link' ? response.body.authorizationUrl as string : response.headers.location as string
  );
  expect(authorizationUrl.origin).toBe('https://github.com');
  expect(authorizationUrl.searchParams.get('scope')).toBe('read:user user:email');
  expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');
  return authorizationUrl.searchParams.get('state') as string;
}

async function completeGitHubOAuth(
  agent: ReturnType<typeof request.agent>,
  state: string,
  code = 'oauth-code-for-test'
) {
  return agent.get('/api/auth/github/callback').query({ state, code });
}

describe('GET /api/health', () => {
  it('returns a healthy JSON response', async () => {
    const response = await request(app).get('/api/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'ok', service: 'codebase-tutor' });
    expect(typeof response.body.reposInRam).toBe('number');
    expect(typeof response.body.workerRuns).toBe('number');
    expect(response.headers['x-request-id']).toBeTruthy();
  });

  it('rejects API requests from unconfigured browser origins', async () => {
    const response = await request(app)
      .get('/api/health')
      .set('Origin', 'https://untrusted.example');

    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Origin is not allowed.');
  });

  it('allows signup from the configured 127.0.0.1 development origin', async () => {
    const loopbackOrigin = 'http://127.0.0.1:5173';
    const agent = request.agent(app);
    const csrf = await agent.get('/api/auth/csrf').set('Origin', loopbackOrigin);
    expect(csrf.status).toBe(200);

    const response = await agent
      .post('/api/auth/signup')
      .set('Origin', loopbackOrigin)
      .set('X-CSRF-Token', csrf.body.csrfToken as string)
      .send({
        name: 'Loopback Student',
        email: 'loopback-origin@example.com',
        password: 'Loopback-Account-Password-27!',
        role: 'Student',
        ageConfirmed: true,
      });

    expect(response.status).toBe(201);
    expect(response.body.user.email).toBe('loopback-origin@example.com');
  });
});

describe('cookie authentication', () => {
  it('requires authentication before starting an analysis', async () => {
    const response = await postWithCsrf(request.agent(app), '/api/repositories/analyze', {
      url: 'https://github.com/example/repo',
    });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Sign in is required for this feature.');
  });

  it('rejects state-changing requests without a CSRF token', async () => {
    const response = await request(app)
      .post('/api/auth/signup')
      .set('Origin', origin)
      .send({
        name: 'Test Student',
        email: 'csrf-test@example.com',
        password: 'Test-Account-Password-27!',
      });

    expect(response.status).toBe(403);
    expect(response.body.error).toBe('CSRF token is required.');
  });

  it('creates a cookie session and does not return a bearer token', async () => {
    const agent = request.agent(app);
    const response = await postWithCsrf(agent, '/api/auth/signup', {
      name: 'Test Student',
      email: 'signup-test@example.com',
      password: 'Test-Account-Password-27!',
      role: 'Student',
      ageConfirmed: true,
    });

    expect(response.status).toBe(201);
    expect(response.body.user.email).toBe('signup-test@example.com');
    expect(response.body.token).toBeUndefined();
    expect(String(response.headers['set-cookie'])).toContain('codebase_tutor_session=');
    expect(String(response.headers['set-cookie'])).toContain('HttpOnly');
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('rejects expired and revoked sessions', async () => {
    const user = await insertTestUser('session-check@example.com');
    const expiredToken = crypto.randomBytes(32).toString('hex');
    createStoredSession(user.id, expiredToken, { expiresAt: Date.now() - 1 });
    const expired = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `codebase_tutor_session=${expiredToken}`);
    expect(expired.status).toBe(401);

    const revokedToken = crypto.randomBytes(32).toString('hex');
    const revokedHash = createStoredSession(user.id, revokedToken);
    expect(database.revokeSession(revokedHash, user.id, Date.now())).toBe(true);
    const revoked = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `codebase_tutor_session=${revokedToken}`);
    expect(revoked.status).toBe(401);
  });

  it('uses the same login failure for unknown emails and incorrect passwords, then locks the account', async () => {
    const user = await insertTestUser('lockout-test@example.com');
    const unknownAgent = request.agent(app);
    const unknown = await postWithCsrf(unknownAgent, '/api/auth/login', {
      email: 'missing-account@example.com',
      password: 'Incorrect-Account-Password-99!',
    });
    const agent = request.agent(app);
    const wrongPassword = await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: 'Incorrect-Account-Password-99!',
    });

    expect(unknown.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(unknown.body).toEqual(wrongPassword.body);

    for (let attempt = 1; attempt < 5; attempt += 1) {
      const response = await postWithCsrf(agent, '/api/auth/login', {
        email: user.email,
        password: 'Incorrect-Account-Password-99!',
      });
      expect(response.status).toBe(401);
    }

    const lockedLogin = await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(lockedLogin.status).toBe(401);
    expect(lockedLogin.body).toEqual(unknown.body);
  });

  it('rotates the current session on password change and revokes other sessions', async () => {
    const user = await insertTestUser('password-change@example.com');
    const agent = request.agent(app);
    const login = await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(login.status).toBe(200);

    const otherToken = crypto.randomBytes(32).toString('hex');
    createStoredSession(user.id, otherToken);
    expect(
      (await request(app).get('/api/auth/me').set('Cookie', `codebase_tutor_session=${otherToken}`)).status
    ).toBe(200);

    const changed = await postWithCsrf(agent, '/api/auth/change-password', {
      currentPassword: user.password,
      newPassword: 'Another-Account-Password-48!',
    });
    expect(changed.status).toBe(200);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    expect(
      (await request(app).get('/api/auth/me').set('Cookie', `codebase_tutor_session=${otherToken}`)).status
    ).toBe(401);
  });

  it('keeps a session valid after the database connection is reopened', async () => {
    const agent = request.agent(app);
    const signup = await postWithCsrf(agent, '/api/auth/signup', {
      name: 'Restart Student',
      email: 'restart-test@example.com',
      password: 'Restart-Account-Password-62!',
      ageConfirmed: true,
    });
    expect(signup.status).toBe(201);

    database.closeDatabase();
    database.initializeDatabase();

    const restored = await agent.get('/api/auth/me');
    expect(restored.status).toBe(200);
    expect(restored.body.user.email).toBe('restart-test@example.com');
  });
});

describe('persistent owner and Gemini quota records', () => {
  it('keeps repository ownership separate and enforces the daily cap', async () => {
    const firstUser = await insertTestUser('first-owner@example.com');
    const secondUser = await insertTestUser('second-owner@example.com');

    database.setPublicRepositoryOwner('test-owner-one__repo', firstUser.id);
    expect(database.listPublicRepositoryIds(firstUser.id)).toEqual(['test-owner-one__repo']);
    expect(database.listPublicRepositoryIds(secondUser.id)).toEqual([]);

    expect(database.consumeGeminiDailyQuota(firstUser.id, '2026-01-01', 2)).toBe(true);
    expect(database.consumeGeminiDailyQuota(firstUser.id, '2026-01-01', 2)).toBe(true);
    expect(database.consumeGeminiDailyQuota(firstUser.id, '2026-01-01', 2)).toBe(false);
  });
});

describe('Gemini key verification', () => {
  it('tries another listed fast model when the first listed model cannot generate content', async () => {
    const requests: Array<{ method: string; url: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : undefined;
        const url = new URL(request ? request.url : String(input));
        requests.push({ method: init?.method ?? request?.method ?? 'GET', url: url.pathname });
        if (url.pathname.endsWith('/models')) {
          return new Response(
            JSON.stringify({
              models: [
                { name: 'models/gemini-2.5-flash-lite', supportedActions: ['generateContent'] },
                { name: 'models/gemini-2.5-flash', supportedActions: ['generateContent'] },
                { name: 'models/text-embedding-004', supportedActions: ['embedContent'] },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.pathname.includes('/models/gemini-2.5-flash-lite:generateContent')) {
          return new Response(
            JSON.stringify({
              error: { code: 404, status: 'NOT_FOUND', message: 'Model is not supported.' },
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              { content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const { verifyGeminiApiKey } = await import('../server/gemini.ts');
    const result = await verifyGeminiApiKey('test-gemini-key', 'gemini-2.5-flash-lite');

    expect(result.valid).toBe(true);
    expect(result.model).toBe('gemini-2.5-flash');
    expect(result.note).toContain('available to this API key');
    expect(requests).toHaveLength(3);
    expect(requests[0].url).toMatch(/\/models$/);
    expect(requests[1].url).toContain('/models/gemini-2.5-flash-lite:generateContent');
    expect(requests[2].url).toContain('/models/gemini-2.5-flash:generateContent');
  });
});

describe('chat model fallback', () => {
  it('uses the previous preferred model order after the default model is unavailable', async () => {
    const requestPaths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        requestPaths.push(url.pathname);
        if (url.pathname.endsWith('/models')) {
          return new Response(
            JSON.stringify({
              models: [
                { name: 'models/gemini-2.5-flash', supportedActions: ['generateContent'] },
                { name: 'models/gemini-3.1-flash-lite', supportedActions: ['generateContent'] },
                { name: 'models/gemini-4-hydrogen', supportedActions: ['generateContent'] },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.pathname.includes(':generateContent') && !url.pathname.includes('gemini-2.5-flash:')) {
          return new Response(
            JSON.stringify({
              error: { code: 404, status: 'NOT_FOUND', message: 'Model is not supported.' },
            }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      text: JSON.stringify({
                        answerMarkdown: 'Grounded test response.',
                        confidenceSummary: 'unknown',
                      }),
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const emptyDiagram = (type: 'system_architecture' | 'data_flow' | 'sequence' | 'cicd_pipeline' | 'deployment' | 'class_diagram') => ({
      id: type,
      repositoryId: 'owner__repo',
      type,
      title: '',
      subtitle: '',
      available: false,
      summary: '',
      coverageNotes: [],
      nodes: [],
      edges: [],
    });
    const repo = {
      record: {
        id: 'owner__repo',
        owner: 'owner',
        name: 'repo',
        fullName: 'owner/repo',
        url: 'https://github.com/owner/repo',
        description: '',
        defaultBranch: 'main',
        commitSha: 'abcdef123456',
        isFeaturedDemo: true,
        stage: 'ready',
        progress: 100,
        stageMessage: 'Ready',
      },
      analysis: {
        filesMeta: [],
        fileContents: {},
        fileTree: [],
        symbols: [],
        languages: [],
        frameworks: [],
        packageManagers: [],
        testFrameworks: [],
        infrastructureTools: [],
        entryPoints: [],
        workflowJobs: [],
        deploymentUnits: [],
        readmeSummary: '',
        coverageNotes: [],
      },
      graph: {
        repositoryId: 'owner__repo',
        commitSha: 'abcdef123456',
        nodes: [],
        edges: [],
        stats: { totalFiles: 0, analyzedFiles: 0, totalFunctions: 0, totalClasses: 0, totalEdges: 0 },
      },
      diagrams: {
        system_architecture: emptyDiagram('system_architecture'),
        data_flow: emptyDiagram('data_flow'),
        sequence: emptyDiagram('sequence'),
        cicd_pipeline: emptyDiagram('cicd_pipeline'),
        deployment: emptyDiagram('deployment'),
        class_diagram: emptyDiagram('class_diagram'),
      },
    } satisfies AnalyzedRepoData;

    const { generateGroundedExplanation } = await import('../server/gemini.ts');
    const result = await generateGroundedExplanation(
      repo,
      'Explain the repository.',
      {},
      [],
      { apiKeyOverride: 'test-chat-key', modelOverride: 'gemini-4-hydrogen' }
    );

    expect(result.modelUsed).toBe('gemini-2.5-flash');
    expect(requestPaths).toHaveLength(4);
    expect(requestPaths[0]).toContain('/models/gemini-4-hydrogen:generateContent');
    expect(requestPaths[1]).toMatch(/\/models$/);
    expect(requestPaths[2]).toContain('/models/gemini-3.1-flash-lite:generateContent');
    expect(requestPaths[3]).toContain('/models/gemini-2.5-flash:generateContent');
  });
});

describe('server-side user API keys', () => {
  it('encrypts API key values and rejects tampered ciphertext', async () => {
    const cryptoHelpers = await import('../server/secretCrypto.ts');
    const { redactErrorFields, redactSecrets } = await import('../server/redaction.ts');
    const plaintext = `AIzaSy${'A'.repeat(32)}`;
    const githubToken = `ghp_${'s'.repeat(36)}`;
    const encrypted = cryptoHelpers.encryptUserApiKey(plaintext);

    expect(encrypted.ciphertext).not.toContain(plaintext);
    expect(cryptoHelpers.decryptUserApiKey(encrypted)).toBe(plaintext);
    const tamperedTag = Buffer.from(encrypted.authTag, 'base64');
    tamperedTag[0] ^= 1;
    expect(() =>
      cryptoHelpers.decryptUserApiKey({
        ...encrypted,
        authTag: tamperedTag.toString('base64'),
      })
    ).toThrow();

    expect(cryptoHelpers.parseEncryptionKey('02'.repeat(32))).toEqual(Buffer.alloc(32, 2));
    expect(redactSecrets(`${plaintext} ${githubToken}`)).not.toContain(plaintext);
    expect(redactSecrets(`${plaintext} ${githubToken}`)).not.toContain(githubToken);
    expect(redactErrorFields({ nested: { error: githubToken } })).toEqual({
      nested: { error: '[REDACTED]' },
    });
  });

  it('keeps saved keys encrypted, returns metadata only, and scopes use and deletion to each user', async () => {
    const firstUser = await insertTestUser('api-key-owner@example.com');
    const secondUser = await insertTestUser('api-key-other@example.com');
    const firstAgent = request.agent(app);
    const secondAgent = request.agent(app);
    expect((await postWithCsrf(firstAgent, '/api/auth/login', {
      email: firstUser.email,
      password: firstUser.password,
    })).status).toBe(200);
    expect((await postWithCsrf(secondAgent, '/api/auth/login', {
      email: secondUser.email,
      password: secondUser.password,
    })).status).toBe(200);

    const secret = `ghp_${'s'.repeat(36)}`;
    const csrf = await csrfToken(firstAgent);
    const saved = await firstAgent
      .put('/api/settings/keys/github')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ value: secret });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(secret);

    const firstKeys = await firstAgent.get('/api/settings/keys');
    expect(firstKeys.status).toBe(200);
    expect(firstKeys.body.keys).toEqual([
      expect.objectContaining({ provider: 'github', last4: 'ssss' }),
    ]);
    expect(JSON.stringify(firstKeys.body)).not.toContain(secret);
    expect(JSON.stringify(firstKeys.body)).not.toContain('ciphertext');
    expect(database.getUserApiKey(secondUser.id, 'github')).toBeUndefined();

    const secondKeys = await secondAgent.get('/api/settings/keys');
    expect(secondKeys.body.keys).toEqual([]);
    const secondCsrf = await csrfToken(secondAgent);
    const otherDelete = await secondAgent
      .delete('/api/settings/keys/github')
      .set('Origin', origin)
      .set('X-CSRF-Token', secondCsrf);
    expect(otherDelete.status).toBe(200);
    expect(otherDelete.body.deleted).toBe(false);
    expect(database.getUserApiKey(firstUser.id, 'github')?.ciphertext).not.toContain(secret);
  });
});

describe('persistent chats and learning progress', () => {
  it('persists messages across a database reopen and scopes them to the chat owner', async () => {
    const user = await insertTestUser('chat-persistence@example.com');
    const otherUser = await insertTestUser('chat-other-owner@example.com');
    const chatId = crypto.randomUUID();
    const now = Date.now();
    database.createChat({ id: chatId, userId: user.id, repositoryId: 'owner__repo', title: 'New chat', now });
    database.saveChatMessage(user.id, chatId, {
      id: crypto.randomUUID(),
      role: 'user',
      content: 'Explain this file.',
      contextLabel: 'src/index.ts',
      createdAt: now + 1,
    });
    database.saveChatMessage(user.id, chatId, {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: 'This is the entry point.',
      citations: [{ file_path: 'src/index.ts', start_line: 1, end_line: 8, label: 'Entry point' }],
      confidence: 'verified',
      createdAt: now + 2,
    });

    expect(database.getChatMessages(user.id, chatId, 50).messages).toHaveLength(2);
    expect(database.getChat(otherUser.id, chatId)).toBeUndefined();
    expect(database.getChatMessages(otherUser.id, chatId, 50).messages).toHaveLength(0);

    database.closeDatabase();
    database.initializeDatabase();

    const restored = database.getChatMessages(user.id, chatId, 50).messages;
    expect(restored.map((message) => message.content)).toEqual([
      'Explain this file.',
      'This is the entry point.',
    ]);
  });

  it('exports a chat and deletes its messages with the chat', async () => {
    const user = await insertTestUser('chat-export@example.com');
    const agent = request.agent(app);
    const login = await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(login.status).toBe(200);

    const chatId = crypto.randomUUID();
    const now = Date.now();
    database.createChat({ id: chatId, userId: user.id, repositoryId: 'owner__repo', title: 'Export test', now });
    database.saveChatMessage(user.id, chatId, {
      id: crypto.randomUUID(),
      role: 'user',
      content: 'Show the entry point.',
      contextLabel: 'src/index.ts',
      createdAt: now + 1,
    });
    database.saveChatMessage(user.id, chatId, {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: 'The entry point is here.',
      citations: [{ file_path: 'src/index.ts', start_line: 1, end_line: 8, label: 'Entry point' }],
      createdAt: now + 2,
    });

    const exported = await agent.get(`/api/chats/${chatId}/export?format=markdown`);
    expect(exported.status).toBe(200);
    expect(exported.body.fileName).toBe('Export-test.md');
    expect(exported.body.content).toContain('The entry point is here.');

    const token = await csrfToken(agent);
    const deleted = await agent
      .delete(`/api/chats/${chatId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', token);
    expect(deleted.status).toBe(200);
    expect(database.getChat(user.id, chatId)).toBeUndefined();
    expect(database.getAllChatMessages(user.id, chatId)).toBeUndefined();
  });

  it('keeps server prompt history within message and character budgets', async () => {
    const user = await insertTestUser('chat-budget@example.com');
    const chatId = crypto.randomUUID();
    const now = Date.now();
    database.createChat({ id: chatId, userId: user.id, repositoryId: 'owner__repo', title: 'Budget test', now });
    for (let index = 0; index < 6; index += 1) {
      database.saveChatMessage(user.id, chatId, {
        id: crypto.randomUUID(),
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `message-${index}`,
        createdAt: now + index + 1,
      });
    }

    const history = database.getChatPromptHistory(user.id, chatId, 4, 18);
    expect(history.length).toBeLessThanOrEqual(4);
    expect(history.reduce((total, message) => total + message.content.length, 0)).toBeLessThanOrEqual(18);
    expect(history[history.length - 1].content).toBe('message-5');
  });

  it('stores explored files and tour steps separately per user', async () => {
    const user = await insertTestUser('progress-owner@example.com');
    const otherUser = await insertTestUser('progress-other@example.com');
    database.markExploredItem(user.id, 'owner__repo', 'file:src/index.ts', Date.now());
    database.completeTourStep(user.id, 'owner__repo', 'overview', 2, Date.now());

    expect(database.listExploredItems(user.id, 'owner__repo')).toEqual(['file:src/index.ts']);
    expect(database.listTourProgress(user.id, 'owner__repo').map((step) => step.stepIndex)).toEqual([2]);
    expect(database.listExploredItems(otherUser.id, 'owner__repo')).toEqual([]);
    expect(database.listTourProgress(otherUser.id, 'owner__repo')).toEqual([]);
  });

  it('deletes chats only when their owner has an enabled retention period', async () => {
    const user = await insertTestUser('chat-retention@example.com');
    const keepUser = await insertTestUser('chat-retention-keep@example.com');
    const now = Date.now();
    database.saveUserPreferences(user.id, {
      editorFontSize: 13,
      defaultDiagramType: 'system_architecture',
      showMinimap: true,
      chatRetentionDays: 1,
    }, now);
    const expiredId = crypto.randomUUID();
    const retainedId = crypto.randomUUID();
    database.createChat({
      id: expiredId,
      userId: user.id,
      repositoryId: 'owner__repo',
      title: 'Expired',
      now: now - 2 * 24 * 60 * 60 * 1000,
    });
    database.createChat({
      id: retainedId,
      userId: keepUser.id,
      repositoryId: 'owner__repo',
      title: 'Keep forever',
      now: now - 2 * 24 * 60 * 60 * 1000,
    });

    expect(database.deleteExpiredChats(now)).toBe(1);
    expect(database.getChat(user.id, expiredId)).toBeUndefined();
    expect(database.getChat(keepUser.id, retainedId)).toBeDefined();
  });
});

describe('GitHub OAuth sign-in and linking', () => {
  it('requires an authenticated CSRF-protected POST to start account linking', async () => {
    const agent = request.agent(app);
    const signup = await postWithCsrf(agent, '/api/auth/signup', {
      name: 'Link Start Student',
      email: 'link-start@example.com',
      password: 'Link-Start-Account-Password-27!',
      ageConfirmed: true,
    });
    expect(signup.status).toBe(201);

    const unsafeGet = await agent
      .get('/api/auth/github/start?purpose=link&redirect_after=%2Fsettings')
      .set('Origin', origin);
    expect(unsafeGet.status).toBe(400);

    const started = await postWithCsrf(agent, '/api/auth/github/link/start', {
      redirectAfter: '/settings',
    });
    expect(started.status).toBe(200);
    expect(started.body.authorizationUrl).toContain('https://github.com/login/oauth/authorize');
  });

  it('creates an account on first login and reuses it on later logins without exposing credentials', async () => {
    const agent = request.agent(app);
    const accessToken = 'gho-sensitive-access-token-for-test';
    const firstMock = mockGitHubIdentity({
      providerUserId: 78001,
      login: 'oauth-student',
      email: 'oauth-student@example.com',
      accessToken,
    });
    const logSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];

    const firstState = await startGitHubOAuth(agent);
    const first = await completeGitHubOAuth(agent, firstState);
    expect(first.status).toBe(302);
    expect(first.headers.location).toBe('/workspace');
    expect(first.text).not.toContain(accessToken);
    expect(String(first.headers['set-cookie'])).not.toContain(accessToken);
    expect(firstMock.scopes.every((scope) => scope.isDone())).toBe(true);

    const created = database.findOAuthAccount('78001');
    expect(created?.user.email).toBe('oauth-student@example.com');
    expect(created?.user.emailVerifiedAt).not.toBeNull();
    expect(created?.user.passwordHash).toBeNull();
    expect((await agent.get('/api/auth/me')).body.user.id).toBe(created?.user.id);

    const secondMock = mockGitHubIdentity({
      providerUserId: 78001,
      login: 'oauth-student',
      email: 'oauth-student@example.com',
      accessToken: 'gho-second-sensitive-access-token',
    });
    const secondState = await startGitHubOAuth(agent);
    const second = await completeGitHubOAuth(agent, secondState, 'second-oauth-code');
    expect(second.status).toBe(302);
    expect(database.findOAuthAccount('78001')?.user.id).toBe(created?.user.id);
    expect(secondMock.scopes.every((scope) => scope.isDone())).toBe(true);

    const loggedOutput = logSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
    expect(loggedOutput).not.toContain(accessToken);
    expect(loggedOutput).not.toContain('oauth-client-secret-for-tests');
    expect(loggedOutput).not.toContain(appPrivateKey);
  });

  it('rejects mismatched, reused, and expired state values', async () => {
    const agent = request.agent(app);
    const mismatchedState = await startGitHubOAuth(agent);
    const mismatch = await agent
      .get('/api/auth/github/callback')
      .query({ state: `${mismatchedState}x`, error: 'access_denied' });
    expect(mismatch.status).toBe(302);
    expect(mismatch.headers.location).toContain('github_error=expired_attempt');

    const reusedState = await startGitHubOAuth(agent);
    const firstAttempt = await agent
      .get('/api/auth/github/callback')
      .query({ state: reusedState, error: 'access_denied' });
    expect(firstAttempt.headers.location).toContain('github_error=access_denied');
    const reusedAttempt = await agent
      .get('/api/auth/github/callback')
      .query({ state: reusedState, error: 'access_denied' });
    expect(reusedAttempt.headers.location).toContain('github_error=expired_attempt');

    const expiredState = crypto.randomBytes(32).toString('base64url');
    database.createOAuthState({
      stateHash: crypto.createHash('sha256').update(expiredState).digest('hex'),
      codeVerifierEnc: null,
      purpose: 'login',
      userId: null,
      redirectAfter: '/login',
      createdAt: Date.now() - 20 * 60 * 1000,
      expiresAt: Date.now() - 1,
      usedAt: null,
    });
    const expired = await request(app)
      .get('/api/auth/github/callback')
      .query({ state: expiredState })
      .set('Cookie', `codebase_tutor_github_oauth_state=${expiredState}`);
    expect(expired.status).toBe(302);
    expect(expired.headers.location).toContain('github_error=expired_attempt');
  });

  it('refuses sign-in without a primary verified email', async () => {
    const agent = request.agent(app);
    const mock = mockGitHubIdentity({
      providerUserId: 78002,
      login: 'unverified-student',
      email: 'unverified@example.com',
      verified: false,
    });
    const state = await startGitHubOAuth(agent);
    const response = await completeGitHubOAuth(agent, state);

    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('github_error=unverified_email');
    expect(database.findOAuthAccount('78002')).toBeUndefined();
    expect(mock.scopes.every((scope) => scope.isDone())).toBe(true);
  });

  it('reports PKCE rejection after validating and consuming the OAuth state', async () => {
    const agent = request.agent(app);
    const provider = nock('https://github.com')
      .post('/login/oauth/access_token')
      .reply(200, {
        error: 'incorrect_client_credentials',
        error_description: 'The code_verifier did not match the code_challenge.',
      });
    const state = await startGitHubOAuth(agent);
    const response = await completeGitHubOAuth(agent, state);

    expect(response.headers.location).toContain('github_error=pkce_rejected');
    expect(provider.isDone()).toBe(true);
  });

  it('does not auto-link a GitHub identity to an existing account by email', async () => {
    await insertTestUser('already-registered@example.com');
    const agent = request.agent(app);
    const mock = mockGitHubIdentity({
      providerUserId: 78003,
      login: 'already-registered',
      email: 'already-registered@example.com',
    });
    const state = await startGitHubOAuth(agent);
    const response = await completeGitHubOAuth(agent, state);

    expect(response.headers.location).toContain('github_error=existing_email');
    expect(database.findOAuthAccount('78003')).toBeUndefined();
    expect(mock.scopes.every((scope) => scope.isDone())).toBe(true);
  });

  it('refuses to link a GitHub identity already owned by another user', async () => {
    const owner = await insertTestUser('github-link-owner@example.com');
    const currentAgent = request.agent(app);
    const signup = await postWithCsrf(currentAgent, '/api/auth/signup', {
      name: 'Linking Student',
      email: 'github-link-current@example.com',
      password: 'Linking-Account-Password-27!',
      ageConfirmed: true,
    });
    expect(signup.status).toBe(201);
    expect(database.linkOAuthAccount({
      id: crypto.randomUUID(),
      userId: owner.id,
      providerUserId: '78004',
      providerLogin: 'owned-elsewhere',
      avatarUrl: null,
      now: Date.now(),
    })).toBe(true);

    const mock = mockGitHubIdentity({
      providerUserId: 78004,
      login: 'owned-elsewhere',
      email: 'github-link-owner@example.com',
    });
    const state = await startGitHubOAuth(currentAgent, '/settings', 'link');
    const response = await completeGitHubOAuth(currentAgent, state);

    expect(response.headers.location).toContain('github_error=github_account_linked');
    expect(database.getOAuthAccountForUser(signup.body.user.id)).toBeUndefined();
    expect(mock.scopes.every((scope) => scope.isDone())).toBe(true);
  });

  it('blocks disconnecting the only login method until a password is set', async () => {
    const agent = request.agent(app);
    const mock = mockGitHubIdentity({
      providerUserId: 78005,
      login: 'password-later',
      email: 'password-later@example.com',
    });
    const state = await startGitHubOAuth(agent);
    expect((await completeGitHubOAuth(agent, state)).status).toBe(302);
    expect(mock.scopes.every((scope) => scope.isDone())).toBe(true);

    const blocked = await postWithCsrf(agent, '/api/auth/github/disconnect');
    expect(blocked.status).toBe(409);

    const passwordSet = await postWithCsrf(agent, '/api/auth/change-password', {
      newPassword: 'OAuth-Only-Account-Password-38!',
    });
    expect(passwordSet.status).toBe(200);
    const disconnected = await postWithCsrf(agent, '/api/auth/github/disconnect');
    expect(disconnected.status).toBe(200);
    expect(database.findOAuthAccount('78005')).toBeUndefined();
  });

  it('removes OAuth account rows when the user is deleted', async () => {
    const user = await insertTestUser('oauth-delete@example.com');
    expect(database.linkOAuthAccount({
      id: crypto.randomUUID(),
      userId: user.id,
      providerUserId: '78006',
      providerLogin: 'delete-me',
      avatarUrl: null,
      now: Date.now(),
    })).toBe(true);

    expect(database.deleteUserAccount(user.id)).toBe(true);
    expect(database.findOAuthAccount('78006')).toBeUndefined();
  });
});

describe('GitHub App private access', () => {
  it('encrypts the installation token, hides it from the client, and revokes the installation', async () => {
    const user = await insertTestUser('github-app-user@example.com');
    const appAccessToken = 'ghs-sensitive-installation-token';
    const api = nock('https://api.github.com')
      .get('/app/installations/99001')
      .reply(200, {
        id: 99001,
        account: { login: 'private-owner' },
        permissions: { contents: 'read' },
      })
      .post('/app/installations/99001/access_tokens', (body) =>
        body.permissions?.contents === 'read'
      )
      .reply(201, {
        token: appAccessToken,
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        permissions: { contents: 'read' },
      })
      .delete('/app/installations/99001')
      .reply(204);

    const githubApp = await import('../server/githubApp.ts');
    await githubApp.storeGitHubAppInstallation(user.id, '99001');
    const stored = database.getGithubAppInstallation(user.id, '99001');
    expect(stored?.accessTokenEnc).toBeTruthy();
    expect(stored?.accessTokenEnc).not.toContain(appAccessToken);
    const secretCrypto = await import('../server/secretCrypto.ts');
    expect(secretCrypto.decryptSecret(stored!.accessTokenEnc)).toBe(appAccessToken);

    const agent = request.agent(app);
    const login = await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(login.status).toBe(200);
    const settings = await agent.get('/api/settings/github');
    expect(settings.status).toBe(200);
    expect(JSON.stringify(settings.body)).not.toContain(appAccessToken);
    expect(JSON.stringify(settings.body)).not.toContain(stored?.accessTokenEnc);
    expect(settings.body.installations).toEqual([
      { installationId: '99001', accountLogin: 'private-owner' },
    ]);

    const csrf = await csrfToken(agent);
    const revoked = await agent
      .delete('/api/settings/github-app/installations/99001')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf);
    expect(revoked.status).toBe(200);
    expect(JSON.stringify(revoked.body)).not.toContain(appAccessToken);
    expect(database.getGithubAppInstallation(user.id, '99001')).toBeUndefined();
    expect(api.isDone()).toBe(true);
  });
});

describe('Google OAuth sign-in, linking, and provider isolation', () => {
  function mockGoogleIdentity(options: {
    sub: string;
    email: string;
    name?: string;
    accessToken?: string;
    emailVerified?: boolean;
  }) {
    const accessToken = options.accessToken ?? `ya29.test-access-${options.sub}`;
    const tokenScope = nock('https://oauth2.googleapis.com')
      .post('/token')
      .reply(200, { access_token: accessToken, token_type: 'Bearer' });
    const profileScope = nock('https://openidconnect.googleapis.com')
      .get('/v1/userinfo')
      .matchHeader('authorization', `Bearer ${accessToken}`)
      .reply(200, {
        sub: options.sub,
        email: options.email,
        email_verified: options.emailVerified ?? true,
        name: options.name ?? 'Google Student',
        picture: `https://lh3.googleusercontent.com/a/${options.sub}`,
      });
    return { accessToken, scopes: [tokenScope, profileScope] };
  }

  it('creates an account on Google login, isolates OAuth states per provider, and allows disconnecting one of two linked providers', async () => {
    const cfg = await request(app).get('/api/auth/google/config');
    expect(cfg.status).toBe(200);
    expect(cfg.body).toEqual({ enabled: true });

    const agent = request.agent(app);
    const startRes = await agent
      .get('/api/auth/google/start?redirect_after=%2Fworkspace')
      .set('Origin', origin);
    expect(startRes.status).toBe(302);
    const authUrl = new URL(startRes.headers.location as string);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    const googleState = authUrl.searchParams.get('state') as string;
    expect(googleState).toBeTruthy();

    // Cross-provider replay on GitHub callback must fail
    const crossReplay = await agent
      .get('/api/auth/github/callback')
      .query({ state: googleState, code: 'bad' });
    expect(crossReplay.status).toBe(302);
    expect(crossReplay.headers.location).toContain('github_error=expired_attempt');

    const googleMock = mockGoogleIdentity({
      sub: 'google-sub-9001',
      email: 'google-student@example.com',
    });
    const cbRes = await agent
      .get('/api/auth/google/callback')
      .query({ state: googleState, code: 'google-auth-code' });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toBe('/workspace');
    expect(googleMock.scopes.every((s) => s.isDone())).toBe(true);

    const created = database.findOAuthAccount('google-sub-9001', 'google');
    expect(created?.user.email).toBe('google-student@example.com');
    expect(created?.user.passwordHash).toBeNull();

    // Cannot disconnect the only sign-in method without a password
    const blockedDisconnect = await postWithCsrf(agent, '/api/auth/google/disconnect');
    expect(blockedDisconnect.status).toBe(409);

    // Link a GitHub account to the same user; now disconnecting Google succeeds without a password
    const ghLinkState = await startGitHubOAuth(agent, '/settings', 'link');
    const ghMock = mockGitHubIdentity({
      providerUserId: 90012,
      login: 'dual-linked-student',
      email: 'google-student@example.com',
    });
    const ghLinkCb = await completeGitHubOAuth(agent, ghLinkState, 'gh-link-code');
    expect(ghLinkCb.status).toBe(302);
    expect(ghLinkCb.headers.location).toContain('github=connected');
    expect(ghMock.scopes.every((s) => s.isDone())).toBe(true);

    const settingsRes = await agent.get('/api/settings/github');
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.googleOAuthConfigured).toBe(true);
    expect(settingsRes.body.googleAccount).toEqual({
      email: 'google-student@example.com',
      avatarUrl: 'https://lh3.googleusercontent.com/a/google-sub-9001',
    });
    expect(settingsRes.body.canDisconnectOAuth).toBe(true);

    const okDisconnect = await postWithCsrf(agent, '/api/auth/google/disconnect');
    expect(okDisconnect.status).toBe(200);
    expect(database.findOAuthAccount('google-sub-9001', 'google')).toBeUndefined();
    expect(database.findOAuthAccount('90012', 'github')).toBeDefined();
  });

  it('refuses Google sign-in when email_verified is false', async () => {
    const agent = request.agent(app);
    const startRes = await agent.get('/api/auth/google/start').set('Origin', origin);
    const googleState = new URL(startRes.headers.location as string).searchParams.get('state') as string;

    const googleMock = mockGoogleIdentity({
      sub: 'google-sub-unverified',
      email: 'unverified-google@example.com',
      emailVerified: false,
    });
    const cbRes = await agent
      .get('/api/auth/google/callback')
      .query({ state: googleState, code: 'google-unverified-code' });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toContain('google_error=unverified_email');
    expect(database.findOAuthAccount('google-sub-unverified', 'google')).toBeUndefined();
    expect(googleMock.scopes.every((s) => s.isDone())).toBe(true);
  });
});

describe('reliability and parser safety fixes', () => {
  it('handles regex metacharacters in workflow and compose YAML keys without crashing', async () => {
    const { analyzeRepositoryFiles } = await import('../server/analyzer.ts');
    const result = analyzeRepositoryFiles(
      [
        {
          path: '.github/workflows/ci.yml',
          size: 120,
          isBinary: false,
          content: [
            'name: CI',
            'on: push',
            'jobs:',
            '  "build[node+ts]":',
            '    runs-on: ubuntu-latest',
            '    steps:',
            '      - run: npm test',
          ].join('\n'),
        },
        {
          path: 'docker-compose.yml',
          size: 100,
          isBinary: false,
          content: [
            'services:',
            '  "api(v1)+db":',
            '    image: postgres:16',
          ].join('\n'),
        },
      ],
      'demo',
      'demo repo',
      false
    );

    expect(result.workflowJobs).toHaveLength(1);
    expect(result.workflowJobs[0].jobId).toBe('build[node+ts]');
    expect(result.deploymentUnits).toHaveLength(1);
    expect(result.deploymentUnits[0].name).toBe('api(v1)+db');
  });

  it('rejects oversized gzip payloads safely without OOM', async () => {
    const zlib = await import('node:zlib');
    const { downloadAndExtractGitHubRepo } = await import('../server/github.ts');
    // Create a highly compressible buffer exceeding MAX_DECOMPRESSED_BYTES (150 MB of zeros compresses to < 200 KB)
    const hugeZeroTar = Buffer.alloc(160 * 1024 * 1024, 0);
    const gz = zlib.gzipSync(hugeZeroTar);

    nock('https://codeload.github.com')
      .get('/test-owner/huge-repo/tar.gz/deadbeef')
      .reply(200, gz, { 'Content-Type': 'application/gzip' });

    await expect(
      downloadAndExtractGitHubRepo({
        owner: 'test-owner',
        name: 'huge-repo',
        fullName: 'test-owner/huge-repo',
        url: 'https://github.com/test-owner/huge-repo',
        description: '',
        defaultBranch: 'main',
        commitSha: 'deadbeef',
        stars: 0,
        isPrivate: false,
        sizeKb: 10,
      })
    ).rejects.toThrow(/safety limit/i);
  });

  it('does not persist orphan user chat messages when Gemini fails', async () => {
    const user = await insertTestUser('chat-failure-cleanup@example.com');
    const agent = request.agent(app);
    expect((await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: user.password,
    })).status).toBe(200);

    // Seed a quick analyzed repo via tar archive mock
    const tarHeader = Buffer.alloc(1536, 0);
    const name = 'owner-repo-abc/README.md';
    tarHeader.write(name, 0, 'utf8');
    const content = '# Demo\nHello world\n';
    tarHeader.write(content.length.toString(8).padStart(11, '0'), 124, 'ascii');
    tarHeader.write('0', 156, 'ascii');
    tarHeader.write(content, 512, 'utf8');
    const zlib = await import('node:zlib');
    const gz = zlib.gzipSync(tarHeader);

    nock('https://api.github.com')
      .get('/repos/chat-owner/chat-repo/installation')
      .reply(404)
      .get('/repos/chat-owner/chat-repo')
      .reply(200, { description: 'Demo', default_branch: 'main', stargazers_count: 1, private: false, size: 1 })
      .get('/repos/chat-owner/chat-repo/commits/main')
      .reply(200, { sha: 'abc1234' });
    nock('https://codeload.github.com')
      .get('/chat-owner/chat-repo/tar.gz/abc1234')
      .reply(200, gz);

    // Analyzing a new repository succeeds without a saved Gemini API key (basic static exploration)
    const analyzeRes = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/chat-owner/chat-repo',
    });
    expect(analyzeRes.status).toBe(200);
    const repoId = analyzeRes.body.repository.id as string;

    // Wait briefly for in-memory analysis to become ready
    for (let i = 0; i < 40; i += 1) {
      const check = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/analysis`);
      if (check.body.repository?.stage === 'ready') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const chatRes = await postWithCsrf(agent, '/api/chats', {
      repositoryId: repoId,
      title: 'Failure test chat',
    });
    expect(chatRes.status).toBe(201);
    const chatId = chatRes.body.chat.id as string;

    // Without a Gemini key (ALLOW_SERVER_KEY=false), posting a message fails with 503 and must NOT save an orphan message
    const failedMsg = await postWithCsrf(agent, `/api/chats/${encodeURIComponent(chatId)}/messages`, {
      question: 'Explain README.md',
      context: {},
    });
    expect(failedMsg.status).toBe(503);
    expect(database.getChatMessages(user.id, chatId, 50).messages).toHaveLength(0);

    // Clearing cache also evicts the in-memory repository record for this user
    const clearedRes = await postWithCsrf(agent, '/api/cache/clear');
    expect(clearedRes.status).toBe(200);
    expect(clearedRes.body.cleared).toBeGreaterThanOrEqual(1);
    const afterClear = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/analysis`);
    expect(afterClear.status).toBe(404);
  });

  it('requires DELETE confirmation and removes the authenticated account on DELETE /api/auth/account', async () => {
    const user = await insertTestUser('self-delete@example.com');
    const unauthAgent = request.agent(app);
    const unauthToken = await csrfToken(unauthAgent);
    const unauthRes = await unauthAgent
      .delete('/api/auth/account')
      .set('Origin', origin)
      .set('X-CSRF-Token', unauthToken)
      .send({ confirm: 'DELETE' });
    expect(unauthRes.status).toBe(401);

    const agent = request.agent(app);
    const loginRes = await postWithCsrf(agent, '/api/auth/login', {
      email: user.email,
      password: user.password,
    });
    expect(loginRes.status).toBe(200);

    const badConfirmCsrf = await csrfToken(agent);
    const badConfirmRes = await agent
      .delete('/api/auth/account')
      .set('Origin', origin)
      .set('X-CSRF-Token', badConfirmCsrf)
      .send({ confirm: 'nope' });
    expect(badConfirmRes.status).toBe(400);
    expect(database.findUserById(user.id)).toBeDefined();

    const deleteCsrf = await csrfToken(agent);
    const deleteRes = await agent
      .delete('/api/auth/account')
      .set('Origin', origin)
      .set('X-CSRF-Token', deleteCsrf)
      .send({ confirm: 'DELETE' });
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body).toEqual({ ok: true });
    expect(database.findUserById(user.id)).toBeUndefined();

    const meAfter = await agent.get('/api/auth/me');
    expect(meAfter.status).toBe(401);
  });

  it('serves indexed /trace, module drill-down diagrams, and ready-state SSE events for an analyzed repository', async () => {
    const user = await insertTestUser('trace-sse@example.com');
    const agent = request.agent(app);
    const loginRes = await postWithCsrf(agent, '/api/auth/login', { email: user.email, password: user.password });
    expect(loginRes.status).toBe(200);

    const tarEntries = [
      {
        name: 'repo-cafebabe/src/index.ts',
        content: 'import { greetStudent } from "./services/greeter";\nexport function main() { return greetStudent("ok"); }\n',
      },
      {
        name: 'repo-cafebabe/src/services/greeter.ts',
        content: 'export function greetStudent(name: string) { return `hi ${name}`; }\n',
      },
    ];
    const tarChunks: Buffer[] = [];
    for (const entry of tarEntries) {
      const header = Buffer.alloc(512, 0);
      header.write(entry.name, 0, 'utf8');
      header.write(entry.content.length.toString(8).padStart(11, '0'), 124, 'ascii');
      header.write('0', 156, 'ascii');
      const body = Buffer.alloc(512, 0);
      body.write(entry.content, 0, 'utf8');
      tarChunks.push(header, body);
    }
    tarChunks.push(Buffer.alloc(1024, 0));
    const zlib = await import('node:zlib');
    const gz = zlib.gzipSync(Buffer.concat(tarChunks));
    nock('https://api.github.com')
      .get('/repos/trace-owner/trace-repo/installation')
      .reply(404)
      .get('/repos/trace-owner/trace-repo')
      .reply(200, { description: 'Trace demo', default_branch: 'main', stargazers_count: 1, private: false, size: 1 })
      .get('/repos/trace-owner/trace-repo/commits/main')
      .reply(200, { sha: 'cafebabe' });
    nock('https://codeload.github.com')
      .get('/trace-owner/trace-repo/tar.gz/cafebabe')
      .reply(200, gz);

    const saveTraceKeyCsrf = await csrfToken(agent);
    expect(
      (
        await agent
          .put('/api/settings/keys/gemini')
          .set('Origin', origin)
          .set('X-CSRF-Token', saveTraceKeyCsrf)
          .send({ value: 'AIzaTestTraceKey123456', model: 'gemini-2.5-flash' })
      ).status
    ).toBe(200);

    const analyzeRes = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/trace-owner/trace-repo',
    });
    expect(analyzeRes.body.error).toBeUndefined();
    expect(analyzeRes.status).toBe(200);
    const repoId = analyzeRes.body.repository.id as string;

    let ready = false;
    for (let i = 0; i < 30; i += 1) {
      const check = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/analysis`);
      if (check.body.repository?.stage === 'ready') {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(ready).toBe(true);

    const traceRes = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/trace`).query({ q: 'greetStudent' });
    expect(traceRes.status).toBe(200);
    expect(traceRes.body.match?.file_path).toBe('src/services/greeter.ts');

    const archRes = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/diagrams/system_architecture`);
    expect(archRes.status).toBe(200);
    const moduleNode = (archRes.body.diagram?.nodes as Array<{ id: string }>).find((n) => n.id.startsWith('mod:'));
    expect(moduleNode).toBeDefined();

    const drillRes = await agent.get(
      `/api/repositories/${encodeURIComponent(repoId)}/diagrams/system_architecture/modules/${encodeURIComponent(moduleNode!.id)}`
    );
    expect(drillRes.status).toBe(200);
    expect(drillRes.body.diagram?.available).toBe(true);

    const missingDrill = await agent.get(
      `/api/repositories/${encodeURIComponent(repoId)}/diagrams/system_architecture/modules/mod:unknown`
    );
    expect(missingDrill.status).toBe(404);

    const sseRes = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/events`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.text).toContain('"stage":"ready"');

    // Remove the Gemini key before verifying interview 503 no-orphan behavior
    const delTraceKeyCsrf = await csrfToken(agent);
    expect(
      (
        await agent
          .delete('/api/settings/keys/gemini')
          .set('Origin', origin)
          .set('X-CSRF-Token', delTraceKeyCsrf)
      ).status
    ).toBe(200);

    // Interview mode fails cleanly with 503 when Gemini key is unavailable and does not create orphan chats
    const beforeChats = database.listChatsForRepository(user.id, repoId).length;
    const interviewFailRes = await postWithCsrf(agent, '/api/interviews', {
      repositoryId: repoId,
      focus: 'architecture',
      level: 'mid',
      maxQuestions: 5,
    });
    expect(interviewFailRes.status).toBe(503);
    expect(database.listChatsForRepository(user.id, repoId).length).toBe(beforeChats);

    // Code Wiki TOC & 0-token static chapter retrieval
    const wikiTocRes = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/wiki`);
    expect(wikiTocRes.status).toBe(200);
    expect(Array.isArray(wikiTocRes.body.chapters)).toBe(true);
    expect(wikiTocRes.body.chapters.some((c: { id: string }) => c.id === 'overview')).toBe(true);

    const wikiOverviewRes = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/wiki/overview`);
    expect(wikiOverviewRes.status).toBe(200);
    expect(wikiOverviewRes.body.page?.generatedBy).toBe('static');
    expect(wikiOverviewRes.body.page?.markdown).toContain('Architecture Overview');

    const wikiMissingRes = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/wiki/does-not-exist`);
    expect(wikiMissingRes.status).toBe(404);
  });

  it('exempts only the verified admin email from free-plan limits', async () => {
    const { isUnlimitedUser } = await import('../server/admin.ts');
    const adminEmail = 'pranathireddy1977@gmail.com';

    // Password sign-ups never prove email ownership, so the admin address alone is not enough.
    const unverified = await insertTestUser(adminEmail);
    expect(isUnlimitedUser({ id: unverified.id, email: adminEmail })).toBe(false);
    expect(database.deleteUserAccount(unverified.id)).toBe(true);

    const verifiedId = crypto.randomUUID();
    expect(
      database.createOAuthUser(
        { id: verifiedId, email: adminEmail, name: 'Admin', role: 'Student', emailVerifiedAt: Date.now() },
        { id: crypto.randomUUID(), provider: 'google', providerUserId: 'g-admin-1', providerLogin: 'admin', avatarUrl: null, now: Date.now() }
      )
    ).toBe('created');
    expect(isUnlimitedUser({ id: verifiedId, email: adminEmail })).toBe(true);

    // A user with a different primary email who linked Google OAuth for the admin email is also recognized as admin.
    const linkedUser = await insertTestUser('primary-other@example.com');
    expect(
      database.linkOAuthAccount({
        id: crypto.randomUUID(),
        userId: linkedUser.id,
        provider: 'google',
        providerUserId: 'g-admin-linked',
        providerLogin: adminEmail,
        avatarUrl: null,
        now: Date.now(),
      })
    ).toBe(true);
    expect(isUnlimitedUser({ id: linkedUser.id, email: linkedUser.email })).toBe(true);

    const other = await insertTestUser('not-admin@example.com');
    expect(isUnlimitedUser({ id: other.id, email: other.email })).toBe(false);
  });

  it('enforces the 1-free-custom-repository limit per user while allowing re-analysis of the same repo', async () => {
    const user = await insertTestUser('free-limit@example.com');
    const agent = request.agent(app);
    const loginRes = await postWithCsrf(agent, '/api/auth/login', { email: user.email, password: user.password });
    expect(loginRes.status).toBe(200);

    const initialRepos = await agent.get('/api/repositories');
    expect(initialRepos.status).toBe(200);
    expect(initialRepos.body.repoLimit).toEqual({ used: 0, limit: 1, reached: false });

    const saveKeyCsrf = await csrfToken(agent);
    expect(
      (
        await agent
          .put('/api/settings/keys/gemini')
          .set('Origin', origin)
          .set('X-CSRF-Token', saveKeyCsrf)
          .send({ value: 'AIzaTestLimitKey123456', model: 'gemini-2.5-flash' })
      ).status
    ).toBe(200);

    const header = Buffer.alloc(512, 0);
    const content = 'export const ok = true;\n';
    header.write('repo-one/index.ts', 0, 'utf8');
    header.write(content.length.toString(8).padStart(11, '0'), 124, 'ascii');
    header.write('0', 156, 'ascii');
    const body = Buffer.alloc(512, 0);
    body.write(content, 0, 'utf8');
    const zlib = await import('node:zlib');
    const gz = zlib.gzipSync(Buffer.concat([header, body, Buffer.alloc(1024, 0)]));
    nock('https://api.github.com')
      .get('/repos/limit-owner/repo-one/installation')
      .times(2)
      .reply(404)
      .get('/repos/limit-owner/repo-one')
      .times(2)
      .reply(200, { description: 'Repo One', default_branch: 'main', stargazers_count: 1, private: false, size: 1 })
      .get('/repos/limit-owner/repo-one/commits/main')
      .times(2)
      .reply(200, { sha: '1111aaa' });
    nock('https://codeload.github.com')
      .get('/limit-owner/repo-one/tar.gz/1111aaa')
      .times(2)
      .reply(200, gz);

    const firstRes = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/limit-owner/repo-one',
    });
    expect(firstRes.status).toBe(200);
    const repoOneId = firstRes.body.repository.id as string;

    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      const check = await agent.get(`/api/repositories/${encodeURIComponent(repoOneId)}/analysis`);
      if (check.body.repository?.stage === 'ready') {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(ready).toBe(true);

    const afterFirstRepos = await agent.get('/api/repositories');
    expect(afterFirstRepos.body.repoLimit).toEqual({ used: 1, limit: 1, reached: true });

    // A second distinct custom repository is rejected with 403
    const secondBlocked = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/limit-owner/repo-two',
    });
    expect(secondBlocked.status).toBe(403);
    expect(secondBlocked.body.code).toBe('FREE_REPO_LIMIT_REACHED');

    // Clearing repository cache must not bypass the 1-free-repo limit for a different repo
    const clearRes = await postWithCsrf(agent, '/api/cache/clear', {});
    expect(clearRes.status).toBe(200);
    const secondAfterClear = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/limit-owner/repo-two',
    });
    expect(secondAfterClear.status).toBe(403);
    expect(secondAfterClear.body.code).toBe('FREE_REPO_LIMIT_REACHED');

    // Re-analyzing the user's already-owned repository remains allowed
    const reanalyzeSame = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/limit-owner/repo-one',
      forceRefresh: true,
    });
    expect(reanalyzeSame.status).toBe(200);
  });

  it('requires user Gemini key for stateless interview Q&A and stores zero chat rows', async () => {
    const user = await insertTestUser('interview-qa@example.com');
    const agent = request.agent(app);
    const loginRes = await postWithCsrf(agent, '/api/auth/login', { email: user.email, password: user.password });
    expect(loginRes.status).toBe(200);

    const header = Buffer.alloc(512, 0);
    const content = 'export function bootServer() { return "ready"; }\n';
    header.write('qa-repo/src/server.ts', 0, 'utf8');
    header.write(content.length.toString(8).padStart(11, '0'), 124, 'ascii');
    header.write('0', 156, 'ascii');
    const body = Buffer.alloc(512, 0);
    body.write(content, 0, 'utf8');
    const zlib = await import('node:zlib');
    const gz = zlib.gzipSync(Buffer.concat([header, body, Buffer.alloc(1024, 0)]));

    nock('https://api.github.com')
      .get('/repos/qa-owner/qa-repo/installation')
      .reply(404)
      .get('/repos/qa-owner/qa-repo')
      .reply(200, { description: 'QA Demo', default_branch: 'main', stargazers_count: 1, private: false, size: 1 })
      .get('/repos/qa-owner/qa-repo/commits/main')
      .reply(200, { sha: 'qa12345' });
    nock('https://codeload.github.com')
      .get('/qa-owner/qa-repo/tar.gz/qa12345')
      .reply(200, gz);

    const saveKeyCsrf = await csrfToken(agent);
    expect(
      (
        await agent
          .put('/api/settings/keys/gemini')
          .set('Origin', origin)
          .set('X-CSRF-Token', saveKeyCsrf)
          .send({ value: 'AIzaTestInterviewQAKey1234', model: 'gemini-2.5-flash' })
      ).status
    ).toBe(200);

    const analyzeRes = await postWithCsrf(agent, '/api/repositories/analyze', {
      url: 'https://github.com/qa-owner/qa-repo',
    });
    expect(analyzeRes.status).toBe(200);
    const repoId = analyzeRes.body.repository.id as string;

    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      const check = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/analysis`);
      if (check.body.repository?.stage === 'ready') {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(ready).toBe(true);

    // Mock Gemini fetch response and confirm stateless answer creates zero DB chat rows
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (rawUrl.includes('generativelanguage.googleapis.com')) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      {
                        text: JSON.stringify({
                          answerMarkdown: 'The entry point is `src/server.ts` via `bootServer()`.',
                          confidenceSummary: 'grounded',
                        }),
                      },
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return originalFetch(input, init);
      })
    );

    try {
      const qaRes = await postWithCsrf(
        agent,
        `/api/repositories/${encodeURIComponent(repoId)}/interview-qa/answer`,
        { question: 'What is the entry point, and what happens on startup?', context: {} }
      );
      expect(qaRes.status).toBe(200);
      expect(qaRes.body.answer).toContain('bootServer');
      expect(database.listChatsForRepository(user.id, repoId)).toHaveLength(0);

      // Starting a mock interview stores it in mock-test history separately from Tutor Chat history
      const mockStart = await postWithCsrf(agent, '/api/interviews', {
        repositoryId: repoId,
        focus: 'auth_and_security',
        level: 'mid',
        maxQuestions: 3,
      });
      expect(mockStart.status).toBe(201);
      expect(mockStart.body.session.focus).toBe('auth_and_security');
      const mockHistory = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/interviews`);
      expect(mockHistory.status).toBe(200);
      expect(mockHistory.body.sessions).toHaveLength(1);
      expect(mockHistory.body.sessions[0].chatId).toBe(mockStart.body.session.chatId);

      // Ending and grading with 0 user answers returns a deterministic 0/10 scorecard without calling Gemini
      const zeroGrade = await postWithCsrf(
        agent,
        `/api/interviews/${encodeURIComponent(mockStart.body.session.chatId)}/grade`,
        {}
      );
      expect(zeroGrade.status).toBe(200);
      expect(zeroGrade.body.modelUsed).toBe('none');
      expect(zeroGrade.body.scorecard.overallScore).toBe(0);
      expect(zeroGrade.body.scorecard.strengths).toEqual([]);
      expect(zeroGrade.body.scorecard.criteria.every((c: { score: number }) => c.score === 0)).toBe(true);

      const tutorChats = await agent.get(`/api/repositories/${encodeURIComponent(repoId)}/chats`);
      expect(tutorChats.status).toBe(200);
      expect(tutorChats.body.chats).toHaveLength(0);

      // Starting a 2nd mock interview is blocked by the 1-free-mock-test cap, even after deleting the 1st test
      const secondMock = await postWithCsrf(agent, '/api/interviews', {
        repositoryId: repoId,
        focus: 'mixed',
        level: 'mid',
        maxQuestions: 3,
      });
      expect(secondMock.status).toBe(403);
      expect(secondMock.body.code).toBe('FREE_MOCK_TEST_LIMIT_REACHED');

      const delChatCsrf = await csrfToken(agent);
      expect(
        (
          await agent
            .delete(`/api/chats/${encodeURIComponent(mockStart.body.session.chatId)}`)
            .set('Origin', origin)
            .set('X-CSRF-Token', delChatCsrf)
        ).status
      ).toBe(200);

      const afterDeleteMock = await postWithCsrf(agent, '/api/interviews', {
        repositoryId: repoId,
        focus: 'mixed',
        level: 'mid',
        maxQuestions: 3,
      });
      expect(afterDeleteMock.status).toBe(403);
      expect(afterDeleteMock.body.code).toBe('FREE_MOCK_TEST_LIMIT_REACHED');
    } finally {
      vi.unstubAllGlobals();
    }

    // Deleting user's Gemini key blocks further interview Q&A generation with 503
    const delKeyCsrf = await csrfToken(agent);
    expect(
      (
        await agent
          .delete('/api/settings/keys/gemini')
          .set('Origin', origin)
          .set('X-CSRF-Token', delKeyCsrf)
      ).status
    ).toBe(200);

    const blockedQa = await postWithCsrf(
      agent,
      `/api/repositories/${encodeURIComponent(repoId)}/interview-qa/answer`,
      { question: 'Explain the folder structure.', context: {} }
    );
    expect(blockedQa.status).toBe(503);
    expect(blockedQa.body.code).toBe('GEMINI_KEY_REQUIRED');
  });

  it('rejects script tags in signup name, requires 13+ age confirmation, and disallows self-assigned admin role', async () => {
    const agent = request.agent(app);
    const underageSignup = await postWithCsrf(agent, '/api/auth/signup', {
      name: 'Young User',
      email: 'underage@example.com',
      password: 'Valid-Password-1234!',
      role: 'Student',
    });
    expect(underageSignup.status).toBe(400);

    const scriptSignup = await postWithCsrf(agent, '/api/auth/signup', {
      name: '<script>alert(1)</script>',
      email: 'xss-name@example.com',
      password: 'Valid-Password-1234!',
      role: 'Student',
      ageConfirmed: true,
    });
    expect(scriptSignup.status).toBe(400);

    const adminSignup = await postWithCsrf(agent, '/api/auth/signup', {
      name: 'Sneaky User',
      email: 'admin-attempt@example.com',
      password: 'Valid-Password-1234!',
      role: 'admin',
      ageConfirmed: true,
    });
    expect(adminSignup.status).toBe(400);

    const badSignup = await postWithCsrf(agent, '/api/auth/signup', {
      name: 'Bad Email',
      email: 'a@b.c',
      password: 'Valid-Password-1234!',
      role: 'Student',
      ageConfirmed: true,
    });
    expect(badSignup.status).toBe(400);

    for (const badEmail of ['a@b.c', 'bad..dot@example.com', 'user@-bad.com', 'user@123.456']) {
      const badLogin = await postWithCsrf(agent, '/api/auth/login', {
        email: badEmail,
        password: 'Valid-Password-1234!',
      });
      expect(badLogin.status).toBe(400);
    }
  });

  it('hydrates users, preferences, and chats from Supabase PostgREST on cold start', async () => {
    const now = Date.now();
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith('https://mock-supabase.invalid/rest/v1/')) {
          const table = url.split('/rest/v1/')[1].split('?')[0];
          const mockRows: Record<string, unknown[]> = {
            users: [
              {
                id: 'supa-user-1',
                email: 'hydrated@example.com',
                name: 'Hydrated User',
                role: 'Student',
                email_verified_at: null,
                password_hash: 'hash',
                created_at: now,
                updated_at: now,
                failed_logins: 0,
                locked_until: null,
                deleted_at: null,
              },
            ],
            user_preferences: [
              {
                user_id: 'supa-user-1',
                editor_font_size: 15,
                default_diagram_type: 'data_flow',
                show_minimap: 0,
                chat_retention_days: 30,
                updated_at: now,
              },
            ],
            chats: [
              {
                id: 'supa-chat-1',
                user_id: 'supa-user-1',
                repository_id: 'dietrichgebert__ponytail',
                title: 'Restored Chat',
                created_at: now,
                updated_at: now,
              },
            ],
          };
          return new Response(JSON.stringify(mockRows[table] ?? []), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return originalFetch(input, init);
      })
    );

    try {
      await database.hydrateDatabaseFromSupabase({
        supabaseUrl: 'https://mock-supabase.invalid',
        serviceRoleKey: 'mock-service-role-key',
      });
      const restoredUser = database.findUserByEmail('hydrated@example.com');
      expect(restoredUser?.id).toBe('supa-user-1');
      expect(database.getUserPreferences('supa-user-1').editorFontSize).toBe(15);
      expect(database.getChat('supa-user-1', 'supa-chat-1')?.title).toBe('Restored Chat');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

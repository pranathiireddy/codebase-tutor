import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  clearRepositoryCache,
  getAnalyzedRepo,
  getRepoStoreStats,
  getRepositoryRecord,
  listRepositories,
  PONYTAIL_REPO_ID,
  PONYTAIL_REPO_URL,
  startRepositoryAnalysis,
  subscribeRepositoryEvents,
} from './repoStore.ts';
import { verifyGitHubToken } from './github.ts';
import {
  generateGroundedExplanation,
  generateGroundedExplanationStream,
  generateInterviewScorecard,
  generateInterviewTurn,
  generateSpeechAudio,
  getGeminiQuotaStatus,
  isServerGeminiKeyRejected,
  verifyGeminiApiKey,
} from './gemini.ts';
import { config } from './config.ts';
import { buildTraceIndex, type TraceMatch } from './analyzer.ts';
import { applyElkLayout, buildModuleDrilldownDiagram } from './diagrams.ts';
import { buildWikiToc, generateAiWikiChapter, getWikiChapter } from './wiki.ts';
import {
  consumeGeminiDailyQuota,
  countOAuthAccountsForUser,
  createSession,
  changePasswordAndRotateSession,
  clearFailedLogins,
  clearChats,
  completeInterviewSession,
  completeTourStep,
  createChat,
  createInterviewSession,
  createOAuthState,
  createOAuthUser,
  consumeOAuthState,
  deleteChat,
  deleteUserAccount,
  findOAuthAccount,
  getOAuthAccountForUser,
  getAllChatMessages,
  getChat,
  getChatMessages,
  getChatPromptHistory,
  getUserPreferences,
  findUserByEmail,
  findUserById,
  getUserApiKey,
  getMockTestsUsed,
  incrementMockTestsUsed,
  listUserApiKeys,
  saveUserApiKey,
  markUserApiKeyUsed,
  updateUserApiKeyModel,
  deleteUserApiKey,
  insertUser,
  listChatsForRepository,
  listExploredItems,
  listInterviewSessionsForRepository,
  listTourProgress,
  listActiveSessions,
  listGithubAppInstallations,
  listPublicRepositoryIds,
  markExploredItem,
  recordAuditEvent,
  recordFailedLogin,
  refreshOAuthAccount,
  refundGeminiDailyQuota,
  linkOAuthAccount,
  unlinkOAuthAccount,
  renameChat,
  revokeAllSessions,
  revokeSession,
  getGeminiDailyUsage,
  getInterviewSessionByChatId,
  saveChatExchange,
  saveChatMessage,
  saveUserPreferences,
  updateInterviewSessionProgress,
  type OAuthProvider,
  type UserApiKeyProvider,
  type ChatMessageRecord,
} from './db/index.ts';
import {
  clearSessionCookie,
  clearGitHubAppStateCookie,
  clearGitHubOAuthStateCookie,
  clearGoogleOAuthStateCookie,
  createSessionCredentials,
  csrfProtection,
  getAuthContext,
  hashPassword,
  LOGIN_LOCK_DURATION_MS,
  LOGIN_LOCK_THRESHOLD,
  loginAccountRateLimiter,
  loginIpRateLimiter,
  optionalAuth,
  requireAuth,
  setSessionCookie,
  setGitHubAppStateCookie,
  setGitHubOAuthStateCookie,
  setGoogleOAuthStateCookie,
  GITHUB_APP_STATE_COOKIE_NAME,
  GITHUB_OAUTH_STATE_COOKIE_NAME,
  GOOGLE_OAUTH_STATE_COOKIE_NAME,
  GITHUB_OAUTH_STATE_TTL_MS,
  SESSION_IDLE_TIMEOUT_MS,
  signupRateLimiter,
  validatePassword,
  verifyDummyPassword,
  verifyPassword,
} from './auth.ts';
import {
  formatInterviewFocusLabel,
  MOCK_INTERVIEW_FOCUS_OPTIONS,
  type ChatCitation,
  type ChatContext,
  type DiagramType,
  type InterviewFocus,
  type InterviewLevel,
  type UserProfile,
} from '../src/types/codebase.ts';
import { getGitHubAuthorizationUrl, fetchGitHubIdentity, GitHubOAuthError } from './githubOAuth.ts';
import { getGoogleAuthorizationUrl, fetchGoogleIdentity, GoogleOAuthError } from './googleOAuth.ts';
import { decryptSecret, decryptUserApiKey, encryptSecret, encryptUserApiKey } from './secretCrypto.ts';
import { redactErrorFields, redactSecrets } from './redaction.ts';
import {
  getGitHubAppInstallUrl,
  getGitHubAppTokenForRepository,
  GitHubAppError,
  removeGitHubAppInstallation,
  storeGitHubAppInstallation,
} from './githubApp.ts';
import { parseGitHubUrl } from './github.ts';
import { isUnlimitedUser } from './admin.ts';

const DIAGRAM_TYPES = [
  'system_architecture',
  'data_flow',
  'sequence',
  'cicd_pipeline',
  'deployment',
  'class_diagram',
] as const;

const chatContextSchema = z
  .object({
    selectedFilePath: z.string().max(512).optional(),
    selectedSymbolId: z.string().max(256).optional(),
    selectedSymbolName: z.string().max(256).optional(),
    selectedCodeRange: z
      .object({
        start_line: z.number().int().positive(),
        end_line: z.number().int().positive(),
      })
      .optional(),
    selectedDiagramType: z.enum(DIAGRAM_TYPES).optional(),
    selectedNodeId: z.string().max(256).optional(),
    selectedNodeName: z.string().max(256).optional(),
    selectedEdgeId: z.string().max(256).optional(),
    attachedCode: z
      .object({
        file_path: z.string().max(512),
        start_line: z.number().int().positive(),
        end_line: z.number().int().positive(),
        code: z.string().max(400_000),
        symbol_name: z.string().max(256).optional(),
      })
      .optional(),
  })
  .strict();

const userPreferencesSchema = z.object({
  editorFontSize: z.union([z.literal(12), z.literal(13), z.literal(14), z.literal(15)]),
  defaultDiagramType: z.enum(DIAGRAM_TYPES),
  showMinimap: z.boolean(),
  chatRetentionDays: z.number().int().min(0).max(3650),
});

function serializeChatMessage(message: ChatMessageRecord) {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    contextLabel: message.contextLabel ?? undefined,
    citations: message.citationsJson ? (JSON.parse(message.citationsJson) as ChatCitation[]) : undefined,
    confidenceSummary: message.confidenceJson
      ? (JSON.parse(message.confidenceJson) as 'verified' | 'partial' | 'unknown')
      : undefined,
    timestamp: new Date(message.createdAt).toISOString(),
  };
}

export function createApp(): express.Express {
  const app = express();
  if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
  }
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    next();
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = req.get('X-Request-Id')?.slice(0, 64) || crypto.randomUUID();
    const startedAt = Date.now();
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      if (process.env.NODE_ENV === 'test' || req.path === '/api/health') return;
      if (!req.path.startsWith('/api')) return;
      const entry = {
        level: res.statusCode >= 500 ? 'error' : 'info',
        requestId,
        method: req.method,
        path: redactSecrets(req.path),
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      };
      console.log(JSON.stringify(entry));
    });
    next();
  });
  app.use((_req: Request, res: Response, next: NextFunction) => {
    const sendJson = res.json.bind(res);
    res.json = ((body: unknown) => sendJson(redactErrorFields(body))) as Response['json'];
    next();
  });
  app.use(express.json({ limit: config.jsonBodyLimitBytes }));
  app.use(cookieParser());
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('Origin');
    if (!origin) {
      next();
      return;
    }
    if (!config.allowedOrigins.includes(origin)) {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        res.status(403).json({ error: 'Origin is not allowed.' });
        return;
      }
      next();
      return;
    }

    res.vary('Origin');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-Csrf-Token'
    );
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
  app.use(csrfProtection);

  function getRequestUser(res: Response): UserProfile | undefined {
    return getAuthContext(res)?.user;
  }

  function audit(
    req: Request,
    event: string,
    userId?: string | null,
    detail?: Record<string, unknown>
  ): void {
    recordAuditEvent({
      id: crypto.randomUUID(),
      userId,
      event,
      ip: req.ip || null,
      userAgent: req.get('User-Agent') ?? null,
      createdAt: Date.now(),
      detail,
    });
  }

  function reserveServerKeyRequest(userId: string, hasUserKey: boolean, unlimited = false): boolean {
    if (hasUserKey || unlimited || !config.allowServerKey) return true;
    const today = new Date().toISOString().slice(0, 10);
    return consumeGeminiDailyQuota(userId, today, config.serverKeyDailyCap);
  }

  function refundServerKeyRequest(userId: string, hasUserKey: boolean): void {
    if (hasUserKey || !config.allowServerKey) return;
    const today = new Date().toISOString().slice(0, 10);
    refundGeminiDailyQuota(userId, today);
  }

  function createHttpError(status: number, message: string): Error & { status: number } {
    return Object.assign(new Error(message), { status });
  }

  function decryptStoredUserKey(record: NonNullable<ReturnType<typeof getUserApiKey>>): string {
    if (!config.encryptionConfigured) {
      throw createHttpError(503, 'Credential encryption is not configured on the server (set APP_ENCRYPTION_KEY).');
    }
    try {
      return decryptUserApiKey(record);
    } catch {
      throw createHttpError(
        422,
        'Your saved credential could not be decrypted with the current APP_ENCRYPTION_KEY. Re-save it in Settings.'
      );
    }
  }

  function tryDecryptStoredUserKey(
    record: ReturnType<typeof getUserApiKey>
  ): { value?: string; undecryptable: boolean } {
    if (!record) return { undecryptable: false };
    if (!config.encryptionConfigured) return { undecryptable: true };
    try {
      return { value: decryptUserApiKey(record), undecryptable: false };
    } catch {
      return { undecryptable: true };
    }
  }

  function getUserKey(userId: string, provider: UserApiKeyProvider): string | undefined {
    const record = getUserApiKey(userId, provider);
    if (!record) return undefined;
    const decoded = tryDecryptStoredUserKey(record);
    if (!decoded.value) return undefined;
    markUserApiKeyUsed(userId, provider, Date.now());
    return decoded.value;
  }

  const githubStartLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many GitHub sign-in attempts. Try again later.' },
  });
  const analyzeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (_req, res) => `analyze:${getRequestUser(res)?.id ?? 'anonymous'}`,
    skip: (_req, res) => isUnlimitedUser(getRequestUser(res)),
    message: { error: 'Too many repository analysis requests. Please wait a few minutes.' },
  });
  const aiAndKeyLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (_req, res) => `ai:${getRequestUser(res)?.id ?? 'anonymous'}`,
    skip: (_req, res) => isUnlimitedUser(getRequestUser(res)),
    message: { error: 'Too many AI or credential test requests. Please slow down.' },
  });
  // Synchronous per-user reservation prevents concurrent analyze requests from bypassing FREE_CUSTOM_REPO_LIMIT.
  const pendingAnalyzeReposByUser = new Map<string, Set<string>>();
  const FREE_MOCK_TEST_LIMIT = 1;
  const pendingMockInterviewByUser = new Set<string>();
  const githubCallbackLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many GitHub sign-in attempts. Try again later.' },
  });

  function parseRelativeRedirect(value: unknown, fallback: string): string | undefined {
    if (value === undefined) return fallback;
    if (
      typeof value !== 'string' ||
      value.length > 2048 ||
      !value.startsWith('/') ||
      value.startsWith('//') ||
      value.includes('\\') ||
      /[\u0000-\u001f]/.test(value)
    ) {
      return undefined;
    }
    try {
      const url = new URL(value, 'https://codebase-tutor.invalid');
      if (url.origin !== 'https://codebase-tutor.invalid') return undefined;
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return undefined;
    }
  }

  function addRedirectResult(path: string, name: string, value: string): string {
    const url = new URL(path, 'https://codebase-tutor.invalid');
    url.searchParams.set(name, value);
    return `${url.pathname}${url.search}${url.hash}`;
  }

  function compareStateValues(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
  }

  function hashOAuthState(state: string): string {
    return crypto.createHash('sha256').update(state).digest('hex');
  }

  function completeOAuthLogin(
    req: Request,
    res: Response,
    provider: OAuthProvider,
    user: { id: string; email: string; name: string; role: string },
    redirectAfter: string
  ): void {
    const { token, session } = createSessionCredentials(user.id, req);
    createSession(session);
    setSessionCookie(res, token);
    clearFailedLogins(user.id, session.now);
    audit(req, `${provider}_login_success`, user.id);
    res.redirect(redirectAfter);
  }

  const oauthProviders = {
    github: {
      label: 'GitHub',
      isConfigured: () => config.githubOAuthConfigured,
      cookieName: GITHUB_OAUTH_STATE_COOKIE_NAME,
      setStateCookie: setGitHubOAuthStateCookie,
      clearStateCookie: clearGitHubOAuthStateCookie,
      getAuthorizationUrl: getGitHubAuthorizationUrl,
      fetchIdentity: fetchGitHubIdentity,
      isProviderError: (error: unknown): error is GitHubOAuthError => error instanceof GitHubOAuthError,
      errorQueryParam: 'github_error',
      connectedQueryParam: 'github',
    },
    google: {
      label: 'Google',
      isConfigured: () => config.googleOAuthConfigured,
      cookieName: GOOGLE_OAUTH_STATE_COOKIE_NAME,
      setStateCookie: setGoogleOAuthStateCookie,
      clearStateCookie: clearGoogleOAuthStateCookie,
      getAuthorizationUrl: getGoogleAuthorizationUrl,
      fetchIdentity: fetchGoogleIdentity,
      isProviderError: (error: unknown): error is GoogleOAuthError => error instanceof GoogleOAuthError,
      errorQueryParam: 'google_error',
      connectedQueryParam: 'google',
    },
  } as const;

  function registerOAuthRoutes(provider: OAuthProvider): void {
    const spec = oauthProviders[provider];

    app.get(`/api/auth/${provider}/config`, (_req: Request, res: Response) => {
      res.json({ enabled: spec.isConfigured() });
    });

    app.get(`/api/auth/${provider}/start`, githubStartLimiter, optionalAuth, (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      const secPurpose = `${req.get('Sec-Purpose') ?? ''} ${req.get('Purpose') ?? ''}`.toLowerCase();
      if (secPurpose.includes('prefetch') || secPurpose.includes('prerender')) {
        res.status(204).end();
        return;
      }
      const rawPurpose = req.query.purpose;
      if (rawPurpose !== undefined && rawPurpose !== 'login') {
        res.status(400).json({ error: `${spec.label} account linking must be started by an authenticated request.` });
        return;
      }
      const auth = getAuthContext(res);
      if (!spec.isConfigured()) {
        res.status(503).json({ error: `${spec.label} sign-in is not configured.` });
        return;
      }
      const configuredRedirectUri =
        provider === 'google' ? config.googleRedirectUri : config.githubRedirectUri;
      if (config.nodeEnv !== 'test' && configuredRedirectUri) {
        try {
          const callbackOrigin = new URL(configuredRedirectUri);
          const reqHost = req.get('host');
          if (reqHost && reqHost.toLowerCase() !== callbackOrigin.host.toLowerCase()) {
            const canonicalStart = `${callbackOrigin.origin}${req.originalUrl}`;
            if (req.query.mode === 'json') {
              res.json({ authorizationUrl: canonicalStart });
            } else {
              res.redirect(canonicalStart);
            }
            return;
          }
        } catch {
          // ignore malformed redirect URI here; getAuthorizationUrl handles validation
        }
      }
      const redirectAfter = parseRelativeRedirect(req.query.redirect_after, '/');
      if (!redirectAfter) {
        res.status(400).json({ error: 'The redirect must be a relative path.' });
        return;
      }

      const state = crypto.randomBytes(32).toString('base64url');
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const now = Date.now();
      const authorizationUrl = spec.getAuthorizationUrl(state, challenge);
      createOAuthState({
        stateHash: hashOAuthState(state),
        codeVerifierEnc: encryptSecret(verifier),
        provider,
        purpose: 'login',
        userId: null,
        redirectAfter,
        createdAt: now,
        expiresAt: now + GITHUB_OAUTH_STATE_TTL_MS,
        usedAt: null,
      });
      spec.setStateCookie(res, state);
      audit(req, `${provider}_login_start`, auth?.user.id ?? null);
      if (req.query.mode === 'json') {
        res.json({ authorizationUrl });
        return;
      }
      res.redirect(authorizationUrl);
    });

    app.post(
      `/api/auth/${provider}/link/start`,
      githubStartLimiter,
      requireAuth,
      (req: Request, res: Response) => {
        const auth = getAuthContext(res)!;
        if (!spec.isConfigured()) {
          res.status(503).json({ error: `${spec.label} sign-in is not configured.` });
          return;
        }
        const redirectAfter = parseRelativeRedirect(
          (req.body as { redirectAfter?: unknown })?.redirectAfter,
          '/settings'
        );
        if (!redirectAfter) {
          res.status(400).json({ error: 'The redirect must be a relative path.' });
          return;
        }

        const state = crypto.randomBytes(32).toString('base64url');
        const verifier = crypto.randomBytes(32).toString('base64url');
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        const now = Date.now();
        const authorizationUrl = spec.getAuthorizationUrl(state, challenge);
        createOAuthState({
          stateHash: hashOAuthState(state),
          codeVerifierEnc: encryptSecret(verifier),
          provider,
          purpose: 'link',
          userId: auth.user.id,
          redirectAfter,
          createdAt: now,
          expiresAt: now + GITHUB_OAUTH_STATE_TTL_MS,
          usedAt: null,
        });
        spec.setStateCookie(res, state);
        audit(req, `${provider}_link_start`, auth.user.id);
        res.json({ authorizationUrl });
      }
    );

    app.get(
      `/api/auth/${provider}/callback`,
      githubCallbackLimiter,
      optionalAuth,
      async (req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Cache-Control', 'no-store');
        const stateValue = req.query.state;
        const cookieState = req.cookies?.[spec.cookieName];
        if (
          typeof stateValue !== 'string' ||
          typeof cookieState !== 'string' ||
          !compareStateValues(stateValue, cookieState)
        ) {
          spec.clearStateCookie(res);
          audit(req, `${provider}_login_failure`, null, { reason: 'state_mismatch' });
          res.redirect(`/login?${spec.errorQueryParam}=expired_attempt`);
          return;
        }

        const state = consumeOAuthState(hashOAuthState(stateValue), Date.now(), provider);
        spec.clearStateCookie(res);
        if (!state || (state.purpose !== 'login' && state.purpose !== 'link')) {
          audit(req, `${provider}_login_failure`, null, { reason: 'expired_attempt' });
          res.redirect(`/login?${spec.errorQueryParam}=expired_attempt`);
          return;
        }
        const isLink = state.purpose === 'link';
        const failureEvent = isLink ? `${provider}_link_failure` : `${provider}_login_failure`;
        const failureRedirect = (reason: string) => {
          audit(req, failureEvent, state.userId, { reason });
          res.redirect(addRedirectResult(
            isLink ? state.redirectAfter : state.redirectAfter === '/signup' ? '/signup' : '/login',
            spec.errorQueryParam,
            reason
          ));
        };
        const auth = getAuthContext(res);
        if (isLink && (!auth || auth.user.id !== state.userId)) {
          failureRedirect('session_changed');
          return;
        }
        if (typeof req.query.error === 'string') {
          failureRedirect(req.query.error === 'access_denied' ? 'access_denied' : 'provider_error');
          return;
        }
        const code = req.query.code;
        if (typeof code !== 'string' || !code || !state.codeVerifierEnc) {
          failureRedirect('invalid_code');
          return;
        }

        let identity: Awaited<ReturnType<typeof spec.fetchIdentity>>;
        try {
          identity = await spec.fetchIdentity(code, decryptSecret(state.codeVerifierEnc));
        } catch (error) {
          const reason = spec.isProviderError(error) ? error.code : 'provider_error';
          failureRedirect(reason);
          return;
        }

        try {
          const accountLinkedReason = `${provider}_account_linked`;
          const alreadyLinkedReason = `${provider}_already_linked`;

          if (isLink) {
            const currentUserId = auth!.user.id;
            const linkedIdentity = findOAuthAccount(identity.providerUserId, provider);
            if (linkedIdentity && linkedIdentity.user.id !== currentUserId) {
              failureRedirect(accountLinkedReason);
              return;
            }
            const currentLink = getOAuthAccountForUser(currentUserId, provider);
            if (currentLink && currentLink.providerUserId !== identity.providerUserId) {
              failureRedirect(alreadyLinkedReason);
              return;
            }
            if (linkedIdentity) {
              refreshOAuthAccount(
                identity.providerUserId,
                identity.providerLogin,
                identity.avatarUrl,
                Date.now(),
                provider
              );
            } else if (!linkOAuthAccount({
              id: crypto.randomUUID(),
              userId: currentUserId,
              provider,
              providerUserId: identity.providerUserId,
              providerLogin: identity.providerLogin,
              avatarUrl: identity.avatarUrl,
              now: Date.now(),
            })) {
              failureRedirect(accountLinkedReason);
              return;
            }
            audit(req, `${provider}_account_linked`, currentUserId);
            res.redirect(addRedirectResult(state.redirectAfter, spec.connectedQueryParam, 'connected'));
            return;
          }

          const linked = findOAuthAccount(identity.providerUserId, provider);
          if (linked) {
            refreshOAuthAccount(
              identity.providerUserId,
              identity.providerLogin,
              identity.avatarUrl,
              Date.now(),
              provider
            );
            const successRedirect = ['/login', '/signup'].includes(state.redirectAfter)
              ? '/'
              : state.redirectAfter;
            completeOAuthLogin(req, res, provider, linked.user, successRedirect);
            return;
          }

          const now = Date.now();
          const outcome = createOAuthUser(
            {
              id: crypto.randomUUID(),
              email: identity.verifiedEmail,
              name: identity.name,
              role: 'Student / Developer',
              emailVerifiedAt: now,
            },
            {
              id: crypto.randomUUID(),
              provider,
              providerUserId: identity.providerUserId,
              providerLogin: identity.providerLogin,
              avatarUrl: identity.avatarUrl,
              now,
            }
          );
          const concurrentLogin = findOAuthAccount(identity.providerUserId, provider);
          if (concurrentLogin) {
            const successRedirect = ['/login', '/signup'].includes(state.redirectAfter)
              ? '/'
              : state.redirectAfter;
            completeOAuthLogin(req, res, provider, concurrentLogin.user, successRedirect);
            return;
          }
          if (outcome === 'email_exists') {
            failureRedirect('existing_email');
            return;
          }
          failureRedirect(accountLinkedReason);
        } catch (error) {
          next(error);
        }
      }
    );

    app.post(`/api/auth/${provider}/disconnect`, requireAuth, (req: Request, res: Response) => {
      const auth = getAuthContext(res)!;
      const user = findUserById(auth.user.id);
      if (!user) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (!user.passwordHash && countOAuthAccountsForUser(user.id) <= 1) {
        res.status(409).json({
          error: 'Set a password or connect another sign-in method before disconnecting your only sign-in method.',
        });
        return;
      }
      if (!unlinkOAuthAccount(user.id, provider)) {
        res.status(404).json({ error: `No ${spec.label} account is connected.` });
        return;
      }
      audit(req, `${provider}_account_unlinked`, user.id);
      res.json({ ok: true });
    });
  }

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'codebase-tutor',
    commit: process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : undefined,
    branch: process.env.RENDER_GIT_BRANCH || undefined,
    uptimeSec: Math.round(process.uptime()),
    memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    ...getRepoStoreStats(),
  });
});

// Auth routes
app.get('/api/auth/csrf', (req: Request, res: Response) => {
  res.json({ csrfToken: res.locals.csrfToken ?? req.cookies?.codebase_tutor_csrf });
});

registerOAuthRoutes('github');
registerOAuthRoutes('google');

const ALLOWED_SIGNUP_ROLES = new Set([
  'Student',
  'Software Engineer',
  'Educator',
  'Open Source Contributor',
  'Student / Developer',
]);

const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const EMAIL_DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL_TLD_RE = /^[a-z]{2,24}$/;

function isValidEmailAddress(email: string): boolean {
  if (!email || email.length > 254) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (
    !local ||
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !EMAIL_LOCAL_RE.test(local)
  ) {
    return false;
  }
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  if (!EMAIL_TLD_RE.test(tld)) return false;
  return labels.every((label) => EMAIL_DOMAIN_LABEL_RE.test(label));
}

async function hasValidEmailDomain(email: string): Promise<boolean> {
  if (config.nodeEnv === 'test') return true;
  const domain = email.split('@')[1];
  if (!domain) return false;
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DNS_TIMEOUT')), 3000)),
    ]);
    return Array.isArray(records) && records.length > 0;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    // Reject non-existent / non-mail domains; only fail open on transient network timeouts.
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN' || code === 'ESERVFAIL') {
      return false;
    }
    return false;
  }
}

app.post('/api/auth/signup', signupRateLimiter(), async (req: Request, res: Response) => {
  const { name, email, password, role, ageConfirmed } = (req.body ?? {}) as {
    name?: unknown;
    email?: unknown;
    password?: unknown;
    role?: unknown;
    ageConfirmed?: unknown;
  };
  if (ageConfirmed !== true) {
    res.status(400).json({ error: 'You must confirm that you are at least 13 years old.' });
    return;
  }
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (
    !cleanName ||
    cleanName.length > 120 ||
    !isValidEmailAddress(cleanEmail) ||
    typeof password !== 'string'
  ) {
    res.status(400).json({ error: 'Enter a name and a valid email address.' });
    return;
  }
  if (!(await hasValidEmailDomain(cleanEmail))) {
    res.status(400).json({ error: 'Enter a valid email address with an active mail domain.' });
    return;
  }
  if (/[\u0000-\u001f\u007f<>]/.test(cleanName)) {
    res.status(400).json({ error: 'Name contains invalid characters.' });
    return;
  }
  const cleanRole = typeof role === 'string' ? role.trim() : '';
  if (cleanRole && !ALLOWED_SIGNUP_ROLES.has(cleanRole)) {
    res.status(400).json({ error: 'Choose a valid role.' });
    return;
  }
  const passwordError = validatePassword(password, cleanEmail, cleanName);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }

  const user: UserProfile & { passwordHash: string } = {
    id: crypto.randomUUID(),
    name: cleanName,
    email: cleanEmail,
    role: cleanRole || 'Student / Developer',
    passwordHash: await hashPassword(password),
  };
  if (!insertUser(user)) {
    res.status(409).json({ error: 'An account with that email already exists.' });
    return;
  }

  const { token, session } = createSessionCredentials(user.id, req);
  createSession(session);
  setSessionCookie(res, token);
  audit(req, 'signup', user.id);
  const { passwordHash: _passwordHash, ...profile } = user;
  res.status(201).json({ user: profile });
});

const loginIpLimiter = loginIpRateLimiter();
const loginAccountLimiter = loginAccountRateLimiter();
app.post(
  '/api/auth/login',
  loginIpLimiter,
  loginAccountLimiter,
  async (req: Request, res: Response) => {
    const { email, password } = (req.body ?? {}) as { email?: unknown; password?: unknown };
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!isValidEmailAddress(cleanEmail) || typeof password !== 'string' || !password) {
      res.status(400).json({ error: 'Enter a valid email address and password.' });
      return;
    }

    const now = Date.now();
    const user = findUserByEmail(cleanEmail);
    if (!user) {
      await verifyDummyPassword(password);
      audit(req, 'login_failure', null, { reason: 'invalid_credentials' });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (user.lockedUntil !== null && user.lockedUntil > now) {
      await verifyDummyPassword(password);
      audit(req, 'login_failure', user.id, { reason: 'invalid_credentials' });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const passwordMatches = user.passwordHash
      ? await verifyPassword(user.passwordHash, password)
      : (await verifyDummyPassword(password), false);
    if (!passwordMatches) {
      const failure = recordFailedLogin(user.id, now, LOGIN_LOCK_THRESHOLD, LOGIN_LOCK_DURATION_MS);
      audit(req, 'login_failure', user.id, { reason: 'invalid_credentials' });
      if (failure.lockedUntil !== null && failure.failedLogins === LOGIN_LOCK_THRESHOLD) {
        audit(req, 'lockout', user.id, { durationMs: LOGIN_LOCK_DURATION_MS });
      }
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    clearFailedLogins(user.id, now);
    const { token, session } = createSessionCredentials(user.id, req, now);
    createSession(session);
    setSessionCookie(res, token);
    audit(req, 'login_success', user.id);
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
  }
);

app.get('/api/auth/me', requireAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res);
  res.json({ user: user && isUnlimitedUser(user) ? { ...user, role: 'Admin' } : user });
});

app.post('/api/auth/change-password', requireAuth, async (req: Request, res: Response) => {
  const auth = getAuthContext(res)!;
  const body = (req.body ?? {}) as {
    currentPassword?: unknown;
    newPassword?: unknown;
  };
  if (typeof body.newPassword !== 'string') {
    res.status(400).json({ error: 'Enter a new password.' });
    return;
  }
  const user = findUserById(auth.user.id);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (user.passwordHash && (
    typeof body.currentPassword !== 'string' ||
    !(await verifyPassword(user.passwordHash, body.currentPassword))
  )) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }
  const passwordError = validatePassword(body.newPassword, user.email, user.name);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }

  const { token, session } = createSessionCredentials(user.id, req);
  if (!changePasswordAndRotateSession(user.id, await hashPassword(body.newPassword), session)) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  setSessionCookie(res, token);
  audit(req, 'password_change', user.id);
  res.json({ ok: true });
});

app.get('/api/auth/sessions', requireAuth, (_req: Request, res: Response) => {
  const auth = getAuthContext(res)!;
  const sessions = listActiveSessions(auth.user.id, Date.now(), SESSION_IDLE_TIMEOUT_MS);
  res.json({
    sessions: sessions.map((session) => ({
      ...session,
      current: session.idHash === auth.session.idHash,
    })),
  });
});

app.delete('/api/auth/sessions/:sessionId', requireAuth, (req: Request, res: Response) => {
  const auth = getAuthContext(res)!;
  const sessionId = String(req.params.sessionId);
  if (!/^[a-f0-9]{64}$/i.test(sessionId)) {
    res.status(400).json({ error: 'Invalid session identifier.' });
    return;
  }
  if (!revokeSession(sessionId, auth.user.id, Date.now())) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  if (sessionId === auth.session.idHash) clearSessionCookie(res);
  audit(req, 'session_revoked', auth.user.id);
  res.json({ ok: true });
});

app.post('/api/auth/logout-everywhere', requireAuth, (req: Request, res: Response) => {
  const auth = getAuthContext(res)!;
  revokeAllSessions(auth.user.id, Date.now());
  clearSessionCookie(res);
  audit(req, 'logout_everywhere', auth.user.id);
  res.json({ ok: true });
});

app.post('/api/auth/logout', optionalAuth, (req: Request, res: Response) => {
  const auth = getAuthContext(res);
  if (auth) {
    revokeSession(auth.session.idHash, auth.user.id, Date.now());
    audit(req, 'logout', auth.user.id);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.delete('/api/auth/account', requireAuth, (req: Request, res: Response) => {
  const auth = getAuthContext(res)!;
  if (req.body?.confirm !== 'DELETE') {
    res.status(400).json({ error: 'Type DELETE to confirm account deletion.' });
    return;
  }
  clearRepositoryCache(auth.user.id);
  audit(req, 'account_deleted', auth.user.id);
  const deleted = deleteUserAccount(auth.user.id);
  if (!deleted) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/settings/github', requireAuth, (_req: Request, res: Response) => {
  const auth = getAuthContext(res)!;
  const user = findUserById(auth.user.id);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  const githubAccount = getOAuthAccountForUser(user.id, 'github');
  const googleAccount = getOAuthAccountForUser(user.id, 'google');
  const canDisconnectOAuth = Boolean(user.passwordHash) || countOAuthAccountsForUser(user.id) > 1;
  res.json({
    githubOAuthConfigured: config.githubOAuthConfigured,
    googleOAuthConfigured: config.googleOAuthConfigured,
    passwordSet: Boolean(user.passwordHash),
    canDisconnectOAuth,
    githubAccount: githubAccount
      ? { login: githubAccount.providerLogin, avatarUrl: githubAccount.avatarUrl }
      : null,
    googleAccount: googleAccount
      ? { email: googleAccount.providerLogin, avatarUrl: googleAccount.avatarUrl }
      : null,
    githubAppConfigured: config.githubAppConfigured,
    installations: listGithubAppInstallations(user.id).map((installation) => ({
      installationId: installation.installationId,
      accountLogin: installation.accountLogin,
    })),
  });
});

app.post(
  '/api/settings/github-app/install/start',
  githubStartLimiter,
  requireAuth,
  (req: Request, res: Response) => {
    const auth = getAuthContext(res)!;
    if (!config.githubAppConfigured) {
      res.status(503).json({ error: 'Private repository access is not configured.' });
      return;
    }
    if ((req.body as { consent?: unknown })?.consent !== 'read_only_contents') {
      res.status(400).json({ error: 'Confirm the read-only Contents access before continuing.' });
      return;
    }
    const redirectAfter = parseRelativeRedirect(
      (req.body as { redirectAfter?: unknown })?.redirectAfter,
      '/settings'
    );
    if (!redirectAfter) {
      res.status(400).json({ error: 'The redirect must be a relative path.' });
      return;
    }

    const state = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const authorizationUrl = getGitHubAppInstallUrl(state);
    createOAuthState({
      stateHash: hashOAuthState(state),
      codeVerifierEnc: null,
      purpose: 'private_install',
      userId: auth.user.id,
      redirectAfter,
      createdAt: now,
      expiresAt: now + GITHUB_OAUTH_STATE_TTL_MS,
      usedAt: null,
    });
    setGitHubAppStateCookie(res, state);
    audit(req, 'github_private_access_start', auth.user.id);
    res.json({ authorizationUrl });
  }
);

app.get(
  '/api/auth/github-app/callback',
  githubCallbackLimiter,
  optionalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    const stateValue = req.query.state;
    const cookieState = req.cookies?.[GITHUB_APP_STATE_COOKIE_NAME];
    if (
      typeof stateValue !== 'string' ||
      typeof cookieState !== 'string' ||
      !compareStateValues(stateValue, cookieState)
    ) {
      clearGitHubAppStateCookie(res);
      audit(req, 'github_private_access_failure', null, { reason: 'state_mismatch' });
      res.redirect('/settings?github_error=expired_attempt');
      return;
    }
    const state = consumeOAuthState(hashOAuthState(stateValue), Date.now());
    clearGitHubAppStateCookie(res);
    if (
      !state ||
      state.purpose !== 'private_install' ||
      !state.userId ||
      getAuthContext(res)?.user.id !== state.userId
    ) {
      audit(req, 'github_private_access_failure', state?.userId ?? null, {
        reason: 'expired_attempt',
      });
      res.redirect('/settings?github_error=expired_attempt');
      return;
    }
    const installationId = req.query.installation_id;
    if (
      (req.query.setup_action !== 'install' && req.query.setup_action !== 'update') ||
      typeof installationId !== 'string' ||
      !/^\d{1,20}$/.test(installationId)
    ) {
      audit(req, 'github_private_access_failure', state.userId, { reason: 'installation_denied' });
      res.redirect(addRedirectResult(state.redirectAfter, 'github_error', 'private_access_denied'));
      return;
    }

    try {
      await storeGitHubAppInstallation(state.userId, installationId);
      audit(req, 'github_private_access_granted', state.userId);
      res.redirect(addRedirectResult(state.redirectAfter, 'private_access', 'connected'));
    } catch (error) {
      if (!(error instanceof GitHubAppError)) {
        next(error);
        return;
      }
      audit(req, 'github_private_access_failure', state.userId, { reason: 'installation_failed' });
      res.redirect(addRedirectResult(state.redirectAfter, 'github_error', 'private_install_failed'));
    }
  }
);

app.delete(
  '/api/settings/github-app/installations/:installationId',
  requireAuth,
  async (req: Request, res: Response) => {
    const auth = getAuthContext(res)!;
    const installationId = String(req.params.installationId);
    if (!/^\d{1,20}$/.test(installationId)) {
      res.status(400).json({ error: 'Invalid GitHub App installation identifier.' });
      return;
    }
    try {
      await removeGitHubAppInstallation(auth.user.id, installationId);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Unable to revoke the GitHub App installation.',
      });
      return;
    }
    audit(req, 'github_private_access_revoked', auth.user.id);
    res.json({ ok: true });
  }
);

// shortcut: counts persisted public repos + active in-memory private repos; replace with a plan/quota DB column when subscriptions launch.
const FREE_CUSTOM_REPO_LIMIT = 1;

function getUserCustomRepositoryIds(userId: string): Set<string> {
  const ids = new Set<string>(
    listPublicRepositoryIds(userId).filter((id) => id !== PONYTAIL_REPO_ID)
  );
  for (const repo of listRepositories(userId)) {
    if (!repo.isFeaturedDemo && repo.stage !== 'error') {
      ids.add(repo.id);
    }
  }
  return ids;
}

// Repositories API
app.get('/api/repositories', optionalAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res);
  const used = user ? getUserCustomRepositoryIds(user.id).size : 0;
  const unlimited = user ? isUnlimitedUser(user) : false;
  res.json({
    repositories: listRepositories(user?.id),
    featuredDemoUrl: PONYTAIL_REPO_URL,
    repoLimit: user
      ? unlimited
        ? { used, limit: 1000, reached: false, unlimited: true }
        : { used, limit: FREE_CUSTOM_REPO_LIMIT, reached: used >= FREE_CUSTOM_REPO_LIMIT }
      : undefined,
  });
});

function buildGeminiQuotaPayload(userId: string) {
  const userGeminiKey = getUserApiKey(userId, 'gemini');
  const decoded = tryDecryptStoredUserKey(userGeminiKey);
  const decryptedUserKey = decoded.value;
  const serverKey = config.geminiApiKey ?? '';
  const serverKeyEnabled = config.allowServerKey && Boolean(serverKey && serverKey !== 'MY_GEMINI_API_KEY');
  const keySource: 'user' | 'server' | 'none' = decryptedUserKey
    ? 'user'
    : serverKeyEnabled
      ? 'server'
      : 'none';
  const activeKey = decryptedUserKey ?? (serverKeyEnabled ? serverKey : undefined);
  const live = activeKey ? getGeminiQuotaStatus(activeKey) : { state: 'unknown' as const };
  const utcDate = new Date().toISOString().slice(0, 10);
  const serverDailyUsed = getGeminiDailyUsage(userId, utcDate);
  const serverDailyCap = config.serverKeyDailyCap;
  const status =
    keySource === 'none'
      ? 'unconfigured'
      : keySource === 'server' && serverDailyUsed >= serverDailyCap
        ? 'exhausted'
        : live.state;
  const message =
    decoded.undecryptable && keySource === 'none'
      ? 'Your saved Gemini key could not be decrypted in this environment. Re-save it in Settings.'
      : keySource === 'server' && serverDailyUsed >= serverDailyCap
        ? `Daily server Gemini request cap reached (${serverDailyUsed}/${serverDailyCap}). Add your own key or try tomorrow.`
        : live.message;
  return {
    keySource,
    status,
    message,
    updatedAt: live.updatedAt,
    serverDailyUsed,
    serverDailyCap,
    userKeyUndecryptable: decoded.undecryptable,
  };
}

// Settings status and user-scoped encrypted API keys
app.get('/api/settings/status', requireAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const geminiKey = config.geminiApiKey ?? '';
  const githubTok = config.githubToken ?? '';
  res.json({
    encryptionConfigured: config.encryptionConfigured,
    hasServerGeminiKey:
      config.allowServerKey &&
      Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY') &&
      !isServerGeminiKeyRejected(geminiKey),
    serverGeminiRejected: isServerGeminiKeyRejected(),
    hasServerGithubToken: Boolean(githubTok),
    geminiQuota: buildGeminiQuotaPayload(user.id),
  });
});

app.post('/api/settings/gemini/quota-check', requireAuth, aiAndKeyLimiter, async (_req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const decryptedUserKey = tryDecryptStoredUserKey(userGeminiKey).value;
  const serverKey = config.geminiApiKey ?? '';
  const serverKeyEnabled = config.allowServerKey && Boolean(serverKey && serverKey !== 'MY_GEMINI_API_KEY');
  const keyToTest = decryptedUserKey ?? (serverKeyEnabled ? serverKey : undefined);

  if (!keyToTest) {
    res.json({
      valid: false,
      error: 'No Gemini API key is configured. Save your Gemini API key below.',
      geminiQuota: buildGeminiQuotaPayload(user.id),
    });
    return;
  }

  const verification = await verifyGeminiApiKey(keyToTest, userGeminiKey?.model ?? undefined);
  res.json({
    valid: verification.valid,
    model: verification.model,
    note: verification.note,
    error: verification.error,
    geminiQuota: buildGeminiQuotaPayload(user.id),
  });
});

const userKeyProviders = new Set<UserApiKeyProvider>(['gemini', 'github', 'github_owner']);

function parseUserKeyProvider(value: string): UserApiKeyProvider | undefined {
  return userKeyProviders.has(value as UserApiKeyProvider) ? value as UserApiKeyProvider : undefined;
}

app.get('/api/settings/keys', requireAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  res.json({ keys: listUserApiKeys(user.id) });
});

app.post('/api/settings/keys/:provider/test', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const provider = parseUserKeyProvider(String(req.params.provider));
  const body = req.body as { value?: unknown; model?: unknown };
  const value = typeof body.value === 'string' ? body.value.trim() : '';
  const model = typeof body.model === 'string' ? body.model.trim() : undefined;
  if (!provider || !value || value.length > 4096) {
    res.status(400).json({ valid: false, error: 'Enter a valid credential to test.' });
    return;
  }

  if (provider === 'gemini') {
    const result = await verifyGeminiApiKey(value, model);
    res.json({ ...result, error: result.error ? redactSecrets(result.error) : undefined });
    return;
  }
  if (provider === 'github') {
    const result = await verifyGitHubToken(value);
    res.json({ ...result, error: result.error ? redactSecrets(result.error) : undefined });
    return;
  }

  const owner = value.replace(/^@/, '');
  const valid = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner);
  res.json({
    valid,
    error: valid ? undefined : 'Enter a valid GitHub username or organization name.',
  });
});

app.put('/api/settings/keys/:provider', requireAuth, (req: Request, res: Response) => {
  if (!config.encryptionConfigured) {
    res.status(503).json({
      error: 'Credential encryption is not configured on the server (set APP_ENCRYPTION_KEY).',
    });
    return;
  }
  const provider = parseUserKeyProvider(String(req.params.provider));
  const user = getRequestUser(res)!;
  const body = req.body as { value?: unknown; model?: unknown };
  let value = typeof body.value === 'string' ? body.value.trim() : '';
  const model = typeof body.model === 'string' ? body.model.trim() : null;
  if (!provider || !value || value.length > 4096) {
    res.status(400).json({ error: 'Enter a valid credential to save.' });
    return;
  }
  if (provider === 'github_owner') value = value.replace(/^@/, '');
  if (
    (provider === 'github_owner' &&
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(value)) ||
    (provider === 'gemini' &&
      model !== null &&
      (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(model)))
  ) {
    res.status(400).json({ error: 'Credential details are invalid.' });
    return;
  }
  const encrypted = encryptUserApiKey(value);
  saveUserApiKey(
    {
      id: crypto.randomUUID(),
      userId: user.id,
      provider,
      ...encrypted,
      last4: value.slice(-4),
      model: provider === 'gemini' ? model || 'gemini-4-hydrogen' : null,
    },
    Date.now()
  );
  res.json({ ok: true, provider });
});

app.delete('/api/settings/keys/:provider', requireAuth, (req: Request, res: Response) => {
  const provider = parseUserKeyProvider(String(req.params.provider));
  if (!provider) {
    res.status(400).json({ error: 'Unknown credential provider.' });
    return;
  }
  const user = getRequestUser(res)!;
  res.json({ deleted: deleteUserApiKey(user.id, provider) });
});

app.patch('/api/settings/keys/gemini', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(model)) {
    res.status(400).json({ error: 'Enter a valid Gemini model name.' });
    return;
  }
  if (!getUserApiKey(user.id, 'gemini')) {
    res.status(404).json({ error: 'Save a Gemini API key before changing its model.' });
    return;
  }
  updateUserApiKeyModel(user.id, 'gemini', model);
  res.json({ ok: true });
});

app.post('/api/repositories/analyze', requireAuth, analyzeLimiter, async (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const { url, forceRefresh } = req.body as { url?: string; forceRefresh?: boolean };
  if (!url || typeof url !== 'string') {
    res.status(400).json({ error: 'Repository URL is required.' });
    return;
  }
  let reservedRepoId: string | null = null;
  try {
    const defaultOwner = getUserKey(user.id, 'github_owner');
    const repositoryInput =
      defaultOwner && !url.includes('/') && !url.includes(':') ? `${defaultOwner}/${url}` : url;
    const parsedRepo = parseGitHubUrl(repositoryInput);
    const canonicalId = `${parsedRepo.owner.toLowerCase()}__${parsedRepo.name.toLowerCase()}`;
    const isFeaturedDemoRepo = canonicalId === PONYTAIL_REPO_ID;
    if (!isFeaturedDemoRepo) {
      const targetRepoId = `${user.id}__${canonicalId}`;
      const customRepoIds = getUserCustomRepositoryIds(user.id);
      const pending = pendingAnalyzeReposByUser.get(user.id);
      if (pending) {
        for (const pendingId of pending) customRepoIds.add(pendingId);
      }
      if (!isUnlimitedUser(user) && !customRepoIds.has(targetRepoId) && customRepoIds.size >= FREE_CUSTOM_REPO_LIMIT) {
        res.status(403).json({
          error:
            'Free plan includes 1 custom repository. Subscriptions for additional repositories are coming soon.',
          code: 'FREE_REPO_LIMIT_REACHED',
          repoLimit: {
            used: customRepoIds.size,
            limit: FREE_CUSTOM_REPO_LIMIT,
            reached: true,
          },
        });
        return;
      }
      const nextPending = pending ?? new Set<string>();
      nextPending.add(targetRepoId);
      pendingAnalyzeReposByUser.set(user.id, nextPending);
      reservedRepoId = targetRepoId;
    }
    const userGitHubToken = getUserKey(user.id, 'github');
    let githubToken = userGitHubToken;
    if (!githubToken) {
      githubToken = await getGitHubAppTokenForRepository(
        user.id,
        parsedRepo.owner,
        parsedRepo.name
      );
    }
    const record = await startRepositoryAnalysis(repositoryInput, {
      forceRefresh: Boolean(forceRefresh) && !isFeaturedDemoRepo,
      githubToken,
      userId: user.id,
    });
    res.json({ repository: record });
  } catch (err) {
    const status = typeof (err as { status?: number })?.status === 'number'
      ? (err as { status: number }).status
      : 400;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Invalid repository URL.',
    });
  } finally {
    if (reservedRepoId) {
      const pending = pendingAnalyzeReposByUser.get(user.id);
      if (pending) {
        pending.delete(reservedRepoId);
        if (pending.size === 0) pendingAnalyzeReposByUser.delete(user.id);
      }
    }
  }
});

app.get('/api/repositories/:id/analysis', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const user = getRequestUser(res);
  const record = getRepositoryRecord(id, user?.id);
  if (!record) {
    res.status(404).json({ error: 'Repository not found. Please import it first.' });
    return;
  }
  res.json({ repository: record });
});

app.get('/api/repositories/:id/events', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const user = getRequestUser(res);
  const record = getRepositoryRecord(id, user?.id);
  if (!record) {
    res.status(404).json({ error: 'Repository not found. Please import it first.' });
    return;
  }
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendSnapshot = (snap: typeof record) => {
    res.write(`data: ${JSON.stringify({ repository: snap })}\n\n`);
  };
  sendSnapshot(record);

  if (record.stage === 'ready' || record.stage === 'error') {
    res.end();
    return;
  }

  let closed = false;
  const unsubscribe = subscribeRepositoryEvents(id, (nextRecord) => {
    if (closed) return;
    sendSnapshot(nextRecord);
    if (nextRecord.stage === 'ready' || nextRecord.stage === 'error') {
      cleanup();
      res.end();
    }
  });
  const keepAlive = setInterval(() => {
    if (!closed) res.write(': keepalive\n\n');
  }, 15_000);
  keepAlive.unref();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(keepAlive);
    unsubscribe();
  };
  req.on('close', cleanup);
});

app.get('/api/repositories/:id/files', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  res.json({
    tree: data.analysis.fileTree,
    files: data.analysis.filesMeta,
  });
});

app.get('/api/repositories/:id/files/content', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const filePath = String(req.query.path ?? '');
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  const fileMeta = data.analysis.filesMeta.find((f) => f.path === filePath);
  if (!fileMeta) {
    res.status(404).json({ error: `File "${filePath}" not found in repository.` });
    return;
  }

  const content = data.analysis.fileContents[filePath] ?? '// Binary or asset file (content preview omitted)';
  const symbols = data.analysis.symbols.filter((s) => s.file_path === filePath);
  const fileNodeId = `file:${filePath}`;

  const incomingDependencies = data.graph.edges
    .filter((e) => e.target === fileNodeId && e.relationship === 'imports')
    .map((e) => ({
      file_path: e.source.replace(/^file:/, ''),
      relationship: e.relationship,
      line: e.evidence?.start_line,
    }));

  const outgoingDependencies = data.graph.edges
    .filter((e) => e.source === fileNodeId && (e.relationship === 'imports' || e.relationship === 'uses'))
    .map((e) => ({
      file_path: e.target.replace(/^file:/, '').replace(/^ext:/, 'pkg:'),
      relationship: e.relationship,
      line: e.evidence?.start_line,
    }));

  res.json({
    file: fileMeta,
    content,
    symbols,
    incomingDependencies,
    outgoingDependencies,
  });
});

app.get('/api/repositories/:id/trace', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const rawQuery = String(req.query.q ?? '').trim();
  const preferredFile = String(req.query.preferredFile ?? '').trim();
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  if (!rawQuery || rawQuery.length < 2) {
    res.json({ match: null });
    return;
  }

  const clean = rawQuery.replace(/^['"]|['"]$/g, '').replace(/\([^)]*\)$/, '').trim();
  const baseIdent = clean.includes('.') ? clean.split('.').pop()!.trim() : clean;
  const needles = Array.from(new Set([clean, baseIdent].filter((n) => n.length >= 2)));

  // 1. O(1) lookup against the pre-built inverted symbol & identifier index
  if (!data.analysis.traceIndex) {
    data.analysis.traceIndex = buildTraceIndex(
      data.analysis.filesMeta,
      data.analysis.fileContents,
      data.analysis.symbols
    );
  }
  const traceIndex = data.analysis.traceIndex;
  const indexedHits: TraceMatch[] = [];
  for (const needle of needles) {
    const key = needle.toLowerCase();
    if (Object.hasOwn(traceIndex, key)) {
      indexedHits.push(...traceIndex[key]);
    }
  }
  if (indexedHits.length > 0) {
    indexedHits.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const aPref = preferredFile && a.file_path === preferredFile ? 0 : 1;
      const bPref = preferredFile && b.file_path === preferredFile ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      return a.start_line - b.start_line;
    });
    const best = indexedHits[0];
    res.json({
      match: {
        file_path: best.file_path,
        start_line: best.start_line,
        end_line: best.end_line,
        ...(best.symbol_id ? { symbol_id: best.symbol_id } : {}),
      },
    });
    return;
  }

  // 2. Fallback scan only when query is not an indexed identifier (e.g. punctuation/path fragment)
  const orderedFiles = [...data.analysis.filesMeta]
    .filter((f) => f.role !== 'asset')
    .sort((a, b) => {
      if (a.path === preferredFile) return -1;
      if (b.path === preferredFile) return 1;
      return 0;
    });

  let ciDeclMatch: { file_path: string; start_line: number; end_line: number } | null = null;
  let nonImportMatch: { file_path: string; start_line: number; end_line: number } | null = null;
  let fallbackMatch: { file_path: string; start_line: number; end_line: number } | null = null;

  const isImportLine = (line: string) => /^\s*(?:import|from|require\s*\()/.test(line);

  for (const needle of needles) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isWord = /^[A-Za-z0-9_$-]+$/.test(needle);
    const declPattern = `\\b(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?(?:function|const|let|var|type|interface|class|enum|def|app\\.(?:get|post|put|delete))\\s+${escaped}\\b`;
    const exactDeclRe = isWord ? new RegExp(declPattern) : null;
    const ciDeclRe = isWord ? new RegExp(declPattern, 'i') : null;
    const wordRe = isWord ? new RegExp(`\\b${escaped}\\b`) : null;
    const ciWordRe = isWord ? new RegExp(`\\b${escaped}\\b`, 'i') : null;

    for (const meta of orderedFiles) {
      const text = data.analysis.fileContents[meta.path];
      if (!text) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (exactDeclRe && exactDeclRe.test(line)) {
          res.json({
            match: {
              file_path: meta.path,
              start_line: i + 1,
              end_line: Math.min(lines.length, i + 15),
            },
          });
          return;
        }
        if (!ciDeclMatch && ciDeclRe && ciDeclRe.test(line)) {
          ciDeclMatch = {
            file_path: meta.path,
            start_line: i + 1,
            end_line: Math.min(lines.length, i + 15),
          };
        }
        if (!nonImportMatch && !isImportLine(line) && (wordRe ? wordRe.test(line) : line.includes(needle))) {
          nonImportMatch = {
            file_path: meta.path,
            start_line: i + 1,
            end_line: i + 1,
          };
        }
        if (!fallbackMatch && (ciWordRe ? ciWordRe.test(line) : line.toLowerCase().includes(needle.toLowerCase()))) {
          fallbackMatch = {
            file_path: meta.path,
            start_line: i + 1,
            end_line: i + 1,
          };
        }
      }
    }
  }

  const stemMatch = orderedFiles.find(
    (f) => f.name.replace(/\.[^.]+$/, '').toLowerCase() === clean.toLowerCase()
  );

  res.json({
    match:
      ciDeclMatch ??
      nonImportMatch ??
      (stemMatch ? { file_path: stemMatch.path, start_line: 1, end_line: Math.min(30, stemMatch.lineCount || 30) } : null) ??
      fallbackMatch,
  });
});

app.get('/api/repositories/:id/graph', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  res.json({ graph: data.graph });
});

app.get('/api/repositories/:id/diagrams', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  const list = Object.values(data.diagrams).map((d) => ({
    id: d.id,
    type: d.type,
    title: d.title,
    subtitle: d.subtitle,
    available: d.available,
    availabilityNote: d.availabilityNote,
    summary: d.summary,
    nodeCount: d.nodes.length,
    edgeCount: d.edges.length,
  }));
  res.json({ diagrams: list });
});

app.get('/api/repositories/:id/diagrams/:type', optionalAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const type = String(req.params.type) as DiagramType;
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  let diagram = Object.hasOwn(data.diagrams, type) ? data.diagrams[type] : undefined;
  if (!diagram) {
    res.status(404).json({ error: `Unknown diagram type "${type}".` });
    return;
  }
  const needsRoutingUpgrade =
    diagram.available &&
    ((diagram.type !== 'sequence' && diagram.edges.some((e) => !e.waypoints)) ||
      !diagram.mermaidCode);
  if (needsRoutingUpgrade) {
    diagram = await applyElkLayout(diagram);
    data.diagrams[type] = diagram;
  }
  res.json({ diagram });
});

app.get('/api/repositories/:id/diagrams/system_architecture/modules/:moduleId', optionalAuth, async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const moduleId = String(req.params.moduleId);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  const drilldown = await buildModuleDrilldownDiagram(id, moduleId, data.analysis, data.graph);
  if (!drilldown) {
    res.status(404).json({ error: 'Module not found in repository graph.' });
    return;
  }
  res.json({ diagram: drilldown });
});

app.get('/api/repositories/:id/diagrams/:type/nodes/:nodeId', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const type = String(req.params.type) as DiagramType;
  const nodeId = String(req.params.nodeId);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data) {
    res.status(404).json({ error: 'Repository analysis is not ready yet.' });
    return;
  }
  const diagram = Object.hasOwn(data.diagrams, type) ? data.diagrams[type] : undefined;
  const node = diagram?.nodes.find((n) => n.id === nodeId || n.graphNodeId === nodeId);
  if (!diagram || !node) {
    res.status(404).json({ error: 'Node not found in diagram.' });
    return;
  }

  const incoming = diagram.edges.filter((e) => e.target === node.id);
  const outgoing = diagram.edges.filter((e) => e.source === node.id);
  const symbols = (node.childSymbolIds ?? [])
    .map((sid) => data.analysis.symbols.find((s) => s.id === sid))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  res.json({
    node,
    incoming,
    outgoing,
    symbols,
  });
});

app.get('/api/preferences', requireAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const preferences = getUserPreferences(user.id);
  res.json({ preferences });
});

app.put('/api/preferences', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const parsed = userPreferencesSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Preferences contain an invalid value.' });
    return;
  }
  const preferences = saveUserPreferences(user.id, parsed.data, Date.now());
  res.json({ preferences });
});

app.get('/api/repositories/:id/progress', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  const repository = getRepositoryRecord(repositoryId, user.id);
  if (!repository) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  const exploredItems = listExploredItems(user.id, repositoryId);
  const tourProgress = listTourProgress(user.id, repositoryId);
  const analysis = getAnalyzedRepo(repositoryId, user.id);
  const totalTourSteps = repository.overview?.walkthrough.length ?? 0;
  res.json({
    exploredItems,
    tourProgress,
    exploredCount: exploredItems.length,
    totalFiles: analysis?.analysis.filesMeta.length ?? 0,
    completedTourCount: tourProgress.filter((step) => step.tourId === 'overview').length,
    totalTourSteps,
  });
});

app.post('/api/repositories/:id/progress/explored', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  const data = getAnalyzedRepo(repositoryId, user.id);
  const nodeId = typeof req.body?.nodeId === 'string' ? req.body.nodeId : '';
  if (!data || !nodeId.startsWith('file:') || nodeId.length > 520) {
    res.status(400).json({ error: 'Invalid explored file.' });
    return;
  }
  const filePath = nodeId.slice('file:'.length);
  if (!data.analysis.filesMeta.some((file) => file.path === filePath)) {
    res.status(404).json({ error: 'File not found in this repository.' });
    return;
  }
  markExploredItem(user.id, repositoryId, nodeId, Date.now());
  res.json({ ok: true });
});

app.post('/api/repositories/:id/progress/tours', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  const repository = getRepositoryRecord(repositoryId, user.id);
  const { tourId, stepIndex } = req.body ?? {};
  const steps = repository?.overview?.walkthrough ?? [];
  if (
    !repository ||
    tourId !== 'overview' ||
    !Number.isInteger(stepIndex) ||
    stepIndex < 0 ||
    stepIndex >= steps.length
  ) {
    res.status(400).json({ error: 'Invalid walkthrough step.' });
    return;
  }
  completeTourStep(user.id, repositoryId, tourId, stepIndex, Date.now());
  res.json({ ok: true });
});

app.post('/api/chats', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = typeof req.body?.repositoryId === 'string' ? req.body.repositoryId.trim() : '';
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : 'New chat';
  if (!repositoryId || repositoryId.length > 200 || !title || title.length > 100) {
    res.status(400).json({ error: 'Enter a valid repository and chat title.' });
    return;
  }
  if (!getRepositoryRecord(repositoryId, user.id)) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  const chat = createChat({
    id: crypto.randomUUID(),
    userId: user.id,
    repositoryId,
    title,
    now: Date.now(),
  });
  res.status(201).json({ chat });
});

app.get('/api/repositories/:id/chats', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  if (!getRepositoryRecord(repositoryId, user.id)) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  res.json({ chats: listChatsForRepository(user.id, repositoryId) });
});

app.get('/api/chats/:chatId/messages', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  if (!getChat(user.id, chatId)) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const limit = Number(req.query.limit ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    res.status(400).json({ error: 'Message page size must be between 1 and 50.' });
    return;
  }
  let before: { createdAt: number; id: string } | undefined;
  const beforeCreatedAt = req.query.beforeCreatedAt;
  const beforeId = req.query.beforeId;
  if (beforeCreatedAt !== undefined || beforeId !== undefined) {
    const createdAt = Number(beforeCreatedAt);
    if (
      !Number.isSafeInteger(createdAt) ||
      typeof beforeId !== 'string' ||
      beforeId.length < 1 ||
      beforeId.length > 100
    ) {
      res.status(400).json({ error: 'Invalid older-message cursor.' });
      return;
    }
    before = { createdAt, id: beforeId };
  }
  const page = getChatMessages(user.id, chatId, limit, before);
  res.json({
    messages: page.messages.map(serializeChatMessage),
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
  });
});

app.patch('/api/chats/:chatId', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!title || title.length > 100) {
    res.status(400).json({ error: 'Chat title must be between 1 and 100 characters.' });
    return;
  }
  if (!renameChat(user.id, chatId, title, Date.now())) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  res.json({ chat: getChat(user.id, chatId) });
});

app.delete('/api/chats/:chatId', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  if (!deleteChat(user.id, String(req.params.chatId))) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  res.json({ ok: true });
});

app.delete('/api/chats', requireAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  res.json({ deleted: clearChats(user.id) });
});

app.delete('/api/repositories/:id/chats', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  if (!getRepositoryRecord(repositoryId, user.id)) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  res.json({ deleted: clearChats(user.id, repositoryId) });
});

app.get('/api/chats/:chatId/export', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  const chat = getChat(user.id, chatId);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const messages = getAllChatMessages(user.id, chatId);
  if (!messages) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const format = req.query.format ?? 'json';
  if (format !== 'json' && format !== 'markdown') {
    res.status(400).json({ error: 'Export format must be json or markdown.' });
    return;
  }
  const safeTitle = chat.title.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'chat';
  const serializedMessages = messages.map(serializeChatMessage);
  const content =
    format === 'json'
      ? JSON.stringify({ chat, messages: serializedMessages }, null, 2)
      : [
          `# ${chat.title}`,
          '',
          `Repository: ${chat.repositoryId}`,
          '',
          ...serializedMessages.flatMap((message) => [
            `## ${message.role === 'user' ? 'You' : 'Plupus'}`,
            '',
            message.contextLabel ? `Context: ${message.contextLabel}` : '',
            message.content,
            ...(message.citations?.length
              ? ['', ...message.citations.map((citation) => `- ${citation.file_path}:${citation.start_line}-${citation.end_line}`)]
              : []),
            '',
          ]),
        ].join('\n');
  res.json({
    fileName: `${safeTitle}.${format === 'json' ? 'json' : 'md'}`,
    contentType: format === 'json' ? 'application/json' : 'text/markdown',
    content,
  });
});

async function prepareChatMessageTurn(req: Request, res: Response) {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  const chat = getChat(user.id, chatId);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return null;
  }
  const body = req.body as Record<string, unknown> | null;
  if (body && 'history' in body) {
    res.status(400).json({ error: 'Chat history is loaded by the server and must not be sent by the client.' });
    return null;
  }
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  const contextLabel = typeof body?.contextLabel === 'string' ? body.contextLabel.trim() : '';
  const parsedContext = chatContextSchema.safeParse(body?.context ?? {});
  if (!question || question.length > 20000 || contextLabel.length > 500 || !parsedContext.success) {
    res.status(400).json({ error: 'Enter a valid question and chat context.' });
    return null;
  }
  const data = getAnalyzedRepo(chat.repositoryId, user.id);
  if (!data) {
    res.status(404).json({ error: 'Repository is not analyzed yet. Wait for analysis to finish before asking questions.' });
    return null;
  }

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const decoded = tryDecryptStoredUserKey(userGeminiKey);
  const apiKeyOverride = decoded.value;
  const modelOverride = userGeminiKey?.model ?? undefined;
  if (!apiKeyOverride) {
    res.status(decoded.undecryptable ? 422 : 503).json({
      error: decoded.undecryptable
        ? 'Your saved Gemini API key could not be decrypted on this server. Re-save it in Settings or paste it below.'
        : 'Add your Google Gemini API key before using chat.',
      code: 'GEMINI_KEY_REQUIRED',
    });
    return null;
  }

  const history = getChatPromptHistory(
    user.id,
    chatId,
    config.chatHistoryMaxMessages,
    config.chatHistoryMaxChars
  );

  return {
    user,
    chatId,
    question,
    contextLabel,
    context: parsedContext.data as ChatContext,
    data,
    apiKeyOverride,
    modelOverride,
    history,
    userMessageCreatedAt: Date.now(),
  };
}

function finalizeChatExchange(
  prepared: NonNullable<Awaited<ReturnType<typeof prepareChatMessageTurn>>>,
  result: Awaited<ReturnType<typeof generateGroundedExplanation>>
) {
  if (prepared.apiKeyOverride) {
    markUserApiKeyUsed(prepared.user.id, 'gemini', Date.now());
    if (result.modelUsed && result.modelUsed !== prepared.modelOverride) {
      updateUserApiKeyModel(prepared.user.id, 'gemini', result.modelUsed);
    }
  }
  return saveChatExchange(
    prepared.user.id,
    prepared.chatId,
    {
      id: crypto.randomUUID(),
      role: 'user',
      content: prepared.question,
      contextLabel: prepared.contextLabel || undefined,
      createdAt: prepared.userMessageCreatedAt,
    },
    {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: result.answer,
      citations: result.citations,
      confidence: result.confidenceSummary,
      createdAt: Date.now(),
    }
  );
}

app.post('/api/chats/:chatId/messages', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const prepared = await prepareChatMessageTurn(req, res);
  if (!prepared) return;

  try {
    const result = await generateGroundedExplanation(
      prepared.data,
      prepared.question,
      prepared.context,
      prepared.history,
      { apiKeyOverride: prepared.apiKeyOverride, modelOverride: prepared.modelOverride }
    );
    const saved = finalizeChatExchange(prepared, result);
    if (!saved) {
      res.status(409).json({ error: 'Chat was deleted before the answer could be saved.' });
      return;
    }
    res.json({
      answer: result.answer,
      citations: result.citations,
      confidenceSummary: result.confidenceSummary,
      modelUsed: result.modelUsed,
      userMessage: serializeChatMessage(saved.userMessage),
      assistantMessage: serializeChatMessage(saved.assistantMessage),
    });
  } catch (err) {
    refundServerKeyRequest(prepared.user.id, Boolean(prepared.apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Failed to generate explanation.';
    const status =
      message.includes('GEMINI_API_KEY') || message.includes('Server Gemini key use is disabled')
        ? 503
        : 500;
    res.status(status).json({ error: message });
  }
});

app.post('/api/chats/:chatId/messages/stream', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const prepared = await prepareChatMessageTurn(req, res);
  if (!prepared) return;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  try {
    const result = await generateGroundedExplanationStream(
      prepared.data,
      prepared.question,
      prepared.context,
      prepared.history,
      (chunk) => {
        if (!clientClosed) {
          res.write(`event: delta\ndata: ${JSON.stringify({ text: chunk })}\n\n`);
        }
      },
      { apiKeyOverride: prepared.apiKeyOverride, modelOverride: prepared.modelOverride }
    );
    const saved = finalizeChatExchange(prepared, result);
    if (!saved) {
      if (!clientClosed) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: 'Chat was deleted before the answer could be saved.' })}\n\n`);
      }
      res.end();
      return;
    }
    if (!clientClosed) {
      res.write(
        `event: done\ndata: ${JSON.stringify({
          answer: result.answer,
          citations: result.citations,
          confidenceSummary: result.confidenceSummary,
          modelUsed: result.modelUsed,
          userMessage: serializeChatMessage(saved.userMessage),
          assistantMessage: serializeChatMessage(saved.assistantMessage),
        })}\n\n`
      );
    }
    res.end();
  } catch (err) {
    refundServerKeyRequest(prepared.user.id, Boolean(prepared.apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Failed to generate explanation.';
    if (!clientClosed) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`);
    }
    res.end();
  }
});

// Stateless Interview Q&A Bank answer generation: zero server-side persistence on the free plan.
// shortcut: free Q&A sessions are ephemeral in client memory; add DB persistence gated on subscription tier when Premium launches.
app.post('/api/repositories/:id/interview-qa/answer', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  const body = req.body as Record<string, unknown> | null;
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  const parsedContext = chatContextSchema.safeParse(body?.context ?? {});
  if (!question || question.length > 4000 || !parsedContext.success) {
    res.status(400).json({ error: 'Enter a valid interview question and context.' });
    return;
  }

  const data = getAnalyzedRepo(repositoryId, user.id);
  if (!data || data.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository is not ready yet. Wait for analysis to finish.' });
    return;
  }

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const apiKeyOverride = userGeminiKey ? decryptStoredUserKey(userGeminiKey) : undefined;
  const modelOverride = userGeminiKey?.model ?? undefined;
  if (!apiKeyOverride) {
    res.status(503).json({
      error: 'Add your Google Gemini API key to generate interview answers.',
      code: 'GEMINI_KEY_REQUIRED',
    });
    return;
  }

  try {
    const result = await generateGroundedExplanation(
      data,
      question,
      parsedContext.data as ChatContext,
      [],
      { apiKeyOverride, modelOverride }
    );
    markUserApiKeyUsed(user.id, 'gemini', Date.now());
    if (result.modelUsed && result.modelUsed !== modelOverride) {
      updateUserApiKeyModel(user.id, 'gemini', result.modelUsed);
    }
    res.json({
      answer: result.answer,
      citations: result.citations,
      confidenceSummary: result.confidenceSummary,
      modelUsed: result.modelUsed,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate interview answer.';
    res.status(500).json({ error: message });
  }
});

const INTERVIEW_FOCUSES = new Set<InterviewFocus>([
  ...MOCK_INTERVIEW_FOCUS_OPTIONS.map((opt) => opt.value),
  'architecture',
  'scaling',
  'walkthrough',
]);
const INTERVIEW_LEVELS = new Set<InterviewLevel>(['junior', 'mid', 'senior']);

app.get('/api/repositories/:id/interviews', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const repositoryId = String(req.params.id);
  if (!getRepositoryRecord(repositoryId, user.id)) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  const used = getMockTestsUsed(user.id);
  const unlimited = isUnlimitedUser(user);
  res.json({
    sessions: listInterviewSessionsForRepository(user.id, repositoryId),
    mockTestLimit: {
      used,
      limit: unlimited ? 1000 : FREE_MOCK_TEST_LIMIT,
      reached: !unlimited && used >= FREE_MOCK_TEST_LIMIT,
      ...(unlimited ? { unlimited: true } : {}),
    },
  });
});

app.post('/api/interviews', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const unlimitedUser = isUnlimitedUser(user);
  const usedMockTests = getMockTestsUsed(user.id);
  if ((!unlimitedUser && usedMockTests >= FREE_MOCK_TEST_LIMIT) || pendingMockInterviewByUser.has(user.id)) {
    res.status(403).json({
      error: 'Free plan includes 1 mock test. A Pro subscription is required for additional mock tests.',
      code: 'FREE_MOCK_TEST_LIMIT_REACHED',
      mockTestLimit: {
        used: Math.max(usedMockTests, FREE_MOCK_TEST_LIMIT),
        limit: FREE_MOCK_TEST_LIMIT,
        reached: true,
      },
    });
    return;
  }
  const body = req.body as {
    repositoryId?: string;
    focus?: string;
    level?: string;
    maxQuestions?: number;
  };
  const repositoryId = typeof body.repositoryId === 'string' ? body.repositoryId.trim() : '';
  const focus: InterviewFocus = INTERVIEW_FOCUSES.has(body.focus as InterviewFocus)
    ? (body.focus as InterviewFocus)
    : 'mixed';
  const level: InterviewLevel = INTERVIEW_LEVELS.has(body.level as InterviewLevel)
    ? (body.level as InterviewLevel)
    : 'mid';
  const maxQuestions = Math.min(8, Math.max(3, Math.floor(Number(body.maxQuestions) || 5)));

  const repo = getAnalyzedRepo(repositoryId, user.id);
  if (!repo || repo.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository is not ready for an interview yet.' });
    return;
  }

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const apiKeyOverride = userGeminiKey ? decryptStoredUserKey(userGeminiKey) : undefined;
  const modelOverride = userGeminiKey?.model ?? undefined;
  if (!apiKeyOverride) {
    res.status(503).json({
      error: 'Add your Google Gemini API key to run mock interviews.',
      code: 'GEMINI_KEY_REQUIRED',
    });
    return;
  }

  pendingMockInterviewByUser.add(user.id);
  try {
    const turn = await generateInterviewTurn(
      repo,
      { focus, level, questionNumber: 1, maxQuestions, history: [] },
      { apiKeyOverride, modelOverride }
    );
    if (apiKeyOverride) markUserApiKeyUsed(user.id, 'gemini', Date.now());

    const now = Date.now();
    const focusLabel = formatInterviewFocusLabel(focus);
    const levelLabel = level.charAt(0).toUpperCase() + level.slice(1);
    const chat = createChat({
      id: `chat_${crypto.randomUUID()}`,
      userId: user.id,
      repositoryId,
      title: `Interview · ${focusLabel} (${levelLabel})`,
      now,
    });
    const session = createInterviewSession({
      id: `int_${crypto.randomUUID()}`,
      chatId: chat.id,
      userId: user.id,
      repositoryId,
      focus,
      level,
      maxQuestions,
      questionsAsked: 1,
      focusFiles: turn.focusFiles,
      now,
    });
    const nextUsed = incrementMockTestsUsed(user.id);
    const openingRecord = saveChatMessage(user.id, chat.id, {
      id: `msg_${crypto.randomUUID()}`,
      role: 'assistant',
      content: turn.answer,
      contextLabel: `Interview Q1/${maxQuestions} · ${focusLabel}`,
      citations: turn.citations,
      confidence: turn.confidenceSummary,
      createdAt: now,
    });

    res.status(201).json({
      chat,
      session,
      openingMessage: openingRecord ? serializeChatMessage(openingRecord) : undefined,
      modelUsed: turn.modelUsed,
      mockTestLimit: {
        used: nextUsed,
        limit: unlimitedUser ? 1000 : FREE_MOCK_TEST_LIMIT,
        reached: !unlimitedUser && nextUsed >= FREE_MOCK_TEST_LIMIT,
        ...(unlimitedUser ? { unlimited: true } : {}),
      },
    });
  } catch (err) {
    refundServerKeyRequest(user.id, Boolean(apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Unable to start interview session.';
    const status =
      message.includes('GEMINI_API_KEY') || message.includes('Server Gemini key use is disabled')
        ? 503
        : 500;
    res.status(status).json({ error: message });
  } finally {
    pendingMockInterviewByUser.delete(user.id);
  }
});

app.get('/api/chats/:chatId/interview', requireAuth, (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  const chat = getChat(user.id, chatId);
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }
  const session = getInterviewSessionByChatId(user.id, chatId) ?? null;
  res.json({ session });
});

app.post('/api/interviews/:chatId/answer', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  const { answer } = req.body as { answer?: string };
  if (!answer || typeof answer !== 'string' || !answer.trim()) {
    res.status(400).json({ error: 'Answer text is required.' });
    return;
  }
  const trimmedAnswer = answer.trim().slice(0, 6000);
  const session = getInterviewSessionByChatId(user.id, chatId);
  if (!session) {
    res.status(404).json({ error: 'Interview session not found.' });
    return;
  }
  if (session.status === 'completed') {
    res.status(409).json({ error: 'This interview session is already completed.' });
    return;
  }
  if (session.questionsAsked > session.maxQuestions) {
    res.status(409).json({ error: 'All interview questions have been answered. Click End & Grade to view your scorecard.' });
    return;
  }
  const repo = getAnalyzedRepo(session.repositoryId, user.id);
  if (!repo || repo.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository is not ready.' });
    return;
  }

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const apiKeyOverride = userGeminiKey ? decryptStoredUserKey(userGeminiKey) : undefined;
  const modelOverride = userGeminiKey?.model ?? undefined;
  if (!apiKeyOverride) {
    res.status(503).json({
      error: 'Add your Google Gemini API key to run mock interviews.',
      code: 'GEMINI_KEY_REQUIRED',
    });
    return;
  }

  const nextQuestionNumber = session.questionsAsked + 1;
  const history = getChatPromptHistory(user.id, chatId, 10, 8000) ?? [];

  try {
    const turn = await generateInterviewTurn(
      repo,
      {
        focus: session.focus,
        level: session.level,
        questionNumber: nextQuestionNumber,
        maxQuestions: session.maxQuestions,
        focusFiles: session.focusFiles,
        history,
        userAnswer: trimmedAnswer,
      },
      { apiKeyOverride, modelOverride }
    );
    if (apiKeyOverride) markUserApiKeyUsed(user.id, 'gemini', Date.now());

    const now = Date.now();
    const label =
      nextQuestionNumber > session.maxQuestions
        ? 'Interview Complete · Ready to Grade'
        : `Interview Q${nextQuestionNumber}/${session.maxQuestions}`;
    const saved = saveChatExchange(
      user.id,
      chatId,
      {
        id: `msg_${crypto.randomUUID()}`,
        role: 'user',
        content: trimmedAnswer,
        contextLabel: `Answer to Q${session.questionsAsked}`,
        createdAt: now,
      },
      {
        id: `msg_${crypto.randomUUID()}`,
        role: 'assistant',
        content: turn.answer,
        contextLabel: label,
        citations: turn.citations,
        confidence: turn.confidenceSummary,
        createdAt: now + 1,
      }
    );
    const updatedSession =
      updateInterviewSessionProgress(
        user.id,
        chatId,
        nextQuestionNumber,
        now + 1
      ) ?? session;

    res.json({
      session: updatedSession,
      readyToGrade: nextQuestionNumber > session.maxQuestions,
      userMessage: saved ? serializeChatMessage(saved.userMessage) : undefined,
      assistantMessage: saved ? serializeChatMessage(saved.assistantMessage) : undefined,
      modelUsed: turn.modelUsed,
    });
  } catch (err) {
    refundServerKeyRequest(user.id, Boolean(apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Unable to process interview answer.';
    const status =
      message.includes('GEMINI_API_KEY') || message.includes('Server Gemini key use is disabled')
        ? 503
        : 500;
    res.status(status).json({ error: message });
  }
});

app.post('/api/interviews/:chatId/grade', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const chatId = String(req.params.chatId);
  const session = getInterviewSessionByChatId(user.id, chatId);
  if (!session) {
    res.status(404).json({ error: 'Interview session not found.' });
    return;
  }
  if (session.status === 'completed' && session.scorecard) {
    res.json({ session, scorecard: session.scorecard });
    return;
  }
  const repo = getAnalyzedRepo(session.repositoryId, user.id);
  if (!repo || repo.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository is not ready.' });
    return;
  }

  const history = getChatPromptHistory(user.id, chatId, 16, 12000) ?? [];
  const answeredCount = history.filter((m) => m.role === 'user' && m.content.trim().length > 0).length;

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const apiKeyOverride = userGeminiKey ? decryptStoredUserKey(userGeminiKey) : undefined;
  const modelOverride = userGeminiKey?.model ?? undefined;
  if (answeredCount > 0 && !apiKeyOverride) {
    res.status(503).json({
      error: 'Add your Google Gemini API key to run mock interviews.',
      code: 'GEMINI_KEY_REQUIRED',
    });
    return;
  }

  try {
    const { scorecard, modelUsed } = await generateInterviewScorecard(
      repo,
      {
        focus: session.focus,
        level: session.level,
        focusFiles: session.focusFiles,
        maxQuestions: session.maxQuestions,
        history,
      },
      { apiKeyOverride, modelOverride }
    );
    if (answeredCount > 0 && apiKeyOverride) markUserApiKeyUsed(user.id, 'gemini', Date.now());
    const completed = completeInterviewSession(user.id, chatId, scorecard, Date.now()) ?? {
      ...session,
      status: 'completed' as const,
      scorecard,
    };
    res.json({ session: completed, scorecard, modelUsed });
  } catch (err) {
    refundServerKeyRequest(user.id, Boolean(apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Unable to grade interview session.';
    const status =
      message.includes('GEMINI_API_KEY') || message.includes('Server Gemini key use is disabled')
        ? 503
        : 500;
    res.status(status).json({ error: message });
  }
});

app.get('/api/repositories/:id/wiki', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data || data.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository analysis is not ready.' });
    return;
  }
  res.json({ chapters: buildWikiToc(data) });
});

app.get('/api/repositories/:id/wiki/:chapterId', optionalAuth, (req: Request, res: Response) => {
  const id = String(req.params.id);
  const chapterId = String(req.params.chapterId);
  const user = getRequestUser(res);
  const data = getAnalyzedRepo(id, user?.id);
  if (!data || data.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository analysis is not ready.' });
    return;
  }
  const result = getWikiChapter(data, chapterId);
  if (!result) {
    res.status(404).json({ error: 'Wiki chapter not found.' });
    return;
  }
  res.json(result);
});

app.post('/api/repositories/:id/wiki/:chapterId/generate', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const chapterId = String(req.params.chapterId);
  const user = getRequestUser(res)!;
  const data = getAnalyzedRepo(id, user.id);
  if (!data || data.record.stage !== 'ready') {
    res.status(404).json({ error: 'Repository analysis is not ready.' });
    return;
  }

  const existing = getWikiChapter(data, chapterId);
  if (!existing) {
    res.status(404).json({ error: 'Wiki chapter not found.' });
    return;
  }
  if (existing.page.generatedBy === 'gemini') {
    res.json(existing);
    return;
  }

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const apiKeyOverride = userGeminiKey ? decryptStoredUserKey(userGeminiKey) : undefined;
  const modelOverride = userGeminiKey?.model ?? undefined;
  if (!apiKeyOverride) {
    res.status(503).json({
      error: 'Add your Google Gemini API key to generate AI Code Wiki deep dives.',
      code: 'GEMINI_KEY_REQUIRED',
    });
    return;
  }

  try {
    const generated = await generateAiWikiChapter(data, chapterId, { apiKeyOverride, modelOverride });
    if (!generated) {
      refundServerKeyRequest(user.id, Boolean(apiKeyOverride));
      res.status(404).json({ error: 'Wiki chapter not found.' });
      return;
    }
    if (apiKeyOverride) markUserApiKeyUsed(user.id, 'gemini', Date.now());
    res.json(generated);
  } catch (err) {
    refundServerKeyRequest(user.id, Boolean(apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Unable to generate AI wiki chapter.';
    const status =
      message.includes('GEMINI_API_KEY') || message.includes('Server Gemini key use is disabled')
        ? 503
        : 500;
    res.status(status).json({ error: message });
  }
});

app.post('/api/tts', requireAuth, aiAndKeyLimiter, async (req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const { text } = req.body as { text?: string };
  if (!text || typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'Text is required for speech synthesis.' });
    return;
  }

  const userGeminiKey = getUserApiKey(user.id, 'gemini');
  const apiKeyOverride = userGeminiKey ? decryptStoredUserKey(userGeminiKey) : undefined;
  if (!reserveServerKeyRequest(user.id, Boolean(apiKeyOverride), isUnlimitedUser(user))) {
    res.status(429).json({ error: 'The server Gemini daily request limit has been reached. Try again tomorrow or use your own key.' });
    return;
  }
  try {
    const audio = await generateSpeechAudio(text, { apiKeyOverride });
    if (apiKeyOverride) markUserApiKeyUsed(user.id, 'gemini', Date.now());
    res.json(audio);
  } catch (err) {
    refundServerKeyRequest(user.id, Boolean(apiKeyOverride));
    const message = err instanceof Error ? err.message : 'Failed to synthesize speech.';
    const status =
      message.includes('GEMINI_API_KEY') || message.includes('Server Gemini key use is disabled')
        ? 503
        : 500;
    res.status(status).json({ error: message });
  }
});

app.post('/api/cache/clear', requireAuth, (_req: Request, res: Response) => {
  const user = getRequestUser(res)!;
  const cleared = clearRepositoryCache(user.id);
  res.json({ cleared });
});

// Ensure unmatched /api routes ALWAYS return JSON (never fall through to SPA HTML)
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Express JSON error handler so body-parser or route errors on /api/* never emit HTML
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/api/') || req.path === '/api') {
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    const message = err instanceof Error ? err.message : 'Internal server error.';
    res.status(status).json({ error: message });
    return;
  }
  next(err);
});

  return app;
}

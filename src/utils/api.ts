export class ApiHtmlFallbackError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiHtmlFallbackError';
    this.status = status;
  }
}

const AUTH_EXPIRED_EVENT = 'codebase-tutor:auth-expired';
const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let unauthorizedHandler: (() => void) | undefined;

export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
  unauthorizedHandler = handler;
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const entry = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!entry) return undefined;
  return decodeURIComponent(entry.slice(name.length + 1));
}

async function getCsrfToken(): Promise<string> {
  const cookieToken = readCookie('codebase_tutor_csrf');
  if (cookieToken) return cookieToken;

  const response = await fetch('/api/auth/csrf', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  const payload = await safeJson<{ csrfToken?: string }>(response);
  if (!response.ok) {
    throw new Error('Unable to initialize request security. Please reload and try again.');
  }
  const token = readCookie('codebase_tutor_csrf') || payload.csrfToken;
  if (!token) throw new Error('CSRF token was not set. Please reload and try again.');
  return token;
}

function getRequestPath(input: RequestInfo | URL): string {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  return new URL(rawUrl, typeof window === 'undefined' ? 'http://localhost' : window.location.href).pathname;
}

function handleUnauthorized(path: string): void {
  if (
    path === '/api/auth/login' ||
    path === '/api/auth/signup' ||
    path === '/api/auth/me' ||
    path === '/api/auth/logout'
  ) {
    return;
  }
  if (unauthorizedHandler) {
    unauthorizedHandler();
    return;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    window.location.assign('/login');
  }
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  headers.set('Accept', 'application/json');

  if (MUTATION_METHODS.has(method)) {
    headers.set('X-CSRF-Token', await getCsrfToken());
  }

  let response: Response;
  try {
    response = await fetch(input, {
      ...init,
      method,
      credentials: 'include',
      headers,
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(
        'Unable to reach the Plupus backend server. Please ensure the server is running and retry.'
      );
    }
    throw err;
  }

  if (response.status === 401) handleUnauthorized(getRequestPath(input));

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (
    response.status !== 204 &&
    !contentType.includes('application/json') &&
    !contentType.includes('+json') &&
    !contentType.includes('text/event-stream')
  ) {
    throw new ApiHtmlFallbackError(
      response.status,
      `API endpoint returned HTML instead of JSON (status ${response.status}). Please ensure the backend server is running and retry.`
    );
  }
  return response;
}

export async function safeJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) {
    throw new Error(`Server returned an empty response (status ${res.status}).`);
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('<')) {
    throw new ApiHtmlFallbackError(
      res.status,
      `API endpoint returned HTML instead of JSON (status ${res.status}). Please ensure the backend server is running and retry.`
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Invalid JSON response from server (status ${res.status}).`);
  }
}

const GITHUB_SLUG_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const RESERVED_GITHUB_PATHS = new Set([
  'settings', 'explore', 'features', 'marketplace', 'sponsors', 'topics',
  'trending', 'collections', 'orgs', 'login', 'signup', 'search',
  'notifications', 'issues', 'pulls',
]);

/** Returns an error message if input is not a valid GitHub repo URL, owner/repo, or bare repo name. */
export function validateGitHubImportInput(rawInput: string): string | null {
  const trimmed = rawInput.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!trimmed) return 'Enter a GitHub repository URL such as https://github.com/DietrichGebert/ponytail';

  if (GITHUB_SLUG_SEGMENT_RE.test(trimmed) && trimmed !== '.' && trimmed !== '..') {
    return null; // Bare repo name; server resolves using saved default GitHub owner.
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    const [owner, repo] = trimmed.split('/');
    if (
      owner !== '.' &&
      owner !== '..' &&
      repo !== '.' &&
      repo !== '..' &&
      !RESERVED_GITHUB_PATHS.has(owner.toLowerCase())
    ) {
      return null;
    }
    return 'Invalid GitHub owner or repository name.';
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return 'Only HTTPS GitHub repository URLs are allowed.';
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      return 'Only github.com repository URLs are allowed.';
    }
    if (parsed.username || parsed.password) {
      return 'GitHub URLs must not include embedded credentials.';
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (
      segments.length !== 2 ||
      !GITHUB_SLUG_SEGMENT_RE.test(segments[0]) ||
      !GITHUB_SLUG_SEGMENT_RE.test(segments[1]) ||
      segments[0] === '.' ||
      segments[0] === '..' ||
      segments[1] === '.' ||
      segments[1] === '..' ||
      RESERVED_GITHUB_PATHS.has(segments[0].toLowerCase())
    ) {
      return 'Enter a direct GitHub repository URL (e.g. https://github.com/owner/repository).';
    }
    return null;
  } catch {
    return 'Only GitHub repository URLs (https://github.com/owner/repo) or owner/repo are allowed.';
  }
}

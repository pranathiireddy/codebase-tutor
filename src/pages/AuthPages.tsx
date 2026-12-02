import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { TopNav } from '../components/TopNav';
import { ThemedSelect } from '../components/ThemedSelect';
import { useApp } from '../context/AppContext';
import { apiFetch, safeJson } from '../utils/api';
import type { UserProfile } from '../types/codebase';

function resolvePostAuthDestination(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  if (typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && from !== '/login' && from !== '/signup') {
    return from;
  }
  return '/';
}

function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4 shrink-0">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
      />
    </svg>
  );
}

function OAuthSignInOptions({ redirectAfter }: { redirectAfter: string }) {
  const [githubEnabled, setGithubEnabled] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [startingProvider, setStartingProvider] = useState<'google' | 'github' | null>(null);
  const [oauthStartError, setOauthStartError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadProviderConfig = async (
      provider: 'github' | 'google',
      setter: React.Dispatch<React.SetStateAction<boolean>>
    ) => {
      try {
        const res = await apiFetch(`/api/auth/${provider}/config`);
        if (!res.ok) return;
        const data = await safeJson<{ enabled?: boolean }>(res);
        if (active) setter(data.enabled === true);
      } catch {
        if (active) setter(false);
      }
    };
    void loadProviderConfig('github', setGithubEnabled);
    void loadProviderConfig('google', setGoogleEnabled);
    return () => {
      active = false;
    };
  }, []);

  const beginOAuth = async (provider: 'google' | 'github') => {
    if (startingProvider) return;
    setStartingProvider(provider);
    setOauthStartError(null);
    const startUrl = `/api/auth/${provider}/start?mode=json&redirect_after=${encodeURIComponent(redirectAfter)}`;
    try {
      const res = await apiFetch(startUrl, { cache: 'no-store' });
      const data = await safeJson<{ authorizationUrl?: string; error?: string }>(res);
      if (!res.ok || !data.authorizationUrl) {
        throw new Error(data.error || `Unable to start ${provider === 'google' ? 'Google' : 'GitHub'} sign-in.`);
      }
      window.location.assign(data.authorizationUrl);
    } catch (err) {
      setStartingProvider(null);
      setOauthStartError(err instanceof Error ? err.message : 'Unable to start sign-in. Please try again.');
    }
  };

  if (!githubEnabled && !googleEnabled) return null;
  return (
    <div className="space-y-2.5 border-t border-[#232832] pt-4">
      {oauthStartError && (
        <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">
          {oauthStartError}
        </div>
      )}
      {googleEnabled && (
        <button
          type="button"
          disabled={startingProvider !== null}
          onClick={() => void beginOAuth('google')}
          className="flex w-full items-center justify-center gap-2 rounded-md border border-[#3B414D] bg-[#0B0D10] px-4 py-2.5 text-xs font-semibold text-[#E6E9EF] transition-colors hover:border-sky-500 hover:text-sky-300 disabled:opacity-60 cursor-pointer"
        >
          <GoogleIcon />
          <span>{startingProvider === 'google' ? 'Connecting to Google...' : 'Continue with Google'}</span>
        </button>
      )}
      {githubEnabled && (
        <button
          type="button"
          disabled={startingProvider !== null}
          onClick={() => void beginOAuth('github')}
          className="flex w-full items-center justify-center gap-2 rounded-md border border-[#3B414D] bg-[#0B0D10] px-4 py-2.5 text-xs font-semibold text-[#E6E9EF] transition-colors hover:border-sky-500 hover:text-sky-300 disabled:opacity-60 cursor-pointer"
        >
          <GitHubIcon />
          <span>{startingProvider === 'github' ? 'Connecting to GitHub...' : 'Continue with GitHub'}</span>
        </button>
      )}
      <p className="text-center text-[11px] text-[#9CA3AF]">
        We only read your name, avatar and verified email
      </p>
    </div>
  );
}

function oauthErrorMessage(searchParams: URLSearchParams): string | null {
  const githubReason = searchParams.get('github_error');
  const googleReason = searchParams.get('google_error');
  const reason = googleReason ?? githubReason;
  if (!reason) return null;
  const provider = googleReason ? 'Google' : 'GitHub';
  const messages: Record<string, string> = {
    access_denied: `${provider} authorization was denied.`,
    unverified_email: `Add a primary verified email to your ${provider} account, then try again.`,
    existing_email: `That verified email already has an account. Sign in with your password first, then connect ${provider} in Settings.`,
    expired_attempt: `That ${provider} sign-in attempt expired or could not be verified. Please try again.`,
    invalid_code: `${provider} could not complete sign-in. Please try again.`,
    invalid_profile: `${provider} returned an incomplete profile. Please try again.`,
    provider_error: `${provider} could not complete sign-in. Please try again.`,
    pkce_rejected: `${provider} rejected PKCE for this application. Contact the site administrator.`,
    github_account_linked: 'That GitHub account is already connected to another account.',
    github_already_linked: 'A different GitHub account is already connected. Disconnect it first.',
    google_account_linked: 'That Google account is already connected to another account.',
    google_already_linked: 'A different Google account is already connected. Disconnect it first.',
    session_changed: `Your sign-in session changed. Sign in again before connecting ${provider}.`,
    private_access_denied: 'GitHub App access was not granted.',
    private_install_failed: 'The GitHub App could not be verified. Try again or contact the site administrator.',
  };
  return messages[reason] ?? `${provider} could not complete the request. Please try again.`;
}

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, setSession } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const postLoginPath = resolvePostAuthDestination(location.state);

  useEffect(() => {
    if (user) {
      navigate(postLoginPath, { replace: true });
    }
  }, [user, navigate, postLoginPath]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const json = await safeJson<{ user?: UserProfile; error?: string }>(res);
      if (!res.ok || !json.user) {
        throw new Error(json.error || 'Sign in failed.');
      }
      setSession(json.user);
      navigate(postLoginPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#E6E9EF]">
      <TopNav />
      <main className="mx-auto max-w-md px-6 py-16">
        <div className="rounded-xl border border-[#232832] bg-[#111419] p-6 space-y-5">
          <div>
            <h1 className="text-lg font-semibold text-[#F9FAFB]">Sign in to Plupus</h1>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Access your workspace preferences and imported repositories.
            </p>
          </div>

          {oauthErrorMessage(searchParams) && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
              {oauthErrorMessage(searchParams)}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="login-email" className="block text-xs font-medium text-[#D1D5DB]">
                Email
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3 py-2 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="login-password" className="block text-xs font-medium text-[#D1D5DB]">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3 py-2 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
            </div>

            {error && (
              <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-md bg-sky-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Signing in...' : 'Sign in'}
            </button>
          </form>

          <OAuthSignInOptions redirectAfter={postLoginPath} />

          <p className="text-center text-xs text-[#9CA3AF]">
            New to Plupus?{' '}
            <Link to="/signup" className="text-sky-400 hover:text-sky-300">
              Create an account
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}

export function SignupPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, setSession } = useApp();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('Student');
  const [password, setPassword] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const postSignupPath = resolvePostAuthDestination(location.state);

  useEffect(() => {
    if (user) {
      navigate(postSignupPath, { replace: true });
    }
  }, [user, navigate, postSignupPath]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!ageConfirmed) {
      setError('You must confirm that you are at least 13 years old to create an account.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, role, password, ageConfirmed }),
      });
      const json = await safeJson<{ user?: UserProfile; error?: string }>(res);
      if (!res.ok || !json.user) {
        throw new Error(json.error || 'Registration failed.');
      }
      setSession(json.user);
      navigate(postSignupPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#E6E9EF]">
      <TopNav />
      <main className="mx-auto max-w-md px-6 py-16">
        <div className="rounded-xl border border-[#232832] bg-[#111419] p-6 space-y-5">
          <div>
            <h1 className="text-lg font-semibold text-[#F9FAFB]">Create a Plupus account</h1>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Save your learning workspace preferences.
            </p>
          </div>

          {oauthErrorMessage(searchParams) && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
              {oauthErrorMessage(searchParams)}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="signup-name" className="block text-xs font-medium text-[#D1D5DB]">
                Full name
              </label>
              <input
                id="signup-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex Rivera"
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3 py-2 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signup-email" className="block text-xs font-medium text-[#D1D5DB]">
                Email
              </label>
              <input
                id="signup-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@university.edu"
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3 py-2 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signup-role" className="block text-xs font-medium text-[#D1D5DB]">
                Role
              </label>
              <ThemedSelect
                id="signup-role"
                ariaLabel="Role"
                value={role}
                onChange={setRole}
                options={[
                  { value: 'Student', label: 'Student' },
                  { value: 'Software Engineer', label: 'Software Engineer' },
                  { value: 'Educator', label: 'Educator' },
                  { value: 'Open Source Contributor', label: 'Open Source Contributor' },
                ]}
                className="w-full"
                buttonClassName="px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="signup-password" className="block text-xs font-medium text-[#D1D5DB]">
                Password (min 12 characters)
              </label>
              <input
                id="signup-password"
                type="password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-md border border-[#232832] bg-[#0B0D10] px-3 py-2 text-xs text-[#E6E9EF] placeholder-[#6B7280] focus:border-sky-500 focus:outline-none"
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#D1D5DB] cursor-pointer">
              <input
                type="checkbox"
                required
                checked={ageConfirmed}
                onChange={(e) => setAgeConfirmed(e.target.checked)}
                className="mt-0.5 rounded border-[#3B414D] bg-[#0B0D10] text-sky-500 focus:ring-sky-500"
              />
              <span>I confirm that I am at least 13 years old.</span>
            </label>

            {error && (
              <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-md bg-sky-500 px-4 py-2 text-xs font-semibold text-[#0B0D10] hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Creating account...' : 'Create account'}
            </button>
          </form>

          <OAuthSignInOptions redirectAfter={postSignupPath} />

          <p className="text-center text-xs text-[#9CA3AF]">
            Already have an account?{' '}
            <Link to="/login" className="text-sky-400 hover:text-sky-300">
              Sign in
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}

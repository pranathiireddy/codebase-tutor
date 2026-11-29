import { config } from './config.ts';

export type GoogleOAuthErrorCode =
  | 'access_denied'
  | 'provider_error'
  | 'pkce_rejected'
  | 'invalid_code'
  | 'unverified_email'
  | 'invalid_profile';

export class GoogleOAuthError extends Error {
  readonly code: GoogleOAuthErrorCode;

  constructor(code: GoogleOAuthErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'GoogleOAuthError';
  }
}

interface GoogleTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GoogleUserInfoResponse {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

function providerError(response: GoogleTokenResponse): GoogleOAuthError {
  if (response.error === 'access_denied') {
    return new GoogleOAuthError('access_denied', 'Google authorization was denied.');
  }
  const description = typeof response.error_description === 'string'
    ? response.error_description.toLowerCase()
    : '';
  if (description.includes('code_verifier') || description.includes('code_challenge')) {
    return new GoogleOAuthError(
      'pkce_rejected',
      'Google rejected PKCE for this application. Contact the site administrator.'
    );
  }
  if (
    response.error === 'invalid_grant' ||
    response.error === 'invalid_client' ||
    response.error === 'redirect_uri_mismatch'
  ) {
    return new GoogleOAuthError('invalid_code', 'Google could not complete sign-in. Please try again.');
  }
  return new GoogleOAuthError('provider_error', 'Google could not complete sign-in. Please try again.');
}

export function getGoogleAuthorizationUrl(state: string, codeChallenge: string): string {
  if (!config.googleOAuthConfigured || !config.googleOAuthClientId || !config.googleRedirectUri) {
    throw new Error('Google sign-in is not configured.');
  }
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', config.googleOAuthClientId);
  url.searchParams.set('redirect_uri', config.googleRedirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export async function fetchGoogleIdentity(
  code: string,
  codeVerifier: string
): Promise<{
  providerUserId: string;
  providerLogin: string;
  name: string;
  avatarUrl: string | null;
  verifiedEmail: string;
}> {
  if (
    !config.googleOAuthConfigured ||
    !config.googleOAuthClientId ||
    !config.googleOAuthClientSecret ||
    !config.googleRedirectUri
  ) {
    throw new Error('Google sign-in is not configured.');
  }

  const formBody = new URLSearchParams({
    client_id: config.googleOAuthClientId,
    client_secret: config.googleOAuthClientSecret,
    code,
    redirect_uri: config.googleRedirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Codebase-Tutor/1.0',
    },
    body: formBody.toString(),
    signal: AbortSignal.timeout(config.githubAuthTimeoutMs),
  });

  let tokenPayload: GoogleTokenResponse;
  try {
    tokenPayload = await tokenResponse.json() as GoogleTokenResponse;
  } catch {
    throw new GoogleOAuthError('provider_error', 'Google returned an invalid sign-in response.');
  }
  if (!tokenResponse.ok || tokenPayload.error || !tokenPayload.access_token) {
    throw providerError(tokenPayload);
  }

  const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${tokenPayload.access_token}`,
      'User-Agent': 'Codebase-Tutor/1.0',
    },
    signal: AbortSignal.timeout(config.githubAuthTimeoutMs),
  });
  if (!profileResponse.ok) {
    throw new GoogleOAuthError('provider_error', 'Unable to retrieve your Google profile.');
  }

  const profile = await profileResponse.json() as GoogleUserInfoResponse;
  if (!profile.sub || !profile.email) {
    throw new GoogleOAuthError('invalid_profile', 'Google returned an incomplete profile.');
  }
  if (profile.email_verified !== true) {
    throw new GoogleOAuthError(
      'unverified_email',
      'Your Google account email is not verified. Verify your email with Google and try again.'
    );
  }

  const normalizedEmail = profile.email.trim().toLowerCase();
  return {
    providerUserId: profile.sub,
    providerLogin: normalizedEmail,
    name: profile.name?.trim() || normalizedEmail.split('@')[0] || 'Google User',
    avatarUrl: typeof profile.picture === 'string' ? profile.picture : null,
    verifiedEmail: normalizedEmail,
  };
}

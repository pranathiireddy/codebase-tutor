import { findUserById, getOAuthAccountForUser } from './db/index.ts';

// Test/admin accounts are exempt from free-plan limits. Extra admins can be added via ADMIN_EMAILS (comma-separated).
const DEFAULT_ADMIN_EMAILS = ['pranathireddy1977@gmail.com'];

function adminEmails(): Set<string> {
  const extra = (process.env.ADMIN_EMAILS ?? '').split(',');
  return new Set([...DEFAULT_ADMIN_EMAILS, ...extra].map((e) => e.trim().toLowerCase()).filter(Boolean));
}

// Requires verified ownership via a linked Google OAuth account (Google verifies email_verified === true)
// or a verified primary account email so nobody can claim admin via unverified password signup.
export function isUnlimitedUser(user: { id: string; email: string } | undefined): boolean {
  if (!user) return false;
  const admins = adminEmails();
  const googleAccount = getOAuthAccountForUser(user.id, 'google');
  if (googleAccount && admins.has(googleAccount.providerLogin.trim().toLowerCase())) {
    return true;
  }
  if (!admins.has(user.email.trim().toLowerCase())) return false;
  const stored = findUserById(user.id);
  return Boolean(stored && (stored.emailVerifiedAt != null || getOAuthAccountForUser(user.id, 'github')));
}

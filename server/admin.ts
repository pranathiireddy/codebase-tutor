import { findUserById } from './db/index.ts';

// Test/admin accounts are exempt from free-plan limits. Extra admins can be added via ADMIN_EMAILS (comma-separated).
const DEFAULT_ADMIN_EMAILS = ['pranathireddy1977@gmail.com'];

function adminEmails(): Set<string> {
  const extra = (process.env.ADMIN_EMAILS ?? '').split(',');
  return new Set([...DEFAULT_ADMIN_EMAILS, ...extra].map((e) => e.trim().toLowerCase()).filter(Boolean));
}

// Requires a verified email (Google/GitHub sign-in) so nobody can claim admin by signing up with this address by password.
export function isUnlimitedUser(user: { id: string; email: string } | undefined): boolean {
  if (!user || !adminEmails().has(user.email.trim().toLowerCase())) return false;
  return findUserById(user.id)?.emailVerifiedAt != null;
}

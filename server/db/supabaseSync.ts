import type Database from 'better-sqlite3';
import { config } from '../config.ts';
import { redactSecrets } from '../redaction.ts';

const SESSION_TOUCH_THROTTLE_MS = 5 * 60 * 1000;
const lastSessionTouchSync = new Map<string, number>();

const PERSISTED_AUDIT_EVENTS = new Set([
  'signup',
  'login_locked',
  'password_changed',
  'account_deleted',
  'logout_everywhere',
]);

export function isSupabaseSyncEnabled(): boolean {
  return Boolean(
    config.nodeEnv !== 'test' &&
      config.supabaseUrl &&
      config.supabaseServiceRoleKey
  );
}

function supabaseAuthHeaders(serviceKey: string): Record<string, string> {
  // Modern Supabase sb_secret_ keys are opaque (non-JWT) and must only be sent in the apikey header.
  if (serviceKey.startsWith('sb_secret_')) {
    return { apikey: serviceKey };
  }
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };
}

function restHeaders(prefer = 'return=minimal'): Record<string, string> {
  return {
    ...supabaseAuthHeaders(config.supabaseServiceRoleKey!),
    'Content-Type': 'application/json',
    Prefer: prefer,
  };
}

function logSyncError(op: string, table: string, err: unknown): void {
  const msg = redactSecrets(err instanceof Error ? err.message : String(err));
  console.warn(`[supabase-sync] ${op} ${table} failed: ${msg}`);
}

export function syncUpsert(
  table: string,
  payload: Record<string, unknown> | Record<string, unknown>[],
  onConflict?: string
): void {
  if (!isSupabaseSyncEnabled()) return;
  const qs = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
  const url = `${config.supabaseUrl}/rest/v1/${encodeURIComponent(table)}${qs}`;
  void fetch(url, {
    method: 'POST',
    headers: restHeaders('resolution=merge-duplicates,return=minimal'),
    body: JSON.stringify(payload),
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
    })
    .catch((err: unknown) => logSyncError('upsert', table, err));
}

export function syncPatch(
  table: string,
  filterQuery: string,
  patch: Record<string, unknown>
): void {
  if (!isSupabaseSyncEnabled()) return;
  const url = `${config.supabaseUrl}/rest/v1/${encodeURIComponent(table)}?${filterQuery}`;
  void fetch(url, {
    method: 'PATCH',
    headers: restHeaders('return=minimal'),
    body: JSON.stringify(patch),
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
    })
    .catch((err: unknown) => logSyncError('patch', table, err));
}

export function syncDelete(table: string, filterQuery: string): void {
  if (!isSupabaseSyncEnabled()) return;
  const url = `${config.supabaseUrl}/rest/v1/${encodeURIComponent(table)}?${filterQuery}`;
  void fetch(url, {
    method: 'DELETE',
    headers: restHeaders('return=minimal'),
  })
    .then(async (res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
    })
    .catch((err: unknown) => logSyncError('delete', table, err));
}

export function syncSessionTouchThrottled(idHash: string, now: number): void {
  if (!isSupabaseSyncEnabled()) return;
  const prev = lastSessionTouchSync.get(idHash) ?? 0;
  if (now - prev < SESSION_TOUCH_THROTTLE_MS) return;
  lastSessionTouchSync.set(idHash, now);
  if (lastSessionTouchSync.size > 2000) {
    const oldest = lastSessionTouchSync.keys().next().value;
    if (oldest) lastSessionTouchSync.delete(oldest);
  }
  syncPatch('sessions', `id_hash=eq.${encodeURIComponent(idHash)}`, { last_seen_at: now });
}

export function shouldSyncAuditEvent(event: string): boolean {
  return PERSISTED_AUDIT_EVENTS.has(event);
}

async function fetchAllRows(
  baseUrl: string,
  serviceKey: string,
  table: string,
  extraQuery = ''
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const sep = extraQuery ? `&${extraQuery}` : '';
    const url = `${baseUrl}/rest/v1/${encodeURIComponent(table)}?select=*&limit=${pageSize}&offset=${offset}${sep}`;
    const res = await fetch(url, {
      headers: supabaseAuthHeaders(serviceKey),
    });
    if (!res.ok) {
      throw new Error(`GET ${table} returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const batch = (await res.json()) as Record<string, unknown>[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

interface TableHydrationSpec {
  table: string;
  columns: string[];
  extraQuery?: string;
}

export async function hydrateFromSupabase(
  db: Database.Database,
  override?: { supabaseUrl: string; serviceRoleKey: string }
): Promise<void> {
  const baseUrl = override?.supabaseUrl ?? config.supabaseUrl;
  const serviceKey = override?.serviceRoleKey ?? config.supabaseServiceRoleKey;
  if ((!override && !isSupabaseSyncEnabled()) || !baseUrl || !serviceKey) return;
  const now = Date.now();
  const specs: TableHydrationSpec[] = [
    {
      table: 'users',
      columns: [
        'id', 'email', 'name', 'role', 'email_verified_at', 'password_hash',
        'created_at', 'updated_at', 'failed_logins', 'locked_until', 'deleted_at',
      ],
    },
    {
      table: 'sessions',
      columns: ['id_hash', 'user_id', 'created_at', 'last_seen_at', 'expires_at', 'ip', 'user_agent', 'revoked_at'],
      extraQuery: `revoked_at=is.null&expires_at=gt.${now}`,
    },
    {
      table: 'oauth_accounts',
      columns: ['id', 'user_id', 'provider', 'provider_user_id', 'provider_login', 'avatar_url', 'created_at', 'last_login_at'],
    },
    {
      table: 'oauth_states',
      columns: ['state_hash', 'code_verifier_enc', 'purpose', 'user_id', 'redirect_after', 'provider', 'created_at', 'expires_at', 'used_at'],
      extraQuery: `used_at=is.null&expires_at=gt.${now}`,
    },
    {
      table: 'github_app_installations',
      columns: ['user_id', 'installation_id', 'account_login', 'access_token_enc', 'token_expires_at', 'created_at', 'last_used_at', 'revoked_at'],
    },
    {
      table: 'user_api_keys',
      columns: ['id', 'user_id', 'provider', 'ciphertext', 'iv', 'auth_tag', 'key_version', 'last4', 'model', 'created_at', 'last_used_at'],
    },
    {
      table: 'user_preferences',
      columns: ['user_id', 'editor_font_size', 'default_diagram_type', 'show_minimap', 'chat_retention_days', 'updated_at'],
    },
    {
      table: 'public_repository_owners',
      columns: ['repository_id', 'user_id', 'created_at'],
    },
    {
      table: 'gemini_daily_usage',
      columns: ['user_id', 'utc_date', 'request_count'],
    },
    {
      table: 'chats',
      columns: ['id', 'user_id', 'repository_id', 'title', 'created_at', 'updated_at'],
    },
    {
      table: 'messages',
      columns: ['id', 'chat_id', 'role', 'content', 'context_label', 'citations_json', 'confidence_json', 'created_at'],
    },
    {
      table: 'interview_sessions',
      columns: [
        'id', 'chat_id', 'user_id', 'repository_id', 'focus', 'level',
        'max_questions', 'questions_asked', 'status', 'focus_files_json',
        'scorecard_json', 'created_at', 'updated_at',
      ],
    },
    {
      table: 'explored_items',
      columns: ['user_id', 'repository_id', 'node_id', 'visited_at'],
    },
    {
      table: 'tour_progress',
      columns: ['user_id', 'repository_id', 'tour_id', 'step_index', 'completed_at'],
    },
  ];

  try {
    const fetched = await Promise.all(
      specs.map(async (spec) => ({
        spec,
        rows: await fetchAllRows(baseUrl, serviceKey, spec.table, spec.extraQuery),
      }))
    );

    const applyHydration = db.transaction(() => {
      for (const { spec, rows } of fetched) {
        if (rows.length === 0) continue;
        const placeholders = spec.columns.map(() => '?').join(', ');
        const stmt = db.prepare(
          `INSERT OR REPLACE INTO ${spec.table} (${spec.columns.join(', ')}) VALUES (${placeholders})`
        );
        for (const row of rows) {
          stmt.run(...spec.columns.map((col) => (row[col] === undefined ? null : row[col])));
        }
      }
    });
    db.pragma('foreign_keys = OFF');
    try {
      applyHydration();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    const totalRows = fetched.reduce((acc, item) => acc + item.rows.length, 0);
    console.log(`[supabase-sync] Hydrated ${totalRows} rows from Supabase Postgres.`);
  } catch (err) {
    logSyncError('hydrate', 'all', err);
  }
}

-- Plupus (codebase-tutor) — Supabase Postgres Schema (Free Beta Stage)
-- Paste into Supabase Dashboard -> SQL Editor and run once.
-- Also create a PRIVATE Storage bucket named `repo-snapshots` for gzipped repo snapshots.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  email_verified_at BIGINT,
  password_hash TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  failed_logins INTEGER NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  locked_until BIGINT,
  deleted_at BIGINT
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at BIGINT NOT NULL,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS audit_log_user_id_idx ON audit_log(user_id);
CREATE INDEX IF NOT EXISTS audit_log_created_at_idx ON audit_log(created_at);

CREATE TABLE IF NOT EXISTS public_repository_owners (
  repository_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS public_repository_owners_user_id_idx ON public_repository_owners(user_id);

CREATE TABLE IF NOT EXISTS gemini_daily_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  utc_date TEXT NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  PRIMARY KEY (user_id, utc_date)
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS chats_user_repository_updated_idx
  ON chats(user_id, repository_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  context_label TEXT,
  citations_json TEXT,
  confidence_json TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_chat_created_idx ON messages(chat_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  editor_font_size INTEGER NOT NULL DEFAULT 13 CHECK (editor_font_size BETWEEN 12 AND 15),
  default_diagram_type TEXT NOT NULL DEFAULT 'system_architecture',
  show_minimap INTEGER NOT NULL DEFAULT 1 CHECK (show_minimap IN (0, 1)),
  chat_retention_days INTEGER NOT NULL DEFAULT 0 CHECK (chat_retention_days BETWEEN 0 AND 3650),
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS explored_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  visited_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, repository_id, node_id)
);
CREATE INDEX IF NOT EXISTS explored_items_user_repository_idx ON explored_items(user_id, repository_id);

CREATE TABLE IF NOT EXISTS tour_progress (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  tour_id TEXT NOT NULL,
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  completed_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, repository_id, tour_id, step_index)
);
CREATE INDEX IF NOT EXISTS tour_progress_user_repository_idx ON tour_progress(user_id, repository_id);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'google')),
  provider_user_id TEXT NOT NULL,
  provider_login TEXT NOT NULL,
  avatar_url TEXT,
  created_at BIGINT NOT NULL,
  last_login_at BIGINT NOT NULL,
  UNIQUE (provider, provider_user_id),
  UNIQUE (user_id, provider)
);
CREATE INDEX IF NOT EXISTS oauth_accounts_user_id_idx ON oauth_accounts(user_id);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  code_verifier_enc TEXT,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'link', 'private_install')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  redirect_after TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'github' CHECK (provider IN ('github', 'google')),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT
);
CREATE INDEX IF NOT EXISTS oauth_states_expires_at_idx ON oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS github_app_installations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL,
  account_login TEXT NOT NULL,
  access_token_enc TEXT NOT NULL,
  token_expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  revoked_at BIGINT,
  PRIMARY KEY (user_id, installation_id)
);
CREATE INDEX IF NOT EXISTS github_app_installations_user_id_idx ON github_app_installations(user_id);

CREATE TABLE IF NOT EXISTS user_api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('gemini', 'github', 'github_owner')),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  last4 TEXT NOT NULL,
  model TEXT,
  created_at BIGINT NOT NULL,
  last_used_at BIGINT,
  UNIQUE (user_id, provider)
);
CREATE INDEX IF NOT EXISTS user_api_keys_user_id_idx ON user_api_keys(user_id);

CREATE TABLE IF NOT EXISTS interview_sessions (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  focus TEXT NOT NULL,
  level TEXT NOT NULL,
  max_questions INTEGER NOT NULL DEFAULT 5,
  questions_asked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  focus_files_json TEXT NOT NULL DEFAULT '[]',
  scorecard_json TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_user_repo
  ON interview_sessions (user_id, repository_id, updated_at DESC);

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;

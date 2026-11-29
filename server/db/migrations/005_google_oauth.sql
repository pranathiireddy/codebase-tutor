CREATE TABLE oauth_accounts_next (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'google')),
  provider_user_id TEXT NOT NULL,
  provider_login TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL,
  UNIQUE (provider, provider_user_id),
  UNIQUE (user_id, provider)
);

INSERT INTO oauth_accounts_next (
  id, user_id, provider, provider_user_id, provider_login, avatar_url, created_at, last_login_at
)
SELECT id, user_id, provider, provider_user_id, provider_login, avatar_url, created_at, last_login_at
FROM oauth_accounts;

DROP TABLE oauth_accounts;
ALTER TABLE oauth_accounts_next RENAME TO oauth_accounts;
CREATE INDEX oauth_accounts_user_id_idx ON oauth_accounts(user_id);

ALTER TABLE oauth_states ADD COLUMN provider TEXT NOT NULL DEFAULT 'github' CHECK (provider IN ('github', 'google'));

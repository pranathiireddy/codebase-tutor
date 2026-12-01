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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_interview_sessions_user_repo
  ON interview_sessions (user_id, repository_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS users (
  chat_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  mode TEXT NOT NULL DEFAULT 'video_creation',
  city TEXT NOT NULL DEFAULT 'کاشان',
  live_link TEXT,
  daily_analysis_time TEXT NOT NULL DEFAULT '09:00',
  daily_analysis_last_sent TEXT,
  business_daily_time TEXT NOT NULL DEFAULT '10:00',
  business_daily_last_sent TEXT,
  pending_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_daily_analysis ON users(daily_analysis_time, daily_analysis_last_sent, chat_id);
CREATE INDEX IF NOT EXISTS idx_users_business_daily ON users(business_daily_time, business_daily_last_sent, chat_id);
CREATE INDEX IF NOT EXISTS idx_users_updated ON users(updated_at DESC);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (chat_id) REFERENCES users(chat_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_projects_chat ON projects(chat_id, id);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('daily','monthly','yearly','date')),
  run_date TEXT,
  day_of_month INTEGER,
  month_day TEXT,
  time TEXT NOT NULL,
  body TEXT NOT NULL,
  last_sent_key TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (chat_id) REFERENCES users(chat_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_plans_due ON plans(time, kind, run_date, day_of_month, month_day, last_sent_key);
CREATE INDEX IF NOT EXISTS idx_plans_chat ON plans(chat_id, id);

CREATE TABLE IF NOT EXISTS flow_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  email TEXT NOT NULL,
  exhausted_at TEXT,
  notified INTEGER NOT NULL DEFAULT 0 CHECK (notified IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(chat_id, email),
  FOREIGN KEY (chat_id) REFERENCES users(chat_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_flow_refill ON flow_accounts(exhausted_at, notified);

CREATE TABLE IF NOT EXISTS conversation_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (chat_id) REFERENCES users(chat_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_conversation_history ON conversation_history(chat_id, mode, id DESC);

CREATE TABLE IF NOT EXISTS business_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  city TEXT NOT NULL,
  summary TEXT NOT NULL,
  growth REAL,
  competition REAL,
  free_opportunity REAL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (chat_id) REFERENCES users(chat_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_business_history ON business_history(chat_id, id DESC);

CREATE TABLE IF NOT EXISTS bot_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_tasks_queue ON bot_tasks(status, available_at, id);
CREATE INDEX IF NOT EXISTS idx_bot_tasks_stale ON bot_tasks(status, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_bot_tasks_chat_status ON bot_tasks(chat_id, status, kind);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL CHECK (level IN ('info','warning','error')),
  event TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_audit_events_time ON audit_events(created_at DESC);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_auth_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  success INTEGER NOT NULL CHECK (success IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_auth_attempts ON admin_auth_attempts(ip, created_at DESC, success);


-- Telegram retries failed webhooks. This ledger prevents one update from applying
-- the same database mutation twice while still allowing stale crashed updates to retry.
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','completed','failed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_processed_updates_status ON processed_updates(status, updated_at);

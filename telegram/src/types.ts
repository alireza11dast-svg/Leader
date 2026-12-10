export interface D1Meta {
  changes?: number;
  last_row_id?: number;
  duration?: number;
  [key: string]: unknown;
}

export interface D1Result<T = unknown> {
  success?: boolean;
  results?: T[];
  meta?: D1Meta;
  error?: string;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = unknown>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS?: AssetsFetcher;
  BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_PASSWORD: string;
  ADMIN_SESSION_SECRET: string;
  OPENROUTER_API_KEY?: string;
  DEFAULT_CITY?: string;
  LOG_LEVEL?: string;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface ScheduledControllerLike {
  cron: string;
  scheduledTime: number;
}

export interface UserRow {
  chat_id: string;
  username: string | null;
  first_name: string | null;
  mode: string;
  city: string;
  live_link: string | null;
  daily_analysis_time: string;
  daily_analysis_last_sent: string | null;
  business_daily_time: string;
  business_daily_last_sent: string | null;
  pending_json: string | null;
}

export interface ProjectRow {
  id: number;
  chat_id: string;
  text: string;
  created_at: string;
}

export interface PlanRow {
  id: number;
  chat_id: string;
  kind: "daily" | "monthly" | "yearly" | "date";
  run_date: string | null;
  display_date: string | null;
  day_of_month: number | null;
  month_day: string | null;
  time: string;
  body: string;
  last_sent_key: string | null;
}

export interface FlowAccountRow {
  id: number;
  chat_id: string;
  email: string;
  exhausted_at: string | null;
  notified: number;
}

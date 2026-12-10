"""Dependency-free SQLite and admin-script smoke tests for the HORUS Worker."""
from pathlib import Path
import re
import sqlite3
import subprocess

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = sorted((ROOT / "migrations").glob("*.sql"))
ADMIN_HTML = ROOT / "public" / "admin.html"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    require(bool(MIGRATIONS), "no D1 migrations found")
    for migration in MIGRATIONS:
        db.executescript(migration.read_text(encoding="utf-8"))

    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    expected = {"users", "projects", "plans", "flow_accounts", "conversation_history", "business_history", "bot_tasks", "audit_events", "system_settings", "admin_auth_attempts", "processed_updates"}
    require(expected.issubset(tables), "one or more D1 migration tables are missing")
    plan_columns = {row[1] for row in db.execute("PRAGMA table_info(plans)")}
    require("display_date" in plan_columns, "plans table is missing Jalali display date column")

    db.execute("INSERT INTO users (chat_id, city) VALUES (?, ?)", ("123", "کاشان"))
    db.execute("INSERT INTO plans (chat_id, kind, time, body, display_date) VALUES (?, 'daily', ?, ?, ?)", ("123", "09:00", "تست یادآوری", None))

    plan = db.execute("SELECT id FROM plans WHERE time <= ? AND (last_sent_key IS NULL OR last_sent_key != ?)", ("09:00", "2026-12-10")).fetchone()
    require(plan is not None, "expected a due reminder")
    db.execute("UPDATE plans SET last_sent_key = ? WHERE id = ? AND (last_sent_key IS NULL OR last_sent_key != ?)", ("2026-12-10", plan["id"], "2026-12-10"))
    duplicate_claim = db.execute("UPDATE plans SET last_sent_key = ? WHERE id = ? AND (last_sent_key IS NULL OR last_sent_key != ?)", ("2026-12-10", plan["id"], "2026-12-10"))
    require(duplicate_claim.rowcount == 0, "a reminder was claimed twice")

    first = db.execute("INSERT OR IGNORE INTO processed_updates (update_id, status) VALUES (?, 'processing')", (9001,))
    second = db.execute("INSERT OR IGNORE INTO processed_updates (update_id, status) VALUES (?, 'processing')", (9001,))
    require(first.rowcount == 1 and second.rowcount == 0, "processed update ledger is not idempotent")

    payload = '{"scheduledDate":"2026-12-10"}'
    insert_sql = """INSERT INTO bot_tasks (chat_id, kind, payload_json)
      SELECT ?, 'project_analysis', ? WHERE NOT EXISTS (
        SELECT 1 FROM bot_tasks WHERE chat_id = ? AND kind = 'project_analysis'
        AND json_extract(payload_json, '$.scheduledDate') = ?
      )"""
    db.execute(insert_sql, ("123", payload, "123", "2026-12-10"))
    db.execute(insert_sql, ("123", payload, "123", "2026-12-10"))
    tasks = db.execute("SELECT COUNT(*) FROM bot_tasks WHERE chat_id = '123' AND kind = 'project_analysis'").fetchone()[0]
    require(tasks == 1, "daily task insertion created a duplicate")

    html = ADMIN_HTML.read_text(encoding="utf-8")
    scripts = re.findall(r"<script[^>]*>(.*?)</script>", html, flags=re.DOTALL | re.IGNORECASE)
    require(bool(scripts), "admin panel has no inline script")
    for script in scripts:
        result = subprocess.run(["node", "--check", "-"], input=script, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        require(result.returncode == 0, f"admin script syntax error: {result.stderr}")
    print(f"PASS: {len(expected)} schema tables, {len(MIGRATIONS)} migrations, Jalali display column, reminder claim, update dedupe, daily task idempotency, admin JS syntax")


if __name__ == "__main__":
    main()

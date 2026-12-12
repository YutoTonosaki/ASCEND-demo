export const SCHEMA_VERSION = 1;
export const RULES_VERSION = 1;
export const schema = [
    `CREATE TABLE xp_metadata (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    schema_version INTEGER NOT NULL CHECK(schema_version=1),
    rules_version INTEGER NOT NULL CHECK(rules_version=1),
    database_name TEXT NOT NULL,
    activation_committed INTEGER NOT NULL DEFAULT 0 CHECK(activation_committed IN (0,1))
  )`,
    `CREATE TABLE xp_activation (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    activated_at TEXT NOT NULL
  )`,
    `CREATE TABLE xp_excluded_sessions (session_id TEXT PRIMARY KEY NOT NULL)`,
    `CREATE TABLE xp_daily_awards (
    local_day TEXT PRIMARY KEY NOT NULL,
    award_id TEXT NOT NULL UNIQUE,
    amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount IN (0,15,30,45,60))
  )`,
    `CREATE TABLE xp_session_receipts (
    session_id TEXT PRIMARY KEY NOT NULL,
    local_day TEXT NOT NULL REFERENCES xp_daily_awards(local_day) ON DELETE RESTRICT,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    context_version INTEGER NOT NULL CHECK(context_version=1),
    time_zone TEXT,
    offset_minutes INTEGER NOT NULL CHECK(typeof(offset_minutes)='integer' AND offset_minutes BETWEEN -840 AND 840),
    evidence_hash TEXT NOT NULL CHECK(length(evidence_hash)=64),
    evidence_version INTEGER NOT NULL CHECK(evidence_version=1)
  )`,
    `CREATE TABLE xp_set_evidence (
    session_id TEXT NOT NULL REFERENCES xp_session_receipts(session_id) ON DELETE RESTRICT,
    set_id TEXT NOT NULL,
    confirmed_at TEXT NOT NULL,
    actual_json TEXT NOT NULL,
    eligible INTEGER NOT NULL CHECK(eligible IN (0,1)),
    PRIMARY KEY(session_id,set_id)
  )`,
    `CREATE TABLE xp_quarantine_issues (
    local_day TEXT NOT NULL REFERENCES xp_daily_awards(local_day) ON DELETE RESTRICT,
    session_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    PRIMARY KEY(local_day,session_id,reason)
  )`,
    `CREATE INDEX xp_receipts_day ON xp_session_receipts(local_day,completed_at,session_id)`,
    `CREATE INDEX xp_eligible_day_join ON xp_set_evidence(session_id,eligible)`,
];

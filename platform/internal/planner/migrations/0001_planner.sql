-- migrate:allow blocking-index
-- The indexes are created with the tables, which are empty, so nothing waits on them.
-- The planner's collections. Each row keeps a whole document (a task, plan, schedule, person, view,
-- notification, page, task template or feed entry); the other columns copy the fields it is found and ordered by.

CREATE TABLE IF NOT EXISTS planner_tasks (
    id          TEXT PRIMARY KEY,
    plan_id     TEXT NOT NULL DEFAULT '',
    schedule_id TEXT NOT NULL DEFAULT '',
    parent_id   TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT '',
    doc         JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planner_tasks_plan ON planner_tasks (plan_id) WHERE plan_id <> '';
CREATE INDEX IF NOT EXISTS planner_tasks_schedule ON planner_tasks (schedule_id) WHERE schedule_id <> '';
CREATE INDEX IF NOT EXISTS planner_tasks_parent ON planner_tasks (parent_id) WHERE parent_id <> '';

CREATE TABLE IF NOT EXISTS planner_plans (
    id         TEXT PRIMARY KEY,
    status     TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS planner_schedules (
    id         TEXT PRIMARY KEY,
    site_id    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS planner_people (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS planner_views (
    id         TEXT PRIMARY KEY,
    owner      TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planner_views_owner ON planner_views (owner);

CREATE TABLE IF NOT EXISTS planner_notifications (
    id         TEXT PRIMARY KEY,
    recipient  TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planner_notifications_recipient ON planner_notifications (recipient, sort_at DESC);

CREATE TABLE IF NOT EXISTS planner_docs (
    id         TEXT PRIMARY KEY,
    plan_id    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planner_docs_plan ON planner_docs (plan_id);

CREATE TABLE IF NOT EXISTS planner_task_templates (
    id         TEXT PRIMARY KEY,
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS planner_feed (
    id         TEXT PRIMARY KEY,
    plan_id    TEXT NOT NULL DEFAULT '',
    sort_at    TEXT NOT NULL DEFAULT '',
    doc        JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS planner_feed_at ON planner_feed (sort_at DESC);
CREATE INDEX IF NOT EXISTS planner_feed_plan ON planner_feed (plan_id, sort_at DESC) WHERE plan_id <> '';

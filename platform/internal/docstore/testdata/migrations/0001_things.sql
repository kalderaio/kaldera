CREATE TABLE docstoretest_things (
    id         text PRIMARY KEY,
    owner      text NOT NULL DEFAULT '',
    due        text NOT NULL DEFAULT '',
    sort_at    text NOT NULL DEFAULT '',
    doc        jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE docstoretest_plain (
    id         text PRIMARY KEY,
    doc        jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

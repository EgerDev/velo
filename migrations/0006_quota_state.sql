-- Durable shared storage for the download/metadata abuse-control buckets
-- (src/lib/quota-store.server.ts). Rate limiting previously lived in a
-- process-local Map, so every Vercel warm instance — and every cold start —
-- held its own token buckets and the guest/user per-IP caps were per-instance
-- only. Storing them keyed by quota identity makes the plans real across
-- instances. Rows are recreated on demand, so the sweeper may drop any row
-- that has been idle beyond a plan window: the next touch refills it to the
-- identical full state. `key` mirrors the quota identity (`guest:…`, `ip:…`,
-- `user:…`, `meta:…`) and never holds a cookie, credential, or bearer value.
create table if not exists velo_quota_state (
  key         text primary key,
  plan        text        not null,
  tokens      double precision not null default 0,
  updated_at  timestamptz not null default now(),
  spends      jsonb       not null default '[]'::jsonb,
  constraint velo_quota_tokens_nonnegative check (tokens >= 0)
);
create index if not exists velo_quota_sweep_idx on velo_quota_state (updated_at);

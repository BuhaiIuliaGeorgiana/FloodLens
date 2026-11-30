alter table public.pipeline_runs
  add column if not exists source_details jsonb not null default '{}'::jsonb;

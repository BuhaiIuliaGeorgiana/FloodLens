begin;
create table if not exists public.pipeline_run_logs (
    id bigint generated always as identity primary key,
    run_id uuid not null references public.pipeline_runs(id) on delete cascade,
    created_at timestamptz not null default clock_timestamp(),
    source text not null,
    entry text not null
);
create index if not exists pipeline_run_logs_run_idx on public.pipeline_run_logs(run_id,id);
alter table public.pipeline_run_logs enable row level security;
revoke all on public.pipeline_run_logs from public,anon,authenticated;
grant select on public.pipeline_run_logs to anon,authenticated;
grant select,insert,delete on public.pipeline_run_logs to service_role;
grant usage on sequence public.pipeline_run_logs_id_seq to service_role;
drop policy if exists fl_read_run_log on public.pipeline_run_logs;
create policy fl_read_run_log on public.pipeline_run_logs for select to anon,authenticated
using (exists(select 1 from public.pipeline_runs r where r.id=run_id));

create or replace function public.fl_log_pipeline_state() returns trigger
language plpgsql set search_path = '' as $$
declare
    previous_sources jsonb := '{}'::jsonb;
begin
    if TG_OP = 'UPDATE' then previous_sources := old.source_status; end if;
    if TG_OP = 'INSERT' or new.status is distinct from old.status then
        insert into public.pipeline_run_logs(run_id,source,entry) values(new.id,'pipeline',new.status);
    end if;
    insert into public.pipeline_run_logs(run_id,source,entry)
        select new.id,s.key,s.value from jsonb_each_text(new.source_status) s
        where s.value is distinct from (previous_sources ->> s.key);
    return new;
end;
$$;
drop trigger if exists fl_log_pipeline_state on public.pipeline_runs;
create trigger fl_log_pipeline_state after insert or update of status,source_status on public.pipeline_runs
for each row execute function public.fl_log_pipeline_state();
notify pgrst,'reload schema';
commit;

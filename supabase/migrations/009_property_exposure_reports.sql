begin;
alter table public.event_layers add column if not exists observation_id text;
-- Păstrăm regula existentă pentru tipuri și permitem acoperirea validă.
do $$
declare rule record;
begin
 for rule in select conname, pg_get_expr(conbin,conrelid) as expression
 from pg_constraint where conrelid='public.event_layers'::regclass and contype='c'
 and conname='event_layers_layer_type_check'
 loop
   execute format('alter table public.event_layers drop constraint %I',rule.conname);
   execute format('alter table public.event_layers add constraint %I check ((%s) or (layer_type = %L and kind = %L))',
     rule.conname,rule.expression,'valid_coverage','geojson');
 end loop;
end $$;

create table public.event_reports (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null references public.flood_events(id) on delete cascade,
 company_id uuid not null references public.companies(id),
 name text not null check (length(name) between 1 and 200),
 report_type text not null,
 observation_id text,
 source text,
 acquired_at timestamptz,
 created_at timestamptz not null default now(),
 created_by uuid default auth.uid()
);
alter table public.event_reports enable row level security;
revoke all on public.event_reports from public,anon,authenticated;
grant select on public.event_reports to authenticated;
grant insert (id,event_id,company_id,name,report_type,observation_id,source,acquired_at) on public.event_reports to authenticated;
create policy fl_reports_read on public.event_reports for select to authenticated
 using (public.fl_can_access_company(company_id) and exists (
   select 1 from public.flood_events e where e.id=event_id and e.company_id=event_reports.company_id));
create policy fl_reports_create on public.event_reports for insert to authenticated
 with check (public.fl_can_access_company(company_id) and exists (
   select 1 from public.flood_events e where e.id=event_id and e.company_id=event_reports.company_id));
insert into storage.buckets(id,name,public) values ('company-reports','company-reports',false);
create policy fl_report_objects_read on storage.objects for select to authenticated
 using (bucket_id='company-reports' and exists (
   select 1 from public.event_reports r where storage.objects.name=r.id::text||'.xlsx'));
create policy fl_report_objects_create on storage.objects for insert to authenticated
 with check (bucket_id='company-reports' and exists (
   select 1 from public.event_reports r where storage.objects.name=r.id::text||'.xlsx' and r.created_by=auth.uid()));
create policy fl_report_objects_anon on storage.objects as restrictive for all to anon
 using (bucket_id<>'company-reports') with check (bucket_id<>'company-reports');
create policy fl_report_objects_read_gate on storage.objects as restrictive for select to authenticated
 using (bucket_id<>'company-reports' or exists (select 1 from public.event_reports r where storage.objects.name=r.id::text||'.xlsx'));
create policy fl_report_objects_create_gate on storage.objects as restrictive for insert to authenticated
 with check (bucket_id<>'company-reports' or exists (select 1 from public.event_reports r where storage.objects.name=r.id::text||'.xlsx' and r.created_by=auth.uid()));
create policy fl_report_objects_immutable on storage.objects as restrictive for update to anon,authenticated
 using (bucket_id<>'company-reports') with check (bucket_id<>'company-reports');
create policy fl_report_objects_delete_gate on storage.objects as restrictive for delete to anon,authenticated
 using (bucket_id<>'company-reports');
create function public.fl_discard_pending_report(p_id uuid) returns void
language sql security definer set search_path='' as $$
 delete from public.event_reports r where r.id=p_id and r.created_by=auth.uid()
 and public.fl_can_access_company(r.company_id)
 and not exists (select 1 from storage.objects o where o.bucket_id='company-reports' and o.name=r.id::text||'.xlsx');
$$;
revoke all on function public.fl_discard_pending_report(uuid) from public;
grant execute on function public.fl_discard_pending_report(uuid) to authenticated;
-- Listăm numai rapoartele cu fișierul deja încărcat.
create function public.fl_list_event_reports(p_event uuid, p_company uuid)
returns setof public.event_reports
language sql stable security invoker set search_path='' as $$
 select r.* from public.event_reports r
 where r.event_id=p_event and r.company_id=p_company and exists (
   select 1 from storage.objects o where o.bucket_id='company-reports' and o.name=r.id::text||'.xlsx')
 order by r.created_at desc;
$$;
revoke all on function public.fl_list_event_reports(uuid,uuid) from public;
grant execute on function public.fl_list_event_reports(uuid,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;

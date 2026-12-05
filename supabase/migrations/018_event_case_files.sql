begin;
create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
grant usage on schema extensions to authenticated;

-- The caller's event, property and client read policies also apply inside this function.
create function public.fl_case_candidates(p_event uuid)
returns table(property_id uuid, client_id uuid, property_name text, client_name text, locality text)
language sql stable security invoker set search_path = pg_catalog, extensions, public as $$
 select p.id,p.client_id,p.name,c.name,p.locality
 from public.flood_events e
 join public.client_properties p on p.company_id=e.company_id
 join public.company_clients c on c.id=p.client_id and c.company_id=e.company_id
 where e.id=p_event and e.visibility='private' and public.fl_can_access_company(e.company_id)
 and st_intersects(st_setsrid(st_geomfromgeojson(e.aoi_geojson::text),4326),
     case when p.boundary_geojson is not null then
        st_makevalid(st_setsrid(st_geomfromgeojson(p.boundary_geojson::text),4326))
     when p.latitude is not null and p.longitude is not null then st_setsrid(st_makepoint(p.longitude,p.latitude),4326)
     end)
 order by c.name,p.name,p.id;
$$;
revoke all on function public.fl_case_candidates(uuid) from public,anon;
grant execute on function public.fl_case_candidates(uuid) to authenticated;

create table public.event_case_files (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null references public.flood_events(id) on delete restrict,
 property_id uuid not null references public.client_properties(id) on delete restrict,
 created_at timestamptz not null default now(),
 unique(event_id,property_id)
);
alter table public.event_case_files enable row level security;
revoke all on public.event_case_files from public,anon,authenticated;
grant select,insert(event_id,property_id) on public.event_case_files to authenticated;
create policy fl_cases_read on public.event_case_files for select to authenticated using (
 exists(select 1 from public.flood_events e join public.client_properties p on p.company_id=e.company_id
 where e.id=event_id and p.id=property_id and e.visibility='private' and public.fl_can_access_company(e.company_id))
);
create policy fl_cases_create on public.event_case_files for insert to authenticated with check (
 property_id in (select v.property_id from public.fl_case_candidates(event_id) v)
);
create function public.fl_open_case(p_event uuid,p_property uuid) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare result uuid;
begin
 select id into result from public.event_case_files where event_id=p_event and property_id=p_property;
 if result is not null then return result; end if;
 insert into public.event_case_files(event_id,property_id) values(p_event,p_property)
 on conflict(event_id,property_id) do nothing returning id into result;
 if result is null then
   select id into strict result from public.event_case_files where event_id=p_event and property_id=p_property;
 end if;
 return result;
end;
$$;
revoke all on function public.fl_open_case(uuid,uuid) from public,anon;
grant execute on function public.fl_open_case(uuid,uuid) to authenticated;

create table public.case_field_notes (
 id uuid primary key default gen_random_uuid(),
 case_id uuid not null references public.event_case_files(id),
 created_at timestamptz not null default now(),
 body text not null check(length(trim(body)) between 1 and 5000)
);
create index case_field_notes_chronology on public.case_field_notes(case_id,created_at);
alter table public.case_field_notes enable row level security;
revoke all on public.case_field_notes from public,anon,authenticated;
grant select,insert(id,case_id,body) on public.case_field_notes to authenticated;
create policy fl_notes_read on public.case_field_notes for select to authenticated using (
 exists(select 1 from public.event_case_files c where c.id=case_id));
create policy fl_notes_add on public.case_field_notes for insert to authenticated with check (
 exists(select 1 from public.event_case_files c where c.id=case_id));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('case-field-photos','case-field-photos',false,10485760,array['image/jpeg','image/png','image/webp']);
create policy fl_case_photo_read on storage.objects for select to authenticated using (
 bucket_id='case-field-photos' and exists(select 1 from public.event_case_files c where c.id::text=split_part(name,'/',1)));
create policy fl_case_photo_add on storage.objects for insert to authenticated with check (
 bucket_id='case-field-photos' and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
 and exists(select 1 from public.event_case_files c where c.id::text=split_part(name,'/',1)));
notify pgrst,'reload schema';
commit;

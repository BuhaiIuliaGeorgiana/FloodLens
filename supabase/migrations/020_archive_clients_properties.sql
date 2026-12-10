-- Archive portfolio records without deleting their historical dossiers.
begin;

alter table public.company_clients add column archived_at timestamptz;
alter table public.client_properties add column archived_at timestamptz;
grant update (archived_at) on public.company_clients to authenticated;
grant update (archived_at) on public.client_properties to authenticated;

comment on column public.company_clients.archived_at is 'Archived clients and their properties are excluded from active portfolio workflows.';
comment on column public.client_properties.archived_at is 'Archived properties are excluded from active analysis; existing dossiers remain accessible.';

create or replace function public.fl_case_candidates(p_event uuid)
returns table(property_id uuid, client_id uuid, property_name text, client_name text, locality text)
language sql stable security invoker set search_path = pg_catalog, extensions, public as $$
 select p.id,p.client_id,p.name,c.name,p.locality
 from public.flood_events e
 join public.client_properties p on p.company_id=e.company_id
 join public.company_clients c on c.id=p.client_id and c.company_id=e.company_id
 where e.id=p_event and e.visibility='private' and public.fl_can_access_company(e.company_id)
 and p.archived_at is null and c.archived_at is null
 and st_intersects(st_setsrid(st_geomfromgeojson(e.aoi_geojson::text),4326),
     case when p.boundary_geojson is not null then
        st_makevalid(st_setsrid(st_geomfromgeojson(p.boundary_geojson::text),4326))
     when p.latitude is not null and p.longitude is not null then st_setsrid(st_makepoint(p.longitude,p.latitude),4326)
     end)
 order by c.name,p.name,p.id;
$$;
revoke all on function public.fl_case_candidates(uuid) from public,anon;
grant execute on function public.fl_case_candidates(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;

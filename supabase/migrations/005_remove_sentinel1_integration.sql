-- Retragem integrarea automata. Pastram evenimentele, firmele si datele existente.
-- Rulati dupa 003 si 004, cu workerul oprit.
begin;

create or replace function public.fl_create_event(p_event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare eid uuid; cid uuid; slug_value text; start_date timestamptz; end_date timestamptz;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 cid := nullif(p_event->>'company_id','')::uuid;
 if cid is not null and not public.fl_is_member(cid) then raise exception 'Company access denied'; end if;
 if coalesce(length(trim(p_event->>'title')),0) not between 1 and 120 then raise exception 'Invalid title'; end if;
 if p_event->'aoi'->>'type' is distinct from 'Polygon'
 or jsonb_typeof(p_event->'aoi'->'coordinates') is distinct from 'array' then
   raise exception 'A GeoJSON Polygon is required';
 end if;
 start_date := (p_event->>'event_start')::timestamptz;
 end_date := nullif(p_event->>'ended_at','')::timestamptz;
 if start_date is null or start_date > now() then raise exception 'A valid event start is required'; end if;
 if end_date is not null and end_date < start_date then raise exception 'End date must follow event start'; end if;
 eid := gen_random_uuid();
 slug_value := 'event-'||eid::text;
 -- Salvam numai evenimentul. Nu cream o cerere de procesare.
 insert into public.flood_events(id,slug,title,locality,county,started_at,ended_at,aoi_geojson,
   created_by,company_id,visibility)
 values(eid,slug_value,trim(p_event->>'title'),nullif(p_event->>'locality',''),nullif(p_event->>'county',''),
   start_date,end_date,p_event->'aoi',auth.uid(),cid,'private');
 return jsonb_build_object('id',eid,'slug',slug_value);
end;
$$;
revoke all on function public.fl_create_event(jsonb) from public;
grant execute on function public.fl_create_event(jsonb) to authenticated;

drop function if exists public.fl_enqueue_sentinel1(uuid,timestamptz);
drop function if exists public.fl_claim_run(uuid);
drop function if exists public.fl_heartbeat(uuid,uuid);
drop function if exists public.fl_finish_run(uuid,uuid,jsonb);
drop function if exists public.fl_can_process_event(uuid);
drop index if exists public.fl_one_active_run;

-- Nu stergem istoricul sau fisierele. Politicile bucketului privat raman active.
-- Coloanele existente sunt pastrate pentru a nu pierde date sau dependente.
commit;

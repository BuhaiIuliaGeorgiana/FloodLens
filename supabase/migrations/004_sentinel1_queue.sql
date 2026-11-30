begin;
alter table public.pipeline_runs add column requested_by uuid references auth.users(id);
alter table public.pipeline_runs add column input jsonb;
alter table public.pipeline_runs add column result jsonb;
alter table public.pipeline_runs add column worker_token uuid;
alter table public.pipeline_runs add column heartbeat_at timestamptz;
-- O singura cerere activa pe eveniment.
create unique index fl_one_active_run on public.pipeline_runs(event_id) where status in ('queued','processing');
revoke insert,update,delete on public.pipeline_runs from anon,authenticated;
grant all on public.pipeline_runs to service_role;

create function public.fl_enqueue_sentinel1(p_event uuid, p_search_end timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare e public.flood_events; run_id uuid; finish timestamptz;
begin
 if not public.fl_can_process_event(p_event) then raise exception 'Event access denied'; end if;
 select * into e from public.flood_events where id=p_event for update;
 select id into run_id from public.pipeline_runs where event_id=p_event and status in ('queued','processing');
 if found then return run_id; end if;
 finish := coalesce(p_search_end,e.search_end,now());
 if e.baseline_start is null or e.processing_grid is null or finish<=e.started_at or finish>now()+interval '1 minute' then
   raise exception 'Set valid baseline, search end and processing grid first';
 end if;
 insert into public.pipeline_runs(event_id,requested_by,input,source_status)
 values(e.id,auth.uid(),jsonb_build_object('event_id',e.id,'aoi',e.aoi_geojson,
   'baseline_start',e.baseline_start,'event_start',e.started_at,'search_end',finish,
   'grid',e.processing_grid,'sentinel1',jsonb_build_object('threshold_method','tile_otsu')),
   '{"sentinel1":"queued"}') returning id into run_id;
 return run_id;
end;
$$;

create function public.fl_create_event(p_event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare eid uuid; cid uuid; slug_value text; rid uuid;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 cid := nullif(p_event->>'company_id','')::uuid;
 if cid is not null and not public.fl_is_member(cid) then raise exception 'Company access denied'; end if;
 if coalesce(length(trim(p_event->>'title')),0) not between 1 and 120 then raise exception 'Invalid title'; end if;
 if p_event->'aoi'->>'type' is distinct from 'Polygon' or jsonb_typeof(p_event->'aoi'->'coordinates') is distinct from 'array' then
   raise exception 'A GeoJSON Polygon is required';
 end if;
 if p_event->'grid'->>'resolution' is distinct from '10' or p_event->'grid'->>'crs' is null
 or jsonb_typeof(p_event->'grid'->'origin') is distinct from 'array' then raise exception 'Invalid shared grid'; end if;
 if (p_event->>'baseline_start')::timestamptz is null or (p_event->>'search_end')::timestamptz is null then
   raise exception 'Processing dates required'; end if;
 if (p_event->>'event_start')::timestamptz is null or (p_event->>'event_start')::timestamptz > now() then
   raise exception 'A valid event start is required'; end if;
 eid := gen_random_uuid(); slug_value := 'event-'||eid::text;
 insert into public.flood_events(id,slug,title,locality,county,started_at,ended_at,aoi_geojson,
   created_by,company_id,visibility,baseline_start,search_end,processing_grid)
 values(eid,slug_value,trim(p_event->>'title'),nullif(p_event->>'locality',''),nullif(p_event->>'county',''),
   (p_event->>'event_start')::timestamptz,nullif(p_event->>'ended_at','')::timestamptz,p_event->'aoi',
   auth.uid(),cid,'private',(p_event->>'baseline_start')::timestamptz,(p_event->>'search_end')::timestamptz,p_event->'grid');
 rid := public.fl_enqueue_sentinel1(eid);
 return jsonb_build_object('id',eid,'slug',slug_value,'run_id',rid);
end;
$$;
revoke all on function public.fl_create_event(jsonb),public.fl_enqueue_sentinel1(uuid,timestamptz) from public;
grant execute on function public.fl_create_event(jsonb),public.fl_enqueue_sentinel1(uuid,timestamptz) to authenticated;

-- Numai workerul poate prelua si termina cererile.
create function public.fl_claim_run(p_token uuid) returns setof public.pipeline_runs
language plpgsql security definer set search_path = '' as $$
begin
 if p_token is null then raise exception 'Worker token required'; end if;
 -- O rulare abandonata nu ramane blocata pentru totdeauna.
 update public.pipeline_runs set status='failed',message='Worker heartbeat expired; retry processing.',source_status='{"sentinel1":"failed"}'
 where status='processing' and heartbeat_at < now()-interval '10 minutes';
 return query update public.pipeline_runs set status='processing',worker_token=p_token,heartbeat_at=now(),source_status='{"sentinel1":"processing"}'
 where id=(select id from public.pipeline_runs where status='queued' and input is not null order by created_at for update skip locked limit 1)
 returning *;
end;
$$;
create function public.fl_heartbeat(p_run uuid,p_token uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
 update public.pipeline_runs set heartbeat_at=now() where id=p_run and worker_token=p_token and status='processing';
 return found;
end;
$$;
create function public.fl_finish_run(p_run uuid,p_token uuid,p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
 if coalesce(p_result->>'status','') not in ('ready','partial','waiting_for_data','failed') then raise exception 'Invalid result status'; end if;
 update public.pipeline_runs set status=p_result->>'status',message=p_result->>'reason',result=p_result,
 source_status=jsonb_build_object('sentinel1',p_result->>'status')
 where id=p_run and worker_token=p_token and status='processing';
 return found;
end;
$$;
revoke all on function public.fl_claim_run(uuid),public.fl_heartbeat(uuid,uuid),public.fl_finish_run(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fl_claim_run(uuid),public.fl_heartbeat(uuid,uuid),public.fl_finish_run(uuid,uuid,jsonb) to service_role;

-- Rezultatele firmelor nu ajung in bucketul public al demo-ului.
insert into storage.buckets(id,name,public) values('event-results','event-results',false) on conflict(id) do nothing;
do $$ begin
 if exists(select 1 from storage.buckets where id='event-results' and public) then
   raise exception 'event-results must be a private bucket';
 end if;
end $$;
create function public.fl_can_read_result(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
 select auth.uid() is not null and exists(select 1 from public.pipeline_runs r
 where r.id::text=split_part(p_path,'/',2) and r.event_id::text=split_part(p_path,'/',1)
 and r.status in ('ready','partial','waiting_for_data')
 and public.fl_can_read_event(r.event_id));
$$;
revoke all on function public.fl_can_read_result(text) from public;
grant execute on function public.fl_can_read_result(text) to anon,authenticated;
create policy fl_result_read on storage.objects for select to authenticated
 using (bucket_id='event-results' and public.fl_can_read_result(name));
create policy fl_result_read_fence on storage.objects as restrictive for select to anon,authenticated
 using (bucket_id<>'event-results' or (auth.uid() is not null and public.fl_can_read_result(name)));
create policy fl_result_insert_fence on storage.objects as restrictive for insert to anon,authenticated
 with check (bucket_id<>'event-results');
create policy fl_result_update_fence on storage.objects as restrictive for update to anon,authenticated
 using (bucket_id<>'event-results') with check (bucket_id<>'event-results');
create policy fl_result_delete_fence on storage.objects as restrictive for delete to anon,authenticated
 using (bucket_id<>'event-results');
commit;

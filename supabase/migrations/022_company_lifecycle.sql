begin;
alter table public.companies add column archived_at timestamptz, add column deletion_pending boolean not null default false;

create function public.fl_set_company_archived(p_company uuid,p_archive boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.companies where id=p_company for update;
 if not(public.fl_is_admin(p_company) and public.fl_profile_complete(p_company)) then raise exception 'Acces refuzat'; end if;
 if exists(select from public.companies where id=p_company and deletion_pending) then raise exception 'Ștergerea este în curs'; end if;
 if exists(select from public.pipeline_runs r join public.flood_events e on e.id=r.event_id where e.company_id=p_company and r.status in ('queued','processing')) then raise exception 'Există procesări active'; end if;
 update public.companies set archived_at=case when p_archive then coalesce(archived_at,now()) end where id=p_company;
end $$;

-- Retain only storage namespace keys so an already-running upload cannot recreate a deleted asset.
create table public.fl_retired_storage(bucket text not null, prefix text not null, primary key(bucket,prefix));
alter table public.fl_retired_storage enable row level security;
revoke all on public.fl_retired_storage from public,anon,authenticated;

-- Also protects writes from security-definer RPCs and backend workers.
create function public.fl_guard_company_record() returns trigger
language plpgsql security definer set search_path='' as $$
declare rowdata jsonb; cid uuid; disabled boolean;
begin
 if tg_op='DELETE' then rowdata=to_jsonb(old); else rowdata=to_jsonb(new); end if;
 if tg_op='UPDATE' and (
   (to_jsonb(old)->'company_id') is distinct from (rowdata->'company_id') or
   (to_jsonb(old)->'event_id') is distinct from (rowdata->'event_id') or
   (to_jsonb(old)->'case_id') is distinct from (rowdata->'case_id')) then
   raise exception 'Înregistrarea nu poate fi mutată în altă firmă sau în alt dosar';
 end if;
 if tg_table_name='companies' then
   if old.archived_at is not null and to_jsonb(new)-'archived_at'-'deletion_pending' <> to_jsonb(old)-'archived_at'-'deletion_pending' then raise exception 'Firma este arhivată'; end if;
   return new;
 elsif tg_table_name='case_field_notes' then
   select e.company_id into cid from public.event_case_files f join public.flood_events e on e.id=f.event_id where f.id=(rowdata->>'case_id')::uuid;
 elsif rowdata ? 'company_id' then cid=(rowdata->>'company_id')::uuid;
 else select company_id into cid from public.flood_events where id=(rowdata->>'event_id')::uuid;
 end if;
 select archived_at is not null into disabled from public.companies where id=cid for share;
 if disabled and not (tg_op='DELETE' and auth.role()='service_role' and current_setting('floodlens.deleting',true) is not distinct from cid::text)
 then raise exception 'Firma este arhivată'; end if;
 if tg_op='DELETE' then return old; end if; return new;
end $$;
create trigger fl_guard_company before update on public.companies for each row execute function public.fl_guard_company_record();
do $$ declare t text; begin
 foreach t in array array['company_members','company_invitations','company_member_profiles','company_clients','client_properties','flood_events','event_reports','pipeline_runs','event_layers','event_case_files','case_field_notes'] loop
 execute format('create trigger fl_guard_archived before insert or update or delete on public.%I for each row execute function public.fl_guard_company_record()',t);
 end loop;
end $$;

create function public.fl_company_files(p_company uuid)
returns table(bucket text, object_name text) language sql stable security definer set search_path='' as $$
 select o.bucket_id,o.name from storage.objects o where
 (o.bucket_id='case-field-photos' and exists(select from public.event_case_files f join public.flood_events e on e.id=f.event_id where e.company_id=p_company and f.id::text=split_part(o.name,'/',1)))
 or (o.bucket_id='company-reports' and exists(select from public.event_reports r where r.company_id=p_company and o.name=r.id::text||'.xlsx'))
 or (o.bucket_id='sentinel-products' and exists(select from public.flood_events e where e.company_id=p_company and e.visibility='private' and e.id::text=split_part(o.name,'/',1)))
 or (o.bucket_id='public-demo-layers' and exists(select from public.flood_events e where e.company_id=p_company and e.visibility='private' and e.slug=split_part(o.name,'/',1))
 and not exists(select from public.event_layers l join public.flood_events other on other.id=l.event_id where other.company_id is distinct from p_company and l.storage_path=o.name))
$$;

create function public.fl_company_asset_writable(p_bucket text,p_name text) returns boolean
language plpgsql security definer set search_path='' as $$
declare cid uuid; active boolean;
begin
 if exists(select from public.fl_retired_storage where bucket=p_bucket and prefix=split_part(p_name,'/',1)) then return false; end if;
 if p_bucket='case-field-photos' then select e.company_id into cid from public.event_case_files f join public.flood_events e on e.id=f.event_id where f.id::text=split_part(p_name,'/',1);
 elsif p_bucket='company-reports' then select company_id into cid from public.event_reports where id::text||'.xlsx'=p_name;
 elsif p_bucket='sentinel-products' then select company_id into cid from public.flood_events where id::text=split_part(p_name,'/',1);
 elsif p_bucket='public-demo-layers' then select company_id into cid from public.flood_events where slug=split_part(p_name,'/',1);
 end if;
 if cid is null then return true; end if;
 select archived_at is null into active from public.companies where id=cid for share;
 return coalesce(active,false);
end $$;
create function public.fl_guard_company_upload() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' then
   if to_jsonb(new)-'last_accessed_at' = to_jsonb(old)-'last_accessed_at' then return new; end if;
   if (old.bucket_id,old.name) is distinct from (new.bucket_id,new.name) and not public.fl_company_asset_writable(old.bucket_id,old.name) then raise exception 'Firma este arhivată'; end if;
 end if;
 if not public.fl_company_asset_writable(new.bucket_id,new.name) then raise exception 'Firma este arhivată'; end if;
 return new;
end $$;
create trigger fl_company_upload before insert or update on storage.objects for each row execute function public.fl_guard_company_upload();

create function public.fl_company_removal_summary(p_company uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not (public.fl_is_admin(p_company) and public.fl_profile_complete(p_company)) then raise exception 'Acces refuzat'; end if;
 return jsonb_build_object('Clienți',(select count(*) from public.company_clients where company_id=p_company),
 'Proprietăți',(select count(*) from public.client_properties where company_id=p_company),
 'Evenimente',(select count(*) from public.flood_events where company_id=p_company),
 'Dosare',(select count(*) from public.event_case_files f join public.flood_events e on e.id=f.event_id where e.company_id=p_company),
 'Note',(select count(*) from public.case_field_notes n join public.event_case_files f on f.id=n.case_id join public.flood_events e on e.id=f.event_id where e.company_id=p_company),
 'Invitații',(select count(*) from public.company_invitations where company_id=p_company),
 'Rapoarte',(select count(*) from public.event_reports where company_id=p_company),
 'Rulări',(select count(*) from public.pipeline_runs r join public.flood_events e on e.id=r.event_id where e.company_id=p_company),
 'Membri',(select count(*) from public.company_members where company_id=p_company),
 'Fișiere',(select count(*) from public.fl_company_files(p_company)));
end $$;

create function public.fl_begin_company_deletion(p_company uuid,p_name text) returns void language plpgsql security definer set search_path='' as $$
declare c public.companies;
begin
 select * into c from public.companies where id=p_company for update;
 if not found or not (public.fl_is_admin(p_company) and public.fl_profile_complete(p_company)) then raise exception 'Acces refuzat'; end if;
 if p_name is distinct from c.name or c.archived_at is null then raise exception 'Arhivează firma și confirmă denumirea exactă'; end if;
 if exists(select from public.pipeline_runs r join public.flood_events e on e.id=r.event_id where e.company_id=p_company and r.status in ('queued','processing')) then raise exception 'Există procesări active'; end if;
 update public.companies set deletion_pending=true where id=p_company;
end $$;

create function public.fl_finish_company_deletion(p_company uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.companies where id=p_company and deletion_pending for update;
 if not found or exists(select from public.fl_company_files(p_company)) then raise exception 'Curățarea fișierelor nu este finalizată'; end if;
 insert into public.fl_retired_storage
 select 'sentinel-products',id::text from public.flood_events where company_id=p_company
 union all select 'public-demo-layers',slug from public.flood_events where company_id=p_company
 union all select 'case-field-photos',f.id::text from public.event_case_files f join public.flood_events e on e.id=f.event_id where e.company_id=p_company
 union all select 'company-reports',r.id::text||'.xlsx' from public.event_reports r where r.company_id=p_company
 on conflict do nothing;
 perform set_config('floodlens.deleting',p_company::text,true);
 delete from public.case_field_notes where case_id in(select f.id from public.event_case_files f join public.flood_events e on e.id=f.event_id where e.company_id=p_company);
 delete from public.event_case_files where event_id in(select id from public.flood_events where company_id=p_company);
 delete from public.event_reports where company_id=p_company;
 delete from public.event_layers where event_id in(select id from public.flood_events where company_id=p_company);
 delete from public.pipeline_runs where event_id in(select id from public.flood_events where company_id=p_company);
 delete from public.flood_events where company_id=p_company;
 delete from public.client_properties where company_id=p_company;
 delete from public.companies where id=p_company;
end $$;

revoke all on function public.fl_company_files(uuid),public.fl_finish_company_deletion(uuid),public.fl_guard_company_record(),public.fl_company_asset_writable(text,text),public.fl_guard_company_upload() from public,anon,authenticated;
grant execute on function public.fl_company_files(uuid),public.fl_finish_company_deletion(uuid) to service_role;
revoke all on function public.fl_set_company_archived(uuid,boolean),public.fl_company_removal_summary(uuid),public.fl_begin_company_deletion(uuid,text) from public,anon;
grant execute on function public.fl_set_company_archived(uuid,boolean),public.fl_company_removal_summary(uuid),public.fl_begin_company_deletion(uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;

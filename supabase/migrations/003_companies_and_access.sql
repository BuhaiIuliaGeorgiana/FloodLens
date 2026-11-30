-- Rulati dupa 001 si 002. Datele demo existente sunt pastrate.
begin;

create table if not exists public.companies (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(trim(name)) > 0),
    company_type text not null default 'insurer' check (company_type in ('insurer','broker','public_authority','other')),
    website text, country text, created_at timestamptz not null default now()
);
create table if not exists public.company_members (
    company_id uuid not null references public.companies(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    role text not null check (role in ('admin','member')),
    primary key (company_id,user_id), created_at timestamptz not null default now()
);
create index if not exists company_members_user_idx on public.company_members(user_id);

create table public.company_clients (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references public.companies(id) on delete cascade,
    name text not null check (length(trim(name)) between 1 and 200),
    email text, phone text, created_at timestamptz not null default now()
);
create index company_clients_company_idx on public.company_clients(company_id);
create table public.company_invitations (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references public.companies(id) on delete cascade,
    token_hash bytea not null unique,
    created_by uuid not null references auth.users(id),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null default (now()+interval '7 days'),
    used_by uuid references auth.users(id), used_at timestamptz, revoked_at timestamptz
);

-- Functiile citesc rolul din baza de date, nu din formular.
create function public.fl_is_member(p_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.company_members where company_id=p_company and user_id=(select auth.uid()));
$$;
create function public.fl_is_admin(p_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.company_members where company_id=p_company and user_id=(select auth.uid()) and role='admin');
$$;
revoke all on function public.fl_is_member(uuid), public.fl_is_admin(uuid) from public;
grant execute on function public.fl_is_member(uuid), public.fl_is_admin(uuid) to authenticated;

alter table public.companies enable row level security;
alter table public.company_members enable row level security;
alter table public.company_clients enable row level security;
alter table public.company_invitations enable row level security;
revoke all on public.companies, public.company_members, public.company_clients, public.company_invitations from anon, authenticated;
grant select on public.companies, public.company_members, public.company_clients to authenticated;
grant update (name,website,country) on public.companies to authenticated;
grant insert,update,delete on public.company_clients to authenticated;
grant select (id,company_id,created_by,created_at,expires_at,used_by,used_at,revoked_at) on public.company_invitations to authenticated;
grant all on public.companies, public.company_members, public.company_clients, public.company_invitations to service_role;

create policy fl_companies_read on public.companies for select to authenticated using (public.fl_is_member(id));
create policy fl_companies_update on public.companies for update to authenticated using (public.fl_is_admin(id)) with check (public.fl_is_admin(id));
-- Bariere restrictive: politicile mai vechi nu pot largi accesul.
create policy fl_companies_read_fence on public.companies as restrictive for select to authenticated using (public.fl_is_member(id));
create policy fl_companies_update_fence on public.companies as restrictive for update to authenticated using (public.fl_is_admin(id)) with check (public.fl_is_admin(id));
create policy fl_members_read on public.company_members for select to authenticated using (user_id=auth.uid() or public.fl_is_admin(company_id));
create policy fl_members_read_fence on public.company_members as restrictive for select to authenticated using (user_id=auth.uid() or public.fl_is_admin(company_id));
create policy fl_clients_read on public.company_clients for select to authenticated using (public.fl_is_member(company_id));
create policy fl_clients_add on public.company_clients for insert to authenticated with check (public.fl_is_admin(company_id));
create policy fl_clients_edit on public.company_clients for update to authenticated using (public.fl_is_admin(company_id)) with check (public.fl_is_admin(company_id));
create policy fl_clients_delete on public.company_clients for delete to authenticated using (public.fl_is_admin(company_id));
create policy fl_invites_read on public.company_invitations for select to authenticated using (public.fl_is_admin(company_id));

create function public.fl_create_company(p_name text, p_country text default 'Romania') returns uuid
language plpgsql security definer set search_path = '' as $$
declare cid uuid;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 if length(trim(p_name)) not between 1 and 200 then raise exception 'Invalid company name'; end if;
 insert into public.companies(name,country,company_type) values(trim(p_name),p_country,'insurer') returning id into cid;
 insert into public.company_members(company_id,user_id,role) values(cid,auth.uid(),'admin');
 return cid;
end;
$$;
create function public.fl_create_invitation(p_company uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare token text;
begin
 if not public.fl_is_admin(p_company) then raise exception 'Administrator required'; end if;
 token := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.company_invitations(company_id,token_hash,created_by)
 values(p_company,sha256(convert_to(token,'UTF8')),auth.uid());
 return token;
end;
$$;
create function public.fl_accept_invitation(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare invitation public.company_invitations;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 if p_token is null or length(p_token) <> 64 then raise exception 'Invalid invitation'; end if;
 select * into invitation from public.company_invitations
 where token_hash=sha256(convert_to(trim(p_token),'UTF8')) for update;
 if not found or invitation.revoked_at is not null or invitation.expires_at <= now() then
   raise exception 'Invalid or expired invitation';
 end if;
 if invitation.used_by=auth.uid() then return invitation.company_id; end if;
 if invitation.used_by is not null then raise exception 'Invitation already used'; end if;
 insert into public.company_members(company_id,user_id,role)
 values(invitation.company_id,auth.uid(),'member') on conflict do nothing;
 update public.company_invitations set used_by=auth.uid(), used_at=now() where id=invitation.id;
 return invitation.company_id;
end;
$$;
create function public.fl_revoke_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
 update public.company_invitations set revoked_at=now()
 where id=p_invitation and public.fl_is_admin(company_id) and used_by is null;
 if not found then raise exception 'Invitation unavailable or access denied'; end if;
end;
$$;
create function public.fl_remove_member(p_company uuid,p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
 if not public.fl_is_admin(p_company) then raise exception 'Administrator required'; end if;
 -- Administratorii nu pot fi eliminati prin acest flux simplu.
 delete from public.company_members where company_id=p_company and user_id=p_user and role='member';
 if not found then raise exception 'Member unavailable or administrator protected'; end if;
end;
$$;
revoke all on function public.fl_create_company(text,text), public.fl_create_invitation(uuid),
 public.fl_accept_invitation(text), public.fl_revoke_invitation(uuid), public.fl_remove_member(uuid,uuid) from public;
grant execute on function public.fl_create_company(text,text), public.fl_create_invitation(uuid),
 public.fl_accept_invitation(text), public.fl_revoke_invitation(uuid), public.fl_remove_member(uuid,uuid) to authenticated;

alter table public.flood_events add column if not exists company_id uuid references public.companies(id);
alter table public.flood_events add column if not exists baseline_start timestamptz;
alter table public.flood_events add column if not exists search_end timestamptz;
alter table public.flood_events add column if not exists processing_grid jsonb;
alter table public.flood_events alter column visibility set default 'private';
alter table public.flood_events add constraint fl_baseline_before check (baseline_start is null or baseline_start < started_at);
alter table public.flood_events add constraint fl_search_after check (search_end is null or search_end > started_at);
alter table public.flood_events add constraint fl_company_private check (company_id is null or visibility='private');
create index fl_events_company_idx on public.flood_events(company_id);
alter table public.flood_events enable row level security;
grant select on public.flood_events to anon,authenticated;
revoke insert,update,delete on public.flood_events from anon,authenticated;

create function public.fl_can_read_event(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.flood_events e where e.id=p_event and (
   (e.company_id is null and (e.visibility='public' or e.created_by=(select auth.uid())))
   or public.fl_is_member(e.company_id)));
$$;
create function public.fl_can_process_event(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select auth.uid() is not null and exists(select 1 from public.flood_events e where e.id=p_event and (
   (e.company_id is null and e.created_by=auth.uid()) or public.fl_is_member(e.company_id)));
$$;
revoke all on function public.fl_can_read_event(uuid), public.fl_can_process_event(uuid) from public;
grant execute on function public.fl_can_read_event(uuid) to anon,authenticated;
grant execute on function public.fl_can_process_event(uuid) to authenticated;
create policy fl_event_read on public.flood_events for select to anon,authenticated using (public.fl_can_read_event(id));
create policy fl_event_fence on public.flood_events as restrictive for select to anon,authenticated using (public.fl_can_read_event(id));
alter table public.event_layers enable row level security;
grant select on public.event_layers to anon,authenticated;
create policy fl_layers_read on public.event_layers for select to anon,authenticated using (public.fl_can_read_event(event_id));
create policy fl_layers_fence on public.event_layers as restrictive for select to anon,authenticated using (public.fl_can_read_event(event_id));
create policy fl_runs_fence on public.pipeline_runs as restrictive for select to anon,authenticated using (public.fl_can_read_event(event_id));
commit;

-- Proprietati pentru clientii firmei. Rulati o singura data, dupa 006.
begin;

-- Legatura include firma, ca sa nu asociem clienti din alta firma.
alter table public.company_clients
    add constraint company_clients_id_company_key unique (id, company_id);

create table public.client_properties (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references public.companies(id),
    client_id uuid not null,
    name text not null check (length(trim(name)) between 1 and 200),
    property_type text not null default 'other'
        check (property_type in ('house', 'apartment', 'commercial', 'land', 'other')),
    country text not null default 'Romania'
        check (length(trim(country)) between 1 and 100),
    county text check (county is null or length(trim(county)) between 1 and 100),
    locality text not null check (length(trim(locality)) between 1 and 150),
    street text check (street is null or length(trim(street)) between 1 and 200),
    street_number text check (street_number is null or length(trim(street_number)) between 1 and 30),
    address_details text check (address_details is null or length(trim(address_details)) between 1 and 500),
    longitude double precision check (longitude between -180 and 180),
    latitude double precision check (latitude between -90 and 90),
    location_verified boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint client_properties_client_company_fkey
        foreign key (client_id, company_id)
        references public.company_clients(id, company_id) on delete restrict,
    constraint client_properties_coordinate_pair
        check ((longitude is null) = (latitude is null)),
    constraint client_properties_verified_location
        check (not location_verified or (longitude is not null and latitude is not null))
);

create index client_properties_company_client_idx
    on public.client_properties(company_id, client_id);

create function public.fl_touch_property() returns trigger
language plpgsql set search_path = '' as $$
begin
    if new.company_id is distinct from old.company_id then
        raise exception 'Proprietatea nu poate fi mutata in alta firma.';
    end if;
    -- Dupa schimbarea adresei sau pozitiei, verificam din nou punctul pe harta.
    if row(new.longitude,new.latitude,new.country,new.county,new.locality,new.street,new.street_number,new.address_details)
        is distinct from
       row(old.longitude,old.latitude,old.country,old.county,old.locality,old.street,old.street_number,old.address_details) then
        new.location_verified := false;
    end if;
    new.updated_at := now();
    return new;
end;
$$;
revoke all on function public.fl_touch_property() from public;
create trigger fl_touch_property before update on public.client_properties
    for each row execute function public.fl_touch_property();

alter table public.client_properties enable row level security;
revoke all on public.client_properties from public, anon, authenticated;
grant select on public.client_properties to authenticated;
grant insert (company_id,client_id,name,property_type,country,county,locality,
    street,street_number,address_details,longitude,latitude,location_verified)
    on public.client_properties to authenticated;
grant update (client_id,name,property_type,country,county,locality,
    street,street_number,address_details,longitude,latitude,location_verified)
    on public.client_properties to authenticated;
grant delete on public.client_properties to authenticated;
grant all on public.client_properties to service_role;

create policy fl_properties_read on public.client_properties
    for select to authenticated using (public.fl_can_access_company(company_id));
create policy fl_properties_add on public.client_properties
    for insert to authenticated with check (public.fl_is_admin(company_id));
create policy fl_properties_edit on public.client_properties
    for update to authenticated
    using (public.fl_is_admin(company_id)) with check (public.fl_is_admin(company_id));
create policy fl_properties_delete on public.client_properties
    for delete to authenticated using (public.fl_is_admin(company_id));
-- Accesul la date cere si profilul complet, pentru toate operatiile.
create policy fl_properties_access_gate on public.client_properties
    as restrictive for all to authenticated
    using (public.fl_can_access_company(company_id))
    with check (public.fl_can_access_company(company_id));

comment on table public.client_properties is
    'Proprietati ale clientilor; pozitia este un punct, nu conturul complet al cladirii.';
comment on column public.client_properties.location_verified is
    'Pozitie confirmata manual. Nu reprezinta o confirmare a inundatiei sau a daunelor.';

notify pgrst, 'reload schema';
commit;

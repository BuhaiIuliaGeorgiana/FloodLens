begin;

alter table public.client_properties
    alter column locality drop not null,
    add column cadastral_id text
        check (cadastral_id is null or length(trim(cadastral_id)) between 1 and 100),
    add column area_ha numeric
        check (area_ha is null or area_ha between 0 and 1000000000);

grant insert (cadastral_id, area_ha), update (cadastral_id, area_ha)
    on public.client_properties to authenticated;

comment on column public.client_properties.cadastral_id is 'Identificatorul cadastral importat sau introdus pentru parcelă.';
comment on column public.client_properties.area_ha is 'Suprafața declarată a proprietății, în hectare.';

notify pgrst, 'reload schema';
commit;

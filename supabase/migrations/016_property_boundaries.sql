begin;
alter table public.client_properties add column boundary_geojson jsonb
    check (boundary_geojson is null or (
        jsonb_typeof(boundary_geojson) = 'object'
        and boundary_geojson ?& array['type','coordinates']
        and boundary_geojson->>'type' = 'Polygon'
        and jsonb_typeof(boundary_geojson->'coordinates') = 'array'
        and jsonb_array_length(boundary_geojson->'coordinates') > 0
    ) is true);
grant insert (boundary_geojson), update (boundary_geojson) on public.client_properties to authenticated;
create function public.fl_recheck_boundary() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.location_verified := false;
    return new;
end;
$$;
create trigger fl_recheck_boundary before update of boundary_geojson on public.client_properties
for each row when (old.boundary_geojson is distinct from new.boundary_geojson)
execute function public.fl_recheck_boundary();
comment on column public.client_properties.boundary_geojson is 'Contur declarat WGS84. Suprafața este analizată numai după confirmare.';
notify pgrst, 'reload schema';
commit;

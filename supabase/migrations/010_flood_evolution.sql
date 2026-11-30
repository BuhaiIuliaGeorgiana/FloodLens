-- Evoluția inundației: masca 0/1/255 a fiecărei observații Sentinel-1 se păstrează ca GeoTIFF,
-- ca serviciul Python să compare două observații pe aceeași grilă.
begin;
-- Extindem regulile existente pentru tip și format, oricum s-ar numi.
do $$
declare rule record;
begin
 for rule in select conname, pg_get_expr(conbin,conrelid) as expression
 from pg_constraint where conrelid='public.event_layers'::regclass and contype='c'
 and pg_get_expr(conbin,conrelid) ~ '\m(layer_type|kind)\M'
 loop
   execute format('alter table public.event_layers drop constraint %I',rule.conname);
   execute format('alter table public.event_layers add constraint %I check ((%s) or (layer_type = %L and kind = %L))',
     rule.conname,rule.expression,'flood_mask','raster');
 end loop;
end $$;
notify pgrst, 'reload schema';
commit;

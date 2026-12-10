begin;
-- Older installations restrict kind with a CHECK on kind or on (kind, layer_type).
-- Extend only these checks. Bounds, status, provenance and RLS remain enforced.
do $$
declare rule record;
begin
 for rule in select conname, pg_get_expr(conbin,conrelid) as expression
   from pg_constraint where conrelid='public.event_layers'::regclass and contype='c'
   and (select attnum from pg_attribute where attrelid=conrelid and attname='kind')=any(conkey)
   and conkey <@ array(select attnum from pg_attribute where attrelid='public.event_layers'::regclass
                       and attname in ('kind','layer_type'))::smallint[]
 loop
   execute format('alter table public.event_layers drop constraint %I', rule.conname);
   execute format('alter table public.event_layers add constraint %I check ((%s) or (kind=%L and layer_type in (%L,%L,%L)))',
      rule.conname, rule.expression,'document','road_report_pdf','road_report_csv','road_summary');
 end loop;
end $$;
update public.event_layers set kind='document', bounds=null
 where source='osm_exposure' and layer_type in ('road_report_pdf','road_report_csv','road_summary');
alter table public.event_layers add constraint road_document_format check (
 (kind='document') = (layer_type in ('road_report_pdf','road_report_csv','road_summary')));
notify pgrst,'reload schema';
commit;

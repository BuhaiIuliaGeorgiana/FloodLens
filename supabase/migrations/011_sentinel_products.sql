alter table public.pipeline_runs add column if not exists sentinel_products jsonb not null default '[]'::jsonb;
insert into storage.buckets (id, name, public) values ('sentinel-products','sentinel-products',false)
on conflict (id) do nothing;
drop policy if exists fl_sentinel_product_read on storage.objects;
create policy fl_sentinel_product_read on storage.objects for select to anon, authenticated using (
    bucket_id = 'sentinel-products' and exists (
        select 1 from public.pipeline_runs r
        where r.event_id::text = (storage.foldername(name))[1]
          and r.id::text = (storage.foldername(name))[2]
    )
);
-- Keep broader pre-existing storage policies from exposing private events.
drop policy if exists fl_sentinel_product_scope on storage.objects;
create policy fl_sentinel_product_scope on storage.objects as restrictive for select to anon, authenticated using (
    bucket_id <> 'sentinel-products' or exists (
        select 1 from public.pipeline_runs r join public.flood_events e on e.id = r.event_id
        where e.id::text = (storage.foldername(name))[1] and r.id::text = (storage.foldername(name))[2]
    )
);
drop policy if exists fl_sentinel_server_insert on storage.objects;
create policy fl_sentinel_server_insert on storage.objects as restrictive for insert to anon,authenticated
with check (bucket_id <> 'sentinel-products');
drop policy if exists fl_sentinel_server_update on storage.objects;
create policy fl_sentinel_server_update on storage.objects as restrictive for update to anon,authenticated
using (bucket_id <> 'sentinel-products') with check (bucket_id <> 'sentinel-products');
drop policy if exists fl_sentinel_server_delete on storage.objects;
create policy fl_sentinel_server_delete on storage.objects as restrictive for delete to anon,authenticated
using (bucket_id <> 'sentinel-products');

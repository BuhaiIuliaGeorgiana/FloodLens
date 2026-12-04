alter table public.event_layers
  add column if not exists mask_source text
  check (mask_source in ('sentinel1', 'sentinel2'));

begin;

alter table public.event_layers
  drop constraint if exists event_layers_layer_type_check;

alter table public.event_layers
  add constraint event_layers_layer_type_check
  check (
    layer_type in (
      'satellite_image',
      'flood_extent',
      'ems_reference',
      'buildings',
      'roads',
      'other',
      'road_segments',
      'road_affected',
      'road_nodata',
      'road_report_pdf',
      'road_report_csv',
      'road_summary'
    )
    or (layer_type = 'valid_coverage' and kind = 'geojson')
    or (layer_type = 'flood_mask' and kind = 'raster')
    or (layer_type in ('water_depth', 'water_depth_m') and kind = 'image')
  );

commit;

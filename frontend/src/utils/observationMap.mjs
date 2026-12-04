export function utcDay(value) {
    if (!value) return "";
    const text = String(value).replace(" ", "T");
    const date = new Date(text.length > 10 && !/(Z|[+-]\d\d:\d\d)$/i.test(text) ? text + "Z" : text);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "";
}

export function naturalColour(layer) {
    const source = String(layer.source).toLowerCase().replace(/[-_ ]/g, "");
    return source === "sentinel2" && (layer.layer_type === "true_colour" ||
        /(?:^|[/_])(?:true_colou?r|rgb)(?:_map)?\.png$/i.test(layer.storage_path || ""));
}

const floodOrder = ["flood_extent", "flood_extent_geojson", "flood_mask", "valid_coverage",
    "valid_coverage_geojson", "valid_mask", "flood_extent_agreement", "flood_mask_agreement",
    "comparison_valid_coverage", "landcover_limitations", "quality_flags", "flood_mask_raw"];

export function sortLayers(rows) {
    const rank = item => {
        const pos = floodOrder.indexOf(item.type);
        return pos < 0 ? floodOrder.length : pos;
    };
    return [...rows].sort((a,b) => rank(a) - rank(b) ||
        (a.day || "9999").localeCompare(b.day || "9999") || a.name.localeCompare(b.name, "ro"));
}

export function emsReferences(event, published) {
    const dates = ["2024-09-14T04:22:00Z", "2024-09-15T15:59:00Z", "2024-09-17T16:13:00Z"];
    const start = utcDay(event?.started_at);
    const end = utcDay(event?.ended_at) || start;
    const ring = event?.aoi_geojson?.type === "Polygon" && event.aoi_geojson.coordinates[0];
    if (!start || !ring?.length || !ring.every(([x,y]) =>
        x >= 27.74 && x <= 27.86 && y >= 45.58 && y <= 45.68)) return published;
    const existing = new Set(published.map(row => utcDay(row.acquired_at)));
    return [...published, ...dates.filter(date => {
        const day = utcDay(date);
        return day >= start && day <= end && !existing.has(day);
    }).map(date => ({id:"EMSR758-"+date, acquired_at:date, layer_type:"ems_reference",
        asset:"ems/ems_"+utcDay(date).replaceAll("-","_")+".geojson"}))];
}

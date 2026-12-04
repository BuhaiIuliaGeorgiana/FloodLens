const types = {
    satellite_image: "Imagine satelitară", flood_extent: "Inundație potențială · extindere",
    flood_extent_geojson: "Inundație potențială · extindere", valid_coverage: "Acoperire validă",
    valid_coverage_geojson: "Acoperire validă", flood_mask: "Inundație potențială · mască",
    flood_mask_raw: "Detecție brută", quality_flags: "Indicatori de calitate",
    valid_mask: "Mască de acoperire validă", polarization_comparison: "Comparație VV/VH",
    comparison_valid_coverage: "Acoperire comună VV/VH", flood_extent_agreement: "Inundație detectată în VV și VH",
    flood_mask_agreement: "Masca de acord VV și VH", landcover_limitations: "Limitări în zone urbane și vegetație",
    true_colour: "Imagine în culori naturale", ndwi: "Indice de apă NDWI", mndwi: "Indice de apă MNDWI",
    exposed_buildings: "Clădiri potențial expuse", exposed_roads: "Drumuri potențial expuse", exposure_summary: "Rezumatul expunerii",
    road_report_pdf: "Raport străzi (PDF)", road_report_csv: "Raport străzi (CSV)", road_summary: "Sumar analiză străzi",
    roads: "Drumuri", buildings: "Clădiri", ems_reference: "Referință Copernicus EMS",
    water_depth: "Adâncimea apei (m)", water_depth_m: "Adâncimea apei (m)",
};
export const periodLabel = value => ({before:"Înainte de eveniment",during:"În timpul evenimentului",after:"După eveniment"})[value] ?? value;
export function layerLabel(layer) {
    const source = String(layer.source ?? "").toLowerCase().replace(/[-_ ]/g, "");
    const sensor = source === "waterdepth" ? "" :
        ({sentinel1:"S1",sentinel2:"S2",osm:"OSM",osmexposure:"Expunere OSM"})[source] ?? layer.source;
    const file = (layer.storage_path ?? "").split("/").pop().toLowerCase().replace(/\.[^.]+$/, "");
    const kind = layer.layer_type;
    const band = layer.band ?? file.match(/(?:^|_)(vv|vh)$/)?.[1]?.toUpperCase();
    let name = types[kind] ?? kind;
    if (kind === "satellite_image") {
        const index = file.match(/(?:^|_)(mndwi|ndwi|true_colour|true_color|rgb)$/)?.[1];
        name = types[index] ?? (["rgb","true_color"].includes(index) ? types.true_colour :
            source === "sentinel1" ? "Imagine radar" : "Imagine optică");
    }
    const date = layer.acquired_at ? String(layer.acquired_at).replace(" ", "T") : "";
    const utc = date && new Date(/Z$|[+-]\d\d:\d\d$/.test(date) ? date : date+"Z");
    const time = utc && Number.isFinite(utc.getTime()) ? utc.toISOString().slice(0,source === "waterdepth" ? 19 : 16).replace("T"," ")+" UTC" : "";
    const maskSensor = {sentinel1: "Sentinel-1", sentinel2: "Sentinel-2"}[layer.mask_source];
    const details = source === "waterdepth" ? [maskSensor, time].filter(Boolean).join(" · ") : source === "osm" ? layer.attribution : time || periodLabel(layer.period);
    return [sensor,name,band,details].filter(Boolean).join(" · ");
}

import { supabase } from "../config/supabase";

const EVENT_FIELDS = `
    id,
    slug,
    title,
    locality,
    county,
    started_at,
    ended_at,
    aoi_geojson,
    visibility,
    created_by,
    company_id
`;

export async function getEventBySlug(slug){

    const {data,error} = await supabase
        .from("flood_events")
        .select(`
            ${EVENT_FIELDS},
            pipeline_runs (id, created_at, status, source_status, sentinel_products, source_details),
            event_layers (
                    id,
                    observation_id,
                    mask_source,
                    run_id,
                    source,
                    period,
                    layer_type,
                    kind,
                    status,
                    reason,
                    storage_path,
                    acquired_at,
                    bounds,
                    run:pipeline_runs ( created_at )
                )
        `)
        .eq("slug",slug)
        .maybeSingle();

    if(error){
        throw error;
    }

    // Embedded PostgREST relations can be capped on large events. Fetch the complete,
    // stably ordered layer list for those events before computing coverage or exposure.
    if (data && data.event_layers.length >= 1000) {
        const layers = [];
        for (let offset=0; ; offset+=500) {
            const batch=await supabase.from("event_layers").select("id,observation_id,mask_source,run_id,source,period,layer_type,kind,status,reason,storage_path,acquired_at,bounds,run:pipeline_runs(created_at)")
                .eq("event_id",data.id).order("id").range(offset,offset+499);
            if(batch.error)throw batch.error;
            layers.push(...batch.data);
            if(batch.data.length<500)break;
        }
        data.event_layers=layers;
    }
    // null when the event does not exist or is private to someone else
    return data;
}

// RLS returns public events plus the user's own private ones
export async function listEvents(companyId = null){

    let query = supabase.from("flood_events").select(EVENT_FIELDS).order("started_at", {ascending:false});
    if(companyId) query = query.eq("company_id",companyId);
    const {data,error} = await query;

    if(error){
        throw error;
    }

    return data;
}

// Build a URL-friendly slug from the name and start date,
// e.g. "Inundatii Galați" + 2026-11-18 -> "inundatii-galati-2026-11-18"
export function makeSlug(title, startDate){
    const name = title
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);

    return `${name || "event"}-${startDate}`;
}

// Zilele introduse in formular reprezinta miezul noptii UTC.
export function localDayToIso(startDate){
    return new Date(`${startDate}T00:00:00Z`).toISOString();
}

export async function createEvent({title,startDate,endDate,locality,county,aoi,companyId}) {
    const {data,error} = await supabase.rpc("fl_create_event", {p_event:{
        title:title.trim(), company_id:companyId || null,
        event_start:localDayToIso(startDate), ended_at:endDate ? localDayToIso(endDate) : null,
        locality:locality.trim(), county:county.trim(), aoi,
    }});
    if(error) throw error;
    return data;
}

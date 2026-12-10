import { supabase } from "../config/supabase";

// URL of the Python processing service, e.g. http://localhost:8000
const PIPELINE_URL = import.meta.env.VITE_PIPELINE_URL;

export const isPipelineConfigured = Boolean(PIPELINE_URL);

// The run is still going; the page keeps checking its status
export const ACTIVE_STATUSES = ["queued", "processing"];

export async function searchEventProperties(eventId, {query, day = "all", runId, signal, offset = 0}) {
    if (!isPipelineConfigured) {
        throw new Error("Serviciul de procesare nu este configurat.");
    }

    const {data: {session}, error: sessionError} = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!session?.access_token) {
        throw new Error("Autentifică-te din nou pentru a căuta proprietăți.");
    }

    const params = new URLSearchParams({q: query, day, offset, limit: 5});
    if (runId) params.set("run_id", runId);

    let response;
    try {
        response = await fetch(
            `${PIPELINE_URL.replace(/\/+$/, "")}/events/${eventId}/search?${params}`,
            {
                headers: {Authorization: `Bearer ${session.access_token}`},
                signal,
            }
        );
    } catch {
        throw new Error("Căutarea nu a putut fi efectuată. Încearcă din nou.");
    }

    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.detail === "string"
            ? body.detail
            : `Serviciul de procesare a răspuns cu eroarea ${response.status}.`);
    }

    return response.json();
}

// Ask the service to process (or update) an event. Returns the run_id.
// The user's access token is sent so the service can check who asked.
export async function startProcessing(eventId, osmRunId = null){
    if(!isPipelineConfigured){
        throw new Error("Serviciul de procesare nu este configurat.");
    }

    const {data: {session}} = await supabase.auth.getSession();

    if (!session?.access_token) {
        throw new Error("Autentifică-te din nou pentru a porni procesarea.");
    }

    const action = osmRunId ? `runs/${osmRunId}/retry-osm` : "process";
    let response;
    try {
        response = await fetch(
            `${PIPELINE_URL.replace(/\/+$/, "")}/events/${eventId}/${action}`,
            {
                method: "POST",
                headers: { Authorization: `Bearer ${session.access_token}` },
                signal: AbortSignal.timeout(15000),
            }
        );
    } catch {
        throw new Error("Nu am putut confirma pornirea procesării. Verifică starea rulării în pagina evenimentului.");
    }

    if(!response.ok){
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.detail === "string" ? body.detail : `Serviciul de procesare a răspuns cu eroarea ${response.status}.`);
    }

    const data = await response.json();

    if (!data.run_id) throw new Error("Serviciul nu a confirmat rularea.");
    return data.run_id;
}

// Latest processing run of an event, or null if it was never processed
export async function getLatestRun(eventId){

    const {data,error} = await supabase
        .from("pipeline_runs")
        .select("id, status, source_status, source_details, message, created_at, updated_at")
        .eq("event_id", eventId)
        .order("created_at", {ascending: false})
        .limit(1)
        .maybeSingle();

    if(error){
        throw error;
    }

    return data;
}

// Compare two observations of the event; the service aligns the masks and returns
// the comparison layer, the hectares per category and both observation ids.
export async function compareObservations(eventId, firstLayerId, secondLayerId){
    if(!isPipelineConfigured){
        throw new Error("Serviciul de procesare nu este configurat.");
    }

    const {data: {session}} = await supabase.auth.getSession();
    const headers = {"Content-Type": "application/json"};
    if(session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;

    let response;
    try {
        response = await fetch(
            `${PIPELINE_URL.replace(/\/+$/, "")}/events/${eventId}/evolution`,
            {
                method: "POST",
                headers,
                body: JSON.stringify({first_layer_id: firstLayerId, second_layer_id: secondLayerId}),
                signal: AbortSignal.timeout(60000),
            }
        );
    } catch {
        throw new Error("Serviciul de procesare nu a răspuns. Încearcă din nou.");
    }

    if(!response.ok){
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.detail === "string" ? body.detail : `Serviciul de procesare a răspuns cu eroarea ${response.status}.`);
    }

    return response.json();
}

// Fetch historical flood events intersecting the event's AOI from GDACS.
export async function getFloodHistory(eventId, years = 3, signal) {
    if (!isPipelineConfigured) {
        throw new Error("Serviciul de procesare nu este configurat.");
    }

    const params = new URLSearchParams({ years: String(years) });
    const {data: {session}} = await supabase.auth.getSession();
    const headers = session?.access_token ? {Authorization: `Bearer ${session.access_token}`} : {};
    let response;
    try {
        response = await fetch(
            `${PIPELINE_URL.replace(/\/+$/, "")}/events/${eventId}/history?${params}`,
            { headers, signal }
        );
    } catch {
        throw new Error("Nu am putut încărca istoricul inundațiilor. Încearcă din nou.");
    }

    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(
            typeof body?.detail === "string"
                ? body.detail
                : `Serviciul a răspuns cu eroarea ${response.status}.`
        );
    }

    return response.json();
}

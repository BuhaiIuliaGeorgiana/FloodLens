import {supabase} from "../config/supabase";
import {readResult} from "./propertyService";

const photos = () => supabase.storage.from("case-field-photos");
const extensions = {"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};

async function readPages(request) {
    const rows = [];
    for (let offset=0; ; offset+=100) {
        const batch = await request(offset);
        rows.push(...batch);
        if (batch.length < 100) return rows;
    }
}

export async function caseRegister(eventId) {
    const [eligible,files] = await Promise.all([
        readPages(n=>readResult(supabase.rpc("fl_case_candidates",{p_event:eventId})
            .order("client_name").order("property_name").order("property_id").range(n,n+99))),
        readPages(n=>readResult(supabase.from("event_case_files")
            .select("id,property_id,created_at,client_properties(name,locality,company_clients(name))")
            .eq("event_id",eventId).order("created_at",{ascending:false}).order("id").range(n,n+99)))
    ]);
    return {eligible,files};
}

export const openCase = (eventId,propertyId) => readResult(supabase.rpc("fl_open_case",{p_event:eventId,p_property:propertyId}));
export const fieldNotes = id => readPages(n=>readResult(supabase.from("case_field_notes")
    .select("id,created_at,body").eq("case_id",id).order("created_at",{ascending:false}).order("id").range(n,n+99)));
export const fieldPhotos = id => readPages(offset=>readResult(photos().list(id,{limit:100,offset,sortBy:{column:"name",order:"asc"}})))
    .then(rows=>rows.sort((a,b)=>b.created_at.localeCompare(a.created_at)));
export const photoUrl = async (id,name) => (await readResult(photos().createSignedUrl(id+"/"+name,300))).signedUrl;

export async function addNote(id,key,body) {
    const {error} = await supabase.from("case_field_notes").insert({id:key,case_id:id,body});
    if (error && error.code!=="23505") throw error;
}

export async function addPhoto(id,key,file) {
    if (!extensions[file.type] || !file.size || file.size>10*1024*1024) throw new Error("Alege o fotografie JPG, PNG sau WebP de cel mult 10 MB.");
    const path=id+"/"+key+"."+extensions[file.type];
    const {error}=await photos().upload(path,file,{contentType:file.type,upsert:false});
    if (error && error.statusCode!="409" && error.error!=="Duplicate") throw error;
}

import { supabase } from "../config/supabase";
import { polygonsOf } from "../utils/propertyExposure.mjs";

export async function readResult(request) {
    const { data, error } = await request;
    if (error) throw error;
    return data;
}

export function listProperties(companyId, includeArchived = false) {
    const query = supabase.from("client_properties")
        .select("*,company_clients!inner(name,email,phone,archived_at)")
        .eq("company_id", companyId).order("name");
    return readResult(includeArchived ? query : query.is("archived_at", null).is("company_clients.archived_at", null));
}
export const setPropertyArchived = (companyId, id, archived) => readResult(supabase.from("client_properties")
    .update({archived_at: archived ? new Date().toISOString() : null})
    .eq("company_id", companyId).eq("id", id).select("id").single());

export function saveProperty(companyId, clientId, id, values) {
    const table = supabase.from("client_properties");
    const query = id ? table.update(values).eq("company_id", companyId).eq("client_id", clientId).eq("id", id)
        : table.insert({ ...values, company_id: companyId, client_id: clientId });
    return readResult(query.select().single());
}

export const addProperties = (companyId, properties) => readResult(supabase.from("client_properties")
    .insert(properties.map(property => ({ ...property, company_id: companyId }))).select());

export const removeProperty = (companyId, id) => readResult(supabase.from("client_properties")
    .delete().eq("company_id", companyId).eq("id", id).select("id").single());

export function addressOf(property) {
    return [[property.street, property.street_number].filter(Boolean).join(" "),
        property.address_details, property.locality, property.county, property.country].filter(Boolean).join(", ");
}

export async function loadLayerPolygons(layer, signal) {
    const { data } = supabase.storage.from("public-demo-layers").getPublicUrl(layer.storage_path);
    const response = await fetch(data.publicUrl, { signal });
    if (!response.ok) throw new Error("Stratul nu a putut fi încărcat.");
    return polygonsOf(await response.json());
}

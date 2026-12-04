import { supabase } from "../config/supabase";

export async function readResult(request) {
    const { data, error } = await request;
    if (error) throw error;
    return data;
}

export const listProperties = (companyId) => readResult(supabase.from("client_properties")
    .select("*,company_clients(name,email,phone)").eq("company_id", companyId).order("name"));

export function saveProperty(companyId, clientId, id, values) {
    const table = supabase.from("client_properties");
    const query = id ? table.update(values).eq("company_id", companyId).eq("client_id", clientId).eq("id", id)
        : table.insert({ ...values, company_id: companyId, client_id: clientId });
    return readResult(query.select().single());
}

export const removeProperty = (companyId, id) => readResult(supabase.from("client_properties")
    .delete().eq("company_id", companyId).eq("id", id).select("id").single());

export function addressOf(property) {
    return [[property.street, property.street_number].filter(Boolean).join(" "),
        property.address_details, property.locality, property.county, property.country].filter(Boolean).join(", ");
}

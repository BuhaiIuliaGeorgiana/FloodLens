export const isExposed = row => ["potențial afectată", "flooded", "exposed"].includes(String(row.status ?? "").toLowerCase());

export function selectPortfolioRows(properties, filter, clientId) {
    if (filter === "exposed") return properties.filter(isExposed);
    if (filter === "client") return properties.filter(row => row.client_id === clientId);
    return properties;
}

export function normalizeSearch(value) {
    return String(value ?? "")
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLocaleLowerCase("ro")
        .trim();
}

export function catalogResults(rows, filters, sort) {
    return rows
        .filter((row) =>
            Object.entries(filters).every(
                ([key, v]) =>
                    !v ||
                    (key === "name" ? normalizeSearch(row.name).includes(normalizeSearch(v)) : row[key] === v),
            ),
        )
        .sort(
            (a, b) =>
                (sort === "date"
                    ? b.date.localeCompare(a.date)
                    : String(a[sort]).localeCompare(String(b[sort]), "ro")) || a.i - b.i,
        );
}

export function caseResults(rows, filters) {
    return rows
        .filter(
            (r) =>
                ["client", "property", "event", "exposure"].every((k) => !filters[k] || r[k] === filters[k]) &&
                (!filters.from || r.date >= filters.from) &&
                (!filters.to || r.date <= filters.to) &&
                normalizeSearch(
                    [r.client, r.property, r.event, r.f.id, r.f.client_properties?.locality].join(" "),
                ).includes(normalizeSearch(filters.search)),
        )
        .sort((a, b) => {
            const k = filters.sort ?? "new";
            const date = b.f.created_at.localeCompare(a.f.created_at);
            const priority = {
                "Potențial afectată": 0,
                "Date insuficiente": 1,
                "Localizare de verificat": 2,
                "Fără detecție": 3,
            };
            const order =
                k === "exposure"
                    ? (priority[a.exposure] ?? 4) - (priority[b.exposure] ?? 4)
                    : k === "new"
                      ? date
                      : k === "old"
                        ? -date
                        : a[k].localeCompare(b[k], "ro");
            return order || a.f.id.localeCompare(b.f.id);
        })
        .map((r) => r.f);
}

export const PORTFOLIO_FIELDS = [
    { key: "client_name", label: "Nume client", aliases: ["client", "client name", "nume client", "denumire client", "customer", "customer name"] },
    { key: "email", label: "Email", aliases: ["email", "e-mail", "client email", "adresa email"] },
    { key: "phone", label: "Telefon", aliases: ["phone", "telephone", "telefon", "telefon client", "mobile"] },
    { key: "property_address", label: "Adresă proprietate", aliases: ["property address", "address", "adresa", "adresă proprietate", "adresa proprietatii", "property location"] },
    { key: "cadastral_id", label: "ID cadastral", aliases: ["cadastral id", "cadastral_id", "cadastral", "nr cadastral", "numar cadastral", "parcel id", "id cadastral"] },
    { key: "area_ha", label: "Suprafață (ha)", aliases: ["area ha", "area_ha", "area", "suprafata ha", "suprafață (ha)", "land area ha", "hectares"] },
    { key: "property_name", label: "Nume proprietate", aliases: ["property_name", "property name", "nume proprietate", "proprietate"] },
];

export function normalizeHeader(value) {
    return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function suggestColumnMapping(headers) {
    const hasHeaderLabels = headers.some(header => PORTFOLIO_FIELDS.some(field =>
        field.aliases.some(alias => normalizeHeader(alias) === normalizeHeader(header))));
    if (!hasHeaderLabels && headers.length) {
        return Object.fromEntries(PORTFOLIO_FIELDS.map(({ key }, index) => [key, headers[index] ?? ""]));
    }
    return Object.fromEntries(PORTFOLIO_FIELDS.map(({ key, aliases }) => {
        const candidates = new Set(aliases.map(normalizeHeader));
        const header = headers.find(value => candidates.has(normalizeHeader(value)));
        return [key, header ?? ""];
    }));
}

function excelColumn(index) {
    let value = index + 1;
    let label = "";
    while (value > 0) {
        value--;
        label = String.fromCharCode(65 + value % 26) + label;
        value = Math.floor(value / 26);
    }
    return label;
}

export async function parsePortfolioFile(file) {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!["xlsx", "xls", "csv"].includes(extension)) throw new Error("Alege un fișier .xlsx, .xls sau .csv.");
    if (file.size > 10 * 1024 * 1024) throw new Error("Fișierul depășește limita de 10 MB.");

    const XLSX = await import("@e965/xlsx");
    const workbook = extension === "csv"
        ? XLSX.read(new TextDecoder("utf-8").decode(await file.arrayBuffer()), { type: "string", raw: true })
        : XLSX.read(await file.arrayBuffer(), { type: "array" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) throw new Error("Fișierul nu conține o foaie de calcul.");
    const range = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : null;
    if (range && (range.e.r > 10000 || range.e.c >= 100))
        throw new Error("Foaia poate conține cel mult 10.000 de rânduri și 100 de coloane.");
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false, blankrows: false });
    if (!matrix.length) throw new Error("Fișierul nu conține antet sau rânduri.");
    const firstRow = matrix[0].map(value => String(value ?? "").trim());
    const knownHeader = firstRow.some(value => PORTFOLIO_FIELDS.some(field =>
        field.aliases.some(alias => normalizeHeader(alias) === normalizeHeader(value))));
    const containsEmail = firstRow.some(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
    const containsPhone = firstRow.some(value => /^[+()\d\s.-]{7,20}$/.test(value) && (value.match(/\d/g) ?? []).length >= 7);
    const hasHeaders = knownHeader || (!containsEmail && !containsPhone);
    const headers = hasHeaders
        ? firstRow.map((value, index) => value || `Coloană ${index + 1}`)
        : firstRow.map((_, index) => `Coloana ${excelColumn(index)}`);
    const dataRows = hasHeaders ? matrix.slice(1) : matrix;
    const rows = dataRows.filter(row => row.some(value => String(value ?? "").trim()))
        .map(row => Object.fromEntries(headers.map((header, index) => [header, String(row[index] ?? "").trim()])));
    if (rows.length > 10000) throw new Error("Fișierul poate conține cel mult 10.000 de rânduri.");
    return { headers, rows, hasHeaders };
}

export async function downloadPortfolioTemplate() {
    const XLSX = await import("@e965/xlsx");
    const sheet = XLSX.utils.aoa_to_sheet([PORTFOLIO_FIELDS.map(field => field.key)]);
    sheet["!cols"] = PORTFOLIO_FIELDS.map(field => ({ wch: Math.max(16, field.key.length + 3) }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Portofoliu");
    XLSX.writeFile(workbook, "floodlens-model-portofoliu.xlsx");
}

function normalizedAddress(value) {
    return normalizeHeader(value);
}

function normalizedCadastral(value) {
    return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function createPortfolioPreview(sourceRows, mapping, edits, clients, properties) {
    const existingByCadastral = new Map();
    const existingByAddress = new Map();
    for (const property of properties) {
        if (property.cadastral_id) existingByCadastral.set(normalizedCadastral(property.cadastral_id), property);
        const address = normalizedAddress([
            property.street, property.street_number, property.address_details, property.locality, property.county, property.country,
        ].filter(Boolean).join(" "));
        if (!property.street && !property.locality && !property.county && property.address_details)
            existingByAddress.set(normalizedAddress(property.address_details), property);
        if (address) existingByAddress.set(address, property);
    }

    const seenCadastralInFile = new Map();
    const seenAddressInFile = new Map();
    return sourceRows.map((source, index) => {
        const record = Object.fromEntries(PORTFOLIO_FIELDS.map(({ key }) =>
            [key, String(edits[index]?.[key] ?? (mapping[key] ? source[mapping[key]] : "") ?? "").trim()]));
        const errors = [];
        if (record.property_name.length > 200) errors.push("Numele proprietatii depaseste 200 de caractere.");
        if (/^'\+\d[\d ().-]*$/.test(record.phone)) record.phone = record.phone.slice(1);
        if (!record.client_name) errors.push("Lipsește numele clientului.");
        if (!record.property_address) errors.push("Lipsește adresa proprietății.");
        if (record.client_name.length > 200) errors.push("Numele clientului depășește 200 de caractere.");
        if (record.property_address.length > 500) errors.push("Adresa depășește 500 de caractere.");
        if (record.cadastral_id.length > 100) errors.push("ID-ul cadastral depășește 100 de caractere.");
        if (record.email.length > 254) errors.push("Emailul depășește 254 de caractere.");
        if (record.phone.length > 50) errors.push("Telefonul depășește 50 de caractere.");
        if (record.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email))
            errors.push("Emailul nu are un format valid.");
        let area = null;
        if (record.area_ha) {
            area = Number(record.area_ha.replace(",", "."));
            if (!Number.isFinite(area) || area < 0 || area > 1_000_000_000)
                errors.push("Suprafața trebuie să fie un număr între 0 și 1.000.000.000 ha.");
            else record.area_ha = area;
            if (errors.some(error => error.startsWith("Suprafața"))) area = record.area_ha;
        }

        const cadastralKey = normalizedCadastral(record.cadastral_id);
        const addressKey = normalizedAddress(record.property_address);
        const duplicate = (cadastralKey && existingByCadastral.get(cadastralKey))
            || existingByAddress.get(addressKey) || null;
        const duplicateInFile = (cadastralKey ? seenCadastralInFile.get(cadastralKey) : undefined)
            ?? (addressKey ? seenAddressInFile.get(addressKey) : undefined) ?? null;
        if (cadastralKey && !seenCadastralInFile.has(cadastralKey)) seenCadastralInFile.set(cadastralKey, index);
        if (addressKey && !seenAddressInFile.has(addressKey)) seenAddressInFile.set(addressKey, index);
        const row = {
            index, record: { ...record, area_ha: area }, errors,
            duplicate, duplicateInFile,
            duplicateAction: edits[index]?.duplicateAction ?? (duplicate || duplicateInFile !== null ? "skip" : "new"),
        };
        if (duplicate) row.duplicateName = duplicate.name;
        else if (duplicateInFile !== null) row.duplicateName = `rândul ${duplicateInFile + 2}`;
        const matchedClient = clients.find(client =>
            (record.email && client.email?.toLowerCase() === record.email.toLowerCase())
            || client.name.trim().toLowerCase() === record.client_name.toLowerCase());
        row.matchedClient = matchedClient ?? null;
        return row;
    });
}

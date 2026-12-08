import { addressOf } from "./propertyService.js";
import { area } from "@turf/area";

function portfolioRow(property) {
    const boundaryArea = property.boundary_geojson ? area(property.boundary_geojson) / 10000 : null;
    return [
        property.company_clients?.name ?? property.client_name ?? "",
        property.company_clients?.email ?? "",
        property.company_clients?.phone ?? "",
        property.name ?? "",
        addressOf(property),
        property.cadastral_id ?? "",
        property.area_ha ?? boundaryArea ?? "",
        property.status ?? "Nedisponibilă",
    ];
}

function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeCsv(value) {
    let text = String(value ?? "");
    if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

function toGeoJson(properties) {
    return {
        type: "FeatureCollection",
        features: properties.filter(property => property.boundary_geojson?.type === "Polygon")
            .map(property => ({
                type: "Feature",
                geometry: property.boundary_geojson,
                properties: {
                    property_id: property.id ?? null,
                    client_name: property.company_clients?.name ?? property.client_name ?? "",
                    property_name: property.name ?? "",
                    address: addressOf(property),
                    cadastral_id: property.cadastral_id ?? null,
                    area_ha: property.area_ha ?? null,
                    exposure_status: property.status ?? "Nedisponibilă",
                },
            })),
    };
}

export async function exportPortfolio(properties, format) {
    const headers = ["Client", "Email", "Telefon", "Proprietate", "Adresă", "ID cadastral", "Suprafață (ha)", "Expunere"];
    if (format === "csv") {
        const body = [headers, ...properties.map(portfolioRow)].map(row => row.map(safeCsv).join(",")).join("\r\n");
        download("floodlens-portofoliu.csv", new Blob(["\uFEFF", body], { type: "text/csv;charset=utf-8" }));
        return;
    }
    if (format === "geojson") {
        const blob = new Blob([JSON.stringify(toGeoJson(properties), null, 2)], { type: "application/geo+json" });
        download("floodlens-proprietati.geojson", blob);
        return;
    }
    if (format !== "xlsx") throw new Error("Format de export necunoscut.");

    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Portofoliu");
    sheet.addRow(headers);
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176487" } };
    for (const row of properties.map(portfolioRow)) sheet.addRow(row);
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = { from: "A1", to: `H${Math.max(1, properties.length + 1)}` };
    [24, 28, 20, 28, 42, 22, 18, 24].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    download("floodlens-portofoliu.xlsx", new Blob([await workbook.xlsx.writeBuffer()], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }));
}

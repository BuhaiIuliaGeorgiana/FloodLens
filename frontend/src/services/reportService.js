import { supabase } from "../config/supabase";
import { readResult } from "./propertyService";

const bucket = () => supabase.storage.from("company-reports");
const filePath = id => `${id}.xlsx`;

async function workbook(headers, rows) {
    const { default: ExcelJS } = await import("exceljs");
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Rezultate");
    sheet.addRow(headers).font = { bold: true };
    for (const row of rows) sheet.addRow(row.map(value => value ?? ""));
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.columns.forEach(column => { column.width = 24; });
    return new Blob([await book.xlsx.writeBuffer()], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
}

function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadWorkbook(name, headers, rows) {
    download(name, await workbook(headers, rows));
}

export const listReports = event => readResult(supabase.rpc("fl_list_event_reports", { p_event: event.id, p_company: event.company_id }));

export async function downloadReport(report) {
    download(report.name, await readResult(bucket().download(filePath(report.id))));
}

export const REPORT_LABELS = { property_exposure: "Expunerea proprietăților", flood_evolution: "Evoluția inundației" };

export async function saveReport(event, observation, headers, rows, { reportType = "property_exposure", prefix = "proprietati" } = {}) {
    const file = await workbook(headers, rows);
    const id = crypto.randomUUID();
    const name = `${prefix}-${new Date().toISOString().replace(/[:.]/g, "-")}.xlsx`;
    await readResult(supabase.from("event_reports").insert({
        id, name, event_id: event.id, company_id: event.company_id,
        report_type: reportType, observation_id: observation.observation_id,
        source: observation.source, acquired_at: observation.acquired_at,
    }));
    try {
        await readResult(bucket().upload(filePath(id), file, { contentType: file.type }));
    } catch (error) {
        await supabase.rpc("fl_discard_pending_report", { p_id: id });
        throw error;
    }
    download(name, file);
}

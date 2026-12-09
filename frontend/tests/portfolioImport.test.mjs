import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "@e965/xlsx";
import {
    createPortfolioPreview, normalizeHeader, parsePortfolioFile, suggestColumnMapping,
} from "../src/utils/portfolioImport.mjs";
import { selectPortfolioRows } from "../src/utils/portfolioExport.mjs";

test("maps English and Romanian portfolio headings", () => {
    const headers = ["Nume client", "E-mail", "Telefon", "Adresa proprietatii", "Nr cadastral", "Suprafata ha"];
    assert.deepEqual(suggestColumnMapping(headers), {
        client_name: "Nume client", property_name: "",
        email: "E-mail",
        phone: "Telefon",
        property_address: "Adresa proprietatii",
        cadastral_id: "Nr cadastral",
        area_ha: "Suprafata ha",
    });
    assert.equal(normalizeHeader("Suprafață (ha)"), "suprafata ha");
});

test("parses quoted CSV values into header-keyed records", async () => {
    const content = 'client_name,property_address,area_ha\n"Ana","Strada Mare, nr. 4",1.25\n';
    const file = {
        name: "portfolio.csv",
        size: Buffer.byteLength(content),
        arrayBuffer: async () => Uint8Array.from(Buffer.from(content)).buffer,
    };
    const parsed = await parsePortfolioFile(file);
    assert.deepEqual(parsed.headers, ["client_name", "property_address", "area_ha"]);
    assert.equal(parsed.rows[0].property_address, "Strada Mare, nr. 4");
    assert.equal(parsed.rows[0].area_ha, "1.25");
});

test("keeps the first data row in headerless portfolio files and maps template column order", async () => {
    const content = [
        "Ana Blandiana,anablandiana@gmail.com,0756492785,Petchea,CID458,45",
        "Petru Maior,petrumaior@yahoo.com,0725846913,\"Blaj, Str Principala 45\",CID459,12",
    ].join("\n");
    const file = {
        name: "portfolio.csv",
        size: Buffer.byteLength(content),
        arrayBuffer: async () => Uint8Array.from(Buffer.from(content)).buffer,
    };
    const parsed = await parsePortfolioFile(file);
    assert.equal(parsed.hasHeaders, false);
    assert.equal(parsed.rows.length, 2);
    const mapping = suggestColumnMapping(parsed.headers);
    const preview = createPortfolioPreview(parsed.rows, mapping, {}, [], []);
    assert.equal(preview[0].record.client_name, "Ana Blandiana");
    assert.equal(preview[0].record.email, "anablandiana@gmail.com");
    assert.equal(preview[0].record.property_address, "Petchea");
    assert.equal(preview[0].record.cadastral_id, "CID458");
    assert.equal(preview[0].record.area_ha, 45);
    assert.equal(preview[1].errors.length, 0);
    assert.equal(preview[1].duplicateInFile, null);
});

test("recognizes headerless XLSX data and preserves the first portfolio record", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        ["Ana Blandiana", "anablandiana@gmail.com", "0756492785", "Petchea", "CID458", 45],
        ["Petru Maior", "petrumaior@yahoo.com", "0725846913", "Blaj, Str Principala 45", "CID459", 12],
    ]), "Sheet1");
    const bytes = Buffer.from(XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }));
    const file = {
        name: "portfolio.xlsx",
        size: bytes.length,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
    const parsed = await parsePortfolioFile(file);
    assert.equal(parsed.hasHeaders, false);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0]["Coloana A"], "Ana Blandiana");
    assert.equal(parsed.rows[1]["Coloana F"], "12");
});

test("parses legacy XLS workbooks", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        ["client_name", "property_address"], ["Ana", "Strada Lalelelor 4"],
    ]), "Portofoliu");
    const bytes = Buffer.from(XLSX.write(workbook, { bookType: "xls", type: "buffer" }));
    const file = {
        name: "portfolio.xls",
        size: bytes.length,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
    const parsed = await parsePortfolioFile(file);
    assert.equal(parsed.rows[0].client_name, "Ana");
});

test("marks missing data and duplicate properties while allowing inline values", () => {
    const mapping = {
        client_name: "Client", property_address: "Address", cadastral_id: "Cadastral", area_ha: "Area",
        email: "Email", phone: "Phone",
    };
    const source = [
        { Client: "Ana", Address: "Strada Lalelelor 4", Cadastral: "AB-1", Area: "2.5", Email: "ana@example.com" },
        { Client: "", Address: "", Cadastral: "", Area: "not-a-number" },
        { Client: "Dan", Address: "Strada Lalelelor 4", Cadastral: "AB-2", Area: "" },
    ];
    const properties = [{
        id: "property-1", client_id: "client-1", name: "Parcelă", cadastral_id: "ab1",
        address_details: "Altă adresă", locality: null,
    }];
    const preview = createPortfolioPreview(source, mapping, {}, [], properties);
    assert.equal(preview[0].duplicate.id, "property-1");
    assert.equal(preview[0].duplicateAction, "skip");
    assert.equal(preview[1].errors.length, 3);
    assert.equal(preview[2].duplicateInFile, 0);
    assert.equal(preview[2].duplicateAction, "skip");

    const edited = createPortfolioPreview(source, mapping, {
        1: { client_name: "Bela", property_address: "Fő utca 1", area_ha: "0.5" },
    }, [], properties);
    assert.equal(edited[1].errors.length, 0);
    assert.equal(edited[1].record.area_ha, 0.5);
});

test("filters analyzed exports by exposure and selected client", () => {
    const rows = [
        { id: "1", client_id: "a", status: "Potențial afectată" },
        { id: "2", client_id: "b", status: "Fără detecție" },
    ];
    assert.deepEqual(selectPortfolioRows(rows, "exposed").map(row => row.id), ["1"]);
    assert.deepEqual(selectPortfolioRows(rows, "client", "b").map(row => row.id), ["2"]);
});

test("imports the exported portfolio headers and preserves identifiers", async () => {
    const csv = '\uFEFFClient,Email,Telefon,Proprietate,Adres\u0103,ID cadastral,Suprafa\u021b\u0103 (ha),Expunere\r\nAna,,0756123456,Livada,Pechea,00123,0,';
    const bytes = new TextEncoder().encode(csv);
    const parsed = await parsePortfolioFile({name:"export.csv", size:bytes.length, arrayBuffer:async () => bytes.buffer});
    const [row] = createPortfolioPreview(parsed.rows, suggestColumnMapping(parsed.headers), {}, [], []);
    assert.deepEqual(row.errors, []);
    assert.equal(row.record.phone, "0756123456");
    assert.equal(row.record.property_name, "Livada");
    assert.equal(row.record.cadastral_id, "00123");
    assert.equal(row.record.area_ha, 0);
});

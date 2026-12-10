import { build } from "esbuild";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
const dir = fileURLToPath(new URL("../../", import.meta.url));
const temp = await mkdtemp(path.join(tmpdir(), "floodlens-ui-"));
const bundle = path.join(temp, "app.cjs");
try {
    await build({
        stdin: {
            contents: `
import React from "react";import {createRoot} from "react-dom/client";
import Processing from "./src/components/ProcessingPanel.jsx";
import {Catalog} from "./src/components/EventTools.jsx";
import {AuthContext} from "./src/context/AuthContext.js";
globalThis.ui={React,createRoot,Processing,Catalog,AuthContext};`,
            resolveDir: dir,
            loader: "jsx",
        },
        outfile: bundle,
        bundle: true,
        format: "cjs",
        platform: "node",
        jsx: "automatic",
        plugins: [
            {
                name: "test-services",
                setup(b) {
                    b.onResolve({ filter: /services\/pipelineService$/ }, () => ({
                        path: "pipeline",
                        namespace: "test",
                    }));
                    b.onResolve({ filter: /\.\/(RunJournal|SentinelDetails)$/ }, () => ({
                        path: "empty",
                        namespace: "test",
                    }));
                    b.onResolve({ filter: /\.\/SentinelMapLayer$/ }, () => ({ path: "file", namespace: "test" }));
                    b.onLoad({ filter: /.*/, namespace: "test" }, (a) => ({
                        contents:
                            a.path === "pipeline"
                                ? 'export const ACTIVE_STATUSES=["queued","processing"],isPipelineConfigured=true;export const startProcessing=(...args)=>globalThis.fake.start(...args);export const getLatestRun=(...args)=>globalThis.fake.latest(...args);'
                                : a.path === "file"
                                  ? "export const productUrl=async()=>'/fixture';"
                                  : "export default function Detail(){return null;}",
                    }));
                },
            },
        ],
    });
    const dom = new JSDOM("<div id='root'></div>", { url: "https://test.invalid" });
    for (const k of ["window", "document", "HTMLElement", "Event", "MouseEvent"]) global[k] = dom.window[k];
    global.IS_REACT_ACT_ENVIRONMENT = true;
    createRequire(import.meta.url)(bundle);
    const { React, Processing, Catalog, createRoot, AuthContext } = global.ui,
        h = React.createElement,
        act = React.act;
    const root = createRoot(document.querySelector("#root")),
        body = () => document.body.textContent;
    const click = (label) =>
        act(async () => {
            [...document.querySelectorAll("button")].find((b) => b.textContent === label).click();
        });
    let latest = { status: "partial", id: "a", created_at: "2024-09-10", source_status: { osm: "failed" } },
        failed = true,
        refresh = 0;
    global.fake = {
        latest: async () => latest,
        start: async () => {
            if (failed) throw Error("Network timeout");
            latest = { ...latest, status: "ready" };
            return "b";
        },
    };
    const render = (id) =>
        act(async () => {
            root.render(
                h(
                    AuthContext.Provider,
                    { value: { user: { id: "u" } } },
                    h(Processing, { key: id, eventId: id, canStart: true, onRunFinished: () => refresh++ }),
                ),
            );
        });
    await render("a");
    await click("Reîncearcă OSM și expunerea");
    assert.match(body(), /Conexiunea/);
    failed = false;
    await click("Reîncearcă OSM și expunerea");
    assert.doesNotMatch(body(), /Conexiunea/);
    assert.match(body(), /Finalizat/);
    assert.equal(refresh, 1);
    let resolve;
    global.fake.latest = (id) => (id === "old" ? new Promise((r) => (resolve = r)) : Promise.resolve(latest));
    await render("old");
    await render("new");
    await act(async () => resolve({ ...latest, status: "failed" }));
    assert.match(body(), /Finalizat/);
    assert.doesNotMatch(body(), /Stare: Eșuat/);
    const layers = Array.from({ length: 18 }, (_, i) => ({
        source: "sentinel1",
        status: "available",
        layer_type: "satellite_image",
        storage_path: i + ".png",
        id: i,
        bounds: [27, 45, 28, 46],
    }));
    await act(async () => root.render(h(Catalog, { layers, products: [] })));
    assert.equal(document.querySelectorAll("tbody tr").length, 15);
    await click("Următor");
    assert.equal(document.querySelectorAll("tbody tr").length, 3);
    await click("Resetează filtrele");
    assert.equal(document.querySelectorAll("tbody tr").length, 15);
    await act(async () => root.unmount());
    console.log(
        "DOM smoke passed: failed submission, successful retry, refresh, event race, catalog pagination/reset",
    );
    window.close();
} finally {
    await rm(temp, { recursive: true, force: true });
}
// React's test scheduler can keep a MessagePort open after the DOM is closed.
process.exit(0);

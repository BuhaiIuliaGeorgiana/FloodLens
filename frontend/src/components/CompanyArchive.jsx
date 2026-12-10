import { useEffect, useState } from "react";
import { supabase } from "../config/supabase";
import { useCompany } from "../hooks/useCompany";
import { displayError } from "../utils/displayError.mjs";
const rpc = async (name, args) => {
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw error;
    return data;
};
export default function CompanyArchive({ company }) {
    const { refresh } = useCompany(),
        [busy, setBusy] = useState(false),
        [error, setError] = useState(""),
        [name, setName] = useState(""),
        [counts, setCounts] = useState(null);
    const archived = Boolean(company.archived_at),
        pending = company.deletion_pending;
    useEffect(() => {
        let active = true;
        if (archived)
            rpc("fl_company_removal_summary", { p_company: company.id })
                .then((v) => {
                    if (active) setCounts(v);
                })
                .catch((e) => {
                    if (active) setError(displayError(e, "Inventarul firmei nu s-a încărcat."));
                });
        return () => {
            active = false;
        };
    }, [company.id, archived]);
    async function act(remove) {
        setBusy(true);
        setError("");
        try {
            if (!remove) await rpc("fl_set_company_archived", { p_company: company.id, p_archive: !archived });
            else {
                if (!pending) await rpc("fl_begin_company_deletion", { p_company: company.id, p_name: name });
                const {
                    data: { session },
                } = await supabase.auth.getSession();
                let complete = false;
                while (!complete) {
                    const res = await fetch(
                        import.meta.env.VITE_PIPELINE_URL.replace(/\/+$/, "") +
                            "/companies/" +
                            company.id +
                            "/finish-removal",
                        { method: "POST", headers: { Authorization: "Bearer " + session.access_token } },
                    );
                    if (!res.ok) throw Error("cleanup");
                    complete = (await res.json()).complete === true;
                }
            }
            await refresh();
        } catch (e) {
            console.error("Company lifecycle", e);
            setError(
                displayError(
                    e,
                    remove
                        ? "Ștergerea nu a fost finalizată. Verifică serviciul și reia curățarea."
                        : "Modificarea nu a fost salvată. Verifică rolul și existența procesărilor active.",
                ),
            );
            await refresh().catch(() => {});
        } finally {
            setBusy(false);
        }
    }
    return (
        <section className="card grid gap-3">
            <h2>
                {archived ? "Firmă arhivată" : "Arhivarea firmei"} · {company.name}
            </h2>
            <p>
                Arhivarea păstrează dosarele și oprește modificările. Restaurarea păstrează arhivarea individuală a
                clienților și proprietăților.
            </p>
            {!pending && (
                <button disabled={busy} className="btn btn-secondary" onClick={() => act(false)}>
                    {archived ? "Restaurează firma" : "Arhivează firma"}
                </button>
            )}
            {archived && (
                <details>
                    <summary>Ștergere definitivă</summary>
                    <p>
                        Exportă întâi datele necesare. Se vor șterge evenimentele, rezultatele, portofoliul,
                        dosarele, notele, fotografiile, rapoartele, invitațiile și apartenența membrilor. Conturile
                        personale rămân disponibile.
                    </p>
                    {counts && (
                        <p>
                            {Object.entries(counts)
                                .map(([k, v]) => k + ": " + v)
                                .join(" · ")}
                        </p>
                    )}
                    {!pending && (
                        <label className="field">
                            Introdu denumirea exactă a firmei
                            <input value={name} onChange={(e) => setName(e.target.value)} />
                        </label>
                    )}
                    <button
                        className="btn btn-danger"
                        disabled={
                            busy ||
                            !import.meta.env.VITE_PIPELINE_URL ||
                            !counts ||
                            (!pending && name !== company.name)
                        }
                        onClick={() => act(true)}
                    >
                        {pending ? "Reia curățarea fișierelor" : "Confirm ștergerea definitivă"}
                    </button>
                </details>
            )}
            {busy && <p role="status">Se procesează…</p>}
            {error && <p role="alert">{error}</p>}
        </section>
    );
}

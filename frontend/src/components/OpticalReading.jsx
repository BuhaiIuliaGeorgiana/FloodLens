import { Glossary } from "./EventTools";
export default function OpticalReading({ left, right, mode }) {
    const first = left && right && (Date.parse(left.stamp) <= Date.parse(right.stamp) ? left : right);
    const last = first === left ? right : left;
    const product = last?.index?.layer;
    const change = first && product?.reference_id === first.sceneId ? product.comparison : null;
    const hours = first ? (Date.parse(last.stamp) - Date.parse(first.stamp)) / 3600000 : null;
    const fmt = (v) => v.toLocaleString("ro-RO", { maximumFractionDigits: 2 });
    const legacy = [left, right].filter(Boolean).some((s) => s.index && s.index.layer.palette !== "homepage");
    return (
        <>
            <Glossary names={["RGB", "MNDWI", "Acoperire validă"]} />
            {mode !== "rgb" && (
                <div>
                    {legacy ? (
                        <p>
                            Scară arhivată{" "}
                            <span
                                style={{
                                    display: "inline-block",
                                    width: 80,
                                    height: 9,
                                    background: "linear-gradient(90deg,#aa8237,#00b9fa)",
                                }}
                            />{" "}
                            −1 … +1 MNDWI. Actualizarea previzualizării folosește paleta de pe pagina principală.
                        </p>
                    ) : (
                        <div className="fl-scale">
                            −0,5 <i /> +0,5 MNDWI
                        </div>
                    )}
                </div>
            )}
            {first && (
                <p>
                    Interval între treceri: {fmt(hours / 24)} zile.{" "}
                    {change?.common_ha > 0 ? (
                        <>
                            Pe {fmt(change.common_ha)} ha observate valid în ambele scene (acoperire individuală:{" "}
                            {fmt(change.before_valid_ha)} și {fmt(change.during_valid_ha)} ha), apa detectată a
                            trecut de la {fmt(change.before_water_ha)} la {fmt(change.during_water_ha)} ha. Apă
                            apărută: {fmt(change.gained_ha)} ha · persistentă: {fmt(change.persistent_ha)} ha ·
                            retrasă: {fmt(change.receded_ha)} ha.
                        </>
                    ) : (
                        "Nu există o măsurătoare pe acoperire validă comună pentru această pereche. Diferențele vizuale pot proveni și din zone neobservate."
                    )}
                </p>
            )}
            <small>
                Compară distribuția apei la cele două date. Apa permanentă poate fi prezentă la ambele treceri.
                Pentru confirmarea pagubelor sunt necesare verificări pe teren.
            </small>
        </>
    );
}

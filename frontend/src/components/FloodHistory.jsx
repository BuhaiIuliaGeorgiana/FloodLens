import { useEffect, useState } from "react";
import { GeoJSON, MapContainer, TileLayer } from "react-leaflet";
import "leaflet/dist/leaflet.css";

import { getFloodHistory } from "../services/pipelineService";
import { polygonLeafletBounds } from "../utils/geo";

const DEFAULT_BOUNDS = [[43.6, 20.2], [48.3, 29.7]];
const YEAR_OPTIONS = [2, 3, 5];

export default function FloodHistory({ event }) {
    const [attempt, setAttempt] = useState(0);
    const [years, setYears] = useState(3);
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [selectedId, setSelectedId] = useState(null);

    useEffect(() => {
        if (!event?.id) return;
        const controller = new AbortController();

        async function load() {
            setLoading(true);
            setError("");
            setData(null);
            setSelectedId(null);
            try {
                const res = await getFloodHistory(event.id, years, controller.signal);
                if (!controller.signal.aborted) {
                    setData(res);
                    setSelectedId(res.events?.[0]?.id ?? null);
                }
            } catch (err) {
                if (!controller.signal.aborted) {
                    setError(err.message || "Nu am putut încărca istoricul.");
                    setData(null);
                }
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }

        load();
        return () => {
            controller.abort();
        };
    }, [event?.id, years, attempt]);

    const bounds = polygonLeafletBounds(event?.aoi_geojson) || DEFAULT_BOUNDS;
    const events = data?.events || [];
    const selectedEvent = events.find((e) => e.id === selectedId) || null;

    return (
        <div style={{ display: "grid", gap: "1rem" }}>
            {/* Period selector & summary */}
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    <span style={{ fontSize: "0.9rem", fontWeight: 500 }}>Interval căutat:</span>
                    {YEAR_OPTIONS.map((y) => (
                        <button
                            key={y}
                            type="button"
                            className={years === y ? "btn" : "btn btn-secondary"}
                            onClick={() => setYears(y)}
                            disabled={loading}
                        >
                            Ultimii {y} ani
                        </button>
                    ))}
                </div>

                {data && (
                    <div style={{ fontSize: "0.875rem", color: "var(--color-muted)" }}>
                        <strong>{data.event_count}</strong> eveniment(e) · Perioadă acoperită:{" "}
                        <strong>{data.covered_period?.from_date}</strong> –{" "}
                        <strong>{data.covered_period?.to_date}</strong>
                    </div>
                )}
            </div>

            {/* Map showing event AOI + selected historical flood polygon */}
            <div style={{ height: "420px", borderRadius: "8px", overflow: "hidden", border: "1px solid var(--color-line)" }}>
                <MapContainer bounds={bounds} style={{ height: "100%", width: "100%" }} scrollWheelZoom={false}>
                    <TileLayer
                        attribution="&copy; OpenStreetMap contributors"
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    />
                    {selectedEvent?.geometry && (
                        <GeoJSON
                            key={`hist-${selectedEvent.id}`}
                            data={selectedEvent.geometry}
                            style={{
                                color: "#ea580c",
                                weight: 2,
                                fillColor: "#f97316",
                                fillOpacity: 0.25,
                            }}
                        />
                    )}
                    {event?.aoi_geojson && (
                        <GeoJSON
                            key={`aoi-${event.id}`}
                            data={event.aoi_geojson}
                            style={{
                                color: "#1e293b",
                                weight: 2,
                                dashArray: "6 4",
                                fillOpacity: 0.05,
                            }}
                        />
                    )}
                </MapContainer>
            </div>

            {/* Loading / Error / Empty / List */}
            {loading && <p style={{ color: "var(--color-muted)" }}>Se caută evenimente istorice în GDACS...</p>}

            {!loading && error && (
                <div style={{ padding: "0.75rem 1rem", borderRadius: "6px", background: "var(--color-danger-soft)", color: "var(--color-danger)" }}>
                    {error} <button type="button" className="btn btn-secondary" onClick={() => setAttempt(n => n + 1)}>Reîncearcă</button>
                </div>
            )}

            {!loading && !error && data && events.length === 0 && (
                <div style={{ padding: "1rem", borderRadius: "6px", background: "var(--panel)", border: "1px solid var(--color-line)" }}>
                    {data.message}
                </div>
            )}

            {!loading && !error && events.length > 0 && (
                <div style={{ display: "grid", gap: "0.75rem" }}>
                    {events.map((item) => {
                        const isSelected = item.id === selectedId;
                        return (
                            <div
                                key={item.id}
                                onClick={() => setSelectedId(isSelected ? null : item.id)}
                                style={{
                                    cursor: "pointer",
                                    padding: "0.875rem 1rem",
                                    borderRadius: "8px",
                                    border: isSelected ? "2px solid var(--color-sand)" : "1px solid var(--color-line)",
                                    background: isSelected ? "var(--color-sand-soft)" : "var(--panel)",
                                }}
                            >
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
                                    <strong>{item.title}</strong>
                                    <span style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
                                        {item.from_date} – {item.to_date}
                                    </span>
                                </div>
                                <div style={{ fontSize: "0.85rem", color: "var(--color-muted)", marginTop: "0.35rem" }}>
                                    Sursă: <strong>{item.source}</strong> · Observații grupate:{" "}
                                    <strong>{item.observation_count}</strong>
                                    {item.alert_level ? ` · Nivel alertă: ${item.alert_level}` : ""}
                                </div>
                                <div style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.25rem" }}>
                                    Asociere: {item.association_method}
                                </div>
                                {item.reference_url && (
                                    <div style={{ marginTop: "0.4rem" }}>
                                        <a
                                            href={item.reference_url}
                                            target="_blank"
                                            rel="noreferrer"
                                            onClick={(e) => e.stopPropagation()}
                                            style={{ fontSize: "0.85rem", color: "var(--color-sand)" }}
                                        >
                                            Deschide raportul sursă ↗
                                        </a>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Documented grouping rule & disclaimer */}
            {data && (
                <div style={{ fontSize: "0.8rem", color: "var(--color-muted)", borderTop: "1px solid var(--color-line)", paddingTop: "0.75rem", display: "grid", gap: "0.25rem" }}>
                    <div><strong>Regulă grupare:</strong> {data.grouping_rule}</div>
                    <div><strong>Notă:</strong> {data.disclaimer}</div>
                </div>
            )}
        </div>
    );
}
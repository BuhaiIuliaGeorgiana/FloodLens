"""Referinta istorica de apa, cu provenienta si lipsuri explicite."""
import numpy as np
from . import earth_engine as backend

SOURCE_CODES = {"0": "unknown_reference", "1": "JRC_yearly_class", "2": "derived_from_12_observed_months", "255": "outside_aoi"}


def summarize(values, inside, classes):
    known = inside & np.isin(values, classes)
    return {
        "known_coverage_pct": float(100 * known.sum() / inside.sum()),
        "class_counts": {str(c): int((inside & (values == c)).sum()) for c in classes},
        "nonfinite_pixel_count": int((inside & ~np.isfinite(values)).sum()),
        "unknown_pixel_count": int((inside & ~known).sum()),
    }


def derive_monthly_reference(counts):
    """Acceptam numai pixeli cu observatii valide in toate cele 12 luni."""
    observed, wet = counts
    complete = ((observed == 12) & np.isfinite(wet) & (wet >= 0)
                & (wet <= observed) & (wet == np.floor(wet)))
    result = np.full(observed.shape, np.nan, dtype="float32")
    result[complete & (wet == 0)] = 1
    result[complete & (wet > 0) & (wet < 12)] = 2
    result[complete & (wet == 12)] = 3
    return result


def load_water_reference(event, grid, options):
    inside = grid["inside"]
    values = np.full(inside.shape, np.nan, dtype="float32")
    source = np.zeros(inside.shape, dtype="uint8")
    source[~inside] = 255
    year = options.get("water_reference_year", min(int(event["event_start"][:4]) - 1, 2021))
    report = {
        "requested": options["use_permanent_water"], "reference_year": year,
        "yearly_asset": backend.WATER_ASSET, "monthly_asset": backend.MONTHLY_WATER_ASSET,
        "fallback_requested": options["water_monthly_fallback"],
        "fallback_attempted": False, "fallback_pixel_count": 0,
        "attribution": "Source: EC JRC/Google", "resampling": "nearest",
        "source_codes": SOURCE_CODES, "errors": [],
        "temporal_policy": "Complete calendar year before event_start, capped at 2021; no post-event water data.",
        "monthly_rule": "12 observed months required. 0 wet months=non-water; 1..11=seasonal proxy; 12=persistent-water proxy. Derived proxy, not a reproduction of the official yearly classification.",
        "limitations": "Historical water can change. Monthly fallback uses the same Landsat family and cannot repair every data gap.",
    }
    if options["use_permanent_water"]:
        try:
            array, native = backend.download_water_reference(event, grid, year)
            if array.shape != (1, *inside.shape):
                raise ValueError("Unexpected yearly water grid dimensions")
            yearly = array[0]
            report["yearly_native"] = native
            report["yearly_on_grid"] = summarize(yearly, inside, [1, 2, 3])
            report["yearly_on_grid"]["no_data_class_0_count"] = int((inside & (yearly == 0)).sum())
            known = inside & np.isin(yearly, [1, 2, 3])
            values[known] = yearly[known]
            source[known] = 1
        except Exception as error:
            report["errors"].append(f"Yearly water retrieval: {type(error).__name__}: {error}")
        missing = inside & (source == 0)
        if missing.any() and options["water_monthly_fallback"]:
            report["fallback_attempted"] = True
            try:
                counts, native = backend.download_water_reference(event, grid, year, monthly=True)
                if counts.shape != (2, *inside.shape):
                    raise ValueError("Unexpected monthly water grid dimensions")
                fallback = derive_monthly_reference(counts)
                report["monthly_native"] = native
                report["monthly_on_grid"] = summarize(fallback, inside, [1, 2, 3])
                report["observed_month_counts_on_grid"] = summarize(counts[0], inside, list(range(13)))
                use = missing & np.isin(fallback, [1, 2, 3])
                values[use] = fallback[use]
                source[use] = 2
                report["fallback_pixel_count"] = int(use.sum())
            except Exception as error:
                report["errors"].append(f"Monthly water retrieval: {type(error).__name__}: {error}")
    report["combined_on_grid"] = summarize(values, inside, [1, 2, 3])
    report["status"] = ("not_requested" if not report["requested"] else
                        "available" if np.all(source[inside] > 0) else
                        "partial" if np.any(source[inside] > 0) else "unavailable")
    report["reason"] = None if report["status"] == "available" else (
        "Permanent-water screening disabled." if not report["requested"] else
        "Reference missing for some or all AOI pixels; apply the configured partial/strict policy.")
    return {"values": values, "source": source, "report": report}

from datetime import date

from backend.history import get_flood_history

AOI = {
    "type": "Polygon",
    "coordinates": [[[27.7, 45.5], [27.9, 45.5], [27.9, 45.7], [27.7, 45.7], [27.7, 45.5]]],
}

OVERLAPPING_POLY = {
    "type": "Polygon",
    "coordinates": [[[27.6, 45.4], [28.0, 45.4], [28.0, 45.8], [27.6, 45.8], [27.6, 45.4]]],
}

OUTSIDE_POLY = {
    "type": "Polygon",
    "coordinates": [[[21.0, 46.0], [21.5, 46.0], [21.5, 46.5], [21.0, 46.5], [21.0, 46.0]]],
}


def _make_feature(event_id, episode_id, from_d, to_d, geom_url, alert="Orange"):
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [27.8, 45.6]},
        "properties": {
            "eventid": event_id,
            "episodeid": episode_id,
            "name": f"Flood {event_id}",
            "fromdate": f"{from_d}T00:00:00",
            "todate": f"{to_d}T00:00:00",
            "source": "GLOFAS",
            "alertlevel": alert,
            "url": {
                "geometry": geom_url,
                "report": f"https://www.gdacs.org/report.aspx?eventid={event_id}",
            },
        },
    }


def test_groups_duplicate_and_close_observations():
    features = [
        _make_feature(100, 1, "2024-09-10", "2024-09-12", "url://overlap-1", "Green"),
        _make_feature(100, 2, "2024-09-12", "2024-09-15", "url://overlap-2", "Orange"),
        _make_feature(101, 1, "2024-09-18", "2024-09-20", "url://overlap-3", "Red"),
    ]
    res = get_flood_history(
        AOI,
        date(2024, 1, 1),
        date(2024, 12, 31),
        fetch_candidates_fn=lambda *a, **kw: features,
        fetch_geometry_fn=lambda url: OVERLAPPING_POLY,
    )
    assert res["event_count"] == 1
    ev = res["events"][0]
    assert ev["observation_count"] == 3
    assert ev["from_date"] == "2024-09-10"
    assert ev["to_date"] == "2024-09-20"
    assert ev["alert_level"] == "Red"


def test_excludes_events_outside_aoi():
    features = [
        _make_feature(200, 1, "2024-05-01", "2024-05-03", "url://outside"),
    ]
    res = get_flood_history(
        AOI,
        date(2024, 1, 1),
        date(2024, 12, 31),
        fetch_candidates_fn=lambda *a, **kw: features,
        fetch_geometry_fn=lambda url: OUTSIDE_POLY,
    )
    assert res["event_count"] == 0
    assert res["events"] == []
    assert res["message"] == "Niciun eveniment identificat în datele consultate."


def test_empty_period_returns_required_message():
    res = get_flood_history(
        AOI,
        date(2020, 1, 1),
        date(2020, 12, 31),
        fetch_candidates_fn=lambda *a, **kw: [],
        fetch_geometry_fn=lambda url: None,
    )
    assert res["event_count"] == 0
    assert res["message"] == "Niciun eveniment identificat în datele consultate."

def test_history_endpoint_checks_access_and_returns_events(monkeypatch):
    import os
    from uuid import uuid4
    os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
    os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")
    from backend import main
    from fastapi.testclient import TestClient
    from unittest.mock import Mock

    monkeypatch.setattr(main, "get_event", lambda _: {"visibility": "private", "aoi_geojson": AOI})
    monkeypatch.setattr(main, "can_read", lambda _, token: token == "Bearer member")
    history = Mock(return_value={"event_count": 1, "events": [{"id": "test-history"}]})
    monkeypatch.setattr(main, "get_flood_history", history)
    client = TestClient(main.app)
    url = f"/events/{uuid4()}/history?from_date=2024-01-01&to_date=2024-12-31"
    assert client.get(url).status_code == 404
    history.assert_not_called()
    headers = {"Authorization": "Bearer member"}
    assert client.get(url, headers=headers).json()["events"][0]["id"] == "test-history"
    history.assert_called_once_with(AOI, date(2024, 1, 1), date(2024, 12, 31))
    history.side_effect = TimeoutError()
    assert client.get(url, headers=headers).status_code == 502

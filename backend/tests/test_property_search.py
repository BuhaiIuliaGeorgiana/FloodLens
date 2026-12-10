import os
from types import SimpleNamespace
from uuid import uuid4

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test-key")

from fastapi.testclient import TestClient
from shapely.geometry import Polygon, box

from backend import main
from backend.property_search import _exposure, match_clients, normalize_search_text, search_event_properties
from backend.tests.event_search_sample_data import CLIENTS, PROPERTIES


def test_search_matches_partial_client_and_address_with_romanian_diacritics():
    assert normalize_search_text("Ştefan Ţară") == normalize_search_text("Stefan Tara")
    assert normalize_search_text("Ă Â Î Ș Ş Ț Ţ") == "a a i s s t t"
    address_match = match_clients(CLIENTS, PROPERTIES, "STRADA stefan", 20)
    assert [row["client"]["id"] for row in address_match] == ["client-stefan"]
    assert [row["id"] for row in address_match[0]["properties"]] == ["property-one"]


def test_search_by_client_name_returns_all_client_properties():
    results = match_clients(CLIENTS, PROPERTIES, "Stefan", 20)
    assert [row["id"] for row in results[0]["properties"]] == ["property-one", "property-two"]


def test_search_with_no_results_returns_empty_list():
    assert match_clients(CLIENTS, PROPERTIES, "Cluj-Napoca", 20) == []
    assert match_clients(CLIENTS, PROPERTIES, "%_[]'\\", 20) == []


def test_missing_coverage_is_no_data_not_not_affected():
    property_geometry = Polygon([
        (27.8, 45.6), (27.801, 45.6), (27.801, 45.601), (27.8, 45.601), (27.8, 45.6),
    ])
    property_row = {"location_verified": True, "boundary_geojson": {"type": "Polygon"}}
    result = _exposure(property_row, property_geometry, property_geometry, None, None, True)
    assert result == {"status": "no_data", "flooded_ha": None, "analysed_ha": None}


def test_fully_analysed_property_without_flood_is_not_affected():
    geometry = Polygon([
        (27.8, 45.6), (27.801, 45.6), (27.801, 45.601), (27.8, 45.601), (27.8, 45.6),
    ])
    result = _exposure({"location_verified": True}, geometry, geometry, geometry, None, True)
    assert result["status"] == "not_affected"
    assert result["flooded_ha"] == 0
    assert result["analysed_ha"] > 0


def test_flood_intersection_marks_property_affected():
    geometry = Polygon([
        (27.8, 45.6), (27.801, 45.6), (27.801, 45.601), (27.8, 45.601), (27.8, 45.6),
    ])
    flooded = box(27.8, 45.6, 27.8005, 45.601)
    result = _exposure({"location_verified": True}, geometry, geometry, geometry, flooded, True)
    assert result["status"] == "affected"
    assert result["flooded_ha"] > 0


def test_search_endpoint_checks_access_and_empty_query(monkeypatch):
    event_id = str(uuid4())
    monkeypatch.setattr(main, "get_event", lambda _: {"id": event_id, "visibility": "private", "company_id": "company-1"})
    monkeypatch.setattr(main, "can_read", lambda _, token: token == "Bearer member")
    client = TestClient(main.app)
    url = f"/events/{event_id}/search"
    assert client.get(url, params={"q": "client"}).status_code == 404
    assert client.get(url, params={"q": "   "}, headers={"Authorization": "Bearer member"}).status_code == 422


def test_search_response_uses_existing_property_fields_and_returns_no_data_explicitly():
    class Query:
        def __init__(self, rows):
            self.rows = rows
            self.filters = {}

        def select(self, _fields):
            return self

        def eq(self, field, value):
            self.filters[field] = value
            return self

        def is_(self, field, value):
            assert value == "null"
            self.filters[field] = None
            return self

        def order(self, _field):
            return self

        def range(self, _start, _end):
            return self

        def in_(self, field, values):
            self.filters[field] = values
            return self

        def execute(self):
            return SimpleNamespace(data=[
                row for row in self.rows
                if all(row.get(field) == value if not isinstance(value, list) else row.get(field) in value
                       for field, value in self.filters.items())
            ])

    class Database:
        def table(self, name):
            rows = {
                "company_clients": [*CLIENTS, {**CLIENTS[0], "id": "archived-client", "name": "Stefan archived", "archived_at": "2026-12-10T00:00:00Z"}],
                "client_properties": [
                    {
                        **PROPERTIES[0],
                        "boundary_geojson": {
                            "type": "Polygon",
                            "coordinates": [[
                                [27.8, 45.6], [27.801, 45.6], [27.801, 45.601],
                                [27.8, 45.601], [27.8, 45.6],
                            ]],
                        },
                        "longitude": 27.8005,
                        "latitude": 45.6005,
                        "location_verified": True,
                    },
                    {**PROPERTIES[0], "id":"outside", "longitude":21, "latitude":46},
                    {**PROPERTIES[0], "id":"archived-property", "longitude":27.8005, "latitude":45.6005,
                     "archived_at":"2026-12-10T00:00:00Z"},
                    {**PROPERTIES[0], "id":"archived-client-property", "client_id":"archived-client",
                     "longitude":27.8005, "latitude":45.6005},
                ],
                "event_layers": [],
            }[name]
            return Query(rows)

    result = search_event_properties(
        {
            "id": "event-1",
            "company_id": "company-1",
            "aoi_geojson": {
                "type": "Polygon",
                "coordinates": [[
                    [27.7, 45.5], [27.9, 45.5], [27.9, 45.7], [27.7, 45.7], [27.7, 45.5],
                ]],
            },
        },
        "Stefan",
        20,
        db=Database(),
    )
    assert len(result["results"]) == 1
    assert [row["id"] for row in result["results"][0]["properties"]] == [PROPERTIES[0]["id"]]
    property_result = result["results"][0]["properties"][0]
    assert result["event_id"] == "event-1"
    assert property_result["bbox"] == [27.8, 45.6, 27.801, 45.601]
    assert property_result["exposure"] == {
        "status": "no_data", "flooded_ha": None, "analysed_ha": None,
    }

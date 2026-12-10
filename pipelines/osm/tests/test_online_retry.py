from xml.etree import ElementTree
from pipelines.osm import online


def test_bad_xml_advances_to_fallback(tmp_path, monkeypatch):
    attempted = []
    def fetch(bbox, path, endpoint, kind):
        attempted.append((endpoint, kind))
        if len(attempted) == 1:
            raise ElementTree.ParseError("incomplete")
    monkeypatch.setattr(online, "_download_once", fetch)
    monkeypatch.setattr(online.time, "sleep", lambda _: None)
    monkeypatch.setenv("OSM_OVERPASS_URLS", "https://first.example,https://second.example")
    online._download([27,45,28,46], tmp_path/"data.osm", "roads")
    assert attempted == [("https://first.example","roads"), ("https://second.example","roads")]


def test_oversized_query_is_split_once_and_shared_ways_count_once(monkeypatch):
    import pandas as pd
    calls = []
    def fetch(bbox, kind):
        calls.append(bbox)
        if len(calls) == 1:
            raise online.OversizedQuery()
        return pd.DataFrame({"osm_id": ["42"]})
    monkeypatch.setattr(online, "_features", fetch)
    result = online.online_features((0,0,2,2), "roads")
    assert len(calls) == 5
    assert result.osm_id.tolist() == ["42"]

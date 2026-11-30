"""Comparam referinta de apa in proiectia nativa si pe grila evenimentului."""
import argparse
import json
from pathlib import Path
import ee
from .core import validate, make_grid
from .water_reference import load_water_reference


def diagnose_water(event):
    dates, options = validate(event)
    grid = make_grid(event, options['max_pixels'])
    options['water_reference_year'] = min(int(dates['event_start'][:4]) - 1, 2021)
    report = load_water_reference(event, grid, options)['report']
    report['note'] = 'Counts differ with pixel spacing. Compare class presence and missing fractions, not raw totals.'
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--event', required=True)
    parser.add_argument('--project', required=True)
    args = parser.parse_args()
    ee.Initialize(project=args.project)
    event = json.loads(Path(args.event).read_text(encoding='utf-8'))
    print(json.dumps(diagnose_water(event), indent=2))


if __name__ == '__main__':
    main()

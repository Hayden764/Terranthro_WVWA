"""
Winery & Vineyard Finder (Google Places)
----------------------------------------
Searches Google Places Nearby Search (New) for wineries and vineyards over an
area, deduplicates by place id, keeps the places inside the area and writes a
GeoJSON of points.

Only the area itself is searched. The area is cut into square cells, and a cell
is searched only if it touches the area (for --staging, that means within
--margin of a staging site, traced block or possible vineyard). Each cell is
searched with the smallest circle that covers it, so there are no gaps between
circles and little overlap.

Google returns at most 20 places per search. When a cell comes back full, it is
split into four and the quarters that touch the area are searched again, down
to --min-radius. So start with a large --radius: quiet countryside costs one
call per big cell, and only busy cells pay for the extra searches.

Requirements: the data-pipeline .venv (requests, shapely, pyproj, geopandas).

Usage:
    cd data-pipeline

    # See how many searches a run would take (no key needed, no API calls)
    .venv/bin/python scripts/download-places-by-ava.py --staging --dry-run

    # Run it (key from the environment; see below)
    read -s GOOGLE_PLACES_API_KEY && export GOOGLE_PLACES_API_KEY
    .venv/bin/python scripts/download-places-by-ava.py --staging \
        --output data/google-wineries/staging_sites_places.geojson

    # A named AVA (apps/wvwa/public/data/<name>.geojson) or any GeoJSON boundary
    .venv/bin/python scripts/download-places-by-ava.py --ava eola_amity_hills
    .venv/bin/python scripts/download-places-by-ava.py --boundary /path/to/region.geojson

Every run stops before going past --max-calls (default 3000), counting the
extra searches from split cells.

Available AVA files (apps/wvwa/public/data/<name>.geojson):
    chehalem_mountains, dundee_hills, eola_amity_hills, laurelwood_district,
    lower_long_tom, mcminnville, mount_pisgah_polk_county, ribbon_ridge,
    tualatin_hills, van_duzer_corridor, willamette_valley, yamhill_carlton
"""

import argparse
import json
import math
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

import requests
from pyproj import Transformer
from shapely.geometry import Point, box, shape
from shapely.ops import transform, unary_union
from shapely.prepared import prep

# ── Paths ─────────────────────────────────────────────────────────────────────

SCRIPT_DIR   = Path(__file__).resolve().parent
PIPELINE_DIR = SCRIPT_DIR.parent
REPO_ROOT    = PIPELINE_DIR.parent
AVA_DATA_DIR = REPO_ROOT / "apps" / "wvwa" / "public" / "data"
NAMES_DIR    = PIPELINE_DIR / "data" / "Vineyards_W_Names"
STAGING_GPKG = NAMES_DIR / "new_vineyards_staging.gpkg"
POSSIBLE_GPKG = NAMES_DIR / "possible_vineyards_to_check.gpkg"

# ── Config ────────────────────────────────────────────────────────────────────

API_KEY = os.environ.get("GOOGLE_PLACES_API_KEY", "")

DEFAULT_RADIUS_M     = 5000   # first-pass circle radius; busy cells are split
DEFAULT_MIN_RADIUS_M = 300    # never split below this
DEFAULT_MARGIN_M     = 500    # --staging: search this far around each site
DEFAULT_MAX_CALLS    = 3000
MAX_RESULTS_PER_CALL = 20     # Google Places (New) cap per request
DEFAULT_TYPES        = ["winery", "vineyard"]

EQUAL_AREA = "EPSG:5070"
to_m  = Transformer.from_crs("EPSG:4326", EQUAL_AREA, always_xy=True).transform
to_ll = Transformer.from_crs(EQUAL_AREA, "EPSG:4326", always_xy=True).transform

# ── Areas ─────────────────────────────────────────────────────────────────────

def load_boundary(geojson_path: Path):
    """(name, geometry in lon/lat) from a GeoJSON file. Every feature is used."""
    with open(geojson_path) as f:
        data = json.load(f)
    if data["type"] == "FeatureCollection":
        feats = data["features"]
        if not feats:
            raise ValueError(f"No features in {geojson_path}")
        props = feats[0].get("properties") or {}
        geom = unary_union([shape(f["geometry"]) for f in feats if f.get("geometry")])
    elif data["type"] == "Feature":
        props = data.get("properties") or {}
        geom = shape(data["geometry"])
    else:
        props, geom = {}, shape(data)
    name = props.get("name") or props.get("ava_id") or geojson_path.stem
    return name, geom


def resolve_ava_path(ava_arg: str) -> Path:
    """Accepts 'eola_amity_hills', 'Eola Amity Hills', etc."""
    slug = ava_arg.lower().replace(" ", "_").replace("-", "_")
    p = AVA_DATA_DIR / f"{slug}.geojson"
    if not p.exists():
        raise FileNotFoundError(
            f"No AVA file found at {p}\n"
            f"Available: {[x.stem for x in AVA_DATA_DIR.glob('*.geojson')]}"
        )
    return p


def staging_area(margin_m):
    """Staging sites, traced blocks and possible vineyards, plus margin_m, in lon/lat.
    Reads the staging file through a copy so QGIS can keep it open."""
    import pyogrio
    shapes = []
    with tempfile.TemporaryDirectory() as tmp:
        for src, layers in ((STAGING_GPKG, ["staging_vineyards", "staging_blocks"]),
                            (POSSIBLE_GPKG, ["possible_vineyards"])):
            if not src.exists():
                continue
            dst = Path(tmp) / src.name
            for suffix in ("", "-wal"):
                part = src.with_name(src.name + suffix)
                if part.exists():
                    shutil.copy2(part, Path(tmp) / part.name)
            for layer in layers:
                df = pyogrio.read_dataframe(dst, layer=layer, columns=[])
                shapes += [g for g in df.to_crs(4326).geometry if g is not None and not g.is_empty]
    if not shapes:
        raise SystemExit("No staging shapes found")
    area_m = unary_union([transform(to_m, g).buffer(margin_m) for g in shapes])
    return f"staging sites + {margin_m} m", transform(to_ll, area_m), len(shapes)

# ── Cells ─────────────────────────────────────────────────────────────────────
# A square of side s is covered exactly by a circle of radius s/√2 at its centre.

def cells_for(area_m, radius_m):
    """Grid squares (in metres) whose covering circle has radius radius_m, keeping
    only the squares that touch the area."""
    side = radius_m * math.sqrt(2)
    hit = prep(area_m)
    minx, miny, maxx, maxy = area_m.bounds
    out = []
    y = miny
    while y < maxy:
        x = minx
        while x < maxx:
            c = box(x, y, x + side, y + side)
            if hit.intersects(c):
                out.append(c)
            x += side
        y += side
    return out


def quarters(cell, area_hit):
    x0, y0, x1, y1 = cell.bounds
    mx, my = (x0 + x1) / 2, (y0 + y1) / 2
    qs = [box(x0, y0, mx, my), box(mx, y0, x1, my), box(x0, my, mx, y1), box(mx, my, x1, y1)]
    return [q for q in qs if area_hit.intersects(q)]


def circle_of(cell):
    """(lat, lng, radius_m) of the circle that covers a cell."""
    x0, y0, x1, y1 = cell.bounds
    lng, lat = to_ll((x0 + x1) / 2, (y0 + y1) / 2)
    return round(lat, 6), round(lng, 6), (x1 - x0) / math.sqrt(2)

# ── Places API ────────────────────────────────────────────────────────────────

FIELD_MASK = ",".join([
    "places.id",
    "places.displayName",
    "places.formattedAddress",
    "places.location",
    "places.types",
    "places.rating",
    "places.userRatingCount",
    "places.websiteUri",
    "places.nationalPhoneNumber",
])


class SearchFailed(Exception):
    pass


def search_nearby(lat, lng, radius_m, place_type):
    resp = requests.post(
        "https://places.googleapis.com/v1/places:searchNearby",
        headers={"Content-Type": "application/json", "X-Goog-Api-Key": API_KEY,
                 "X-Goog-FieldMask": FIELD_MASK},
        json={"includedTypes": [place_type], "maxResultCount": MAX_RESULTS_PER_CALL,
              "locationRestriction": {"circle": {"center": {"latitude": lat, "longitude": lng},
                                                 "radius": float(radius_m)}}},
        timeout=20,
    )
    if resp.status_code != 200:
        raise SearchFailed(f"HTTP {resp.status_code}: {resp.text[:300]}")
    return resp.json().get("places", [])

# ── Output ────────────────────────────────────────────────────────────────────

def to_feature(place):
    loc = place.get("location", {})
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [loc.get("longitude"), loc.get("latitude")]},
        "properties": {
            "place_id":     place.get("id"),
            "name":         (place.get("displayName") or {}).get("text"),
            "address":      place.get("formattedAddress"),
            "rating":       place.get("rating"),
            "review_count": place.get("userRatingCount"),
            "website":      place.get("websiteUri"),
            "phone":        place.get("nationalPhoneNumber"),
            "types":        place.get("types", []),
        },
    }

# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser(description="Download Google Places wineries/vineyards for an area.")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--ava", metavar="NAME", help="AVA slug or name (apps/wvwa/public/data/<name>.geojson)")
    g.add_argument("--boundary", metavar="PATH", help="Any GeoJSON boundary file")
    g.add_argument("--staging", action="store_true",
                   help="Search around the staging sites, traced blocks and possible vineyards")
    ap.add_argument("--margin", type=int, default=DEFAULT_MARGIN_M,
                    help=f"--staging: metres searched around each shape (default {DEFAULT_MARGIN_M})")
    ap.add_argument("--radius", type=int, default=DEFAULT_RADIUS_M,
                    help=f"First-pass circle radius in metres (default {DEFAULT_RADIUS_M})")
    ap.add_argument("--min-radius", type=int, default=DEFAULT_MIN_RADIUS_M,
                    help=f"Smallest circle when splitting full cells (default {DEFAULT_MIN_RADIUS_M})")
    ap.add_argument("--types", nargs="+", default=DEFAULT_TYPES,
                    help=f"Place types to query (default {DEFAULT_TYPES})")
    ap.add_argument("--max-calls", type=int, default=DEFAULT_MAX_CALLS,
                    help=f"Stop before making more searches than this (default {DEFAULT_MAX_CALLS})")
    ap.add_argument("--dry-run", action="store_true", help="Count first-pass searches only; no API calls")
    ap.add_argument("--output", metavar="FILE", help="Output GeoJSON (default <area>_places.geojson)")
    args = ap.parse_args()

    if args.staging:
        name, area, n_shapes = staging_area(args.margin)
        stem = "staging_sites"
        source = f"{n_shapes} staging shapes"
    else:
        path = resolve_ava_path(args.ava) if args.ava else Path(args.boundary)
        name, area = load_boundary(path)
        stem, source = path.stem, str(path)

    area_m = transform(to_m, area)
    area_hit = prep(area_m)
    cells = cells_for(area_m, args.radius)
    first_pass = len(cells) * len(args.types)
    output_file = args.output or f"{stem}_places.geojson"

    print(f"Area:          {name} ({area_m.area / 1e6:,.0f} km², from {source})")
    print(f"Place types:   {args.types}")
    print(f"First pass:    {len(cells)} circles of {args.radius} m → {first_pass} searches")
    print(f"Splitting:     full cells split to quarters, down to {args.min_radius} m")
    print(f"Call limit:    {args.max_calls}")
    print(f"Output:        {output_file}")
    if args.dry_run:
        print("Dry run: no searches made")
        return
    if not API_KEY:
        sys.exit("Error: set GOOGLE_PLACES_API_KEY before running (see the top of this script).")
    if first_pass > args.max_calls:
        sys.exit(f"Error: the first pass alone needs {first_pass} searches, over --max-calls {args.max_calls}.")
    print("-" * 50)

    seen, places = set(), []
    calls = splits = still_full = 0
    stopped = None
    for place_type in args.types:
        print(f"\n── Type: {place_type} ──")
        queue = list(cells)
        while queue and not stopped:
            if calls >= args.max_calls:
                stopped = f"reached --max-calls {args.max_calls} with {len(queue)} cells left for {place_type}"
                break
            cell = queue.pop(0)
            lat, lng, r = circle_of(cell)
            try:
                results = search_nearby(lat, lng, r, place_type)
            except (requests.exceptions.RequestException, SearchFailed) as e:
                stopped = f"search failed at ({lat}, {lng}): {e}"
                break
            calls += 1
            new = 0
            for p in results:
                pid = p.get("id")
                if pid and pid not in seen:
                    seen.add(pid)
                    places.append(p)
                    new += 1
            note = ""
            if len(results) >= MAX_RESULTS_PER_CALL:
                if r / 2 >= args.min_radius:
                    kids = quarters(cell, area_hit)
                    queue = kids + queue
                    splits += 1
                    note = f" → full, split into {len(kids)}"
                else:
                    still_full += 1
                    note = " → full at the smallest circle, some places may be missed"
            print(f"  #{calls} r={r:,.0f} m ({lat}, {lng}): {len(results)} returned, {new} new{note}", flush=True)
            time.sleep(0.1)
        if stopped:
            break

    kept = [p for p in places
            if p.get("location") and area.contains(Point(p["location"]["longitude"], p["location"]["latitude"]))]

    geojson = {
        "type": "FeatureCollection",
        "metadata": {
            "area": name, "source": source, "place_types": args.types,
            "first_radius_m": args.radius, "min_radius_m": args.min_radius,
            "first_pass_circles": len(cells), "searches": calls, "splits": splits,
            "full_at_min_radius": still_full, "complete": stopped is None,
            "total_before_clip": len(places), "total_after_clip": len(kept),
        },
        "features": [to_feature(p) for p in kept],
    }
    with open(output_file, "w") as f:
        json.dump(geojson, f, indent=2)

    print("\n" + "-" * 50)
    print(f"Searches made:      {calls} ({splits} cells split)")
    print(f"Places found:       {len(places)} unique, {len(kept)} inside the area")
    print(f"Saved → {output_file}")
    if still_full:
        print(f"Note: {still_full} smallest circles were still full; lower --min-radius to dig deeper.")
    if stopped:
        sys.exit(f"Stopped early: {stopped}. The file holds what was found so far.")


if __name__ == "__main__":
    main()

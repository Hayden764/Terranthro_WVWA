#!/usr/bin/env python3
"""
build-wv-winery-reference.py
============================
Builds one Willamette Valley-wide GeoPackage of winery / vineyard reference
points for eyeballing model outlines in QGIS (e.g. telling a vineyard from a
blueberry field). Read-only on the DB.

Layers (all EPSG:4326, clipped to the Willamette Valley AVA + a 2 km buffer):
  ttb_permits      TTB Wine Producer & Blender permits, geocoded, with the
                   match status from match-ttb-wineries.py (run that first)
  organizations    `wineries` table rows that have a location
  tasting_rooms    `tasting_rooms` table
  google_places    the per-AVA Google Places downloads in data/google-wineries
  known_vineyards  `vineyards` table polygons (named / reviewed vineyards)

Usage
-----
  cd /Volumes/T7/Terranthro/Terranthro_WVWA/data-pipeline
  .venv/bin/python scripts/build-wv-winery-reference.py
"""

import argparse
import csv
import json
import os
import sys
from pathlib import Path

import geopandas as gpd
import pandas as pd
import psycopg2

PIPELINE = Path(__file__).resolve().parents[1]
REPO = PIPELINE.parent
BOUNDARY = REPO / "apps" / "wvwa" / "public" / "data" / "willamette_valley.geojson"
BUFFER_M = 2000


def get_database_url():
    if os.getenv("DATABASE_URL"):
        return os.getenv("DATABASE_URL")
    for line in (REPO / "server" / ".env").read_text().splitlines():
        if line.strip().startswith("DATABASE_URL"):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    sys.exit("DATABASE_URL not found")


def valley_area():
    wv = gpd.read_file(BOUNDARY).to_crs(32610)
    return gpd.GeoDataFrame(geometry=[wv.union_all().buffer(BUFFER_M)], crs=32610).to_crs(4326)


def clip(gdf, area):
    return gdf[gdf.within(area.geometry.iloc[0])].reset_index(drop=True)


def ttb_layer(ttb_dir):
    matched = pd.read_csv(ttb_dir / "ttb_oregon_matched.csv", dtype=str).fillna("")
    raw = sorted(ttb_dir.glob("FRL_Wine_Producer_and_Blender_Permit_List_*.csv"))[-1]
    with open(raw, encoding="utf-8-sig") as f:
        county = {r["Permit_Number"]: r["Prem_County"].title() for r in csv.DictReader(f)}
    matched["county"] = matched["permit"].map(county).fillna("")
    matched = matched[matched["lat"] != ""]
    for c in ("lat", "lon", "name_score", "distance_m"):
        matched[c] = pd.to_numeric(matched[c], errors="coerce")
    matched["in_db"] = matched["status"].isin(["match", "probable"])
    return gpd.GeoDataFrame(matched, geometry=gpd.points_from_xy(matched.lon, matched.lat),
                            crs=4326)


def db_layers():
    conn = psycopg2.connect(get_database_url(), connect_timeout=20, sslmode="require")
    orgs = gpd.read_postgis("""
        SELECT id, title, category, url, is_wvwa_member, produces_wine, grows_grapes,
               has_tasting_room, array_to_string(aliases, '; ') AS aliases, location AS geom
        FROM wineries WHERE location IS NOT NULL""", conn, geom_col="geom")
    rooms = gpd.read_postgis("""
        SELECT t.id, t.organization_id, w.title AS org_title, t.name, t.is_primary,
               t.location AS geom
        FROM tasting_rooms t JOIN wineries w ON w.id = t.organization_id
        WHERE t.location IS NOT NULL""", conn, geom_col="geom")
    vineyards = gpd.read_postgis("""
        SELECT v.id, v.vineyard_name, v.vineyard_org, w.title AS org_title, v.ava_name,
               v.acres, v.varietals_list AS varietals,
               v.source_dataset, v.geometry AS geom
        FROM vineyards v LEFT JOIN wineries w ON w.id = v.winery_id
        WHERE v.geometry IS NOT NULL""", conn, geom_col="geom")
    conn.close()
    return [g.to_crs(4326) for g in (orgs, rooms, vineyards)]


def google_layer(places_dir):
    frames = []
    for p in sorted(places_dir.glob("[!.]*_places.geojson")):
        g = gpd.read_file(p)
        g["source_ava"] = p.stem.removesuffix("_places")
        if "types" in g:
            g["types"] = g["types"].apply(lambda t: ", ".join(t) if isinstance(t, list)
                                          else (", ".join(json.loads(t)) if isinstance(t, str)
                                                and t.startswith("[") else t))
        frames.append(g)
    g = gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), crs=frames[0].crs).to_crs(4326)
    return g.drop_duplicates("place_id").reset_index(drop=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ttb-dir", default=PIPELINE / "data" / "ttb", type=Path)
    ap.add_argument("--places-dir", default=PIPELINE / "data" / "google-wineries", type=Path)
    ap.add_argument("--out", default=PIPELINE / "data" / "ttb" / "wv_winery_reference.gpkg",
                    type=Path)
    args = ap.parse_args()

    area = valley_area()
    orgs, rooms, vineyards = db_layers()
    layers = {
        "ttb_permits": clip(ttb_layer(args.ttb_dir), area),
        "organizations": clip(orgs, area),
        "tasting_rooms": clip(rooms, area),
        "google_places": clip(google_layer(args.places_dir), area),
        "known_vineyards": vineyards[vineyards.intersects(area.geometry.iloc[0])],
    }
    if args.out.exists():
        args.out.unlink()
    for name, gdf in layers.items():
        gdf.to_file(args.out, layer=name, driver="GPKG")
        print(f"{name:16s} {len(gdf):5d}")
    t = layers["ttb_permits"]
    print("ttb status:", t["status"].value_counts().to_dict())
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()

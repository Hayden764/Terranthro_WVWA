#!/usr/bin/env python3
"""
refresh-staging-hints.py — Add name clues to the staging GeoPackage without touching hand work
==============================================================================================

Writes two read-only clue columns on staging_vineyards, and nothing else:

  county_owners  owners from county parcel services (so far Marion County's own,
                 fetched only for parcels under the sites)
  google_places  Google Places results within 500 m, from data/google-wineries

Safe to re-run. It refuses to run while the file has unsaved QGIS edits or is open,
and keeps a dated backup first. Status, names, orgs, confidence, sources, notes and
staging_blocks are never written. Run style-naming-staging.py afterwards so the new
columns are read-only in the form.

Usage
-----
  cd data-pipeline
  .venv/bin/python scripts/refresh-staging-hints.py
"""

import glob
import json
import shutil
import subprocess
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio
from osgeo import ogr

METRIC_CRS = 32610
MARION_PARCELS = "https://gis.co.marion.or.us/arcgis/rest/services/Public/Parcels/MapServer/0/query"
HEADERS = {"User-Agent": "terranthro-data-pipeline/1.0"}
MIN_OVERLAP_M2 = 400
MAX_LISTED = 4
PLACES_RADIUS_M = 500
HINT_COLUMNS = ["county_owners", "google_places"]


def fetch_marion(outlines, cache):
    """Marion parcels touching each Marion outline; cached so a re-run asks again only for new ones."""
    cache = Path(cache)
    if cache.exists():
        return gpd.read_file(cache).to_crs(METRIC_CRS)
    todo = outlines[outlines.county.fillna("").str.upper().eq("MARION")].to_crs(4326)
    rows = {}
    for i, b in enumerate(todo.bounds.itertuples(), start=1):
        q = urllib.parse.urlencode({
            "where": "1=1", "geometry": f"{b.minx},{b.miny},{b.maxx},{b.maxy}",
            "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326,
            "spatialRel": "esriSpatialRelIntersects",
            "outFields": "OBJECTID,TAXLOT,OWNERNAME,OWNERADDR,OWNERCSZ,PRPCLSDESC",
            "returnGeometry": "true", "f": "geojson"})
        req = urllib.request.Request(f"{MARION_PARCELS}?{q}", headers=HEADERS)
        with urllib.request.urlopen(req, timeout=90) as r:
            for f in json.load(r).get("features", []):
                rows[f["properties"]["OBJECTID"]] = f
        if i % 50 == 0:
            click.echo(f"  Marion: {i}/{len(todo)} outlines, {len(rows)} parcels")
        time.sleep(0.2)
    g = gpd.GeoDataFrame.from_features(list(rows.values()), crs=4326)
    cache.parent.mkdir(parents=True, exist_ok=True)
    g.to_file(cache, driver="GPKG")
    return g.to_crs(METRIC_CRS)


def listed_by_overlap(sites, polys, label):
    """site fid -> text listing the labels of polygons overlapping it, biggest overlap first."""
    polys = polys[polys[label].notna() & (polys[label].astype(str).str.strip() != "")]
    pieces = gpd.overlay(sites[["fid", "geometry"]], polys[[label, "geometry"]],
                         how="intersection", keep_geom_type=True)
    pieces["a"] = pieces.area
    pieces = pieces[pieces.a >= MIN_OVERLAP_M2]
    out = {}
    for fid, g in pieces.groupby("fid"):
        names = g.groupby(label).a.sum().sort_values(ascending=False).index.tolist()
        out[fid] = "; ".join(names[:MAX_LISTED])
    return out


def google_points():
    frames = []
    for f in glob.glob("data/google-wineries/*_places.geojson"):
        g = gpd.read_file(f)
        if len(g):
            frames.append(g)
    if not frames:
        return None
    pts = pd.concat(frames, ignore_index=True)
    name = next(c for c in ("name", "displayName", "title") if c in pts)
    pts = gpd.GeoDataFrame(pts.rename(columns={name: "place"}), geometry="geometry", crs=4326)
    return pts.drop_duplicates(subset=["place", "geometry"]).to_crs(METRIC_CRS)


def places_near(sites, pts):
    out = {}
    if pts is None:
        return out
    for s in sites.itertuples():
        if s.geometry is None or s.geometry.is_empty:
            continue
        d = pts.distance(s.geometry)
        near = d[d <= PLACES_RADIUS_M].sort_values()
        if len(near):
            seen = pts.place.loc[near.index].drop_duplicates()
            out[s.fid] = "; ".join(f"{pts.place.loc[i]} ({round(near.loc[i])} m)" for i in seen.index[:MAX_LISTED])
    return out


@click.command()
@click.option("--staging", default="data/Vineyards_W_Names/new_vineyards_staging.gpkg",
              show_default=True, type=click.Path(exists=True))
@click.option("--marion-cache", default="data/county-owners/marion_parcels.gpkg", show_default=True,
              type=click.Path())
def main(staging, marion_cache):
    staging = Path(staging)
    wal = staging.with_name(staging.name + "-wal")
    if wal.exists() and wal.stat().st_size > 0:
        raise click.ClickException("The staging file has unsaved QGIS edits: save and close it first")
    held = subprocess.run(["lsof", str(staging)], capture_output=True, text=True).stdout
    if held.strip():
        raise click.ClickException("The staging file is open in another program: close it first")

    sites = pyogrio.read_dataframe(staging, layer="staging_vineyards", fid_as_index=True).to_crs(METRIC_CRS)
    sites["fid"] = sites.index
    sites["geometry"] = sites.make_valid()
    outlines = pyogrio.read_dataframe(staging, layer="model_outlines").to_crs(METRIC_CRS)

    marion = fetch_marion(outlines, marion_cache)
    marion["geometry"] = marion.make_valid()
    owners = listed_by_overlap(sites, marion, "OWNERNAME")

    places = places_near(sites, google_points())

    backup = staging.with_name(f"{staging.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}.gpkg")
    shutil.copy2(staging, backup)

    # through GDAL: the GeoPackage's triggers need its spatial functions, which plain sqlite3 lacks
    ds = ogr.Open(str(staging), 1)
    layer = ds.GetLayerByName("staging_vineyards")
    defn = layer.GetLayerDefn()
    have = {defn.GetFieldDefn(i).GetName() for i in range(defn.GetFieldCount())}
    for col in HINT_COLUMNS:
        if col not in have:
            layer.CreateField(ogr.FieldDefn(col, ogr.OFTString))
    ds.StartTransaction()
    for fid in sites.index:
        feat = layer.GetFeature(int(fid))
        for col, values in zip(HINT_COLUMNS, (owners, places)):
            if fid in values:
                feat.SetField(col, values[fid])
            else:
                feat.SetFieldNull(col)
        layer.SetFeature(feat)
    ds.CommitTransaction()
    ds = None

    has_parcel_owner = sites.owners.notna()
    clue = (has_parcel_owner | sites.suggested_orgs.notna() | sites.db_neighbor_names.notna()
            | sites.index.isin(owners) | sites.index.isin(places))
    owner_like = has_parcel_owner | sites.index.isin(owners)
    click.echo(f"sites {len(sites)}: county owners {len(owners)}, Google {len(places)}")
    click.echo(f"sites with a parcel owner now {int(owner_like.sum())}, any clue now {int(clue.sum())}")
    still = sites[~owner_like]
    click.echo(f"no owner, by county: {still.county.fillna('none').value_counts().to_dict()}")
    click.echo(f"backup → {backup}")


if __name__ == "__main__":
    main()

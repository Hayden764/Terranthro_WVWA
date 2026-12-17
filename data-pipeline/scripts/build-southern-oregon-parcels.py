#!/usr/bin/env python3
"""
build-southern-oregon-parcels.py — County tax lots for the Southern Oregon model polygons
========================================================================================

The Willamette parcel file (Parcel_WIllamette.gpkg) stops at ~43.6° N, so the
Southern Oregon model outlines have no parcels. This pulls tax lots from each
county's own public ArcGIS service (owner name, mailing address, site address,
property class) for every polygon in southern-oregon-vineyards-2022.gpkg and
writes data/southern-oregon/southern-oregon-parcels.gpkg:

  parcels          every tax lot within 50 m of a polygon (same columns as
                   Vineyards_W_Names/staging_parcels.gpkg)
  polygon_parcels  one row per (polygon, parcel) it overlaps: overlap_m2 and
                   polygon_pct (share of the polygon on that parcel), like block_parcels
  polygon_owners   each polygon with its main owner (parcel holding most of it),
                   every owner it touches, and how many polygons within 100 m have
                   a different main owner — the "are these neighbours really one
                   vineyard?" check

The model output file is only read. Raw county responses are cached under
data/southern-oregon/parcel-cache/, so a re-run without --refresh is offline.

  cd data-pipeline
  .venv/bin/python scripts/build-southern-oregon-parcels.py [--refresh]
"""

import hashlib
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio

HERE = Path(__file__).resolve().parent.parent
SO = HERE / "data/southern-oregon"
UTM = 32610

# County services. Each maps its own columns onto the staging_parcels schema.
COUNTIES = {
    "JACKSON": {
        "url": "https://jcportal.jacksoncountyor.gov/server/rest/services/Property/Taxlots2/FeatureServer/1/query",
        "id": "MAPTAXLOT", "owner": "FEEOWNER", "addr": ["ADDRESS1", "ADDRESS2"], "city": "CITY",
        "state": "STATE", "zip": "ZIPCODE", "site": "SITEADD", "site_city": None, "use": "PROPCLASS",
        "acres": "ACREAGE", "page": 2000},
    "JOSEPHINE": {
        "url": "https://gis.co.josephine.or.us/arcgis/rest/services/Assessor/Assessor_Taxlots/FeatureServer/0/query",
        "id": "MapNum", "owner": "NAME", "addr": ["ADDR1", "ADDR2"], "city": "City", "state": "State",
        "zip": "ZIP", "site": "SITUS", "site_city": "SITUS_CITY", "use": "PROP_CLASS", "acres": "ACREAGE",
        "page": 2000},
    "DOUGLAS": {
        "url": "https://gis.co.douglas.or.us/server/rest/services/Parcel/Parcels/FeatureServer/0/query",
        "id": "TAXID", "owner": "NAME", "addr": ["ADDR1", "ADDR2"], "city": "CSZ", "state": None,
        "zip": None, "site": "SitusAddress", "site_city": "SitusCSZ", "use": "PROPCLASS",
        "acres": "ACCT_ACREAGE", "page": 2000},
}


def fetch(county, cfg, bounds, cache_dir, refresh):
    """All tax lots intersecting a lon/lat envelope, paged, cached by request."""
    feats, offset = [], 0
    while True:
        params = {"where": "1=1", "geometry": ",".join(f"{v:.6f}" for v in bounds),
                  "geometryType": "esriGeometryEnvelope", "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
                  "outFields": "*", "returnGeometry": "true", "outSR": 4326, "f": "geojson",
                  "resultOffset": offset, "resultRecordCount": cfg["page"]}
        key = hashlib.sha1(f"{county}|{json.dumps(params, sort_keys=True)}".encode()).hexdigest()[:16]
        path = cache_dir / f"{county.lower()}-{key}.geojson"
        if path.exists() and not refresh:
            d = json.loads(path.read_text())
        else:
            req = urllib.request.Request(cfg["url"], data=urllib.parse.urlencode(params).encode(),
                                         headers={"User-Agent": "terranthro-data-pipeline/1.0"})
            for attempt in range(4):
                try:
                    with urllib.request.urlopen(req, timeout=120) as r:
                        d = json.load(r)
                    break
                except Exception:
                    if attempt == 3:
                        raise
                    time.sleep(3 * (attempt + 1))
            if "error" in d:
                raise RuntimeError(f"{county}: {d['error']}")
            path.write_text(json.dumps(d))
            time.sleep(0.2)
        got = d.get("features", [])
        feats += got
        more = d.get("exceededTransferLimit") or (d.get("properties") or {}).get("exceededTransferLimit")
        if not got or not more:
            return feats
        offset += len(got)


def clean(v):
    if v is None:
        return None
    s = re.sub(r"\s+", " ", str(v)).strip()
    return s or None


def normalise(county, cfg, gdf):
    col = lambda c: gdf[c].map(clean) if c and c in gdf else pd.Series(None, index=gdf.index, dtype=object)
    addr = gdf[[c for c in cfg["addr"] if c in gdf]].apply(
        lambda r: ", ".join(x for x in map(clean, r) if x) or None, axis=1)
    out = gpd.GeoDataFrame({
        "parcel_key": county[:3] + ":" + col(cfg["id"]).fillna(""),
        "parcel_id": col(cfg["id"]),
        "county": county,
        "usedesc": col(cfg["use"]),
        "taxacres": pd.to_numeric(gdf.get(cfg["acres"]), errors="coerce"),
        "ownername": col(cfg["owner"]),
        "owneraddr": addr,
        "ownercity": col(cfg["city"]),
        "ownerstate": col(cfg["state"]),
        "ownerzip": col(cfg["zip"]),
        "parceladdr": col(cfg["site"]),
        "parcelcity": col(cfg["site_city"]),
        "owner_source": county.lower() + "_county",
    }, geometry=gdf.geometry, crs=4326)
    out["owner_known"] = out.ownername.notna()
    return out


GENERIC = r"\b(LLC|INC|L L C|TRUST|TRUSTEE|TRS|TR|CO|LP|LTD|ET AL|ETAL|REVOCABLE|LIVING|FAMILY|THE)\b"


def owner_key(name):
    """Loose owner match: 'SMITH JOHN & MARY TRS' and 'SMITH JOHN' both → 'SMITH JOHN'."""
    if not isinstance(name, str):
        return None
    s = re.sub(r"[^A-Z0-9 ]", " ", name.upper().split("&")[0])
    s = re.sub(GENERIC, " ", s)
    toks = s.split()
    return " ".join(toks[:2]) or None


@click.command()
@click.option("--polygons", default=str(SO / "southern-oregon-vineyards-2022.gpkg"), show_default=True)
@click.option("--out", default=str(SO / "southern-oregon-parcels.gpkg"), show_default=True)
@click.option("--refresh", is_flag=True, help="Ignore cached county responses")
def main(polygons, out, refresh):
    poly = gpd.read_file(polygons, fid_as_index=True).to_crs(UTM)
    poly["polygon_id"] = poly.index.astype(int)
    poly = poly.reset_index(drop=True)
    cache_dir = SO / "parcel-cache"
    cache_dir.mkdir(exist_ok=True)

    # Query one envelope per cluster of nearby polygons (50 m apart or less).
    clusters = gpd.GeoSeries(poly.buffer(50).union_all(), crs=UTM).explode(index_parts=False)
    envs = clusters.to_crs(4326).bounds.values
    click.echo(f"{len(poly)} polygons in {len(envs)} clusters")

    parts = []
    for county, cfg in COUNTIES.items():
        feats = []
        for i, b in enumerate(envs):
            feats += fetch(county, cfg, b, cache_dir, refresh)
        if not feats:
            click.echo(f"  {county}: 0 tax lots")
            continue
        g = gpd.GeoDataFrame.from_features(feats, crs=4326)
        g = g[g.geometry.notna() & ~g.geometry.is_empty]
        n = normalise(county, cfg, g)
        parts.append(n)
        click.echo(f"  {county}: {len(n)} tax lots fetched")
    par = pd.concat(parts, ignore_index=True)
    par = par.to_crs(UTM)
    par["geometry"] = par.make_valid()
    # keep only parcels within 50 m of a polygon; one row per parcel_key (largest piece wins)
    near = gpd.sjoin(par, gpd.GeoDataFrame(geometry=poly.buffer(50), crs=UTM), predicate="intersects").index.unique()
    par = par.loc[near]
    par["_a"] = par.area
    par = par.sort_values("_a", ascending=False).drop_duplicates("parcel_key").drop(columns="_a")
    par = par.reset_index(drop=True)

    # polygon → parcel links
    inter = gpd.overlay(poly[["polygon_id", "geometry"]], par[["parcel_key", "geometry"]],
                        how="intersection", keep_geom_type=True)
    inter["overlap_m2"] = inter.area.round(1)
    inter = inter[inter.overlap_m2 > 1]
    parea = poly.set_index("polygon_id").area
    inter["polygon_pct"] = (inter.overlap_m2 / inter.polygon_id.map(parea)).round(4)
    links = pd.DataFrame(inter.drop(columns="geometry")).merge(
        par[["parcel_key", "parcel_id", "county", "ownername"]], on="parcel_key", how="left")
    links = links.sort_values(["polygon_id", "overlap_m2"], ascending=[True, False])

    # polygon summary
    main = links.drop_duplicates("polygon_id").set_index("polygon_id")
    owners = links.groupby("polygon_id").ownername.apply(
        lambda s: " | ".join(dict.fromkeys(x for x in s if isinstance(x, str))) or None)
    po = poly[["polygon_id", "area_ha", "in_ava", "geometry"]].copy()
    po["main_owner"] = po.polygon_id.map(main.ownername)
    po["main_parcel"] = po.polygon_id.map(main.parcel_id)
    po["main_pct"] = po.polygon_id.map(main.polygon_pct)
    po["county"] = po.polygon_id.map(main.county)
    po["owners"] = po.polygon_id.map(owners)
    po["n_parcels"] = po.polygon_id.map(links.groupby("polygon_id").parcel_key.nunique()).fillna(0).astype(int)
    po["n_owners"] = po.polygon_id.map(
        links.assign(k=links.ownername.map(owner_key)).groupby("polygon_id").k.nunique()).fillna(0).astype(int)
    po["owner_key"] = po.main_owner.map(owner_key)
    # neighbours within 100 m with a different main owner
    nb = gpd.sjoin(po[["polygon_id", "owner_key", "geometry"]].assign(geometry=po.buffer(100)),
                   po[["polygon_id", "owner_key", "geometry"]], predicate="intersects")
    nb = nb[nb.polygon_id_left != nb.polygon_id_right]
    diff = nb[(nb.owner_key_left != nb.owner_key_right) & nb.owner_key_left.notna() & nb.owner_key_right.notna()]
    po["n_neighbours"] = po.polygon_id.map(nb.groupby("polygon_id_left").size()).fillna(0).astype(int)
    po["neighbours_other_owner"] = po.polygon_id.map(diff.groupby("polygon_id_left").size()).fillna(0).astype(int)
    pc = links.groupby("parcel_key").polygon_id.agg(lambda s: ",".join(map(str, sorted(set(s)))))
    par["polygon_ids"] = par.parcel_key.map(pc)
    par["n_polygons"] = par.polygon_ids.fillna("").map(lambda s: len(s.split(",")) if s else 0)

    out = Path(out)
    if out.exists():
        out.unlink()
    par.to_crs(4326).to_file(out, layer="parcels", driver="GPKG")
    pyogrio.write_dataframe(pd.DataFrame(links), out, layer="polygon_parcels")
    po.to_crs(4326).to_file(out, layer="polygon_owners", driver="GPKG")

    click.echo(f"\n{len(par)} parcels, {len(links)} polygon–parcel links → {out}")
    click.echo(par.groupby("county").agg(parcels=("parcel_key", "size"), with_owner=("owner_known", "sum")).to_string())
    click.echo(f"polygons on a parcel: {(po.n_parcels > 0).sum()}/{len(po)}; with an owner: {po.main_owner.notna().sum()}")
    click.echo(f"polygons spanning 2+ owners: {(po.n_owners > 1).sum()}; "
               f"with a neighbour (≤100 m) owned by someone else: {(po.neighbours_other_owner > 0).sum()}")
    click.echo(f"distinct main owners: {po.owner_key.nunique()}")


if __name__ == "__main__":
    main()

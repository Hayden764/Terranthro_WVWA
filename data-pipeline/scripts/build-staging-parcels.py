#!/usr/bin/env python3
"""
build-staging-parcels.py — County parcels for the naming work in QGIS
=====================================================================

Writes data/Vineyards_W_Names/staging_parcels.gpkg: every parcel within 50 m of a
staging site, a traced block or a possible vineyard, with its parcel ids and,
where the county publishes them, owner name, mailing address and land use.

This is a reference layer only. The database never stores owner names; the
loader links blocks to parcels by id (block_parcels, migration 038) from the
same parcel release, so what you see here is what gets linked.

Reads the staging file through a scratch copy, so it can run while QGIS has the
staging file open. Re-run any time to pick up newly traced blocks (it replaces
staging_parcels.gpkg, which holds no hand work). Then run style-naming-staging.py
with QGIS closed so the layer is styled and added to the .qlr.

  cd data-pipeline
  .venv/bin/python scripts/build-staging-parcels.py
"""

import json
import shutil
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio

EQUAL_AREA = 5070
FIELDS = ["lrid", "parcelid", "countyname", "ownername", "owneraddr", "ownercity", "ownerstate",
          "parceladdr", "parcelcity", "usedesc", "taxacres"]
HERE = Path(__file__).resolve().parent.parent
MARION_PARCELS = "https://gis.co.marion.or.us/arcgis/rest/services/Public/Parcels/MapServer/0/query"
MARION_CACHE = HERE / "data/county-owners/marion_owners_by_taxlot.csv"


def marion_taxlot(parcel_id):
    """ReportAll writes '084W26 00300'; Marion County writes '084W26000300' (map + lot, 13 characters)."""
    x = str(parcel_id).strip()
    if " " not in x:
        return x
    map_no, lot = x.split(None, 1)
    lot = lot.replace(" ", "")
    return map_no + lot.rjust(13 - len(map_no), "0")


def marion_owners(taxlots):
    """Owner fields from Marion County's own parcel service, cached by tax lot.
    ReportAll carries almost no Marion owner names."""
    cache = pd.read_csv(MARION_CACHE, dtype=str) if MARION_CACHE.exists() else pd.DataFrame(
        columns=["TAXLOT", "OWNERNAME", "OWNERADDR", "OWNERCSZ", "PRPCLSDESC"])
    todo = sorted(set(taxlots) - set(cache.TAXLOT))
    rows = []
    for i in range(0, len(todo), 100):
        ids = ",".join("'" + t.replace("'", "''") + "'" for t in todo[i:i + 100])
        q = urllib.parse.urlencode({"where": f"TAXLOT IN ({ids})", "returnGeometry": "false", "f": "json",
                                    "outFields": "TAXLOT,OWNERNAME,OWNERADDR,OWNERCSZ,PRPCLSDESC"})
        req = urllib.request.Request(MARION_PARCELS, data=q.encode(),
                                     headers={"User-Agent": "terranthro-data-pipeline/1.0"})
        with urllib.request.urlopen(req, timeout=90) as r:
            rows += [f["attributes"] for f in json.load(r).get("features", [])]
        time.sleep(0.2)
    if rows:
        cache = pd.concat([cache, pd.DataFrame(rows).astype(str)], ignore_index=True).drop_duplicates("TAXLOT")
        MARION_CACHE.parent.mkdir(parents=True, exist_ok=True)
        cache.to_csv(MARION_CACHE, index=False)
    return cache.drop_duplicates("TAXLOT").set_index("TAXLOT")


def read_copy(path, layers):
    """Read layers through a copy of the GeoPackage and its WAL, leaving the original untouched."""
    with tempfile.TemporaryDirectory() as tmp:
        dst = Path(tmp) / path.name
        shutil.copy2(path, dst)
        wal = path.with_name(path.name + "-wal")
        if wal.exists():
            shutil.copy2(wal, Path(tmp) / wal.name)
        return {l: pyogrio.read_dataframe(dst, layer=l) for l in layers}


@click.command()
@click.option("--staging", default=str(HERE / "data/Vineyards_W_Names/new_vineyards_staging.gpkg"), show_default=True)
@click.option("--possible", default=str(HERE / "data/Vineyards_W_Names/possible_vineyards_to_check.gpkg"), show_default=True)
@click.option("--parcels", default=str(HERE / "data/Parcel_WIllamette.gpkg"), show_default=True)
@click.option("--out", default=str(HERE / "data/Vineyards_W_Names/staging_parcels.gpkg"), show_default=True)
def main(staging, possible, parcels, out):
    s = read_copy(Path(staging), ["staging_vineyards", "staging_blocks"])
    shapes = [s["staging_vineyards"].geometry, s["staging_blocks"].geometry]
    if Path(possible).exists():
        shapes.append(pyogrio.read_dataframe(possible, layer="possible_vineyards").geometry)
    areas = gpd.GeoSeries(pd.concat(shapes, ignore_index=True), crs=4326).dropna().to_crs(EQUAL_AREA)
    mask = gpd.GeoSeries([areas.buffer(50).union_all()], crs=EQUAL_AREA).to_crs(4326).iloc[0]
    p = pyogrio.read_dataframe(parcels, columns=FIELDS, mask=mask)
    p = p[p.geometry.notna()]
    p = p.rename(columns={"lrid": "parcel_key", "parcelid": "parcel_id", "countyname": "county"})
    p["owner_source"] = None
    p.loc[p.ownername.fillna("").str.strip() != "", "owner_source"] = "reportall"
    marion = p.county.eq("MARION") & (p.ownername.fillna("").str.strip() == "")
    if marion.any():
        lots = p.loc[marion, "parcel_id"].map(marion_taxlot)
        owners = marion_owners(lots.tolist())
        hit = lots.isin(owners.index)
        idx = lots[hit].index
        p.loc[idx, "ownername"] = owners.OWNERNAME.reindex(lots[hit]).values
        p.loc[idx, "owneraddr"] = owners.OWNERADDR.reindex(lots[hit]).values
        p.loc[idx, "ownercity"] = owners.OWNERCSZ.reindex(lots[hit]).values
        p.loc[idx, "usedesc"] = owners.PRPCLSDESC.reindex(lots[hit]).values
        p.loc[idx, "owner_source"] = "marion_county"
    p["owner_known"] = p.ownername.fillna("").replace("nan", "").str.strip() != ""
    out = Path(out)
    if out.exists():
        out.unlink()
    p.to_file(out, layer="parcels", driver="GPKG")
    by = p.groupby("county").agg(parcels=("parcel_key", "size"), with_owner=("owner_known", "sum"))
    click.echo(f"{len(p)} parcels → {out}")
    click.echo(by.to_string())


if __name__ == "__main__":
    main()

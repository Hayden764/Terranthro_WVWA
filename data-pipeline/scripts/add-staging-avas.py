#!/usr/bin/env python3
"""
add-staging-avas.py — Fill in the AVAs for every polygon in staging_blocks
==========================================================================

Adds (or refreshes) two text columns in new_vineyards_staging.gpkg:

  avas  every AVA holding at least half of the polygon, largest AVA first,
        e.g. "Southern Oregon; Rogue Valley; Applegate Valley"
  ava   the smallest of those, e.g. "Applegate Valley" (for colouring by region)

Both are empty for a polygon outside every AVA. Nothing else is changed. Re-run
after tracing new polygons. Close QGIS first: the script refuses to write while
another program has the file open.

  cd data-pipeline
  .venv/bin/python scripts/add-staging-avas.py            # preview
  .venv/bin/python scripts/add-staging-avas.py --write    # back up, then write
"""

import shutil
import subprocess
import time
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio

HERE = Path(__file__).resolve().parent.parent
EQUAL_AREA = 5070
SLIVER = 0.01   # shares below this (or above 1 - this) are not worth reporting as straddling


def classify(blocks, avas):
    """Per-polygon AVA lists, plus the (polygon, AVA) pairs that cross a boundary."""
    b = blocks[blocks.geometry.notna() & ~blocks.geometry.is_empty][["geometry"]].to_crs(EQUAL_AREA)
    b["geometry"] = b.make_valid()
    a = avas[["name", "geometry"]].to_crs(EQUAL_AREA)
    a["geometry"] = a.make_valid()
    a["ava_area"] = a.area
    j = gpd.sjoin(b, a, predicate="intersects").rename_axis("fid").reset_index()
    inter = gpd.GeoSeries(b.geometry.loc[j.fid].values, crs=EQUAL_AREA).intersection(
        gpd.GeoSeries(a.geometry.loc[j.index_right].values, crs=EQUAL_AREA))
    j["share"] = inter.area.values / b.area.loc[j.fid].values
    inside = j[j.share >= 0.5].sort_values(["fid", "ava_area"], ascending=[True, False])
    out = pd.DataFrame({"avas": inside.groupby("fid").name.agg("; ".join),
                        "ava": inside.groupby("fid").name.last()}).reindex(blocks.index)
    return out, j[(j.share > SLIVER) & (j.share < 1 - SLIVER)][["fid", "name", "share"]]


@click.command()
@click.option("--staging", default=str(HERE / "data/Vineyards_W_Names/new_vineyards_staging.gpkg"), show_default=True)
@click.option("--avas", "avas_path", default=str(HERE / "data/ava/oregon_avas.geojson"), show_default=True)
@click.option("--write", is_flag=True, help="Back up the file and write the columns (default: preview only)")
def main(staging, avas_path, write):
    staging = Path(staging)
    users = subprocess.run(["lsof", "-t", str(staging)], capture_output=True, text=True).stdout.split()
    wal = staging.with_name(staging.name + "-wal")
    if users or (wal.exists() and wal.stat().st_size):
        raise click.ClickException("The staging file is open in another program. Save and close QGIS, then re-run.")

    blocks = pyogrio.read_dataframe(staging, layer="staging_blocks", fid_as_index=True)
    res, straddle = classify(blocks, gpd.read_file(avas_path))
    click.echo(f"{len(blocks)} polygons; {res.ava.notna().sum()} in an AVA, {res.ava.isna().sum()} in none")
    click.echo("\nsmallest AVA (ava):\n" + res.ava.fillna("(none)").value_counts().to_string())
    click.echo("\nin each AVA (avas):\n" + res.avas.dropna().str.split("; ").explode().value_counts().to_string())
    click.echo(f"\n{straddle.fid.nunique()} polygons cross an AVA boundary:")
    if len(straddle):
        click.echo(straddle.assign(block_name=straddle.fid.map(blocks.block_name)).round(2).to_string(index=False))
    if not write:
        click.echo("\nPreview only; nothing written. Add --write to save.")
        return

    from osgeo import ogr
    ogr.UseExceptions()
    backup = staging.with_name(f"{staging.stem}.backup-{time.strftime('%Y%m%d-%H%M%S')}.gpkg")
    shutil.copy2(staging, backup)
    ds = ogr.Open(str(staging), 1)
    layer = ds.GetLayerByName("staging_blocks")
    for name in ("avas", "ava"):
        if layer.GetLayerDefn().GetFieldIndex(name) < 0:
            layer.CreateField(ogr.FieldDefn(name, ogr.OFTString))
    layer.StartTransaction()
    for fid, row in res.iterrows():
        f = layer.GetFeature(int(fid))
        for name in ("avas", "ava"):
            if isinstance(row[name], str):
                f.SetField(name, row[name])
            else:
                f.SetFieldNull(name)
        layer.UpdateFeature(f, [layer.GetLayerDefn().GetFieldIndex(n) for n in ("avas", "ava")], [], False)
    layer.CommitTransaction()
    ds = None
    click.echo(f"\nWrote avas and ava for {len(res)} polygons; backup → {backup}")


if __name__ == "__main__":
    main()

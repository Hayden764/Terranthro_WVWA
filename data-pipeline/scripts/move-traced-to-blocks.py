#!/usr/bin/env python3
"""
move-traced-to-blocks.py — Move polygons drawn in staging_vineyards into staging_blocks
=======================================================================================

Rows in staging_vineyards with no site_id were hand-drawn there by mistake. Each one
becomes a staging_block linked to the site it overlaps most, else the nearest site,
and its worklist row is removed. Original rows are never touched. Refuses if the file
is open or any moved row holds a name, org, source or note. Keeps a dated backup.

  cd data-pipeline
  .venv/bin/python scripts/move-traced-to-blocks.py
"""

import shutil
import subprocess
from datetime import datetime
from pathlib import Path

import click
import pyogrio
from osgeo import ogr

ogr.UseExceptions()

METRIC_CRS = 32610
HAND_FIELDS = ["vineyard_name", "org_key", "name_confidence", "org_confidence", "source", "source_note", "notes"]


@click.command()
@click.option("--staging", default="data/Vineyards_W_Names/new_vineyards_staging.gpkg",
              show_default=True, type=click.Path(exists=True))
def main(staging):
    staging = Path(staging)
    wal = staging.with_name(staging.name + "-wal")
    if wal.exists() and wal.stat().st_size > 0:
        raise click.ClickException("The staging file has unsaved QGIS edits: save and close it first")
    if subprocess.run(["lsof", str(staging)], capture_output=True, text=True).stdout.strip():
        raise click.ClickException("The staging file is open in another program: close it first")

    rows = pyogrio.read_dataframe(staging, layer="staging_vineyards", fid_as_index=True).to_crs(METRIC_CRS)
    drawn, sites = rows[rows.site_id.isna()], rows[rows.site_id.notna()]
    if drawn.empty:
        click.echo("Nothing to move")
        return
    filled = drawn[HAND_FIELDS].notna().any(axis=1)
    if filled.any():
        raise click.ClickException(f"These rows hold hand-entered details, sort them by hand: {list(drawn.index[filled])}")

    links = {}
    for fid, geom in drawn.geometry.items():
        overlap = sites.intersection(geom).area
        best = overlap.idxmax() if overlap.max() > 0 else sites.distance(geom).idxmin()
        links[int(fid)] = (int(sites.vineyard_id.loc[best]), overlap.max() > 0)

    backup = staging.with_name(f"{staging.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}.gpkg")
    shutil.copy2(staging, backup)

    ds = ogr.Open(str(staging), 1)
    worklist, blocks = ds.GetLayerByName("staging_vineyards"), ds.GetLayerByName("staging_blocks")
    block_type = ogr.GT_Flatten(blocks.GetGeomType())
    ds.StartTransaction()
    for fid, (vineyard_id, _) in links.items():
        row = worklist.GetFeature(fid)   # held in a variable: the geometry dies with its feature
        geom = row.GetGeometryRef().Clone()
        if block_type == ogr.wkbMultiPolygon:
            geom = ogr.ForceToMultiPolygon(geom)
        elif block_type == ogr.wkbPolygon and geom.GetGeometryCount() == 1:
            geom = geom.GetGeometryRef(0).Clone()
        block = ogr.Feature(blocks.GetLayerDefn())
        block.SetGeometry(geom)
        block.SetField("vineyard_id", vineyard_id)
        block.SetField("geom_method", "traced")
        blocks.CreateFeature(block)
        worklist.DeleteFeature(fid)
    ds.CommitTransaction()
    ds = None

    nearest = [f for f, (_, hit) in links.items() if not hit]
    click.echo(f"Moved {len(links)} polygons to staging_blocks; backup → {backup}")
    click.echo(f"Linked to the nearest site because nothing overlapped: {nearest}")


if __name__ == "__main__":
    main()

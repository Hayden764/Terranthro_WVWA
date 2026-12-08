#!/usr/bin/env python3
"""
split-multipart-polygons.py — One staging polygon per traced shape
==================================================================

Some staging_blocks features hold several separate shapes (a MultiPolygon with
more than one part), from pieces getting combined while tracing. This splits
each into one feature per piece: the largest piece keeps the original feature
(its fid, name, org and notes); every other piece becomes a new feature with
the same fields and a note "Split from polygon <fid>".

--drop-empty also deletes features with no shape that carry no name, org or
note (they would stop the loader with a bad_shape error).

Modes
  (default)   preview: lists what would change, writes nothing
  --write     makes the changes (dated backup first; QGIS must be closed)

  cd data-pipeline
  .venv/bin/python scripts/split-multipart-polygons.py --drop-empty
  .venv/bin/python scripts/split-multipart-polygons.py --drop-empty --write
"""

import shutil
import subprocess
from datetime import datetime
from pathlib import Path

import click
import pandas as pd
import pyogrio

HERE = Path(__file__).resolve().parent.parent
STAGING = HERE / "data/Vineyards_W_Names/new_vineyards_staging.gpkg"
EQUAL_AREA = 5070
HAND_FIELDS = ["block_name", "vineyard_org", "notes"]


def filled(v):
    return v is not None and not (isinstance(v, float) and pd.isna(v)) and str(v).strip() != ""


@click.command()
@click.option("--staging", default=str(STAGING), show_default=True, type=click.Path(exists=True))
@click.option("--drop-empty", is_flag=True, help="Delete features with no shape and no name, org or note")
@click.option("--write", is_flag=True, help="Make the changes (otherwise preview only)")
def main(staging, drop_empty, write):
    path = Path(staging)
    wal = path.with_name(path.name + "-wal")
    if write and ((wal.exists() and wal.stat().st_size > 0)
                  or subprocess.run(["lsof", str(path)], capture_output=True, text=True).stdout.strip()):
        raise click.ClickException("The staging file is open in QGIS or has unsaved edits: save and close it first")

    b = pyogrio.read_dataframe(path, layer="staging_blocks", fid_as_index=True)
    empty = b[b.geometry.isna()]
    empty_ok = [f for f, r in empty.iterrows() if not any(filled(r.get(c)) for c in HAND_FIELDS)]
    empty_kept = [f for f in empty.index if f not in empty_ok]

    shaped = b[b.geometry.notna()].to_crs(EQUAL_AREA)
    multi = shaped[shaped.geometry.apply(lambda g: g.geom_type == "MultiPolygon" and len(g.geoms) > 1)]
    click.echo(f"Polygons: {len(b)}; with several pieces: {len(multi)}; with no shape: {len(empty)}")
    for fid, r in multi.iterrows():
        acres = sorted((p.area / 4046.86 for p in r.geometry.geoms), reverse=True)
        name = r.block_name if filled(r.block_name) else "(no name)"
        click.echo(f"  polygon {fid} (site {r.vineyard_id}, {name}): {len(acres)} pieces → "
                   + ", ".join(f"{a:.1f}" for a in acres) + " ac")
    added = int(sum(len(g.geoms) - 1 for g in multi.geometry))
    click.echo(f"Would split {len(multi)} polygons into {len(multi) + added} ({added} new)")
    if len(empty):
        click.echo(f"No shape: {len(empty)} ({', '.join(map(str, empty.index))})"
                   + (f"; would delete {len(empty_ok)}" if drop_empty else "; add --drop-empty to delete the blank ones"))
    if empty_kept:
        click.echo(f"  kept (they carry a name, org or note): {', '.join(map(str, empty_kept))}")
    if not write:
        click.echo("\nPreview only. Add --write to change the staging file")
        return

    from osgeo import ogr
    ogr.UseExceptions()
    backup = path.with_name(f"{path.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}.gpkg")
    shutil.copy2(path, backup)
    # through GDAL: the GeoPackage's triggers need its spatial functions, which plain sqlite3 lacks
    ds = ogr.Open(str(path), 1)
    layer = ds.GetLayerByName("staging_blocks")
    ds.StartTransaction()
    made = 0
    for fid in multi.index:
        feat = layer.GetFeature(int(fid))
        geom = feat.GetGeometryRef().Clone()
        parts = sorted((geom.GetGeometryRef(i).Clone() for i in range(geom.GetGeometryCount())),
                       key=lambda g: g.GetArea(), reverse=True)
        keep = ogr.ForceToMultiPolygon(parts[0])
        for part in parts[1:]:
            new = feat.Clone()
            new.SetFID(-1)
            new.SetGeometry(ogr.ForceToMultiPolygon(part))
            note = feat.GetField("notes")
            new.SetField("notes", "; ".join(x for x in [note, f"Split from polygon {fid}"] if x))
            layer.CreateFeature(new)
            made += 1
        feat.SetGeometry(keep)
        layer.SetFeature(feat)
    dropped = 0
    if drop_empty:
        for fid in empty_ok:
            layer.DeleteFeature(int(fid))
            dropped += 1
    ds.CommitTransaction()
    ds = None
    click.echo(f"\nWritten: {len(multi)} polygons split ({made} new), {dropped} empty deleted; backup → {backup}")


if __name__ == "__main__":
    main()

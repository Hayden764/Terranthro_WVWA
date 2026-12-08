#!/usr/bin/env python3
"""
export-db-snapshot.py — Static copy of the vineyards database for QGIS comparison
=================================================================================

Writes one dated GeoPackage to compare against the model outlines, with no
connection to production:

  blocks        every vineyard_blocks polygon, with vineyard name and winery
  vineyards     the vineyard footprints, with the same name and winery fields
  export_info   when it was exported and how many rows it holds

Name and winery come from the database:
  vineyard_name         vineyards.vineyard_name, else the block's own copy
  block_vineyard_name   the block's own copy, as stored
  vineyard_org          vineyards.vineyard_org, the name typed for the vineyard
  winery_id/winery_name the linked wineries row

Owner is NOT in the database (dropped in migration 018).  primary_ownername,
primary_parcelid, n_owners and owners are joined here from the county parcels,
the same way prepare-valley-blocks.py does it for the model outlines.

Blocks with no geometry (csv-only records) cannot be drawn, so they are counted
in export_info and left out.

Read-only against the database (DATABASE_URL in server/.env).

Usage
-----
  cd data-pipeline
  .venv/bin/python scripts/export-db-snapshot.py
"""

import importlib.util
from datetime import datetime
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import psycopg2
import pyogrio

_spec = importlib.util.spec_from_file_location(
    "valley", Path(__file__).with_name("prepare-valley-blocks.py"))
valley = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(valley)

METRIC_CRS = valley.METRIC_CRS
SQ_M_PER_ACRE = valley.SQ_M_PER_ACRE

BLOCKS_SQL = """
SELECT b.id AS block_id, b.vineyard_id,
       coalesce(nullif(trim(v.vineyard_name), ''), nullif(trim(b.vineyard_name), '')) AS vineyard_name,
       b.vineyard_name AS block_vineyard_name, b.block_name,
       nullif(trim(v.vineyard_org), '') AS vineyard_org,
       v.winery_id, w.title AS winery_name,
       b.source_dataset, b.name_source, b.verification, b.block_status,
       b.imagery_year, b.variety, b.acres AS db_acres, b.notes, b.geometry
FROM vineyard_blocks b
LEFT JOIN vineyards v ON v.id = b.vineyard_id
LEFT JOIN wineries w ON w.id = v.winery_id
WHERE b.geometry IS NOT NULL
ORDER BY b.id
"""

VINEYARDS_SQL = """
SELECT v.id AS vineyard_id, nullif(trim(v.vineyard_name), '') AS vineyard_name,
       nullif(trim(v.vineyard_org), '') AS vineyard_org,
       v.winery_id, w.title AS winery_name, v.source_dataset, v.ava_name,
       v.acres AS db_acres, v.geometry
FROM vineyards v
LEFT JOIN wineries w ON w.id = v.winery_id
WHERE v.geometry IS NOT NULL
ORDER BY v.id
"""


@click.command()
@click.option("--out", default=None, type=click.Path(),
              help="default: data/BlocksDB-<today>/vineyards-snapshot-<today>.gpkg")
@click.option("--parcels", default="data/Parcel_WIllamette.gpkg", show_default=True,
              type=click.Path(exists=True))
@click.option("--env", "env_file", default="../server/.env", show_default=True,
              type=click.Path(exists=True))
@click.option("--min-overlap-pct", default=0.05, show_default=True)
def main(out, parcels, env_file, min_overlap_pct):
    now = datetime.now().astimezone()
    today = now.date().isoformat()
    out = Path(out or f"data/BlocksDB-{today}/vineyards-snapshot-{today}.gpkg")
    if out.exists():
        raise click.ClickException(f"{out} already exists; a snapshot is never overwritten")
    out.parent.mkdir(parents=True, exist_ok=True)

    con = psycopg2.connect(valley.db_url(env_file))
    con.set_session(readonly=True)
    blocks = gpd.read_postgis(BLOCKS_SQL, con, geom_col="geometry")
    vineyards = gpd.read_postgis(VINEYARDS_SQL, con, geom_col="geometry")
    avas = gpd.read_postgis(
        "SELECT a.id, a.name, a.slug, h.parent_id, a.geometry "
        "FROM avas a LEFT JOIN ava_hierarchy h ON h.child_id = a.id "
        "WHERE a.geometry IS NOT NULL", con, geom_col="geometry")
    cur = con.cursor()
    cur.execute("SELECT count(*), count(*) FILTER (WHERE geometry IS NULL) FROM vineyard_blocks")
    db_blocks, no_geom = cur.fetchone()
    con.close()

    blocks = blocks.to_crs(METRIC_CRS)
    avas = valley.ava_depths(avas.to_crs(METRIC_CRS))
    valley.assign_ava(blocks, avas)
    blocks["area_m2"] = blocks.area.round(1)
    blocks["acres"] = (blocks.area / SQ_M_PER_ACRE).round(3)

    joinable = blocks.copy()
    joinable["geometry"] = joinable.make_valid()
    valley.attach_owners(joinable, Path(parcels), min_overlap_pct)
    for col in ["primary_ownername", "primary_parcelid", "n_owners", "owners"]:
        blocks[col] = joinable[col]

    pyogrio.write_dataframe(blocks, out, layer="blocks", driver="GPKG", promote_to_multi=True)
    pyogrio.write_dataframe(vineyards.to_crs(METRIC_CRS), out, layer="vineyards",
                            driver="GPKG", promote_to_multi=True)
    info = {
        "exported_at": now.isoformat(timespec="seconds"),
        "db_blocks_total": db_blocks,
        "blocks_written": len(blocks),
        "blocks_no_geometry_left_out": no_geom,
        "vineyards_written": len(vineyards),
    }
    pyogrio.write_dataframe(pd.DataFrame([{"key": k, "value": str(v)} for k, v in info.items()]),
                            out, layer="export_info", driver="GPKG")

    for k, v in info.items():
        click.echo(f"{k:30s} {v}")
    for col in ["vineyard_name", "vineyard_org", "winery_name", "primary_ownername", "ava"]:
        click.echo(f"blocks with {col:20s} {blocks[col].notna().sum():5d} / {len(blocks)}")
    click.echo(f"\n→ {out}")


if __name__ == "__main__":
    main()

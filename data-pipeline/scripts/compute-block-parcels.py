#!/usr/bin/env python3
"""
compute-block-parcels.py — Which tax parcels each vineyard block sits on
========================================================================

Works out, from geometry, the county parcels under each block and fills the
block_parcels table (migration 038). Stores parcel ids only, never owner names.

The overlap function, block_parcels(), is also used by load-staging-vineyards.py
so new blocks get their parcel links in the same transaction they are created.

A parcel counts for a block when it covers at least MIN_PCT of the block and at
least MIN_M2: this drops slivers where parcel lines and block edges disagree by
a metre or two along roads and fences.

Usage (backfill every database block that has a shape)
-----
  cd data-pipeline
  .venv/bin/python scripts/compute-block-parcels.py            # report only
  .venv/bin/python scripts/compute-block-parcels.py --commit   # write

The release row (parcel_releases) is created if it does not exist. A block that
already has links for this release is skipped, so a re-run only adds new blocks.
"""

import importlib.util
import os
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio

EQUAL_AREA = 5070
MIN_PCT = 0.01
MIN_M2 = 20.0
PARCEL_FIELDS = ["lrid", "parcelid", "statefp", "countyfp", "countyname"]

RELEASE = {
    "name": "reportall-2026-05",
    "provider": "ReportAll parcel extract, Willamette Valley counties (data/Parcel_WIllamette.gpkg)",
    "data_through": "2026-05-09",
    "notes": "County updates in the file run 2025-11-20 to 2026-05-09 for the valley counties.",
}
DEFAULT_PARCELS = Path(__file__).resolve().parent.parent / "data" / "Parcel_WIllamette.gpkg"


def read_parcels(parcels_path, blocks):
    """Parcels touching the blocks, read through a spatial mask so the 1M-row file is never loaded whole."""
    mask = gpd.GeoSeries([blocks.to_crs(EQUAL_AREA).buffer(50).union_all()], crs=EQUAL_AREA).to_crs(4326).iloc[0]
    p = pyogrio.read_dataframe(parcels_path, columns=PARCEL_FIELDS, mask=mask)
    p = p[p.geometry.notna()].to_crs(EQUAL_AREA)
    p["geometry"] = p.make_valid()
    return p


def block_parcels(blocks, parcels_path=DEFAULT_PARCELS, parcels=None):
    """blocks: GeoDataFrame with a 'key' column (block id or staging fid) and polygons.
    Returns one row per (key, parcel) with ids, overlap_m2 and block_pct."""
    b = blocks[["key", "geometry"]].copy()
    b = b[b.geometry.notna()].to_crs(EQUAL_AREA)
    b["geometry"] = b.make_valid()
    b["block_m2"] = b.area
    if parcels is None:
        parcels = read_parcels(parcels_path, b)
    pieces = gpd.overlay(b, parcels, how="intersection", keep_geom_type=True)
    pieces["overlap_m2"] = pieces.area
    out = (pieces.groupby(["key", "lrid"], as_index=False)
           .agg(parcel_id=("parcelid", "first"), statefp=("statefp", "first"), countyfp=("countyfp", "first"),
                county_name=("countyname", "first"), overlap_m2=("overlap_m2", "sum"), block_m2=("block_m2", "first")))
    out["block_pct"] = (out.overlap_m2 / out.block_m2).clip(upper=1.0)
    out = out[(out.block_pct >= MIN_PCT) & (out.overlap_m2 >= MIN_M2)].copy()
    out["county_fips"] = out.statefp.astype(str).str.zfill(2) + out.countyfp.astype(str).str.zfill(3)
    out = out.rename(columns={"lrid": "parcel_key"})
    out["parcel_key"] = out.parcel_key.astype(str)
    return out[["key", "parcel_key", "parcel_id", "county_fips", "county_name", "overlap_m2", "block_pct"]]


def ensure_release(cur, release=RELEASE):
    cur.execute("SELECT id FROM parcel_releases WHERE name = %s", (release["name"],))
    row = cur.fetchone()
    if row:
        return row[0]
    cur.execute("""INSERT INTO parcel_releases (name, provider, data_through, notes)
                   VALUES (%(name)s, %(provider)s, %(data_through)s, %(notes)s) RETURNING id""", release)
    return cur.fetchone()[0]


def insert_links(cur, release_id, links):
    rows = [(int(r.key), release_id, r.parcel_key, r.parcel_id, r.county_fips, r.county_name,
             round(float(r.overlap_m2), 1), round(float(r.block_pct), 4)) for r in links.itertuples()]
    from psycopg2.extras import execute_values
    execute_values(cur, """INSERT INTO block_parcels
        (block_id, release_id, parcel_key, parcel_id, county_fips, county_name, overlap_m2, block_pct)
        VALUES %s ON CONFLICT DO NOTHING""", rows, page_size=1000)
    return len(rows)


def database_url(env_file):
    if os.environ.get("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    for line in Path(env_file).read_text().splitlines():
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise click.ClickException(f"DATABASE_URL not found in the environment or {env_file}")


def load_module(name):
    """Import a sibling script by file name (they have dashes, so plain import won't work)."""
    path = Path(__file__).resolve().parent / f"{name}.py"
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@click.command()
@click.option("--parcels", default=str(DEFAULT_PARCELS), show_default=True, type=click.Path(exists=True))
@click.option("--env", "env_file", default="../server/.env", show_default=True)
@click.option("--commit", is_flag=True, help="Write to the database (default: report only)")
def main(parcels, env_file, commit):
    import psycopg2
    conn = psycopg2.connect(database_url(env_file))
    cur = conn.cursor()
    cur.execute("SELECT to_regclass('block_parcels') IS NOT NULL")
    if not cur.fetchone()[0]:
        raise click.ClickException("block_parcels does not exist: apply migration 038 first")
    cur.execute("""SELECT b.id AS key, ST_AsBinary(b.geometry) AS wkb FROM vineyard_blocks b
                   WHERE b.geometry IS NOT NULL AND NOT EXISTS (
                     SELECT 1 FROM block_parcels bp JOIN parcel_releases r ON r.id = bp.release_id
                     WHERE bp.block_id = b.id AND r.name = %s)""", (RELEASE["name"],))
    rows = cur.fetchall()
    if not rows:
        click.echo("Every block already has parcel links for this release")
        return
    blocks = gpd.GeoDataFrame({"key": [r[0] for r in rows]},
                              geometry=gpd.GeoSeries.from_wkb([bytes(r[1]) for r in rows], crs=4326))
    click.echo(f"{len(blocks)} blocks without links for {RELEASE['name']}; reading parcels…")
    links = block_parcels(blocks, parcels)
    per_block = links.groupby("key").size()
    click.echo(f"{len(links)} links; {per_block.size} of {len(blocks)} blocks on at least one parcel; "
               f"parcels per block: median {per_block.median():.0f}, max {per_block.max()}")
    click.echo(f"by county: {links.groupby('county_name').key.nunique().to_dict()}")
    none = sorted(set(blocks.key) - set(per_block.index))
    if none:
        click.echo(f"{len(none)} blocks on no parcel in this release, e.g. {none[:10]}")
    if not commit:
        conn.rollback()
        click.echo("Report only: run with --commit to write")
        return
    release_id = ensure_release(cur)
    n = insert_links(cur, release_id, links)
    conn.commit()
    click.echo(f"Wrote {n} links under release {RELEASE['name']} (id {release_id})")


if __name__ == "__main__":
    main()

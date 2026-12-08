#!/usr/bin/env python3
"""
add-vineyard-org-fields.py — Vineyard org + relationship fields in the staging file
====================================================================================

Adds two fields to staging_vineyards, matching the database's vineyards table:
  vineyard_org_key   owner / parent company, picked from staging_orgs
                     (blank = the same as the site's winery org)
  org_relationship   estate / independent / parent_company / leased / other
                     (vineyards.org_relationship, migration 039)

and adds the database's existing vineyard_org names that are not already an
organization (e.g. Beck Family Estates, Jackson Family Wines) to staging_orgs,
keyed 'dbvo-<name>' and labelled '· DB vineyard org', so they can be picked.
'Independent', 'Unknown' and '??' are left out: those are relationships or
blanks, not orgs.

Changes no existing values. Safe to re-run: fields and org rows already present
are skipped. Makes a dated backup first. QGIS must be closed. Then run
style-naming-staging.py (QGIS Python) for the dropdowns, and re-add the .qlr.

  cd data-pipeline
  .venv/bin/python scripts/add-vineyard-org-fields.py
"""

import re
import shutil
import subprocess
import time
from pathlib import Path

import click
from osgeo import ogr

HERE = Path(__file__).resolve().parent.parent
NOT_ORGS = {"independent", "unknown", "??", "?", "none", "n/a", ""}
NEW_FIELDS = [("vineyard_org_key", ogr.OFTString), ("org_relationship", ogr.OFTString)]


def database_url(env_file):
    for line in Path(env_file).read_text().splitlines():
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise click.ClickException(f"DATABASE_URL not found in {env_file}")


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:60]


def db_vineyard_orgs(env_file):
    import psycopg2
    with psycopg2.connect(database_url(env_file)) as conn, conn.cursor() as cur:
        cur.execute("""
            WITH known AS (SELECT lower(trim(title)) n FROM wineries
                           UNION SELECT lower(trim(a)) FROM wineries, unnest(aliases) a)
            SELECT min(trim(vineyard_org)), count(*) FROM vineyards
            WHERE vineyard_org IS NOT NULL AND lower(trim(vineyard_org)) NOT IN (SELECT n FROM known)
            GROUP BY lower(trim(vineyard_org))""")
        return [(n, c) for n, c in cur.fetchall() if n.strip().lower() not in NOT_ORGS]


@click.command()
@click.option("--staging", default=str(HERE / "data/Vineyards_W_Names/new_vineyards_staging.gpkg"), show_default=True)
@click.option("--env", "env_file", default=str(HERE.parent / "server/.env"), show_default=True)
def main(staging, env_file):
    path = Path(staging)
    wal = path.with_name(path.name + "-wal")
    busy = subprocess.run(["lsof", str(path)], capture_output=True, text=True).stdout.strip()
    if busy or (wal.exists() and wal.stat().st_size > 0):
        raise click.ClickException("The staging file is open (or has unsaved changes): save and close QGIS first")
    names = db_vineyard_orgs(env_file)

    backup = path.with_name(f"{path.stem}.backup-{time.strftime('%Y%m%d-%H%M%S')}.gpkg")
    shutil.copy2(path, backup)
    click.echo(f"backup → {backup.name}")

    ogr.UseExceptions()
    ds = ogr.Open(str(path), 1)
    vy = ds.GetLayerByName("staging_vineyards")
    have = {vy.GetLayerDefn().GetFieldDefn(i).GetName() for i in range(vy.GetLayerDefn().GetFieldCount())}
    for name, kind in NEW_FIELDS:
        if name in have:
            click.echo(f"staging_vineyards.{name} already there")
        else:
            vy.CreateField(ogr.FieldDefn(name, kind))
            click.echo(f"added staging_vineyards.{name}")

    orgs = ds.GetLayerByName("staging_orgs")
    keys = {f.GetField("org_key") for f in orgs}
    added = 0
    ds.StartTransaction()
    for name, n in sorted(names, key=lambda x: x[0].lower()):
        key = f"dbvo-{slug(name)}"
        if key in keys:
            continue
        f = ogr.Feature(orgs.GetLayerDefn())
        f.SetField("org_key", key)
        f.SetField("name", name)
        f.SetField("source", "db_vineyard_org")
        f.SetField("label", f"{name} · DB vineyard org ({n})")
        orgs.CreateFeature(f)
        keys.add(key)
        added += 1
    ds.CommitTransaction()
    ds = None
    click.echo(f"added {added} database vineyard orgs to staging_orgs ({len(names)} in the database)")


if __name__ == "__main__":
    main()

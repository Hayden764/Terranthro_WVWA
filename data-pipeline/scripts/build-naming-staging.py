#!/usr/bin/env python3
"""
build-naming-staging.py — Staging GeoPackage for naming and retracing new vineyards
===================================================================================

Writes one new GeoPackage where newly found vineyards are retraced and named
before anything is connected to the database:

  staging_vineyards  one row per site (the worklist): click it, fill the form.
                     Footprint is only a reference. Hints are read-only.
                     Copy a row when a site turns out to hold two vineyards;
                     give two rows the same name + org when one vineyard spans
                     two sites.
  staging_blocks     EMPTY. Your retraced blocks go here, each linked to a
                     staging_vineyards row by vineyard_id.
  staging_orgs       the org dropdown: DB orgs + TTB permits + orgs you add.
  model_outlines     the model outlines behind the worklist (reference).
  outlines_in_db     cleaned outlines at least --drop-frac inside a DB block in
                     the snapshot, so left out of the worklist (reference).

Sites: outlines within --gap-m of each other, except that two outlines whose
known parcel owners differ are not joined directly.

Inputs are read from scratch copies (gpkg + -wal) so a project open in QGIS is
never touched: reading a live gpkg can flush its WAL. Only committed edits in
QGIS are seen. Read-only on the database (it reads the snapshot and, for the
org list, the wineries table).

An existing output is NEVER overwritten: this file holds hand work.

Usage
-----
  cd data-pipeline
  .venv/bin/python scripts/build-naming-staging.py --snapshot data/BlocksDB-<date>/vineyards-snapshot-<date>.gpkg
  # then add the QGIS forms:
  /Applications/QGIS-LTR.app/Contents/MacOS/bin/python3 scripts/style-naming-staging.py
"""

import importlib.util
import json
import re
import shutil
import tempfile
from pathlib import Path

import click
import geopandas as gpd
import numpy as np
import pandas as pd
import psycopg2
import pyogrio
from shapely.ops import unary_union

_spec = importlib.util.spec_from_file_location(
    "valley", Path(__file__).with_name("prepare-valley-blocks.py"))
valley = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(valley)

METRIC_CRS = valley.METRIC_CRS
SQ_M_PER_ACRE = valley.SQ_M_PER_ACRE
HINT_RADIUS_M = valley.HINT_RADIUS_M
MAX_SUGGESTIONS = 3
NEIGHBOR_M = 30


def read_copy(path, tmp, **kw):
    """Read a gpkg through a copy of it and its -wal, leaving the original alone."""
    path = Path(path)
    dest = Path(tmp) / path.name
    if not dest.exists():
        shutil.copy2(path, dest)
        wal = path.with_name(path.name + "-wal")
        if wal.exists():
            shutil.copy2(wal, dest.with_name(dest.name + "-wal"))
    return pyogrio.read_dataframe(dest, **kw)


def load_outlines(valley_path, sub_path, tmp):
    v = read_copy(valley_path, tmp, fid_as_index=True).to_crs(METRIC_CRS)
    s = read_copy(sub_path, tmp, fid_as_index=True).to_crs(METRIC_CRS)
    frames = [
        gpd.GeoDataFrame({"source_layer": "valley", "source_fid": v.index,
                          "geometry": v.geometry.values}, crs=METRIC_CRS),
        gpd.GeoDataFrame({"source_layer": "sub_ava", "source_fid": s.index,
                          "geometry": s.geometry.values}, crs=METRIC_CRS),
    ]
    m = pd.concat(frames, ignore_index=True)
    m = m[m.geometry.notna() & ~m.geometry.is_empty].reset_index(drop=True)
    m["geometry"] = m.make_valid()
    return gpd.GeoDataFrame(m, geometry="geometry", crs=METRIC_CRS)


def split_by_db(m, snapshot, drop_frac):
    db = pyogrio.read_dataframe(snapshot, layer="blocks").to_crs(METRIC_CRS)
    db["geometry"] = db.make_valid()
    db = db[db.geometry.notna() & ~db.geometry.is_empty]
    hits = gpd.sjoin(m[["geometry"]], db[["geometry"]], predicate="intersects")
    pct = pd.Series(0.0, index=m.index)
    for i, grp in hits.groupby(level=0):
        shape = m.geometry.loc[i]
        inside = shape.intersection(unary_union(db.geometry.loc[grp.index_right].tolist()))
        pct.loc[i] = inside.area / shape.area
    m = m.assign(db_overlap_pct=(100 * pct).round(1))
    return m[pct < drop_frac].reset_index(drop=True), m[pct >= drop_frac].reset_index(drop=True), db


def attach_primary_owner(m, parcels_path):
    """Main parcel per outline: owner name and geometry (None where no parcel)."""
    bbox = tuple(m.to_crs(4326).total_bounds)
    parcels = gpd.read_file(parcels_path, bbox=bbox,
                            columns=["ownername", "owneraddr", "parcelid", "countyname", "geometry"])
    parcels = parcels.to_crs(METRIC_CRS).reset_index(drop=True)
    parcels["geometry"] = parcels.make_valid()
    pieces = gpd.overlay(m[["outline_id", "geometry"]], parcels.assign(pidx=parcels.index),
                         how="intersection", keep_geom_type=True)
    pieces["a"] = pieces.area
    main = pieces.sort_values("a", ascending=False).drop_duplicates("outline_id").set_index("outline_id")
    m["owner"] = m.outline_id.map(main.ownername).map(valley.attr._s)
    m["owner_addr"] = m.outline_id.map(main.owneraddr).map(valley.attr._s)
    m["parcel_id"] = m.outline_id.map(main.parcelid).map(valley.attr._s)
    m["county"] = m.outline_id.map(main.countyname).map(valley.attr._s)
    pidx = m.outline_id.map(main.pidx)
    return gpd.GeoSeries([parcels.geometry.iloc[int(p)] if pd.notna(p) else None for p in pidx],
                         index=m.index, crs=METRIC_CRS)


def cluster_sites(m, gap_m):
    """Union-find over outlines within gap_m, skipping pairs whose owners differ."""
    key = m.owner.map(lambda s: valley.attr.normalize_owner(s) if s else "")
    parent = list(range(len(m)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    near = gpd.sjoin(m[["geometry"]].assign(geometry=m.buffer(gap_m / 2)),
                     m[["geometry"]].assign(geometry=m.buffer(gap_m / 2)), predicate="intersects")
    for a, b in zip(near.index, near.index_right):
        if a < b and not (key.iloc[a] and key.iloc[b] and key.iloc[a] != key.iloc[b]):
            parent[find(a)] = find(b)
    return pd.Series([find(i) for i in range(len(m))], index=m.index)


def owner_looks_wine(name):
    return bool(re.search(r"VINEYARD|WINER|WINES?\b|CELLAR|VITICULT|GRAPE", name or "", re.I))


def build_sites(m, primary_parcel, points, db):
    in_parcel = gpd.sjoin(points, gpd.GeoDataFrame(geometry=primary_parcel.dropna(), crs=METRIC_CRS),
                          predicate="within")
    vy = db[db.vineyard_name.notna() & (db.vineyard_name.astype(str).str.strip() != "")]
    rows = []
    for rank, (site, g) in enumerate(m.groupby("site_key"), start=1):
        footprint = unary_union(g.geometry.tolist())
        owners = g.owner.dropna().value_counts()
        suggestions = []

        def add(name, why):
            if name and all(s[0].lower() != name.lower() for s in suggestions):
                suggestions.append((name, why))

        for i in g.index:
            for _, p in in_parcel[in_parcel.index_right == i].iterrows():
                add(p.hint_org, f"{p.kind} in parcel")
        d = points.distance(footprint)
        for i in d[d <= HINT_RADIUS_M].sort_values().index:
            add(points.hint_org.loc[i], f"{points.kind.loc[i]} {round(d.loc[i])} m")
        nd = vy.distance(footprint)
        neighbors = vy.loc[nd[nd <= NEIGHBOR_M].sort_values().index, "vineyard_name"].drop_duplicates().tolist()
        rows.append({
            "vineyard_id": rank, "site_id": rank,
            "n_outlines": len(g), "model_acres": round(footprint.area / SQ_M_PER_ACRE, 2),
            "ava_name": g.ava_name.dropna().mode().iloc[0] if g.ava_name.notna().any() else None,
            "county": g.county.dropna().mode().iloc[0] if g.county.notna().any() else None,
            "owners": "; ".join(f"{k} ({v})" for k, v in owners.items()) or None,
            "owner_looks_wine": any(owner_looks_wine(o) for o in owners.index),
            "suggested_orgs": "; ".join(f"{n} [{w}]" for n, w in suggestions[:MAX_SUGGESTIONS]) or None,
            "db_neighbor_names": "; ".join(map(str, neighbors[:MAX_SUGGESTIONS])) or None,
            "site_key": site, "geometry": footprint,
        })
    sites = gpd.GeoDataFrame(rows, geometry="geometry", crs=METRIC_CRS)
    # work order: north to south in bands so consecutive sites are close together
    c = sites.representative_point()
    band = ((c.y.max() - c.y) // 5000).astype(int)
    east = c.x.where(band % 2 == 0, -c.x)
    sites = sites.assign(_b=band, _e=east).sort_values(["_b", "_e"]).drop(columns=["_b", "_e"])
    sites["work_order"] = range(1, len(sites) + 1)
    sites["vineyard_id"] = sites["site_id"] = sites.work_order
    for col in ["vineyard_name", "org_key", "name_confidence", "org_confidence", "source",
                "source_note", "notes"]:
        sites[col] = None
    sites["status"] = "todo"
    return sites


def norm(s):
    return re.sub(r"\s+", " ", str(s or "").strip()).lower()


def town(s):
    return str(s or "").strip().title()


def build_orgs(env_file, ttb):
    con = psycopg2.connect(valley.db_url(env_file))
    con.set_session(readonly=True)
    db = pd.read_sql("SELECT id, title, category, aliases, grows_grapes, produces_wine FROM wineries "
                     "WHERE title IS NOT NULL AND trim(title) <> '' ORDER BY title", con)
    con.close()

    ttb = ttb.assign(org_id=ttb.org_id.str.replace(r"\.0$", "", regex=True))
    permits_by_org = ttb[ttb.status.isin(["match", "probable"]) & (ttb.org_id != "")].groupby("org_id")
    rows = []
    for r in db.itertuples():
        grp = permits_by_org.get_group(str(r.id)) if str(r.id) in permits_by_org.groups else None
        where = town(grp.city.iloc[0]) if grp is not None else ""
        trade = sorted(set(grp.operating_name) - {r.title}) if grp is not None else []
        rows.append({"org_key": f"db-{r.id}", "name": r.title, "source": "db", "org_id": int(r.id),
                     "ttb_permits": ",".join(grp.permit) if grp is not None else None,
                     "town": where or None, "category": r.category,
                     "also_known_as": "; ".join(trade) or None,
                     "label": " · ".join(x for x in [r.title, "DB", where] if x)})
    new = ttb[ttb.status.isin(["new", "same_site"])].copy()
    new["name"] = new.operating_name.where(new.operating_name.str.strip() != "", new.owner_name)
    new["_k"] = new.name.map(norm) + "|" + new.city.map(norm)
    for _, g in new.groupby("_k"):
        r = g.iloc[0]
        kind = "ttb_same_site" if r.status == "same_site" else "ttb"
        tag = "TTB same site" if kind == "ttb_same_site" else "TTB"
        where = town(r.city)
        rows.append({"org_key": f"ttb-{r.permit}", "name": r["name"], "source": kind, "org_id": None,
                     "ttb_permits": ",".join(g.permit), "town": where or None, "category": None,
                     "also_known_as": (f"at {r.org_title}" if r.org_title else None),
                     "label": " · ".join(x for x in [r["name"], tag, where] if x)})
    orgs = pd.DataFrame(rows)
    dup = orgs.label.duplicated(keep=False)
    orgs.loc[dup, "label"] = orgs.label[dup] + " · " + orgs.org_key[dup]
    return orgs.sort_values("label", key=lambda s: s.str.lower()).reset_index(drop=True)


@click.command()
@click.option("--valley", "valley_path", default="data/valley/valley-vineyards-2022.gpkg",
              show_default=True, type=click.Path(exists=True))
@click.option("--sub-ava", "sub_path", default="data/valley/sub-ava-vineyards-2022.gpkg",
              show_default=True, type=click.Path(exists=True))
@click.option("--snapshot", required=True, type=click.Path(exists=True),
              help="from export-db-snapshot.py")
@click.option("--parcels", default="data/Parcel_WIllamette.gpkg", show_default=True,
              type=click.Path(exists=True))
@click.option("--ref", default="data/ttb/wv_winery_reference.gpkg", show_default=True,
              type=click.Path(exists=True), help="from build-wv-winery-reference.py")
@click.option("--env", "env_file", default="../server/.env", show_default=True,
              type=click.Path(exists=True))
@click.option("--out", default="data/Vineyards_W_Names/new_vineyards_staging.gpkg",
              show_default=True, type=click.Path())
@click.option("--drop-frac", default=0.5, show_default=True,
              help="outlines at least this share inside DB blocks leave the worklist")
@click.option("--gap-m", default=50.0, show_default=True, help="outlines this close form one site")
def main(valley_path, sub_path, snapshot, parcels, ref, env_file, out, drop_frac, gap_m):
    out = Path(out)
    if out.exists():
        raise click.ClickException(f"{out} exists and may hold hand work; it is never overwritten")

    with tempfile.TemporaryDirectory() as tmp:
        m = load_outlines(valley_path, sub_path, tmp)
    click.echo(f"cleaned outlines: {m.source_layer.value_counts().to_dict()}")

    todo, in_db, db = split_by_db(m, snapshot, drop_frac)
    click.echo(f"left out, already in DB snapshot: {len(in_db)};  on the worklist: {len(todo)}")
    todo["outline_id"] = range(1, len(todo) + 1)
    todo["acres"] = (todo.area / SQ_M_PER_ACRE).round(3)

    con = psycopg2.connect(valley.db_url(env_file))
    con.set_session(readonly=True)
    avas = gpd.read_postgis(
        "SELECT a.id, a.name, a.slug, h.parent_id, a.geometry FROM avas a "
        "LEFT JOIN ava_hierarchy h ON h.child_id = a.id WHERE a.geometry IS NOT NULL",
        con, geom_col="geometry").to_crs(METRIC_CRS)
    con.close()
    valley.assign_ava(todo, valley.ava_depths(avas))

    primary_parcel = attach_primary_owner(todo, parcels)
    todo["site_key"] = cluster_sites(todo, gap_m)

    sites = build_sites(todo, primary_parcel, valley.reference_points(Path(ref)), db)
    todo["site_id"] = todo.site_key.map(sites.set_index("site_key").site_id)
    sites = sites.drop(columns="site_key")

    ttb = pyogrio.read_dataframe(ref, layer="ttb_permits", read_geometry=False)
    for c in ttb.columns:
        ttb[c] = ttb[c].fillna("").astype(str)
    orgs = build_orgs(env_file, ttb)

    cols = ["work_order", "vineyard_id", "site_id", "status", "vineyard_name", "org_key",
            "name_confidence", "org_confidence", "source", "source_note", "notes",
            "n_outlines", "model_acres", "ava_name", "county", "owners", "owner_looks_wine",
            "suggested_orgs", "db_neighbor_names", "geometry"]
    out.parent.mkdir(parents=True, exist_ok=True)
    write = lambda df, layer, **kw: pyogrio.write_dataframe(df, out, layer=layer, driver="GPKG", **kw)
    write(sites[cols].sort_values("work_order").to_crs(4326), "staging_vineyards", promote_to_multi=True)

    empty = gpd.GeoDataFrame({"vineyard_id": pd.Series(dtype="int64"), "geom_method": pd.Series(dtype="str"),
                              "block_name": pd.Series(dtype="str"), "notes": pd.Series(dtype="str"),
                              "geometry": gpd.GeoSeries(dtype="geometry")}, crs=4326)
    write(empty, "staging_blocks", geometry_type="MultiPolygon")
    write(orgs, "staging_orgs")
    write(todo[["outline_id", "site_id", "source_layer", "source_fid", "acres", "db_overlap_pct",
                "owner", "parcel_id", "county", "ava_name", "geometry"]].to_crs(4326),
          "model_outlines", promote_to_multi=True)
    write(in_db[["source_layer", "source_fid", "db_overlap_pct", "geometry"]].to_crs(4326),
          "outlines_in_db", promote_to_multi=True)

    has_owner = sites.owners.notna()
    click.echo(f"\nsites {len(sites)}  outlines {len(todo)}  acres {sites.model_acres.sum():.0f}")
    click.echo(f"sites with owner {int(has_owner.sum())}, wine-sounding owner {int(sites.owner_looks_wine.sum())}, "
               f"org suggestion {int(sites.suggested_orgs.notna().sum())}, "
               f"any clue {int((has_owner | sites.suggested_orgs.notna() | sites.db_neighbor_names.notna()).sum())}")
    click.echo(f"sites per county {sites.county.fillna('none').value_counts().to_dict()}")
    click.echo(f"orgs {orgs.source.value_counts().to_dict()}")
    click.echo(f"→ {out}")


if __name__ == "__main__":
    main()

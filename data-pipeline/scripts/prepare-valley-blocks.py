#!/usr/bin/env python3
"""
prepare-valley-blocks.py — Turn the whole-valley model outlines into a naming layer
==================================================================================

Takes the hand-cleaned whole-valley model output (data/valley/
valley-vineyards-2022.gpkg, non-vineyards already deleted in QGIS) and writes
a layer in the same shape as data/Vineyards_W_Names/*-blocks-owners.geojson,
so vineyard_name / vineyard_org can be filled in QGIS and loaded later the
same way the west AVAs were.

Overlap with the database (vineyard_blocks, every source):
  • outline >= --drop-frac inside DB blocks  -> dropped (already in the DB)
  • outline partly inside                    -> the DB part is cut off; what is
                                                left is kept if >= --min-area
Dropped outlines go to the `dropped_overlap` layer for review.

Per block, besides the blocks-owners fields:
  ava / ava_name         most specific AVA (DB avas table) holding the block
  existing_vineyard_id   a DB vineyard within --near-m; vineyard_name/org are
                         pre-filled from it (name_source = 'db_neighbor')
  hint_org / hint_source a winery, tasting room or TTB permit inside the
                         block's main parcel, else the nearest within 500 m
  owner_group(_n)        blocks sharing a (suffix-normalised) parcel owner —
                         select a group in QGIS to name a whole vineyard at once

Safe to re-run: names typed into the output are carried over by src_fid,
and outlines deleted from the output stay deleted.

Read-only against the database (DATABASE_URL in server/.env).

Usage
-----
  cd data-pipeline
  .venv/bin/python scripts/prepare-valley-blocks.py
"""

import importlib.util
import json
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import psycopg2
import pyogrio
from shapely.ops import unary_union

METRIC_CRS = 32610
SQ_M_PER_ACRE = 4046.8564224
SLIVER_M2 = 200          # pieces this small left over after clipping are discarded
HINT_RADIUS_M = 500
WILLAMETTE_VALLEY_ID = 91
CARRY_FIELDS = ["vineyard_name", "vineyard_org", "name_source", "notes"]

_spec = importlib.util.spec_from_file_location(
    "attr", Path(__file__).with_name("attribute-blocks-with-owners.py"))
attr = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(attr)


def db_url(env_file):
    return next(l.split("=", 1)[1].strip().strip('"')
                for l in open(env_file) if l.startswith("DATABASE_URL="))


def load_db(env_file):
    con = psycopg2.connect(db_url(env_file))
    con.set_session(readonly=True)
    blocks = gpd.read_postgis(
        "SELECT b.id, b.vineyard_id, coalesce(b.source_dataset, '') AS source_dataset, "
        "v.vineyard_name, v.vineyard_org, b.geometry "
        "FROM vineyard_blocks b JOIN vineyards v ON v.id = b.vineyard_id "
        "WHERE b.geometry IS NOT NULL", con, geom_col="geometry")
    avas = gpd.read_postgis(
        "SELECT a.id, a.name, a.slug, h.parent_id, a.geometry "
        "FROM avas a LEFT JOIN ava_hierarchy h ON h.child_id = a.id "
        "WHERE a.geometry IS NOT NULL", con, geom_col="geometry")
    con.close()
    blocks = blocks.to_crs(METRIC_CRS)
    blocks["geometry"] = blocks.make_valid()
    return blocks, avas.to_crs(METRIC_CRS)


def ava_depths(avas):
    """Depth below Willamette Valley (0 = WV itself); AVAs outside WV dropped."""
    parent = dict(zip(avas.id, avas.parent_id))
    depth = {}
    for i in avas.id:
        d, p = 0, i
        while p != WILLAMETTE_VALLEY_ID and p in parent and pd.notna(parent[p]):
            p, d = int(parent[p]), d + 1
        if p == WILLAMETTE_VALLEY_ID:
            depth[i] = d
    out = avas[avas.id.isin(depth)].copy()
    out["depth"] = out.id.map(depth)
    return out


def resolve_overlap(m, db, drop_frac, min_area):
    """Split outlines into kept (clipped where needed) and dropped."""
    hits = gpd.sjoin(m[["geometry"]], db[["id", "geometry"]], predicate="intersects")
    kept, dropped = [], []
    for fid, row in m.iterrows():
        rec = row.to_dict()
        rec.update(src_fid=fid, db_overlap_pct=0.0, clipped_m2=0.0, db_block_ids="")
        if fid not in hits.index:
            kept.append(rec)
            continue
        ids = hits.loc[[fid], "id"].tolist()
        dbgeom = unary_union(db.loc[db.id.isin(ids), "geometry"].tolist())
        geom = row.geometry
        inside = geom.intersection(dbgeom).area
        frac = inside / geom.area
        rec.update(db_overlap_pct=round(100 * frac, 1), db_block_ids=",".join(map(str, ids)))
        if inside <= 0:
            kept.append(rec)
            continue
        if frac >= drop_frac:
            dropped.append({**rec, "reason": "already_in_db"})
            continue
        rest = geom.difference(dbgeom)
        parts = [p for p in getattr(rest, "geoms", [rest])
                 if p.geom_type == "Polygon" and p.area >= SLIVER_M2]
        rest = unary_union(parts) if parts else None
        if rest is None or rest.area < min_area:
            dropped.append({**rec, "reason": "too_small_after_clip"})
            continue
        rec.update(geometry=rest, clipped_m2=round(geom.area - rest.area, 1))
        kept.append(rec)
    kept = gpd.GeoDataFrame(kept, geometry="geometry", crs=METRIC_CRS)
    dropped = gpd.GeoDataFrame(dropped, geometry="geometry", crs=METRIC_CRS)
    return kept, dropped


def assign_ava(blocks, avas):
    pts = gpd.GeoDataFrame(geometry=blocks.representative_point(), index=blocks.index,
                           crs=METRIC_CRS)
    hit = gpd.sjoin(pts, avas[["name", "slug", "depth", "geometry"]], predicate="within")
    best = hit.sort_values("depth").groupby(level=0).last()
    blocks["ava"] = best.slug.str.replace("-", "_").reindex(blocks.index)
    blocks["ava_name"] = best.name.reindex(blocks.index)


def attach_owners(blocks, parcels_path, min_overlap_pct):
    bbox = tuple(blocks.to_crs(4326).total_bounds)
    parcels = attr.load_parcels_for_bbox(parcels_path, bbox)
    parcels["geometry"] = parcels.make_valid()
    parcels = parcels.reset_index(drop=True)
    pieces = gpd.overlay(blocks[["block_id", "geometry"]].assign(a=blocks.area),
                         parcels.assign(pidx=parcels.index), how="intersection",
                         keep_geom_type=True)
    pieces["overlap_m2"] = pieces.area
    pieces["overlap_pct"] = pieces.overlap_m2 / pieces.a
    owners_by, primary_by = {}, {}
    for bid, grp in pieces.groupby("block_id"):
        grp = grp.sort_values("overlap_m2", ascending=False)
        primary_by[bid] = int(grp.pidx.iloc[0])
        owners = [{
            "ownername": attr._s(p.ownername), "parcelid": attr._s(p.parcelid),
            "taxacctnum": attr._s(p.taxacctnum), "owneraddr": attr._s(p.owneraddr),
            "ownercity": attr._s(p.ownercity), "usedesc": attr._s(p.usedesc),
            "overlap_m2": round(float(p.overlap_m2), 2),
            "overlap_pct": round(float(p.overlap_pct), 4),
        } for p in grp.itertuples() if p.overlap_pct >= min_overlap_pct] or [{
            "ownername": attr._s(grp.ownername.iloc[0]), "parcelid": attr._s(grp.parcelid.iloc[0]),
            "overlap_m2": round(float(grp.overlap_m2.iloc[0]), 2),
            "overlap_pct": round(float(grp.overlap_pct.iloc[0]), 4)}]
        owners_by[bid] = owners
    blocks["primary_ownername"] = blocks.block_id.map(
        lambda b: owners_by.get(b, [{}])[0].get("ownername"))
    blocks["primary_parcelid"] = blocks.block_id.map(
        lambda b: owners_by.get(b, [{}])[0].get("parcelid"))
    blocks["n_owners"] = blocks.block_id.map(lambda b: len(owners_by.get(b, [])))
    blocks["owners"] = blocks.block_id.map(lambda b: json.dumps(owners_by.get(b, [])))
    primary_geom = blocks.block_id.map(
        lambda b: parcels.geometry.iloc[primary_by[b]] if b in primary_by else None)
    return gpd.GeoSeries(primary_geom.values, index=blocks.index, crs=METRIC_CRS)


def reference_points(ref_path):
    layers = [("organizations", "title", "organization"),
              ("tasting_rooms", "org_title", "tasting room"),
              ("ttb_permits", "operating_name", "TTB permit")]
    frames = []
    for layer, col, label in layers:
        g = gpd.read_file(ref_path, layer=layer).to_crs(METRIC_CRS)
        if layer == "ttb_permits":   # prefer the DB org's name when the permit matched one
            g[col] = g.org_title.where(g.org_title.notna() & (g.org_title != ""), g[col])
        frames.append(g[[col, "geometry"]].rename(columns={col: "hint_org"}).assign(kind=label))
    pts = pd.concat(frames, ignore_index=True)
    return gpd.GeoDataFrame(pts[pts.hint_org.notna() & (pts.hint_org != "")],
                            geometry="geometry", crs=METRIC_CRS)


def attach_hints(blocks, db, primary_parcel, pts, near_m):
    vy = db.dissolve("vineyard_id", aggfunc={"vineyard_name": "first", "vineyard_org": "first"})
    vy = vy.reset_index()
    near = gpd.sjoin_nearest(blocks[["geometry"]], vy, max_distance=near_m,
                             distance_col="d").sort_values("d")
    near = near[~near.index.duplicated()]
    blocks["existing_vineyard_id"] = near.vineyard_id.reindex(blocks.index).astype("Int64")
    has = blocks.existing_vineyard_id.notna()
    blocks.loc[has, "vineyard_name"] = near.vineyard_name.reindex(blocks.index)[has]
    blocks.loc[has, "vineyard_org"] = near.vineyard_org.reindex(blocks.index)[has]
    blocks.loc[has, "name_source"] = "db_neighbor"

    blocks["hint_org"] = None
    blocks["hint_source"] = None
    blocks["hint_dist_m"] = pd.NA
    parcels = gpd.GeoDataFrame(geometry=primary_parcel, crs=METRIC_CRS).dropna()
    in_parcel = gpd.sjoin(pts, parcels, predicate="within")
    for idx, grp in in_parcel.groupby("index_right"):
        first = grp.iloc[0]
        blocks.loc[idx, ["hint_org", "hint_source", "hint_dist_m"]] = [
            first.hint_org, f"{first.kind} in parcel", 0]
    todo = blocks[blocks.hint_org.isna()]
    nn = gpd.sjoin_nearest(todo[["geometry"]], pts, max_distance=HINT_RADIUS_M,
                           distance_col="d").sort_values("d")
    nn = nn[~nn.index.duplicated()]
    for idx, r in nn.iterrows():
        blocks.loc[idx, ["hint_org", "hint_source", "hint_dist_m"]] = [
            r.hint_org, f"{r.kind} {round(r.d)} m", round(r.d)]


def owner_groups(blocks):
    key = blocks.primary_ownername.map(lambda s: attr.normalize_owner(s) if s else "")
    codes = {k: i + 1 for i, k in enumerate(sorted(set(key) - {""}))}
    blocks["owner_group"] = key.map(codes).astype("Int64")
    blocks["owner_group_n"] = blocks.groupby("owner_group").block_id.transform("size").astype("Int64")


def previous_run(out_path):
    """Names typed into the last output, and outlines deleted from it."""
    if not out_path.exists():
        return {}, set()
    layers = {l for l, _ in pyogrio.list_layers(out_path)}
    prev = gpd.read_file(out_path, layer="blocks")
    carried = {int(r.src_fid): {f: r[f] for f in CARRY_FIELDS if f in prev and pd.notna(r[f])}
               for _, r in prev.iterrows()}
    deleted = set()
    if "run_src_fids" in layers:
        offered = set(pyogrio.read_dataframe(out_path, layer="run_src_fids").src_fid)
        seen = set(prev.src_fid)
        if "dropped_overlap" in layers:   # re-judged against the DB every run
            seen |= set(pyogrio.read_dataframe(out_path, layer="dropped_overlap",
                                               columns=["src_fid"], read_geometry=False).src_fid)
        deleted = offered - seen
    return carried, deleted


COLUMNS = ["block_id", "ava", "area_m2", "acres", "primary_ownername", "primary_parcelid",
           "n_owners", "owners", "vineyard_name", "vineyard_org", "name_source", "notes",
           "existing_vineyard_id", "hint_org", "hint_source", "hint_dist_m",
           "owner_group", "owner_group_n", "ava_name", "in_ava", "src_fid",
           "db_overlap_pct", "clipped_m2", "db_block_ids", "geometry"]


@click.command()
@click.option("--src", default="data/valley/valley-vineyards-2022.gpkg", show_default=True,
              type=click.Path(exists=True))
@click.option("--out", default="data/Vineyards_W_Names/willamette_valley_2022-blocks-owners.gpkg",
              show_default=True, type=click.Path())
@click.option("--parcels", default="data/Parcel_WIllamette.gpkg", show_default=True,
              type=click.Path(exists=True))
@click.option("--ref", default="data/ttb/wv_winery_reference.gpkg", show_default=True,
              type=click.Path(exists=True), help="from build-wv-winery-reference.py")
@click.option("--env", "env_file", default="../server/.env", show_default=True,
              type=click.Path(exists=True))
@click.option("--drop-frac", default=0.5, show_default=True,
              help="drop outlines at least this share inside DB blocks")
@click.option("--min-area", default=1000.0, show_default=True,
              help="m²; clipped remainders smaller than this are dropped")
@click.option("--near-m", default=30.0, show_default=True,
              help="pre-fill the name from a DB vineyard this close")
@click.option("--min-overlap-pct", default=0.05, show_default=True)
def main(src, out, parcels, ref, env_file, drop_frac, min_area, near_m, min_overlap_pct):
    out = Path(out)
    carried, deleted = previous_run(out)

    m = pyogrio.read_dataframe(src, fid_as_index=True).to_crs(METRIC_CRS)
    m["geometry"] = m.make_valid()
    offered = m.index.tolist()
    m = m[~m.index.isin(deleted)]
    click.echo(f"model outlines {len(offered)}  (deleted from last output: {len(deleted)})")

    db, avas = load_db(env_file)
    kept, dropped = resolve_overlap(m, db, drop_frac, min_area)
    click.echo(f"dropped {len(dropped)} {dropped.reason.value_counts().to_dict() if len(dropped) else ''}"
               f"   clipped {int((kept.clipped_m2 > 0).sum())}   kept {len(kept)}")

    kept["block_id"] = [f"willamette_valley_2022-{f}" for f in kept.src_fid]
    kept["area_m2"] = kept.area.round(2)
    kept["acres"] = (kept.area / SQ_M_PER_ACRE).round(4)
    for f in CARRY_FIELDS:
        kept[f] = None
    assign_ava(kept, ava_depths(avas))
    primary_parcel = attach_owners(kept, Path(parcels), min_overlap_pct)
    attach_hints(kept, db, primary_parcel, reference_points(ref), near_m)
    owner_groups(kept)

    n_carried = 0
    for idx, fid in kept.src_fid.items():
        if carried.get(int(fid)):
            n_carried += 1
            for f, v in carried[int(fid)].items():
                kept.at[idx, f] = v
    if n_carried:
        click.echo(f"carried names/notes over from last output: {n_carried}")

    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        out.unlink()
    kept[COLUMNS].to_crs(4326).to_file(out, layer="blocks", driver="GPKG")
    if len(dropped):
        dropped.drop(columns=[c for c in ("area_ha",) if c in dropped]).to_crs(4326).to_file(
            out, layer="dropped_overlap", driver="GPKG")
    pyogrio.write_dataframe(pd.DataFrame({"src_fid": offered}), out, layer="run_src_fids")

    named = kept.vineyard_name.notna()
    click.echo(f"\nAVAs: {kept.ava.fillna('outside WV').value_counts().to_dict()}")
    click.echo(f"pre-named from DB neighbors {int((kept.name_source == 'db_neighbor').sum())}, "
               f"named total {int(named.sum())}, with an owner {int(kept.primary_ownername.notna().sum())}, "
               f"with an org hint {int(kept.hint_org.notna().sum())}, owner groups {kept.owner_group.nunique()}")
    click.echo(f"→ {out}")


if __name__ == "__main__":
    main()

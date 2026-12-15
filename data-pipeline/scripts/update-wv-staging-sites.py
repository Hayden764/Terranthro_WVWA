#!/usr/bin/env python3
"""
update-wv-staging-sites.py — Bring Willamette staging sites up to date after the November load
===============================================================================================

After load wv-traced-2026-11-23, naming went on in the staging file on the
polygons: names and owners typed on polygons of vineyards that loaded unnamed,
and new polygons traced. This makes the site rows say the same thing, so the
loader can update the database from them. Southern Oregon sites (source_note
southern-oregon-grouping) are left to group-southern-oregon-sites.py.

What it does
  • Deletes polygons that have no shape (empty records QGIS saves sometimes).
  • New polygons saved on a loaded site but more than --merge-m from that site's
    loaded polygons (QGIS gives a new polygon the last site id used) move to a
    new site of their own, grouped by name + owner.
  • A site with no name whose polygons carry one name gets that name, status
    Named; polygons with an owner and no name (or "Unknown") give status Owner only.
  • Owner text → org: an existing staging org (name or alias), else a database
    organization with the same core name (db-<id>), else a new staging org.
  • Sites with the same name within --merge-m become one: polygons move to the
    site whose database vineyard is largest; the others are noted "Merged into
    site N" and set to To do.
  • Sites listed in --skip-site are left as they are (default: 686, the
    "Closed 2021" polygons, which are already in the database).

Modes
  (default)  preview: reads a snapshot (QGIS can stay open), writes wv_update_plan.csv
  --write    changes the staging file (dated backup first; QGIS must be closed)

  cd data-pipeline
  .venv/bin/python scripts/update-wv-staging-sites.py
  .venv/bin/python scripts/update-wv-staging-sites.py --write
"""

import importlib.util
import re
import sqlite3
import subprocess
import tempfile
import uuid
from datetime import datetime
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import psycopg2
from rapidfuzz import fuzz

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data"
STAGING = DATA / "Vineyards_W_Names/new_vineyards_staging.gpkg"
OUT = DATA / "Vineyards_W_Names/naming_review"
SO_TAG = "southern-oregon-grouping"
ORG_LABEL = " · added · Willamette update"
EQUAL_AREA = 5070
UNKNOWN = re.compile(r"^unknown(\s*\d+)?$", re.I)
GENERIC = {"vineyard", "vineyards", "winery", "wineries", "wine", "wines", "cellar", "cellars", "estate", "estates",
           "co", "company", "llc", "inc", "the", "and", "family"}


def sibling(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HERE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


so = sibling("group-southern-oregon-sites")
clean, snapshot, clusters = so.clean, so.snapshot, so.clusters


def core(name):
    words = re.sub(r"[^a-z0-9 ]+", " ", str(name).lower().replace("&", " and ")).split()
    return " ".join([w for w in words if w not in GENERIC] or words)


@click.command()
@click.option("--staging", default=str(STAGING), show_default=True, type=click.Path(exists=True))
@click.option("--env", "env_file", default=str(HERE.parent.parent / "server/.env"), show_default=True)
@click.option("--merge-m", default=500, show_default=True)
@click.option("--skip-site", multiple=True, type=int, default=[686], show_default=True)
@click.option("--write", is_flag=True)
def main(staging, env_file, merge_m, skip_site, write):
    staging = Path(staging)
    if write and subprocess.run(["lsof", str(staging)], capture_output=True, text=True).stdout.strip():
        raise click.ClickException("The staging file is open in QGIS: save and close it first")
    with tempfile.TemporaryDirectory() as tmp:
        snap = snapshot(staging, tmp)
        polys = gpd.read_file(snap, layer="staging_blocks", engine="pyogrio", fid_as_index=True)
        sites = gpd.read_file(snap, layer="staging_vineyards", engine="pyogrio", read_geometry=False, fid_as_index=True)
        orgs = gpd.read_file(snap, layer="staging_orgs", engine="pyogrio", read_geometry=False, fid_as_index=True)

    url = sibling("compute-block-parcels").database_url(env_file)
    cur = psycopg2.connect(url, options="-c default_transaction_read_only=on").cursor()
    cur.execute("SELECT kind, staging_key, db_id FROM staging_load_map")
    lm = pd.DataFrame(cur.fetchall(), columns=["kind", "key", "db"])
    loaded_blocks = set(lm[lm.kind == "block"].key.astype(int))
    site_db = dict(zip(lm[lm.kind == "vineyard"].key.astype(int), lm[lm.kind == "vineyard"].db))
    cur.execute("SELECT id, title, array_to_string(aliases, ';') FROM wineries")
    db_core = {}
    for i, t, a in cur.fetchall():
        for n in [t] + (a or "").split(";"):
            if clean(n):
                db_core.setdefault(core(n), i)
    cur.execute("SELECT id, acres FROM vineyards WHERE id = ANY(%s)", (list(site_db.values()),))
    db_acres = dict(cur.fetchall())

    so_sites = set(sites[sites.source_note.fillna("") == SO_TAG].vineyard_id.astype(int))
    sites = sites.assign(vineyard_id=sites.vineyard_id.astype(int))
    by_vid = {int(r.vineyard_id): fid for fid, r in sites.iterrows()}
    polys["vid"] = polys.vineyard_id.astype("Int64")
    wv = polys[~polys.vid.isin(so_sites) & ~polys.vid.isin(list(skip_site))].copy()
    wv["name"], wv["owner"] = wv.block_name.map(clean), wv.vineyard_org.map(clean)
    wv["unknown"] = wv.name.fillna("").str.match(UNKNOWN)
    plan = []                                   # what --write will do, for the review CSV

    # 1. polygons with no shape
    empty = wv[wv.geometry.isna() | wv.geometry.is_empty]
    for fid, r in empty.iterrows():
        plan.append({"step": "delete empty polygon", "site": r.vid, "polygons": str(fid), "detail": ""})
    wv = wv.drop(empty.index).to_crs(EQUAL_AREA)
    next_vid = int(max(sites.vineyard_id.max(), polys.vineyard_id.max())) + 1

    # 2. new polygons stranded on a loaded site
    moves, new_sites = {}, {}                   # fid → site ; new site → (name, owner)
    for vid, g in wv.groupby("vid"):
        if vid not in site_db:
            continue
        old = g[g.index.isin(loaded_blocks)]
        new = g[~g.index.isin(loaded_blocks)]
        if new.empty or old.empty:
            continue
        far = new[new.distance(old.geometry.union_all()) > merge_m]
        for _, h in far.groupby([far.name.fillna("").str.lower(), far.owner.fillna("").str.lower()]):
            for n in sorted(set(clusters(h.geometry, merge_m).values())):
                ids = [i for i, k in clusters(h.geometry, merge_m).items() if k == n]
                for i in ids:
                    moves[i] = next_vid
                new_sites[next_vid] = (clean(h.name.iloc[0]), clean(h.owner.iloc[0]))
                d = new.loc[ids].distance(old.geometry.union_all()).min() / 1000
                plan.append({"step": "new site for stranded polygons", "site": next_vid,
                             "polygons": " ".join(map(str, ids)),
                             "detail": f"{h.name.iloc[0]} ({h.owner.iloc[0]}); were on site {vid}, {d:.1f} km away"})
                next_vid += 1
    wv["site"] = [moves.get(f, v) for f, v in zip(wv.index, wv.vid)]

    # 3. names and owners from the polygons, for sites with no name
    def org_for(text):
        hits = [o for o in orgs.itertuples() if not str(o.org_key).startswith("dbvo-") and any(
            clean(n) and clean(n).lower() == text.lower() for n in [o.name] + str(o.also_known_as or "").split(";"))]
        if hits:
            return sorted(hits, key=lambda o: str(o.org_key).split("-")[0] != "db")[0].org_key, "staging org"
        i = db_core.get(core(text))
        if i and f"db-{i}" in set(orgs.org_key):
            return f"db-{i}", "database org"
        return None, "new"

    site_set, new_orgs = {}, {}
    for vid, g in wv.groupby("site"):
        s = sites.loc[by_vid[vid]] if vid in by_vid else None
        if s is not None and (clean(s.vineyard_name) or (clean(s.status) == "owner_only" and clean(s.org_key))):
            continue
        names = g.name[~g.unknown].dropna()
        owners = g.owner.dropna()
        if names.empty and owners.empty:
            continue
        if names.str.lower().nunique() > 1 or owners.str.lower().nunique() > 1:
            plan.append({"step": "LEFT ALONE: several names or owners", "site": vid, "polygons": " ".join(map(str, g.index)),
                         "detail": f"{sorted(set(names))} / {sorted(set(owners))}"})
            continue
        name = names.mode().iloc[0] if len(names) else None
        owner = owners.mode().iloc[0] if len(owners) else None
        key, how = org_for(owner) if owner else (None, "")
        if owner and not key:
            key = new_orgs.setdefault(owner.lower(), (f"added-{uuid.uuid4()}", owner))[0]
        site_set[vid] = {"vineyard_name": name, "status": "named" if name else "owner_only", "org_key": key}
        plan.append({"step": "name site" if name else "owner only", "site": vid,
                     "polygons": f"{len(g)} ({g.name.isna().sum()} blank)",
                     "detail": f"{name or '(no name)'} / {owner or '(no owner)'} → {key or '-'} ({how})"
                               + (f"; DB vineyard {site_db[vid]}" if vid in site_db else "; not loaded yet")})

    # 4. same name, close together → one site
    named = {v: c["vineyard_name"] for v, c in site_set.items() if c["vineyard_name"]}
    for fid, s in sites.iterrows():
        v = int(s.vineyard_id)
        if clean(s.vineyard_name) and v not in so_sites and v in set(wv.site):
            named.setdefault(v, clean(s.vineyard_name))
    merged = {}
    for nm in {n.lower() for n in named.values()}:
        vids = sorted(v for v, n in named.items() if n.lower() == nm)
        if len(vids) < 2:
            continue
        fp = wv.groupby("site").geometry.apply(lambda x: x.union_all())
        part = clusters(fp.loc[vids], merge_m)
        for k in set(part.values()):
            grp = [v for v, c in part.items() if c == k]
            if len(grp) < 2:
                continue
            keep = max(grp, key=lambda v: (float(db_acres.get(site_db.get(v), 0) or 0), (wv.site == v).sum()))
            for v in grp:
                if v != keep:
                    merged[v] = keep
            plan.append({"step": "merge same-name sites", "site": keep, "polygons": "",
                         "detail": f"{named[keep]}: sites {', '.join(map(str, grp))} → {keep} "
                                   f"(DB vineyards {', '.join(str(site_db.get(v, '-')) for v in grp)})"})
    wv["site"] = wv.site.map(lambda v: merged.get(v, v))

    # category of new orgs: winery if the census or a wine permit says so, or the name has a wine word
    census = gpd.read_file(so.CENSUS)
    yes = {core(n) for n, w in zip(census.CompanyNam, census["Winery__Y_"].fillna("")) if w.upper() == "Y" and clean(n)}
    ttb = pd.read_csv(so.TTB)
    permits = {core(n) for col in ("operating_name", "owner_name") for n in ttb[col].dropna()}
    def category(name):
        c = core(name)
        if so.WINE_WORD.search(name) or any(fuzz.ratio(c, k) >= 90 for k in yes | permits):
            return "winery"
        return "other"
    new_orgs = {k: (key, name, category(name)) for k, (key, name) in new_orgs.items()}
    for key, name, cat in new_orgs.values():
        plan.append({"step": "new org", "site": "", "polygons": "", "detail": f"{name}: {cat}"})

    moved = wv[wv.site != wv.vid]
    out = pd.DataFrame(plan, columns=["step", "site", "polygons", "detail"])
    out.to_csv(OUT / "wv_update_plan.csv", index=False)
    pd.set_option("display.width", 250, "display.max_colwidth", 140, "display.max_rows", 200)
    click.echo(out.to_string(index=False))
    click.echo(f"\n{len(empty)} empty polygons deleted; {len(moved)} polygons change site; {len(new_sites)} new sites; "
               f"{len(site_set)} sites named/owner set; {len(merged)} sites merged away; {len(new_orgs)} new orgs: "
               f"{', '.join(f'{n} ({c})' for _, n, c in new_orgs.values())}")
    if not write:
        click.echo("Preview only. --write changes the staging file.")
        return

    from osgeo import gdal, ogr
    gdal.UseExceptions()
    backup = staging.with_name(f"{staging.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}.gpkg")
    src, dst = sqlite3.connect(f"file:{staging}?mode=ro", uri=True), sqlite3.connect(backup)
    src.backup(dst)
    src.close(), dst.close()
    click.echo(f"Backup: {backup.name}")
    ds = ogr.Open(str(staging), 1)
    v_lyr, b_lyr, o_lyr = (ds.GetLayerByName(n) for n in ("staging_vineyards", "staging_blocks", "staging_orgs"))
    fids = {int(r.vineyard_id): int(fid) for fid, r in sites.iterrows()}
    ds.StartTransaction()
    try:
        for fid in empty.index:
            b_lyr.DeleteFeature(int(fid))
        for key, name, cat in new_orgs.values():
            f = ogr.Feature(o_lyr.GetLayerDefn())
            for k, v in {"org_key": key, "name": name, "source": "added", "category": cat,
                         "label": name + ORG_LABEL}.items():
                f.SetField(k, v)
            o_lyr.CreateFeature(f)
        for vid in new_sites:
            g = wv[wv.site == vid].to_crs(4326).geometry.union_all()
            f = ogr.Feature(v_lyr.GetLayerDefn())
            for k, v in {"vineyard_id": vid, "work_order": vid, "status": "todo",
                         "notes": f"Polygons moved off another site {datetime.now():%Y-%m-%d} (QGIS reused its id)",
                         "n_outlines": int((wv.site == vid).sum())}.items():
                f.SetField(k, v)
            f.SetGeometry(ogr.ForceToMultiPolygon(ogr.CreateGeometryFromWkb(g.wkb)))
            v_lyr.CreateFeature(f)
            fids[vid] = f.GetFID()
        for vid, vals in site_set.items():
            vid = merged.get(vid, vid)
            f = v_lyr.GetFeature(fids[vid])
            for k, v in vals.items():
                f.SetFieldNull(k) if v is None else f.SetField(k, v)
            v_lyr.SetFeature(f)
        for vid, keep in merged.items():
            f = v_lyr.GetFeature(fids[vid])
            f.SetField("status", "todo")
            f.SetFieldNull("vineyard_name")
            f.SetFieldNull("org_key")
            f.SetField("notes", f"Merged into site {keep} (same name) {datetime.now():%Y-%m-%d}")
            v_lyr.SetFeature(f)
        for fid, r in moved.iterrows():
            f = b_lyr.GetFeature(int(fid))
            f.SetField("vineyard_id", int(r.site))
            b_lyr.SetFeature(f)
        ds.CommitTransaction()
    except Exception:
        ds.RollbackTransaction()
        raise
    ds = None
    click.echo("Written.")


if __name__ == "__main__":
    main()

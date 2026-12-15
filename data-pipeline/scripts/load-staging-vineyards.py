#!/usr/bin/env python3
"""
load-staging-vineyards.py — Load named, traced vineyards from the QGIS staging file
====================================================================================

Reads data/Vineyards_W_Names/new_vineyards_staging.gpkg and loads each finished
site's traced blocks into the database, with their parcel links, in one transaction.

What gets loaded
  • A site is loaded when it has traced blocks and its status is not To do or
    Not a vineyard (use --include-todo to load To do sites as unnamed vineyards).
  • Site → vineyards row (source_dataset = --source-dataset). If the site's name
    matches exactly one existing database vineyard (ignoring case), its blocks
    join that vineyard instead ("attached"); --no-attach turns this off.
  • Block → vineyard_blocks row: geometry, notes, owb_dataset = true, block_name
    left empty (polygon names in the staging file are vineyard names; see
    promote-block-names.py, which copies them up to the site first),
    verification = 'imagery' ('needs_field' for Road check needed sites),
    name_source from the site's source when the name confidence is high or medium.
    acres and the vineyard footprint come from the database's own triggers.
  • Org: db-<id> links to that organization (following organization_merges);
    TTB and added orgs become new organizations unless one with the same name
    or alias already exists.
  • Vineyard org: vineyards.vineyard_org is the title of the site's vineyard org
    (vineyard_org_key: owner or parent company) or, when that is blank, of its
    winery org. It is text only: no organization row is made for it.
    org_relationship (estate / independent / parent_company / leased / other)
    goes to vineyards.org_relationship, which needs migration 039.
    A site that joins an existing vineyard leaves that vineyard's org fields as
    they are (with a warning if they differ).
  • Parcels: block_parcels rows from the same parcel release as the QGIS parcel
    layer (compute-block-parcels.py).
  • Every staging site, block and org is recorded in staging_load_map against
    the row it became, under one staging_loads row (--tag).
  • Sites and blocks an earlier load already put in the database (staging_load_map)
    are compared, not loaded again: a name or org typed since is written to that
    vineyard, a new block on the site is added to it, and a loaded block now on
    another site moves to that site's vineyard (merges). A vineyard an earlier
    load made that is left with no blocks is deleted. Sites with no change are
    skipped. On --commit the values these changes replace are written to
    backups/<tag>-before.json.
  • Southern Oregon sites (source_note southern-oregon-grouping) get
    source_dataset --so-source-dataset and parcel links from --so-parcels.

Modes
  (default)    checks only: reads the database, writes nothing
  --rehearse   does the whole load inside a transaction, reports, rolls back
  --commit     does the load and commits
  --undo TAG   removes what load TAG created (blocks, new vineyards, new orgs
               nothing else refers to) and its records

Errors (any one stops a rehearse or commit): blocks on a site that is missing or
marked Not a vineyard, a Named site with no name, an org key not found, invalid
shapes, a block more than 10 % inside an existing database block (unless
--allow-db-overlap), or a tag that was already loaded.

Needs migration 038. The staging file must be saved and closed in QGIS.

  cd data-pipeline
  .venv/bin/python scripts/load-staging-vineyards.py
  .venv/bin/python scripts/load-staging-vineyards.py --rehearse
  .venv/bin/python scripts/load-staging-vineyards.py --commit
"""

import importlib.util
import json
import subprocess
from datetime import date
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio

HERE = Path(__file__).resolve().parent
EQUAL_AREA = 5070
DB_OVERLAP_LIMIT = 0.10
SO_TAG = "southern-oregon-grouping"
SO_RELEASE = {
    "name": "or-county-taxlots-2026-12",
    "provider": "Jackson, Josephine and Douglas county assessor taxlot services "
                "(data/southern-oregon/southern-oregon-parcels.gpkg)",
    "data_through": "2026-12-08",
    "notes": "Read from the county ArcGIS services by build-southern-oregon-parcels.py; only taxlots near traced polygons.",
}
SO_COUNTY_FIPS = {"DOUGLAS": "019", "JACKSON": "029", "JOSEPHINE": "033"}
RELATIONSHIPS = {"estate", "independent", "parent_company", "leased", "other"}
ATTACH_MAX_M = 1000   # a same-named database vineyard further away than this is a different place
LOADABLE = {"named", "owner_only", "unknown", "follow_up", "road_check"}
NAME_SOURCE = {"historical_map": "historical_map", "google": "google_maps", "winery_site": "vineyard_website",
               "ttb": "ttb_permit", "parcel_owner": "parcel_records", "own_knowledge": "own_knowledge",
               "road_check": "field_verification", "other": "other"}


def sibling(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HERE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cbp = sibling("compute-block-parcels")


def blank(v):
    return v is None or (isinstance(v, float) and pd.isna(v)) or (isinstance(v, str) and not v.strip())


def text(v):
    return None if blank(v) else str(v).strip()


def read_staging(path):
    path = Path(path)
    wal = path.with_name(path.name + "-wal")
    if wal.exists() and wal.stat().st_size > 0:
        raise click.ClickException("The staging file has unsaved QGIS edits: save and close it first")
    if subprocess.run(["lsof", str(path)], capture_output=True, text=True).stdout.strip():
        raise click.ClickException("The staging file is open in another program: close it first")
    sites = pyogrio.read_dataframe(path, layer="staging_vineyards")
    blocks = pyogrio.read_dataframe(path, layer="staging_blocks", fid_as_index=True)
    blocks["fid"] = blocks.index.astype(int)
    blocks.index.name = None   # the fid column stays; a same-named index breaks spatial joins
    orgs = pyogrio.read_dataframe(path, layer="staging_orgs", read_geometry=False)
    return sites, blocks, orgs


def plan(sites, blocks, orgs, db, include_todo, attach, allow_db_overlap):
    """Work out what would be loaded. Returns (site plan, block plan, org plan, problems)."""
    problems = []

    def problem(level, kind, ref, msg):
        problems.append({"level": level, "kind": kind, "ref": ref, "message": msg})

    sites = sites.set_index(sites.vineyard_id.astype(int), drop=False)
    orgs = orgs.set_index("org_key", drop=False)

    # blocks → sites
    blocks = blocks.copy()
    blocks["site"] = blocks.vineyard_id.astype("Int64")
    for fid in blocks.index[blocks.site.isna() | ~blocks.site.isin(sites.index)]:
        problem("error", "block_without_site", f"block {fid}", "Block's vineyard_id is empty or not a staging site")
    blocks = blocks[blocks.site.notna() & blocks.site.isin(sites.index)]
    blocks["site"] = blocks.site.astype(int)

    # shapes
    g = blocks.to_crs(EQUAL_AREA).geometry
    bad = blocks.index[g.isna() | g.is_empty | (g.area < 1)]
    for fid in bad:
        problem("error", "bad_shape", f"block {fid}", "Block has no usable shape")
    invalid = blocks.index[~g.is_valid & ~g.index.isin(bad)]
    for fid in invalid:
        problem("warning", "repaired_shape", f"block {fid}", "Shape was invalid; it is repaired on load")
    blocks = blocks.drop(index=bad)
    blocks["geometry"] = blocks.make_valid()
    blocks = blocks[blocks.geom_type.isin(["Polygon", "MultiPolygon", "GeometryCollection"])]
    blocks["geometry"] = blocks.geometry.apply(polygons_only)
    blocks["db_block"] = blocks.fid.map(db["block_map"])          # set when an earlier load put it in the database
    blocks["db_vineyard"] = blocks.db_block.map(db["block_vineyard"])
    for f in sorted(set(db["block_map"]) - set(blocks.fid)):
        problem("warning", "loaded_block_not_in_staging", f"block {f}",
                f"Loaded as database block {db['block_map'][f]} but no longer in the staging file; left in the database")
    gone = blocks.db_block.notna() & blocks.db_vineyard.isna()
    for f in blocks.fid[gone]:
        problem("error", "loaded_block_missing_in_db", f"block {f}",
                f"Database block {int(blocks.db_block[f])} from an earlier load no longer exists")
    blocks = blocks[~gone]
    unchanged = 0

    # which sites load
    site_rows, keep_sites = [], set()
    for vid, b in blocks.groupby("site"):
        s = sites.loc[vid]
        status = text(s.status) or "todo"
        if status == "not_vineyard":
            problem("error", "blocks_on_not_vineyard", f"site {vid}", f"{len(b)} blocks on a site marked Not a vineyard")
            continue
        if status == "todo" and not include_todo:
            problem("skip", "not_ready", f"site {vid}", f"{len(b)} traced blocks; status is still To do")
            continue
        if status not in LOADABLE | {"todo"}:
            problem("error", "unknown_status", f"site {vid}", f"Status {status!r} is not one the loader knows")
            continue
        name = text(s.vineyard_name)
        if status == "named" and not name:
            problem("error", "named_without_name", f"site {vid}", "Status is Named but the vineyard name is empty")
            continue
        org_key = text(s.org_key)
        if org_key and org_key not in orgs.index:
            problem("error", "org_not_found", f"site {vid}", f"Org {org_key} is not in staging_orgs")
            continue
        if name and not org_key:
            problem("warning", "name_without_org", f"site {vid}", f"{name}: named with no org")
        vo_key = text(s.get("vineyard_org_key"))
        vineyard_org = None
        if vo_key:
            if vo_key not in orgs.index:
                problem("error", "org_not_found", f"site {vid}", f"Vineyard org {vo_key} is not in staging_orgs")
                continue
            if vo_key.startswith("db-"):
                oid = int(vo_key[3:])
                vineyard_org = db["org_titles"].get(db["merges"].get(oid, oid))
            else:
                vineyard_org = text(orgs.loc[vo_key, "name"])
            if not vineyard_org:
                problem("error", "org_without_name", f"site {vid}", f"Vineyard org {vo_key} has no name")
                continue
        relationship = text(s.get("org_relationship"))
        if relationship and relationship not in RELATIONSHIPS:
            problem("error", "unknown_relationship", f"site {vid}", f"Relationship {relationship!r} is not one the loader knows")
            continue
        if relationship and not db["has_relationship"]:
            problem("error", "needs_migration_039", f"site {vid}",
                    "Relationship is set but vineyards.org_relationship does not exist: apply migration 039")
            continue
        if vo_key and not org_key and not relationship:
            problem("warning", "vineyard_org_without_relationship", f"site {vid}",
                    f"Vineyard org {vineyard_org} with no winery org or relationship")
        conf = text(s.name_confidence)
        src = text(s.source)
        name_source = NAME_SOURCE.get(src) if name and conf in ("high", "medium") else None
        if name and src and conf in ("high", "medium") and not name_source:
            problem("warning", "source_not_mapped", f"site {vid}", f"Source {src!r} has no database equivalent")
        target, existing = None, db["vineyard_map"].get(vid)
        if existing is not None and existing not in db["vineyard_names"]:
            problem("error", "loaded_vineyard_missing", f"site {vid}",
                    f"Database vineyard {existing} from an earlier load no longer exists")
            continue
        if existing is not None:
            new_blocks = int(b.db_block.isna().sum())
            moves = int((b.db_block.notna() & (b.db_vineyard != existing)).sum())
            old_name = text(db["vineyard_names"][existing])
            old_org = db["vineyard_orgs"].get(existing)
            new_name = name if name and (old_name or "").lower() != name.lower() else None
            if name and old_name and new_name:
                problem("warning", "rename", f"site {vid}", f"Database vineyard {existing}: {old_name!r} → {name!r}")
            site_org = None
            if org_key and org_key.startswith("db-"):
                site_org = int(org_key[3:])
            elif org_key:
                site_org = db["org_map"].get(org_key) or db["orgs_by_name"].get((text(orgs.loc[org_key, "name"]) or "").lower())
            site_org = db["merges"].get(site_org, site_org) if site_org else None
            org_change = bool(org_key) and (site_org is None or site_org != old_org)
            if org_change and old_org:
                problem("warning", "org_replaced", f"site {vid}",
                        f"Database vineyard {existing}: org {db['org_titles'].get(old_org)!r} replaced by {org_key}")
            if not (new_blocks or moves or new_name or org_change):
                unchanged += 1
                continue
        elif attach and name:
            hits = db["vineyards_by_name"].get(name.lower(), [])
            if len(hits) == 1:
                here = gpd.GeoSeries([b.geometry.union_all()], crs=4326).to_crs(EQUAL_AREA).iloc[0]
                there = db["vineyard_shapes"].loc[hits[0]]
                gap = here.distance(there)
                if gap <= ATTACH_MAX_M:
                    target = hits[0]
                    existing_org = db["vineyard_orgs"].get(hits[0])
                    site_org = org_key and org_key.startswith("db-") and int(org_key[3:])
                    if site_org and existing_org and site_org != existing_org:
                        problem("warning", "attach_org_differs", f"site {vid}",
                                f"Joins {name} ({hits[0]}), whose org is {existing_org}, not {site_org}; the existing org is kept")
                    there_vo = db["vineyard_org_text"].get(hits[0])
                    if vineyard_org and there_vo and vineyard_org.lower() != there_vo.strip().lower():
                        problem("warning", "attach_vineyard_org_differs", f"site {vid}",
                                f"Joins {name} ({hits[0]}), whose vineyard org is {there_vo!r}, not {vineyard_org!r}; kept as it is")
                else:
                    problem("warning", "same_name_far_away", f"site {vid}",
                            f"{name} matches database vineyard {hits[0]} {gap / 1000:.1f} km away; loading as a new vineyard")
            elif len(hits) > 1:
                problem("warning", "name_matches_several", f"site {vid}",
                        f"{name} matches {len(hits)} database vineyards {hits}; loading as a new vineyard")
        keep_sites.add(vid)
        site_rows.append({"site": vid, "status": status, "vineyard_name": name, "org_key": org_key,
                          "vineyard_org": vineyard_org, "org_relationship": relationship,
                          "ava_name": text(s.ava_name), "name_source": name_source,
                          "verification": "needs_field" if status == "road_check" else "imagery",
                          "attach_to": target, "existing": existing, "n_blocks": len(b),
                          "region": "so" if text(s.get("source_note")) == SO_TAG else "wv"})
    site_plan = pd.DataFrame(site_rows, columns=["site", "status", "vineyard_name", "org_key", "vineyard_org",
                                                 "org_relationship", "ava_name", "name_source", "verification",
                                                 "attach_to", "existing", "n_blocks", "region"])
    blocks = blocks[blocks.site.isin(keep_sites)].copy()
    target_of = dict(zip(site_plan.site, site_plan.existing))
    blocks["action"] = [("new" if pd.isna(d) else "keep" if target_of.get(s) == v else "move")
                        for d, v, s in zip(blocks.db_block, blocks.db_vineyard, blocks.site)]
    if unchanged:
        problem("skip", "unchanged", "", f"{unchanged} sites already loaded with nothing new")

    # vineyards from earlier loads left with no blocks: deleted
    out = blocks[blocks.action == "move"].groupby("db_vineyard").size()
    into = blocks[blocks.action == "move"].site.map(target_of).dropna().value_counts()
    empty_vineyards = []
    for v, n in out.items():
        left = db["vineyard_block_counts"].get(int(v), 0) - n + into.get(v, 0)
        if left <= 0 and int(v) in db["loaded_vineyards"]:
            empty_vineyards.append(int(v))
            problem("warning", "vineyard_emptied", f"vineyard {int(v)}",
                    f"{db['vineyard_names'].get(int(v)) or '(unnamed)'}: all its blocks move to another vineyard; deleted")
        elif left <= 0:
            problem("error", "vineyard_emptied_not_staged", f"vineyard {int(v)}",
                    "All its blocks would move, but no staging load made it: not deleting it")
    site_plan.attrs["empty_vineyards"] = empty_vineyards

    # overlaps with the database (new blocks only) and among staging blocks
    if len(blocks) and len(db["blocks"]):
        b = blocks.to_crs(EQUAL_AREA)[["fid", "geometry"]]
        b_new = b[blocks.action == "new"]
        d = db["blocks"].to_crs(EQUAL_AREA)
        j = gpd.sjoin(b_new, d[["id", "vineyard_name", "geometry"]], predicate="intersects")
        if len(j):
            j["pct"] = [b.geometry.loc[f].intersection(d.geometry.loc[i]).area / b.geometry.loc[f].area
                        for f, i in zip(j.index, j.index_right)]
            for f, r in j[j.pct > DB_OVERLAP_LIMIT].iterrows():
                problem("warning" if allow_db_overlap else "error", "inside_db_block", f"block {f}",
                        f"{r.pct:.0%} inside database block {r.id} ({r.vineyard_name})")
        s = gpd.sjoin(b, b, predicate="intersects")
        s = s[s.index < s.index_right]
        for f, r in s.iterrows():
            a, c = b.geometry.loc[f], b.geometry.loc[r.index_right]
            pct = a.intersection(c).area / min(a.area, c.area)
            if pct > DB_OVERLAP_LIMIT:
                problem("warning", "staging_blocks_overlap", f"block {f}", f"{pct:.0%} overlaps staging block {r.index_right}")

    # orgs
    org_rows = []
    for key in sorted(set(site_plan.org_key.dropna())):
        o = orgs.loc[key]
        if key.startswith("db-"):
            oid = int(str(key)[3:])
            oid = db["merges"].get(oid, oid)
            if oid not in db["org_titles"]:
                problem("error", "org_not_found", key, f"Organization {oid} is not in the database")
                continue
            org_rows.append({"org_key": key, "action": "matched", "db_id": oid, "title": db["org_titles"][oid]})
            continue
        name = text(o["name"])
        if not name:
            problem("error", "org_without_name", key, "Org has no name")
            continue
        existing = db["orgs_by_name"].get(name.lower())
        if existing:
            org_rows.append({"org_key": key, "action": "matched", "db_id": existing, "title": db["org_titles"][existing]})
            problem("warning", "org_already_in_db", key, f"{name} already exists as organization {existing}; linking to it")
            continue
        is_ttb = str(o["source"]).startswith("ttb")
        org_rows.append({"org_key": key, "action": "created", "db_id": None, "title": name,
                         "category": text(o.get("category")) or ("winery" if is_ttb else "other"),
                         "produces_wine": is_ttb or text(o.get("category")) == "winery",
                         "aliases": [a.strip() for a in str(o.get("also_known_as") or "").split(";") if a.strip()]})
    org_plan = pd.DataFrame(org_rows, columns=["org_key", "action", "db_id", "title", "category", "produces_wine", "aliases"])
    return site_plan, blocks, org_plan, pd.DataFrame(problems, columns=["level", "kind", "ref", "message"])


def polygons_only(geom):
    from shapely.geometry import MultiPolygon
    if geom.geom_type == "Polygon":
        return MultiPolygon([geom])
    if geom.geom_type == "MultiPolygon":
        return geom
    parts = [p for g in getattr(geom, "geoms", []) for p in (g.geoms if g.geom_type == "MultiPolygon" else [g])
             if p.geom_type == "Polygon"]
    return MultiPolygon(parts) if parts else None


def read_db(cur):
    cur.execute("SELECT id, vineyard_name, winery_id, ST_AsBinary(geometry), vineyard_org FROM vineyards")
    rows = cur.fetchall()
    by_name = {}
    for i, n, *_ in rows:
        if n:
            by_name.setdefault(n.strip().lower(), []).append(i)
    vineyard_orgs = {r[0]: r[2] for r in rows if r[2]}
    vineyard_org_text = {r[0]: r[4] for r in rows if r[4]}
    vineyard_shapes = gpd.GeoSeries.from_wkb([bytes(r[3]) for r in rows], index=[r[0] for r in rows],
                                             crs=4326).to_crs(EQUAL_AREA)
    cur.execute("""SELECT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_name = 'vineyards' AND column_name = 'org_relationship')""")
    has_relationship = cur.fetchone()[0]
    cur.execute("SELECT id, title, aliases FROM wineries")
    titles, by_org = {}, {}
    for i, t, aliases in cur.fetchall():
        titles[i] = t
        for n in [t, *(aliases or [])]:
            by_org.setdefault(n.strip().lower(), i)
    cur.execute("SELECT merged_id, kept_id FROM organization_merges")
    merges = dict(cur.fetchall())
    vineyard_names = {r[0]: r[1] for r in rows}
    cur.execute("SELECT id, vineyard_id FROM vineyard_blocks")
    block_vineyard = dict(cur.fetchall())
    counts = pd.Series(list(block_vineyard.values())).value_counts().to_dict()
    cur.execute("""SELECT kind, staging_key, db_id FROM staging_load_map m JOIN staging_loads l ON l.id = m.load_id
                   WHERE kind IN ('vineyard', 'block') AND staging_key ~ '^[0-9]+$' ORDER BY l.id""")
    vineyard_map, block_map = {}, {}
    for kind, key, i in cur.fetchall():          # later loads win
        (vineyard_map if kind == "vineyard" else block_map)[int(key)] = i
    cur.execute("SELECT staging_key, db_id FROM staging_load_map WHERE kind = 'org' ORDER BY load_id")
    org_map = dict(cur.fetchall())
    cur.execute("SELECT DISTINCT db_id FROM staging_load_map WHERE kind = 'vineyard' AND action = 'created'")
    loaded_vineyards = {r[0] for r in cur.fetchall()}
    cur.execute("SELECT id, vineyard_name, ST_AsBinary(geometry) FROM vineyard_blocks WHERE geometry IS NOT NULL")
    rows = cur.fetchall()
    blocks = gpd.GeoDataFrame({"id": [r[0] for r in rows], "vineyard_name": [r[1] for r in rows]},
                              geometry=gpd.GeoSeries.from_wkb([bytes(r[2]) for r in rows], crs=4326))
    blocks["geometry"] = blocks.make_valid()
    return {"vineyards_by_name": by_name, "vineyard_orgs": vineyard_orgs, "vineyard_shapes": vineyard_shapes,
            "vineyard_org_text": vineyard_org_text, "has_relationship": has_relationship,
            "org_titles": titles, "orgs_by_name": by_org, "merges": merges,
            "blocks": blocks, "vineyard_names": vineyard_names, "block_vineyard": block_vineyard,
            "vineyard_block_counts": counts, "vineyard_map": vineyard_map, "block_map": block_map,
            "loaded_vineyards": loaded_vineyards, "org_map": org_map}


def so_parcels(blocks, path):
    """Southern Oregon taxlots near the blocks, shaped like the ReportAll fields block_parcels() reads."""
    mask = gpd.GeoSeries([blocks.to_crs(EQUAL_AREA).buffer(50).union_all()], crs=EQUAL_AREA).to_crs(4326).iloc[0]
    p = pyogrio.read_dataframe(path, layer="parcels", columns=["parcel_key", "parcel_id", "county"], mask=mask)
    p = p[p.geometry.notna()].to_crs(EQUAL_AREA)
    p["geometry"] = p.make_valid()
    return p.assign(lrid=p.parcel_key, parcelid=p.parcel_id, statefp="41",
                    countyfp=p.county.str.upper().map(SO_COUNTY_FIPS), countyname=p.county.str.title())


def load(cur, tag, source_dataset, staging_file, site_plan, blocks, org_plan, parcels_path,
         so_source_dataset=None, so_parcels_path=None):
    from psycopg2.extras import Json
    cur.execute("INSERT INTO staging_loads (load_tag, source_dataset, staging_file) VALUES (%s, %s, %s) RETURNING id",
                (tag, source_dataset, str(staging_file)))
    load_id = cur.fetchone()[0]
    mapped, before = [], {"vineyards": [], "blocks": [], "deleted_vineyards": []}

    org_ids = {}
    for o in org_plan.itertuples():
        if o.action == "created":
            cur.execute("""INSERT INTO wineries (title, category, produces_wine, grows_grapes, aliases)
                           VALUES (%s, %s, %s, TRUE, %s) RETURNING id""",
                        (o.title, o.category, bool(o.produces_wine), list(o.aliases or [])))
            org_ids[o.org_key] = cur.fetchone()[0]
        else:
            org_ids[o.org_key] = int(o.db_id)
        mapped.append(("org", o.org_key, org_ids[o.org_key], o.action))
    titles = {k: t for k, t in zip(org_plan.org_key, org_plan.title)}

    block_ids, moved, updated = {}, 0, 0
    for s in site_plan.itertuples():
        b = blocks[blocks.site == s.site]
        name, org_key, ava, name_source = text(s.vineyard_name), text(s.org_key), text(s.ava_name), text(s.name_source)
        org_id = org_ids.get(org_key) if org_key else None
        dataset = so_source_dataset if s.region == "so" and so_source_dataset else source_dataset
        if not pd.isna(s.existing) and s.existing is not None:
            # loaded before: write what changed since
            vid = int(s.existing)
            cur.execute("SELECT vineyard_name, winery_id, vineyard_org FROM vineyards WHERE id = %s", (vid,))
            old_name, old_org, old_vo = cur.fetchone()
            sets = {}
            if name and (old_name or "").lower() != name.lower():
                sets["vineyard_name"] = name
            if org_id and org_id != old_org:
                sets["winery_id"] = org_id
                sets["vineyard_org"] = text(s.vineyard_org) or titles.get(org_key)
            if sets:
                before["vineyards"].append({"id": vid, "vineyard_name": old_name, "winery_id": old_org,
                                            "vineyard_org": old_vo})
                cur.execute(f"UPDATE vineyards SET {', '.join(f'{k} = %s' for k in sets)} WHERE id = %s",
                            (*sets.values(), vid))
                updated += 1
            vname = sets.get("vineyard_name", old_name)
            if "vineyard_name" in sets:
                cur.execute("UPDATE vineyard_blocks SET vineyard_name = %s WHERE vineyard_id = %s", (vname, vid))
            action = "attached"
        elif not pd.isna(s.attach_to) and s.attach_to is not None:
            vid = int(s.attach_to)
            cur.execute("SELECT vineyard_name FROM vineyards WHERE id = %s", (vid,))
            vname = cur.fetchone()[0]
            action = "attached"
        else:
            footprint = polygons_only(b.geometry.union_all())
            vineyard_org = text(s.vineyard_org) or titles.get(org_key)
            relationship = text(s.org_relationship)
            if relationship:
                cur.execute("""INSERT INTO vineyards (source_dataset, vineyard_name, vineyard_org, winery_id, ava_name,
                                                      geometry, org_relationship)
                               VALUES (%s, %s, %s, %s, %s, ST_Multi(ST_GeomFromWKB(%s, 4326)), %s) RETURNING id""",
                            (dataset, name, vineyard_org, org_id, ava, footprint.wkb, relationship))
            else:
                cur.execute("""INSERT INTO vineyards (source_dataset, vineyard_name, vineyard_org, winery_id, ava_name, geometry)
                               VALUES (%s, %s, %s, %s, %s, ST_Multi(ST_GeomFromWKB(%s, 4326))) RETURNING id""",
                            (dataset, name, vineyard_org, org_id, ava, footprint.wkb))
            vid = cur.fetchone()[0]
            vname = name
            action = "created"
        mapped.append(("vineyard", str(s.site), vid, action))
        for blk in b.itertuples():
            if blk.action == "keep":
                continue
            if blk.action == "move":
                before["blocks"].append({"id": int(blk.db_block), "vineyard_id": int(blk.db_vineyard)})
                cur.execute("UPDATE vineyard_blocks SET vineyard_id = %s, vineyard_name = %s WHERE id = %s",
                            (vid, vname, int(blk.db_block)))
                moved += 1
                continue
            cur.execute("""INSERT INTO vineyard_blocks
                             (vineyard_id, vineyard_name, block_name, notes, geometry, source_dataset,
                              owb_dataset, verification, name_source)
                           VALUES (%s, %s, %s, %s, ST_Multi(ST_GeomFromWKB(%s, 4326)), %s, TRUE, %s, %s)
                           RETURNING id""",
                        # block_name stays empty: staging polygons carry vineyard names, not the
                        # grower's own block names (those come later, from growers)
                        (vid, vname, None, (text(blk.notes) or None) and text(blk.notes)[:500],
                         blk.geometry.wkb, dataset, s.verification, name_source))
            block_ids[blk.fid] = cur.fetchone()[0]
            mapped.append(("block", str(blk.fid), block_ids[blk.fid], "created"))

    deleted = 0
    for v in site_plan.attrs.get("empty_vineyards", []):
        cur.execute("SELECT count(*) FROM vineyard_blocks WHERE vineyard_id = %s", (v,))
        if cur.fetchone()[0]:
            raise click.ClickException(f"Vineyard {v} was to be emptied but still has blocks")
        cur.execute("SELECT row_to_json(v) FROM vineyards v WHERE id = %s", (v,))
        row = cur.fetchone()[0]
        row.pop("geometry", None)
        before["deleted_vineyards"].append(row)
        cur.execute("DELETE FROM vineyards WHERE id = %s", (v,))
        deleted += 1

    links = pd.DataFrame()
    if block_ids:
        g = blocks.loc[list(block_ids)].copy()
        g["key"] = [block_ids[f] for f in g.index]
        region = g.site.map(dict(zip(site_plan.site, site_plan.region)))
        parts = []
        if (region == "wv").any():
            wv = cbp.block_parcels(g[region == "wv"], parcels_path)
            cbp.insert_links(cur, cbp.ensure_release(cur), wv)
            parts.append(wv)
        if (region == "so").any():
            if not so_parcels_path:
                raise click.ClickException("Southern Oregon blocks need --so-parcels")
            sg = g[region == "so"]
            so = cbp.block_parcels(sg, parcels=so_parcels(sg, so_parcels_path))
            cbp.insert_links(cur, cbp.ensure_release(cur, SO_RELEASE), so)
            parts.append(so)
        links = pd.concat(parts)

    from psycopg2.extras import execute_values
    execute_values(cur, "INSERT INTO staging_load_map (load_id, kind, staging_key, db_id, action) VALUES %s",
                   [(load_id, k, key, i, a) for k, key, i, a in mapped])
    summary = {"sites": len(site_plan), "vineyards_created": sum(1 for m in mapped if m[0] == "vineyard" and m[3] == "created"),
               "vineyards_attached": sum(1 for m in mapped if m[0] == "vineyard" and m[3] == "attached"),
               "vineyards_updated": updated, "vineyards_deleted": deleted, "blocks_moved": moved,
               "blocks": len(block_ids), "orgs_created": sum(1 for m in mapped if m[0] == "org" and m[3] == "created"),
               "orgs_matched": sum(1 for m in mapped if m[0] == "org" and m[3] == "matched"),
               "parcel_links": len(links)}
    cur.execute("UPDATE staging_loads SET summary = %s WHERE id = %s", (Json(summary), load_id))
    return load_id, summary, before


def undo(cur, tag):
    cur.execute("SELECT id FROM staging_loads WHERE load_tag = %s", (tag,))
    row = cur.fetchone()
    if not row:
        raise click.ClickException(f"No load tagged {tag}")
    load_id = row[0]
    cur.execute("""DELETE FROM vineyard_blocks WHERE id IN
                   (SELECT db_id FROM staging_load_map WHERE load_id = %s AND kind = 'block')""", (load_id,))
    blocks = cur.rowcount
    cur.execute("""DELETE FROM vineyards v WHERE v.id IN
                   (SELECT db_id FROM staging_load_map WHERE load_id = %s AND kind = 'vineyard' AND action = 'created')
                   AND NOT EXISTS (SELECT 1 FROM vineyard_blocks b WHERE b.vineyard_id = v.id)""", (load_id,))
    vineyards = cur.rowcount
    cur.execute("""DELETE FROM wineries w WHERE w.id IN
                   (SELECT db_id FROM staging_load_map WHERE load_id = %s AND kind = 'org' AND action = 'created')
                   AND NOT EXISTS (SELECT 1 FROM vineyards v WHERE v.winery_id = w.id)
                   AND NOT EXISTS (SELECT 1 FROM winery_accounts a WHERE a.winery_id = w.id)""", (load_id,))
    orgs = cur.rowcount
    cur.execute("DELETE FROM staging_loads WHERE id = %s", (load_id,))
    return {"blocks": blocks, "vineyards": vineyards, "orgs": orgs}


@click.command()
@click.option("--staging", default=str(HERE.parent / "data/Vineyards_W_Names/new_vineyards_staging.gpkg"),
              show_default=True, type=click.Path(exists=True))
@click.option("--parcels", default=str(cbp.DEFAULT_PARCELS), show_default=True, type=click.Path(exists=True))
@click.option("--env", "env_file", default=str(HERE.parent.parent / "server/.env"), show_default=True)
@click.option("--tag", default=f"wv-traced-{date.today():%Y-%m-%d}", show_default=True,
              help="Name of this load (one load per tag)")
@click.option("--source-dataset", default="wv-traced-2026", show_default=True,
              help="Written to source_dataset on the new vineyards and blocks")
@click.option("--so-source-dataset", default="so-traced-2026", show_default=True,
              help="source_dataset for Southern Oregon sites")
@click.option("--so-parcels", default=str(HERE.parent / "data/southern-oregon/southern-oregon-parcels.gpkg"),
              show_default=True, type=click.Path(exists=True))
@click.option("--include-todo", is_flag=True, help="Also load To do sites that have blocks, as unnamed vineyards")
@click.option("--no-attach", "attach", flag_value=False, default=True,
              help="Never join an existing database vineyard by name")
@click.option("--allow-db-overlap", is_flag=True, help="Load blocks that sit inside existing database blocks")
@click.option("--report", default=None, type=click.Path(), help="Write the problem list to this CSV")
@click.option("--rehearse", is_flag=True, help="Load inside a transaction, report, roll back")
@click.option("--commit", is_flag=True, help="Load and commit")
@click.option("--undo", "undo_tag", default=None, help="Remove what this load tag created")
def main(staging, parcels, env_file, tag, source_dataset, so_source_dataset, so_parcels, include_todo, attach, allow_db_overlap, report,
         rehearse, commit, undo_tag):
    import psycopg2
    if rehearse and commit:
        raise click.ClickException("Choose --rehearse or --commit, not both")
    conn = psycopg2.connect(cbp.database_url(env_file))
    cur = conn.cursor()
    cur.execute("SELECT to_regclass('staging_loads') IS NOT NULL AND to_regclass('block_parcels') IS NOT NULL")
    migrated = cur.fetchone()[0]
    if not migrated and (rehearse or commit or undo_tag):
        raise click.ClickException("Migration 038 is not applied")

    if undo_tag:
        n = undo(cur, undo_tag)
        click.echo(f"Undo {undo_tag}: removes {n['blocks']} blocks, {n['vineyards']} vineyards, {n['orgs']} orgs")
        if commit:
            conn.commit()
            click.echo("Committed")
        else:
            conn.rollback()
            click.echo("Not committed: add --commit to remove them")
        return

    tag_used = False
    if migrated:
        cur.execute("SELECT 1 FROM staging_loads WHERE load_tag = %s", (tag,))
        tag_used = cur.fetchone() is not None
    else:
        click.echo("Migration 038 is not applied yet: checking only")
    sites, blocks, orgs = read_staging(staging)
    db = read_db(cur)
    site_plan, block_plan, org_plan, problems = plan(sites, blocks, orgs, db, include_todo, attach, allow_db_overlap)
    if tag_used:
        problems.loc[len(problems)] = ["error", "tag_used", tag, "This tag was already loaded; pick another --tag"]

    attached = site_plan.attach_to.notna().sum()
    existing = site_plan.existing.notna().sum()
    new_b = block_plan[block_plan.action == "new"]
    click.echo(f"Staging: {len(sites)} sites, {len(blocks)} traced blocks")
    click.echo(f"Would load: {len(site_plan)} sites → {len(site_plan) - attached - existing} new vineyards, "
               f"{attached} joined to existing ones by name, {existing} loaded before and updated; "
               f"{len(new_b)} new blocks ({new_b.to_crs(EQUAL_AREA).area.sum() / 4046.86:,.1f} ac), "
               f"{(block_plan.action == 'move').sum()} blocks moved, "
               f"{len(site_plan.attrs.get('empty_vineyards', []))} emptied vineyards deleted")
    if len(site_plan):
        click.echo(f"By region: {site_plan.region.value_counts().to_dict()}")
    if len(org_plan):
        click.echo(f"Orgs: {(org_plan.action == 'matched').sum()} existing, {(org_plan.action == 'created').sum()} new")
    if len(site_plan):
        click.echo(f"By status: {site_plan.status.value_counts().to_dict()}")
    if len(problems):
        click.echo("\nProblems:")
        click.echo(problems.groupby(["level", "kind"]).size().to_string())
        for lvl in ("error", "warning"):
            shown = problems[problems.level == lvl].head(15)
            for r in shown.itertuples():
                click.echo(f"  {lvl}: {r.ref}: {r.message}")
    if report:
        problems.to_csv(report, index=False)
        click.echo(f"Problem list → {report}")

    errors = (problems.level == "error").sum()
    if not (rehearse or commit):
        conn.rollback()
        click.echo("\nChecks only. Next: --rehearse, then --commit")
        return
    if errors:
        conn.rollback()
        raise click.ClickException(f"{errors} errors: fix them in the staging file first")
    if not len(site_plan):
        conn.rollback()
        click.echo("Nothing to load")
        return
    load_id, summary, before = load(cur, tag, source_dataset, staging, site_plan, block_plan, org_plan, parcels,
                                    so_source_dataset, so_parcels)
    cur.execute("""SELECT count(*), round(sum(acres), 1), count(*) FILTER (WHERE acres IS NULL)
                   FROM vineyard_blocks WHERE id IN (SELECT db_id FROM staging_load_map WHERE load_id = %s AND kind = 'block')""",
                (load_id,))
    n, acres, no_acres = cur.fetchone()
    cur.execute("""SELECT count(*) FROM vineyards WHERE id IN
                   (SELECT db_id FROM staging_load_map WHERE load_id = %s AND kind = 'vineyard') AND (acres IS NULL OR acres = 0)""",
                (load_id,))
    no_footprint = cur.fetchone()[0]
    click.echo(f"\nLoaded {json.dumps(summary)}")
    click.echo(f"Database check: {n} blocks, {acres} ac by the database's own trigger, {no_acres} without acres; "
               f"{no_footprint} vineyards without a footprint")
    if commit:
        out = HERE.parent.parent / "backups" / f"{tag}-before.json"
        out.parent.mkdir(exist_ok=True)
        out.write_text(json.dumps(before, indent=1, default=str))
        conn.commit()
        click.echo(f"Committed as load {tag} (id {load_id}). Undo with --undo {tag} --commit "
                   f"(removes what it created; values it replaced are in {out})")
    else:
        conn.rollback()
        click.echo("Rehearsal: rolled back, nothing written")


if __name__ == "__main__":
    main()

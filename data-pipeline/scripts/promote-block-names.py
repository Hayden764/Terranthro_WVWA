#!/usr/bin/env python3
"""
promote-block-names.py — Move vineyard names typed on staging polygons up to their sites
=========================================================================================

During naming, vineyard names and orgs were typed on the traced polygons
(staging_blocks.block_name / vineyard_org) rather than on the site
(staging_vineyards), which is what load-staging-vineyards.py reads. This copies
them up:

  • Name: a site whose named polygons all carry one name gets that name and
    status Named. Polygons left blank on a named site are listed (they still join
    the site). A site whose polygons carry two or more names is not named; it is
    listed for you to settle in QGIS (rename polygons or split the site).
  • Same name on several sites: sites with the same name whose footprints are
    within --merge-m of each other become one site (their polygons move to the
    lowest-numbered site; the emptied sites get a note). Same-name sites further
    apart are listed with their distances and left separate.
  • Org: the typed org text is matched (exactly, ignoring case) to staging_orgs
    names and aliases. A winery or TTB org (db-/ttb-/added-) fills the site's
    winery org (org_key); a database vineyard org (dbvo-) fills the vineyard org
    (vineyard_org_key). 'Independent' sets org_relationship = independent.
    Anything else goes to org_decisions.csv with close matches suggested.
  • org_decisions.csv: fill the decision column with an org_key from staging_orgs,
    "new" (adds the text as a new staging org), "independent", or "skip", then run
    again. Decisions are kept between runs.
  • Similar names (possible typos) are listed; nothing is changed for them.

Never overwrites anything already filled in on a site. Polygon names stay on the
polygons in the staging file; the loader no longer copies them to the database
(they are vineyard names, not grower block names).

Modes
  (default)   preview: reads the staging file, writes review lists only
  --write     makes the changes (dated backup first; QGIS must be closed)

  cd data-pipeline
  .venv/bin/python scripts/promote-block-names.py
  .venv/bin/python scripts/promote-block-names.py --write
"""

import re
import shutil
import subprocess
import uuid
from datetime import datetime
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
import pyogrio
from rapidfuzz import fuzz, process

HERE = Path(__file__).resolve().parent.parent
STAGING = HERE / "data/Vineyards_W_Names/new_vineyards_staging.gpkg"
REVIEW = HERE / "data/Vineyards_W_Names/naming_review"
EQUAL_AREA = 5070
BLANK_ORGS = {"unknown", "??", "?", "none", "n/a", "na", "-"}
INDEPENDENT = {"independent", "independent grower"}


def clean(v):
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    v = re.sub(r"\s+", " ", str(v)).strip()
    return v or None


def norm(v):
    v = clean(v)
    return v.lower() if v else None


def read(path, allow_wal):
    path = Path(path)
    wal = path.with_name(path.name + "-wal")
    dirty = wal.exists() and wal.stat().st_size > 0
    busy = subprocess.run(["lsof", str(path)], capture_output=True, text=True).stdout.strip()
    if (dirty or busy) and not allow_wal:
        raise click.ClickException("The staging file is open in QGIS or has unsaved edits: save and close it first")
    if dirty or busy:
        click.echo("Note: the staging file is open or has unsaved QGIS edits; the preview may miss them\n")
    sites = pyogrio.read_dataframe(path, layer="staging_vineyards", read_geometry=False)
    blocks = pyogrio.read_dataframe(path, layer="staging_blocks", fid_as_index=True)
    blocks["fid"] = blocks.index.astype(int)
    blocks.index.name = None
    orgs = pyogrio.read_dataframe(path, layer="staging_orgs", read_geometry=False)
    return sites, blocks, orgs


GENERIC = {"vineyard", "vineyards", "winery", "wineries", "wine", "wines", "cellar", "cellars", "estate", "estates",
           "co", "company", "llc", "inc", "the", "and", "family", "farm", "farms", "vineyardsandwinery"}


def core(name):
    """Name without the generic words, for comparing orgs ('Vitae Springs Winery' → 'vitae springs')."""
    words = re.sub(r"[^a-z0-9 ]+", " ", str(name).lower().replace("&", " and ")).split()
    kept = [w for w in words if w not in GENERIC]
    return " ".join(kept or words)


def org_lookup(orgs):
    """Lower-case name/alias → org_key, preferring db- over ttb-/added-, and winery orgs over dbvo-."""
    rank = {"db": 0, "added": 1, "ttb": 2, "dbvo": 3}
    best = {}
    for o in orgs.itertuples():
        kind = str(o.org_key).split("-", 1)[0]
        names = [o.name] + [a for a in str(o.also_known_as or "").split(";")]
        for n in names:
            n = norm(n)
            if not n:
                continue
            if n not in best or rank.get(kind, 9) < rank.get(best[n].split("-", 1)[0], 9):
                best[n] = o.org_key
    return best


def footprints(blocks, ids):
    g = blocks[blocks.vineyard_id.isin(ids)].to_crs(EQUAL_AREA)
    return g.groupby("vineyard_id").geometry.apply(lambda s: s.union_all())


def clusters(fp, merge_m):
    """Single-linkage groups of sites whose footprints are within merge_m."""
    ids = list(fp.index)
    parent = {i: i for i in ids}

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    gaps = []
    for a in range(len(ids)):
        for b in range(a + 1, len(ids)):
            d = fp[ids[a]].distance(fp[ids[b]])
            gaps.append((ids[a], ids[b], d))
            if d <= merge_m:
                parent[find(ids[a])] = find(ids[b])
    groups = {}
    for i in ids:
        groups.setdefault(find(i), []).append(i)
    return [sorted(g) for g in groups.values()], gaps


@click.command()
@click.option("--staging", default=str(STAGING), show_default=True, type=click.Path(exists=True))
@click.option("--merge-m", default=500, show_default=True, help="Same-name sites this close (metres) become one site")
@click.option("--write", is_flag=True, help="Make the changes (otherwise preview only)")
def main(staging, merge_m, write):
    sites, blocks, orgs = read(staging, allow_wal=not write)
    REVIEW.mkdir(exist_ok=True)
    sites = sites.set_index(sites.vineyard_id.astype(int), drop=False)
    blocks["vineyard_id"] = blocks.vineyard_id.astype(int)
    blocks["name"] = blocks.block_name.map(clean)
    blocks["org_text"] = blocks.vineyard_org.map(clean)

    # ── names per site ──────────────────────────────────────────────────────
    site_name, multi, partial = {}, [], []
    several = {}
    for vid, b in blocks.groupby("vineyard_id"):
        names = b.name.dropna()
        if names.empty:
            continue
        variants = names.groupby(names.str.lower()).agg(lambda s: s.value_counts().index[0])
        if len(variants) > 1:
            several[vid] = variants
            continue
        site_name[vid] = variants.iloc[0]
        if names.size < len(b):
            partial.append({"site": vid, "name": variants.iloc[0], "blank_polygons": ", ".join(map(str, b.fid[b.name.isna()]))})

    # ── sites whose polygons carry two or more names ───────────────────────
    # Polygons whose name belongs to a same-name site within merge_m move to that
    # site. If names are still mixed, the name with most polygons keeps the site
    # and each other name is split off as a new site.
    moves, splits = [], []          # (fids, to site) ; (fids, new site, from site, name)
    next_vid = int(max(sites.index.max(), blocks.vineyard_id.max())) + 1
    for vid, variants in several.items():
        here = blocks[blocks.vineyard_id == vid]
        left = {}
        for key, name in variants.items():
            fids = here.fid[here.name.str.lower() == key].tolist()
            mine = blocks[blocks.fid.isin(fids)].to_crs(EQUAL_AREA).geometry.union_all()
            homes = [v for v, n in site_name.items() if n.lower() == key]
            near = footprints(blocks, homes).distance(mine) if homes else pd.Series(dtype=float)
            near = near[near <= merge_m]
            if len(near):
                to = int(near.idxmin())
                blocks.loc[blocks.fid.isin(fids), "vineyard_id"] = to
                moves.append((fids, to))
                multi.append({"site": vid, "resolution": f"{name}: {len(fids)} polygons moved to site {to} "
                              f"({near.min():.0f} m away, same name)", "polygons": " ".join(map(str, fids))})
            else:
                left[key] = (name, fids)
        if not left:
            continue
        keep = max(left, key=lambda k: len(left[k][1]))
        site_name[vid] = left[keep][0]
        multi.append({"site": vid, "resolution": f"{left[keep][0]}: keeps the site ({len(left[keep][1])} polygons)",
                      "polygons": " ".join(map(str, left[keep][1]))})
        for key, (name, fids) in left.items():
            if key == keep:
                continue
            blocks.loc[blocks.fid.isin(fids), "vineyard_id"] = next_vid
            site_name[next_vid] = name
            splits.append((fids, next_vid, vid, name))
            multi.append({"site": vid, "resolution": f"{name}: {len(fids)} polygons split off as new site {next_vid}",
                          "polygons": " ".join(map(str, fids))})
            next_vid += 1

    # ── same name on several sites → merge the close ones ───────────────────
    by_name = {}
    for vid, n in site_name.items():
        by_name.setdefault(n.lower(), []).append(vid)
    merges, apart = {}, []          # merged site → kept site
    for n, vids in by_name.items():
        if len(vids) < 2:
            continue
        fp = footprints(blocks, vids)
        groups, gaps = clusters(fp, merge_m)
        for g in groups:
            for v in g[1:]:
                merges[v] = g[0]
        if len(groups) > 1:
            for a, b, d in gaps:
                if d > merge_m:
                    apart.append({"name": site_name[vids[0]], "site_a": a, "site_b": b, "gap_km": round(d / 1000, 2)})
    for v in merges:
        site_name.pop(v, None)

    # ── possible typos: distinct names that are nearly the same ────────────
    distinct = sorted({n for n in site_name.values()}, key=str.lower)
    typos = []
    for i, a in enumerate(distinct):
        for b in distinct[i + 1:]:
            score = fuzz.ratio(a.lower(), b.lower())
            if score >= 90:
                typos.append({"name_a": a, "name_b": b, "score": round(score)})

    # ── orgs ────────────────────────────────────────────────────────────────
    lookup = org_lookup(orgs)
    dec_path = REVIEW / "org_decisions.csv"
    decisions = {}
    if dec_path.exists():
        old = pd.read_csv(dec_path, dtype=str)
        decisions = {norm(r.org_text): clean(r.decision) for r in old.itertuples() if clean(r.decision)}
    valid_keys = set(orgs.org_key)
    choices = {o.org_key: o.name for o in orgs.itertuples() if clean(o.name)}
    # an alias is also a way to find an org
    for o in orgs.itertuples():
        for a in str(o.also_known_as or "").split(";"):
            if clean(a) and o.org_key not in choices:
                choices[o.org_key] = clean(a)

    site_org, undecided, bad_decisions, org_conflicts = {}, {}, [], []
    new_orgs = {}                     # org text → new staging org key
    for vid in site_name:
        texts = blocks.loc[blocks.vineyard_id.isin([vid] + [m for m, k in merges.items() if k == vid]), "org_text"].dropna()
        variants = texts.groupby(texts.str.lower()).agg(lambda s: s.value_counts().index[0])
        if len(variants) != 1:
            if len(variants) > 1:
                org_conflicts.append(f"site {vid}: polygons name several orgs ({' | '.join(sorted(variants))}); org left blank")
            continue
        text, key = variants.iloc[0], variants.index[0]
        if key in BLANK_ORGS:
            continue
        if key in INDEPENDENT:
            site_org[vid] = ("org_relationship", "independent")
            continue
        d = decisions.get(key)
        if d:
            if d.lower() == "skip":
                continue
            if d.lower() == "independent":
                site_org[vid] = ("org_relationship", "independent")
                continue
            if d.lower() == "new":
                new_orgs.setdefault(key, (f"added-{uuid.uuid4()}", text))
                site_org[vid] = ("org_key", new_orgs[key][0])
                continue
            if d in valid_keys:
                site_org[vid] = ("vineyard_org_key" if d.startswith("dbvo-") else "org_key", d)
                continue
            bad_decisions.append(f"{text}: {d!r} is not an org_key, new, independent or skip")
        hit = lookup.get(key)
        if hit:
            site_org[vid] = ("vineyard_org_key" if hit.startswith("dbvo-") else "org_key", hit)
            continue
        undecided.setdefault(key, {"org_text": text, "sites": []})["sites"].append(vid)

    dec_rows = []
    for key, u in sorted(undecided.items(), key=lambda kv: kv[0]):
        sugg = process.extract(u["org_text"], choices, scorer=fuzz.token_sort_ratio, processor=core, limit=3)
        row = {"org_text": u["org_text"], "sites": " ".join(map(str, u["sites"])),
               "decision": decisions.get(key) or ""}
        for i, (name, score, k) in enumerate(sugg, 1):
            row[f"suggest_{i}"] = f"{k} · {name} · {round(score)}"
        dec_rows.append(row)
    # keep earlier decisions that are no longer needed so nothing typed is lost
    for key, d in decisions.items():
        if key not in undecided:
            dec_rows.append({"org_text": key, "sites": "(done)", "decision": d})
    pd.DataFrame(dec_rows, columns=["org_text", "sites", "decision", "suggest_1", "suggest_2", "suggest_3"]) \
        .to_csv(dec_path, index=False)

    # ── what would change (never overwrite filled-in site fields) ──────────
    changes, kept = {}, []
    for vid, name in site_name.items():
        s = sites.loc[vid] if vid in sites.index else pd.Series(dtype=object)
        ch = {}
        if not clean(s.get("vineyard_name")):
            ch["vineyard_name"] = name
        elif norm(s.vineyard_name) != name.lower():
            kept.append(f"site {vid}: keeps {s.vineyard_name!r} (polygons say {name!r})")
        if (clean(s.get("status")) or "todo") == "todo":
            ch["status"] = "named"
        if vid in site_org:
            field, value = site_org[vid]
            if not clean(s.get(field)):
                ch[field] = value
        if ch:
            changes[vid] = ch

    pd.DataFrame(multi, columns=["site", "resolution", "polygons"]).to_csv(REVIEW / "sites_with_several_names.csv", index=False)
    pd.DataFrame(partial, columns=["site", "name", "blank_polygons"]).to_csv(REVIEW / "sites_partly_named.csv", index=False)
    pd.DataFrame(apart, columns=["name", "site_a", "site_b", "gap_km"]).to_csv(REVIEW / "same_name_far_apart.csv", index=False)
    pd.DataFrame(typos, columns=["name_a", "name_b", "score"]).to_csv(REVIEW / "possible_typos.csv", index=False)
    pd.DataFrame([{"merged_site": v, "into_site": k, "name": site_name.get(k)} for v, k in sorted(merges.items())]).to_csv(REVIEW / "merges.csv", index=False)

    traced = blocks.vineyard_id.nunique()
    final_site = blocks.vineyard_id.map(lambda v: merges.get(v, v))
    split_ids = {new for _, new, _, _ in splits}
    orphans = sorted(set(final_site) - set(sites.index) - split_ids)
    n_org = sum(1 for c in changes.values() if "org_key" in c or "vineyard_org_key" in c)
    n_rel = sum(1 for c in changes.values() if "org_relationship" in c)
    click.echo(f"Sites with polygons: {traced}")
    click.echo(f"  named from their polygons: {len(site_name)}  (would change {len(changes)} sites)")
    click.echo(f"  with a winery/vineyard org: {n_org}; marked independent: {n_rel}")
    click.echo(f"  merged into a same-name neighbour (≤ {merge_m} m): {len(merges)}")
    click.echo(f"  sites with two or more names: {len(several)} → {len(moves)} polygon groups moved to a same-name "
               f"neighbour, {len(splits)} split off as new sites")
    named_now = blocks[blocks.vineyard_id.isin(site_name)].vineyard_id.nunique()
    click.echo(f"  no polygon names (load as unnamed): {traced - named_now - len(merges)}")
    if orphans:
        click.echo(f"  polygons whose site row is missing: sites {orphans} get a new site row")
    click.echo("To review (in naming_review/):")
    click.echo(f"  sites_with_several_names.csv  {len(several)} sites, how each was settled")
    click.echo(f"  org_decisions.csv             {len(dec_rows) - sum(1 for r in dec_rows if r['sites'] == '(done)')} org names without a match")
    click.echo(f"  same_name_far_apart.csv       {len(apart)} pairs left as separate vineyards")
    click.echo(f"  possible_typos.csv            {len(typos)}")
    click.echo(f"  sites_partly_named.csv        {len(partial)}  (blank polygons join the named site)")
    for line in kept[:10]:
        click.echo(f"  note: {line}")
    for line in org_conflicts:
        click.echo(f"  note: {line}")
    for line in bad_decisions:
        click.echo(f"  bad decision: {line}")

    if not write:
        click.echo("\nPreview only. Add --write to change the staging file")
        return

    from osgeo import ogr
    ogr.UseExceptions()
    path = Path(staging)
    backup = path.with_name(f"{path.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}.gpkg")
    shutil.copy2(path, backup)
    # through GDAL: the GeoPackage's triggers need its spatial functions, which plain sqlite3 lacks
    ds = ogr.Open(str(path), 1)
    vy, bl, og = (ds.GetLayerByName(n) for n in ("staging_vineyards", "staging_blocks", "staging_orgs"))
    vy_fid = {}
    vy.ResetReading()
    for f in vy:
        vy_fid[int(f.GetField("vineyard_id"))] = f.GetFID()
    ds.StartTransaction()
    for fids, new_vid, from_vid, name in splits:
        orig = vy.GetFeature(vy_fid[from_vid])
        f = orig.Clone()
        geom = None
        for fid in fids:
            src = bl.GetFeature(int(fid))   # held in a variable: the geometry dies with its feature
            g = src.GetGeometryRef().Clone()
            geom = g if geom is None else geom.Union(g)
        f.SetGeometry(ogr.ForceToMultiPolygon(geom))
        f.SetFID(-1)
        f.SetField("vineyard_id", new_vid)
        for col in ("vineyard_name", "org_key", "vineyard_org_key", "org_relationship", "name_confidence",
                    "org_confidence", "source", "source_note", "status"):
            if f.GetFieldIndex(col) >= 0:
                f.SetFieldNull(col)
        f.SetField("notes", f"Split from site {from_vid} ({name})")
        vy.CreateFeature(f)
        vy_fid[new_vid] = f.GetFID()
        for fid in fids:
            b = bl.GetFeature(int(fid))
            b.SetField("vineyard_id", new_vid)
            bl.SetFeature(b)
    for fids, to in moves:
        for fid in fids:
            b = bl.GetFeature(int(fid))
            b.SetField("vineyard_id", int(to))
            bl.SetFeature(b)
    for key, (org_key, text) in new_orgs.items():
        f = ogr.Feature(og.GetLayerDefn())
        f.SetField("org_key", org_key)
        f.SetField("name", text)
        f.SetField("source", "added")
        f.SetField("label", f"{text} · added")
        og.CreateFeature(f)
    for v, k in merges.items():
        for fid in blocks.fid[blocks.vineyard_id == v]:
            f = bl.GetFeature(int(fid))
            f.SetField("vineyard_id", int(k))
            bl.SetFeature(f)
        if v not in vy_fid:           # the merged site had no row: nothing to note
            continue
        f = vy.GetFeature(vy_fid[v])
        note = clean(f.GetField("notes"))
        f.SetField("notes", "; ".join(x for x in [note, f"Merged into site {k} (same name)"] if x))
        vy.SetFeature(f)
    for vid in orphans:
        f = ogr.Feature(vy.GetLayerDefn())
        geom = None
        for fid in blocks.fid[final_site == vid]:
            src = bl.GetFeature(int(fid))   # held in a variable: the geometry dies with its feature
            g = src.GetGeometryRef().Clone()
            geom = g if geom is None else geom.Union(g)
        f.SetGeometry(ogr.ForceToMultiPolygon(geom))
        f.SetField("vineyard_id", int(vid))
        f.SetField("status", "todo")
        f.SetField("notes", "Site row re-created: its polygons were kept when the site was dropped")
        vy.CreateFeature(f)
        vy_fid[vid] = f.GetFID()
    for vid, ch in changes.items():
        f = vy.GetFeature(vy_fid[vid])
        for col, val in ch.items():
            f.SetField(col, val)
        vy.SetFeature(f)
    ds.CommitTransaction()
    ds = None
    click.echo(f"\nWritten: {len(changes)} sites named/linked, {len(merges)} merged, {len(splits)} split, {len(orphans)} site rows re-created, "
               f"{sum(len(f) for f, _ in moves)} polygons moved, {len(new_orgs)} new orgs; backup → {backup}")


if __name__ == "__main__":
    main()

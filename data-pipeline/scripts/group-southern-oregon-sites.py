#!/usr/bin/env python3
"""
group-southern-oregon-sites.py — Give the Southern Oregon polygons their own staging sites
==========================================================================================

The Southern Oregon polygons in staging_blocks were saved under a few Lane County
site ids (746, 753, 754), so their vineyard_id means nothing. This groups them
into vineyards from what was typed on the polygons, gives each its own
staging_vineyards row, and lists the owners as winery or grower.

Which polygons: those at least half inside the Southern Oregon AVA that sit on a
borrowed Lane site or on a site this script made earlier. Sites you made or
named yourself are never touched, and neither are the Lane polygons on 746/753/754.

Grouping
  • Named: same vineyard name + same owner, pieces within --merge-m of each other.
    Pieces further apart become separate vineyards and are listed for review.
    Site status Named.
  • "Unknown" (also "Unknown 2", …) with an owner: owner known, vineyard unnamed.
    Grouped the same way; vineyard name left empty, status Owner only.
  • Nothing filled in: grouped by distance alone into To do sites, so they are
    no longer on a Lane site (the loader skips To do sites).
  • A rerun keeps each group on the site it already has (the site most of its
    polygons sit on), so site numbers stay put. A site this script made that
    ends up with no polygons is set back to To do with a note.

Owners
  • owners.csv: fill in `decision` (winery, grower, skip, or the correct owner
    name) where you disagree with `suggested`. Kept between runs.
  • An owner already in the database links to it (staging_orgs db-<id>). Any
    other owner becomes a new staging org (Willamette TTB orgs of the same name are
    not reused) (source added, category winery or other,
    which the loader turns into produces_wine). The org is the site's org_key.

Outputs, in data/Vineyards_W_Names/naming_review/southern-oregon/
  owners.csv, vineyards.csv, to_check.csv, blank_polygons.csv, preview.gpkg

Modes
  (default)   preview: reads a snapshot copy (QGIS can stay open), writes the lists
  --write     changes the staging file (dated backup first; QGIS must be closed)

  cd data-pipeline
  .venv/bin/python scripts/group-southern-oregon-sites.py
  .venv/bin/python scripts/group-southern-oregon-sites.py --write
"""

import re
import sqlite3
import subprocess
import tempfile
import unicodedata
import uuid
from datetime import datetime
from pathlib import Path

import click
import geopandas as gpd
import pandas as pd
from rapidfuzz import fuzz

DATA = Path(__file__).resolve().parent.parent / "data"
STAGING = DATA / "Vineyards_W_Names/new_vineyards_staging.gpkg"
OUT = DATA / "Vineyards_W_Names/naming_review/southern-oregon"
AVA = DATA / "southern-oregon/southern_oregon.geojson"
PARCELS = DATA / "southern-oregon/southern-oregon-parcels.gpkg"
CENSUS = DATA / "CensusWineries/MailingMaster/MailingListMasterData.shp"
TTB = DATA / "ttb/ttb_oregon_matched.csv"
BORROWED = {746, 753, 754}          # Lane County sites the Southern Oregon polygons were saved under
TAG = "southern-oregon-grouping"    # staging_vineyards.source_note of the sites this script makes
ORG_LABEL = " · added · Southern Oregon"
EQUAL_AREA = 5070
M2_PER_ACRE = 4046.8564224

GENERIC = {"vineyard", "vineyards", "winery", "wineries", "wine", "wines", "cellar", "cellars", "estate", "estates",
           "co", "company", "llc", "inc", "the", "and", "of", "family", "farm", "farms", "garden"}
UNKNOWN = re.compile(r"^unknown(\s*\d+)?$", re.I)
WINE_WORD = re.compile(r"\b(winery|wines?|cellars)\b", re.I)
LEGAL = re.compile(r"\b(llc|inc|trust|lp|corp)\b", re.I)


def clean(v):
    if v is None or pd.isna(v):
        return None
    return re.sub(r"\s+", " ", str(v)).strip() or None


def core(name):
    """Name without generic words: 'Troon Vineyard' → 'troon'."""
    text = re.sub(r"['’`]", "", str(name).lower()).replace("&", " and ")
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    words = re.sub(r"[^\w ]+", " ", text).split()
    return " ".join([w for w in words if w not in GENERIC] or words)


def snapshot(path, folder):
    """Consistent copy, including edits QGIS has saved but not yet folded in."""
    out = Path(folder) / Path(path).name
    src, dst = sqlite3.connect(f"file:{path}?mode=ro", uri=True), sqlite3.connect(out)
    src.backup(dst)
    src.close(), dst.close()
    return out


def clusters(geoms, dist):
    """Single-linkage groups: {index: group number}."""
    ids, parent = list(geoms.index), {i: i for i in geoms.index}

    def find(i):
        while parent[i] != i:
            i = parent[i]
        return i
    for a, i in enumerate(ids):
        for j in ids[a + 1:]:
            if geoms[i].distance(geoms[j]) <= dist:
                parent[find(i)] = find(j)
    roots = {}
    return {i: roots.setdefault(find(i), len(roots)) for i in ids}


def best_match(name, pool):
    """(score, label) of the closest entry; pool = [(core name, label)]."""
    c = core(name)
    return max(((fuzz.ratio(c, k), label) for k, label in pool if k), default=(0, ""))


def mode_or_none(s):
    s = s.dropna()
    return s.mode().iloc[0] if len(s) else None


@click.command()
@click.option("--staging", default=str(STAGING), show_default=True, type=click.Path(exists=True))
@click.option("--merge-m", default=500, show_default=True, help="Pieces this close (metres) are one vineyard")
@click.option("--write", is_flag=True, help="Change the staging file (otherwise preview only)")
def main(staging, merge_m, write):
    staging = Path(staging)
    if write and subprocess.run(["lsof", str(staging)], capture_output=True, text=True).stdout.strip():
        raise click.ClickException("The staging file is open in QGIS: save and close it first")
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        snap = snapshot(staging, tmp)
        polys = gpd.read_file(snap, layer="staging_blocks", engine="pyogrio", fid_as_index=True)
        sites = gpd.read_file(snap, layer="staging_vineyards", engine="pyogrio", fid_as_index=True)
        orgs = gpd.read_file(snap, layer="staging_orgs", engine="pyogrio", read_geometry=False, fid_as_index=True)
        parcels = gpd.read_file(snapshot(PARCELS, tmp), layer="parcels", engine="pyogrio").to_crs(EQUAL_AREA)

    ours = sites[sites.source_note.fillna("") == TAG]
    our_ids = set(ours.vineyard_id.astype(int))
    next_site = int(max(polys.vineyard_id.max(), sites.vineyard_id.max())) + 1

    polys = polys[polys.geometry.notna() & ~polys.geometry.is_empty].to_crs(EQUAL_AREA)
    polys["geometry_ok"] = polys.geometry.is_valid
    polys = polys.set_geometry(polys.geometry.make_valid())
    region = gpd.read_file(AVA).to_crs(EQUAL_AREA).union_all()
    near = polys[polys.intersects(region)]
    in_so = near[near.intersection(region).area >= near.area * 0.5]
    on = in_so.vineyard_id.astype("Int64").isin(BORROWED | our_ids)
    so = in_so[on].copy()
    elsewhere = in_so[~on]
    so["polygon"] = so.index.astype(int)
    so["current"] = so.vineyard_id.astype(int)
    so["acres"] = so.area / M2_PER_ACRE
    so["name"], so["owner"] = so.block_name.map(clean), so.vineyard_org.map(clean)
    so["unknown"] = so.name.fillna("").str.match(UNKNOWN)
    stray = polys[polys.vineyard_id.isin(BORROWED) & ~polys.index.isin(in_so.index)]

    checks = []

    def check(kind, what, detail, ids=()):
        checks.append({"check": kind, "what": what, "detail": detail, "polygons": " ".join(map(str, ids))})

    # ── tax parcel under each polygon (largest overlap) ─────────────────────
    hit = gpd.overlay(so[["polygon", "geometry"]], parcels[["ownername", "county", "geometry"]],
                      how="intersection", keep_geom_type=True)
    hit["m2"] = hit.area
    top = hit.sort_values("m2").groupby("polygon").last()
    so["parcel_owner"], so["county"] = so.polygon.map(top.ownername), so.polygon.map(top.county)

    # ── group ───────────────────────────────────────────────────────────────
    ready = so[so.name.notna() & so.owner.notna()]
    blank = so[so.name.isna() & so.owner.isna()]
    half = so.drop(ready.index).drop(blank.index)
    for r in half.itertuples():
        check("half filled in", r.name or r.owner, "has a name or an owner but not both; grouped with the blanks",
              [r.polygon])
    todo = pd.concat([blank, half])

    groups = []                     # (kind, name, owner, label, polygon index list)
    far = []
    for _, g in ready.groupby([ready.name.str.lower(), ready.owner.str.lower()]):
        part = clusters(g.geometry, merge_m)
        label, owner = g.name.mode()[0], g.owner.mode()[0]
        unnamed = bool(g.unknown.iloc[0])
        mine = [[i for i, k in part.items() if k == n] for n in sorted(set(part.values()))]
        for ids in mine:
            groups.append(("owner_only" if unnamed else "named", None if unnamed else label, owner, label, ids))
        if len(mine) > 1:
            far.append((label, owner, mine))
    part = clusters(todo.geometry, merge_m)
    for n in sorted(set(part.values())):
        groups.append(("todo", None, None, None, [i for i, k in part.items() if k == n]))

    # site ids: keep a group on the site most of its polygons already sit on
    claimed, site_of = set(), {}
    order = sorted(range(len(groups)), key=lambda k: -len(groups[k][4]))
    for k in order:
        here = so.loc[groups[k][4], "current"]
        for vid in here[here.isin(our_ids)].value_counts().index:
            if vid not in claimed:
                site_of[k] = int(vid)
                claimed.add(int(vid))
                break
    for k in sorted(range(len(groups)), key=lambda k: (groups[k][0] == "todo", str(groups[k][1] or groups[k][2]).lower())):
        if k not in site_of:
            site_of[k] = next_site
            next_site += 1

    rows, shapes = [], []
    so["site"] = pd.NA
    for k, (status, name, owner, label, ids) in enumerate(groups):
        p = so.loc[ids]
        so.loc[ids, "site"] = site_of[k]
        rows.append({"site": site_of[k], "action": "kept" if site_of[k] in our_ids else "new", "status": status,
                     "vineyard_name": name, "owner": owner, "polygon_label": label, "polygons": len(p),
                     "acres": round(p.acres.sum(), 2),
                     "ava": p.groupby("ava").acres.sum().idxmax() if p.ava.notna().any() else None,
                     "county": mode_or_none(p.county),
                     "parcel_owners": "; ".join(sorted(set(p.parcel_owner.dropna()))),
                     "polygon_ids": " ".join(map(str, p.polygon))})
        shapes.append(p.geometry.union_all())
    vineyards = gpd.GeoDataFrame(rows, geometry=shapes, crs=EQUAL_AREA).sort_values("site")
    emptied = sorted(our_ids - set(site_of.values()))

    for label, owner, mine in far:
        s = [(int(so.loc[ids[0], "site"]), so.loc[ids].geometry.union_all()) for ids in mine]
        gaps = [min(a.distance(b) for v2, b in s if v2 != v) for v, a in s]
        check("pieces far apart", f"{label} ({owner})", f"{len(s)} vineyards: " + "; ".join(
            f"site {v}, {d / 1000:.1f} km to the next" for (v, _), d in zip(s, gaps)),
            [i for ids in mine for i in so.loc[ids].polygon])

    named = ready[~ready.unknown]
    for n, g in named.groupby(named.name.str.lower()):
        if g.owner.str.lower().nunique() > 1:
            check("one name, several owners", g.name.iloc[0],
                  "; ".join(f"{o} ({len(x)} polygons, {x.acres.sum():.1f} ac)" for o, x in g.groupby("owner")), g.polygon)
    names = sorted(named.name.unique(), key=str.lower)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            if a.lower() != b.lower() and fuzz.ratio(core(a), core(b)) >= 88:
                check("similar vineyard names", f"{a} / {b}", "same vineyard or a typo?")
    owners = sorted(ready.owner.unique(), key=str.lower)
    for i, a in enumerate(owners):
        for b in owners[i + 1:]:
            if fuzz.ratio(core(a), core(b)) >= 85:
                check("similar owners", f"{a} / {b}", "same owner or a typo?")
    okeys = {core(o): o for o in owners}
    for (n, o), g in named.groupby(["name", "owner"]):
        other = okeys.get(core(n))
        if other and other.lower() != o.lower():
            check("vineyard named after another owner", n, f"owner is {o}, but {other} is also an owner", g.polygon)
    bad = so[(so.Acres.fillna(0) <= 0)]
    for o, g in bad.groupby(bad.owner.fillna("(blank)")):
        check("Acres field empty or 0", o, f"measured from the shape instead: {g.acres.sum():.2f} ac", g.polygon)
    off = so[(so.Acres.fillna(0) > 0) & ((so.Acres - so.acres).abs() > (so.acres * 0.05).clip(lower=0.1))]
    for r in off.itertuples():
        check("Acres field out of date", r.name or "(blank)", f"field {r.Acres:.2f}, shape {r.acres:.2f}", [r.polygon])
    if (~so.geometry_ok).any():
        check("invalid shapes", "", "the loader repairs these", so.polygon[~so.geometry_ok])
    ov = gpd.sjoin(so[["polygon", "geometry"]], so[["polygon", "geometry"]], predicate="overlaps")
    for a, b in {tuple(sorted(x)) for x in zip(ov.polygon_left, ov.polygon_right)}:
        ac = so.geometry[a].intersection(so.geometry[b]).area / M2_PER_ACRE
        if ac >= 0.05:
            check("polygons overlap", " / ".join(str(so.name[i] or "(blank)") for i in (a, b)), f"{ac:.2f} ac counted twice", [a, b])
    if len(stray):
        check("Lane polygons on the borrowed sites", "", "outside Southern Oregon: left on their sites", stray.index)
    if len(elsewhere):
        check("Southern Oregon polygons on other sites", "", "on sites you made; left alone", elsewhere.index)
    for v in emptied:
        check("site emptied", str(v), "made by this script earlier; no polygons now, set back to To do")

    # ── blank polygons ──────────────────────────────────────────────────────
    named_v = vineyards[vineyards.status != "todo"]
    b_rows = []
    for r in blank.itertuples():
        d = named_v.distance(r.geometry)
        v = named_v.loc[d.idxmin()]
        same = clean(r.parcel_owner) and r.parcel_owner in v.parcel_owners.split("; ")
        b_rows.append({"polygon": r.polygon, "site": int(so.at[r.Index, "site"]), "acres": round(r.acres, 2), "ava": r.ava,
                       "parcel_owner": r.parcel_owner,
                       "nearest_vineyard": clean(v.vineyard_name) or f"Unknown ({v.owner})", "nearest_owner": v.owner,
                       "distance_m": round(d.min()), "same_parcel_owner": "yes" if same else ""})
    blanks = pd.DataFrame(b_rows, columns=["polygon", "site", "acres", "ava", "parcel_owner", "nearest_vineyard",
                                           "nearest_owner", "distance_m", "same_parcel_owner"])
    blanks = blanks.sort_values(["same_parcel_owner", "distance_m"], ascending=[False, True])

    # ── owners ──────────────────────────────────────────────────────────────
    census = gpd.read_file(CENSUS)
    census = census[census.Region.fillna("").str.contains("Rogue|Umpqua") |
                    census.to_crs(EQUAL_AREA).within(region)]
    flag = census["Winery__Y_"].fillna("").str.upper()
    pools = {"yes": [(core(n), n) for n in census.CompanyNam[flag == "Y"].dropna()],
             "no": [(core(n), n) for n in census.CompanyNam[flag == "NO"].dropna()]}
    ttb = pd.read_csv(TTB, dtype={"zip": str})
    ttb = ttb[ttb.zip.fillna("").str[:3].isin(["974", "975"])]
    permits = [(core(n), f"{n} ({r.city.title()})") for r in ttb.itertuples()
               for n in (r.operating_name, r.owner_name) if isinstance(n, str)]
    db_orgs = orgs[orgs.org_key.str.startswith("db-") & orgs.name.notna()]
    db = [(core(o.name), o.org_key) for o in db_orgs.itertuples()]

    path, kept = OUT / "owners.csv", {}
    if path.exists():
        kept = {r.owner.lower(): r.decision for r in pd.read_csv(path, dtype=str).itertuples() if clean(r.decision)}
    o_rows = []
    for o, g in ready.groupby("owner"):
        (sy, cy), (sn, cn), (st, pt), (sd, dkey) = (best_match(o, p) for p in (pools["yes"], pools["no"], permits, db))
        reasons = []
        if sy >= 90: reasons.append(f"census winery: {cy}")
        if st >= 90: reasons.append(f"wine permit: {pt}")
        in_db = dkey if sd >= 95 else ""
        if in_db:
            kind, reasons = "winery", ["already in the database"] + reasons
        elif reasons:
            kind = "winery"
        elif WINE_WORD.search(o):
            kind, reasons = "winery", ["wine word in the name only"]
        elif sn >= 90:
            kind, reasons = "grower", [f"census, not a winery: {cn}"]
        elif LEGAL.search(o):
            kind, reasons = "grower", ["looks like a property company"]
        else:
            kind = "check"
            reasons = [f"maybe {lab}" for s, lab in ((sy, cy), (st, pt)) if s >= 75] or ["no match in census or permits"]
        o_rows.append({"owner": o, "suggested": kind, "decision": kept.pop(o.lower(), ""), "why": "; ".join(reasons),
                       "already_in_db": in_db, "vineyards": "; ".join(
                           clean(x.vineyard_name) or "(unnamed)" for x in vineyards[vineyards.owner.fillna("").str.lower() == o.lower()].itertuples()),
                       "polygons": len(g), "acres": round(g.acres.sum(), 1)})
    for o, d in kept.items():      # never lose a typed decision
        o_rows.append({"owner": o, "suggested": "(no longer in staging)", "decision": d})
    order = {"check": 0, "winery": 1, "grower": 2}
    own = pd.DataFrame(o_rows).sort_values(["suggested", "owner"], key=lambda s: s.map(order).fillna(3)
                                           if s.name == "suggested" else s.str.lower())

    # what each owner becomes
    own["final"] = [clean(d).lower() if clean(d) and clean(d).lower() in {"winery", "grower", "skip"} else s
                    for s, d in zip(own.suggested, own.decision.fillna(""))]
    renames = {o.lower(): clean(d) for o, d in zip(own.owner, own.decision.fillna(""))
               if clean(d) and clean(d).lower() not in {"winery", "grower", "skip"}}
    if renames:
        raise click.ClickException(f"owners.csv renames owners ({', '.join(renames.values())}): "
                                   "change the owner on the polygons in QGIS instead, then rerun")
    undecided = own[(own.final == "check")].owner.tolist()
    by_name = {}                    # only orgs this script added; TTB orgs in staging are Willamette ones
    for o in orgs.itertuples():
        if clean(o.name) and str(o.label or "").endswith(ORG_LABEL):
            by_name.setdefault(o.name.strip().lower(), []).append(o)
    org_plan = []                   # owner, key, action (db / reuse / update / new), category
    for r in own[own.suggested != "(no longer in staging)"].itertuples():
        if r.final == "skip":
            org_plan.append({"owner": r.owner, "key": None, "action": "skip", "category": None})
            continue
        cat = "winery" if r.final == "winery" else "other"
        if r.already_in_db:
            org_plan.append({"owner": r.owner, "key": r.already_in_db, "action": "db", "category": None})
            continue
        same = [o for o in by_name.get(r.owner.lower(), []) if str(o.label or "").endswith(ORG_LABEL)]
        if same:                    # added by an earlier run: keep its key, follow the decision
            o = same[0]
            org_plan.append({"owner": r.owner, "key": o.org_key, "category": cat, "fid": o.Index,
                             "action": "update" if clean(o.category) != cat else "reuse"})
            continue
        org_plan.append({"owner": r.owner, "key": f"added-{uuid.uuid4()}", "action": "new", "category": cat})
    org_plan = pd.DataFrame(org_plan)
    org_key = dict(zip(org_plan.owner.str.lower(), org_plan.key))
    vineyards["org_key"] = vineyards.owner.fillna("").str.lower().map(org_key)

    # ── write the lists ─────────────────────────────────────────────────────
    own.drop(columns="final").to_csv(path, index=False)
    vineyards.drop(columns="geometry").to_csv(OUT / "vineyards.csv", index=False)
    chk = pd.DataFrame(checks, columns=["check", "what", "detail", "polygons"])
    chk.to_csv(OUT / "to_check.csv", index=False)
    blanks.to_csv(OUT / "blank_polygons.csv", index=False)
    gpkg = OUT / "preview.gpkg"
    gpkg.unlink(missing_ok=True)
    vineyards.to_file(gpkg, layer="vineyards", engine="pyogrio", promote_to_multi=True)
    so["site"] = so.site.astype("Int64")
    so[["polygon", "site", "name", "owner", "parcel_owner", "acres", "ava", "geometry"]].to_file(
        gpkg, layer="polygons", engine="pyogrio", promote_to_multi=True)

    assert so.site.notna().all() and vineyards.polygons.sum() == len(so)
    moves = so[so.site != so.current]
    st = vineyards.status.value_counts()
    click.echo(f"{len(so):,} Southern Oregon polygons on borrowed or earlier grouping sites, {so.acres.sum():,.0f} ac"
               f" ({len(stray)} Lane polygons stay on {sorted(BORROWED)}; {len(elsewhere)} on your own sites left alone)")
    click.echo(f"sites: {st.get('named', 0)} named, {st.get('owner_only', 0)} owner only, {st.get('todo', 0)} to do "
               f"({(vineyards.action == 'new').sum()} new, {(vineyards.action == 'kept').sum()} kept, {len(emptied)} emptied); "
               f"{len(moves)} polygons change site")
    click.echo(f"named + owner only: {len(ready)} polygons, {ready.acres.sum():,.0f} ac; "
               f"to do: {len(todo)} polygons, {todo.acres.sum():,.0f} ac")
    click.echo(f"owners: {own.final.value_counts().to_dict()}; orgs: {org_plan.action.value_counts().to_dict()}")
    click.echo(f"to check: {chk.check.value_counts().to_dict()}\nlists in {OUT}")
    if not write:
        click.echo("\nPreview only. --write changes the staging file.")
        return
    if undecided:
        raise click.ClickException(f"{len(undecided)} owners still marked check in owners.csv: {', '.join(undecided)}")

    # ── write the staging file ──────────────────────────────────────────────
    from osgeo import gdal, ogr
    gdal.UseExceptions()
    backup = staging.with_name(f"{staging.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}.gpkg")
    src, dst = sqlite3.connect(f"file:{staging}?mode=ro", uri=True), sqlite3.connect(backup)
    src.backup(dst)
    src.close(), dst.close()
    click.echo(f"\nBackup: {backup.name}")

    ds = ogr.Open(str(staging), 1)
    v_lyr, b_lyr, o_lyr = (ds.GetLayerByName(n) for n in ("staging_vineyards", "staging_blocks", "staging_orgs"))
    ds.StartTransaction()
    try:
        for o in org_plan.itertuples():
            if o.action == "new":
                f = ogr.Feature(o_lyr.GetLayerDefn())
                for k, v in {"org_key": o.key, "name": o.owner, "source": "added", "category": o.category,
                             "label": o.owner + ORG_LABEL}.items():
                    f.SetField(k, v)
                o_lyr.CreateFeature(f)
            elif o.action == "update":
                f = o_lyr.GetFeature(int(o.fid))
                f.SetField("category", o.category)
                o_lyr.SetFeature(f)

        site_fid = {int(r.vineyard_id): fid for fid, r in sites.iterrows()}
        geo = vineyards.to_crs(4326)
        for r in geo.itertuples():
            vals = {"vineyard_id": r.site, "work_order": r.site, "status": r.status,
                    "vineyard_name": clean(r.vineyard_name), "org_key": clean(r.org_key),
                    "source_note": TAG, "n_outlines": r.polygons, "ava_name": r.ava,
                    "county": (clean(r.county) or "").upper() or None, "owners": clean(r.parcel_owners)}
            if r.site in site_fid:
                f = v_lyr.GetFeature(int(site_fid[r.site]))
            else:
                f = ogr.Feature(v_lyr.GetLayerDefn())
            for k, v in vals.items():
                if v is None:
                    f.SetFieldNull(k)
                else:
                    f.SetField(k, v)
            g = ogr.CreateGeometryFromWkb(r.geometry.wkb)
            f.SetGeometry(ogr.ForceToMultiPolygon(g))
            (v_lyr.SetFeature if r.site in site_fid else v_lyr.CreateFeature)(f)
        for v in emptied:
            f = v_lyr.GetFeature(int(site_fid[v]))
            f.SetField("status", "todo")
            f.SetFieldNull("vineyard_name")
            f.SetFieldNull("org_key")
            f.SetField("n_outlines", 0)
            f.SetField("notes", f"Emptied by regrouping {datetime.now():%Y-%m-%d}")
            v_lyr.SetFeature(f)
        for r in moves.itertuples():
            f = b_lyr.GetFeature(int(r.polygon))
            f.SetField("vineyard_id", int(r.site))
            b_lyr.SetFeature(f)
        ds.CommitTransaction()
    except Exception:
        ds.RollbackTransaction()
        raise
    ds = None

    # read it back
    with tempfile.TemporaryDirectory() as tmp:
        snap = snapshot(staging, tmp)
        b2 = gpd.read_file(snap, layer="staging_blocks", engine="pyogrio", fid_as_index=True, read_geometry=False)
        s2 = gpd.read_file(snap, layer="staging_vineyards", engine="pyogrio", read_geometry=False)
    wrong = (b2.loc[so.polygon, "vineyard_id"].astype(int).values != so.site.astype(int).values).sum()
    mine = s2[s2.source_note == TAG]
    click.echo(f"Written: {len(mine)} sites with source_note {TAG} "
               f"({mine.status.value_counts().to_dict()}); {len(moves)} polygons moved; "
               f"{(org_plan.action == 'new').sum()} orgs added; polygons on the wrong site: {wrong}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
match-ttb-wineries.py
=====================
Geocodes the Oregon rows of TTB's Wine Producer and Blender permit list and
matches them against our organizations (the `wineries` table) to show which
permittees are already in the DB and which would be new. Read-only on the DB.

Source: https://www.ttb.gov/public-information/foia/list-of-permittees
  (FRL_Wine_Producer_and_Blender_Permit_List.csv, US public domain, weekly)

Geocoding
---------
  1. US Census batch geocoder (public domain, one request for all rows).
  2. Rows Census can't place fall back to OSM Nominatim, 1 request/second.
Results are cached in <out-dir>/geocoded.csv; delete it to re-geocode.

Matching
--------
Each permit's trade name(s) and owner name are normalised (legal suffixes and
generic words like winery/cellars/vineyards dropped) and scored against every
organization's title + aliases. The geocoded point is measured against the
organization's location and all of its tasting rooms.

  match        exact name within 50 km (or org unlocated), name >= 0.88 within
               5 km, or name >= 0.8 within 1 km
  probable     name >= 0.92 anywhere, >= 0.85 with the org unlocated, >= 0.75
               within 5 km, or >= 0.6 within 300 m
  same_site    no name match, but within 150 m of an organization
               (custom-crush facilities, second labels)
  new          none of the above

Usage
-----
  cd /Volumes/T7/Terranthro/Terranthro_WVWA/data-pipeline
  .venv/bin/python scripts/match-ttb-wineries.py \\
      --ttb-csv path/to/FRL_Wine_Producer_and_Blender_Permit_List.csv \\
      --out-dir data/ttb
"""

import argparse
import csv
import io
import json
import math
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

CENSUS_URL = "https://geocoding.geo.census.gov/geocoder/locations/addressbatch"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "Terranthro-data-pipeline/1.0 (haydentsmith5@gmail.com)"

LEGAL = r"\b(llc|l\s?l\s?c|inc|incorporated|co|corp|corporation|company|ltd|lp|llp|pc|dba)\b"
GENERIC = (r"\b(the|and|of|a|winery|wineries|wines?|cellars?|vineyards?|estates?|"
           r"family|farms?|ranch|vintners?|winegrowers?|wine\s?works|tasting\s?room|domaine|"
           r"maison|chateau)\b")


def get_database_url():
    import os
    if os.getenv("DATABASE_URL"):
        return os.getenv("DATABASE_URL")
    env = Path(__file__).resolve().parents[2] / "server" / ".env"
    for line in env.read_text().splitlines():
        if line.strip().startswith("DATABASE_URL"):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    sys.exit("DATABASE_URL not found")


def norm(name):
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode()
    s = s.lower().replace("&", " and ")
    s = re.sub(r"[’'`]", "", s)
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    s = re.sub(LEGAL, " ", s)
    core = re.sub(GENERIC, " ", s)
    core = re.sub(r"\s+", " ", core).strip()
    # A name that is nothing but generic words ("Wine Company") keeps them.
    return core or re.sub(r"\s+", " ", s).strip()


def name_score(a, b):
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    ta, tb = set(a.split()), set(b.split())
    # One name contained whole in the other ("aurora colony" / "aurora"), as long
    # as it is at least half the longer name ("carlton" is not "park main carlton").
    small, big = sorted((ta, tb), key=len)
    if small and small <= big and len(small) * 2 >= len(big) and min(len(a), len(b)) >= 4:
        return 0.9
    return SequenceMatcher(None, a, b).ratio()


def haversine_m(lat1, lon1, lat2, lon2):
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2)
    return 2 * 6371000 * math.asin(math.sqrt(a))


def load_ttb(path):
    rows = []
    with open(path, encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            if r["State"] == "OR":
                rows.append(r)
    return rows


def census_batch(rows):
    buf = io.StringIO()
    w = csv.writer(buf)
    for r in rows:
        w.writerow([r["Permit_Number"], r["Street"], r["City"], "OR", r["Prem_Zip"]])
    boundary = "----ttbgeocode"
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"benchmark\"\r\n\r\n"
            f"Public_AR_Current\r\n--{boundary}\r\nContent-Disposition: form-data; "
            f"name=\"addressFile\"; filename=\"in.csv\"\r\nContent-Type: text/csv\r\n\r\n"
            f"{buf.getvalue()}\r\n--{boundary}--\r\n").encode()
    req = urllib.request.Request(CENSUS_URL, data=body, headers={
        "Content-Type": f"multipart/form-data; boundary={boundary}", "User-Agent": USER_AGENT})
    text = urllib.request.urlopen(req, timeout=600).read().decode("utf-8", "replace")
    out = {}
    for rec in csv.reader(io.StringIO(text)):
        if len(rec) >= 6 and rec[2] == "Match":
            lon, lat = (float(v) for v in rec[5].split(","))
            out[rec[0]] = (lat, lon, "census_" + rec[3].lower(), rec[4])
    return out


def nominatim(r):
    params = {"street": r["Street"], "city": r["City"], "state": "Oregon",
              "postalcode": r["Prem_Zip"], "country": "us", "format": "json", "limit": 1}
    req = urllib.request.Request(NOMINATIM_URL + "?" + urllib.parse.urlencode(params),
                                 headers={"User-Agent": USER_AGENT})
    res = json.loads(urllib.request.urlopen(req, timeout=30).read())
    time.sleep(1.1)
    if res:
        return float(res[0]["lat"]), float(res[0]["lon"]), "nominatim", res[0].get("display_name", "")
    return None


def geocode(rows, cache_path):
    cache = {}
    if cache_path.exists():
        with open(cache_path) as f:
            for c in csv.DictReader(f):
                cache[c["permit"]] = c
        print(f"geocode cache: {len(cache)} rows")
    todo = [r for r in rows if r["Permit_Number"] not in cache]
    if todo:
        print(f"census batch: {len(todo)} addresses ...")
        hits = census_batch(todo)
        print(f"  {len(hits)} matched")
        for r in todo:
            pid = r["Permit_Number"]
            hit = hits.get(pid)
            if not hit:
                try:
                    hit = nominatim(r)
                except Exception as e:  # noqa: BLE001 — keep going on a bad row
                    print(f"  nominatim failed for {pid}: {e}")
            lat, lon, method, matched = hit if hit else ("", "", "none", "")
            cache[pid] = {"permit": pid, "lat": lat, "lon": lon, "method": method,
                          "matched_address": matched}
        with open(cache_path, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=["permit", "lat", "lon", "method", "matched_address"])
            w.writeheader()
            w.writerows(cache.values())
    return cache


def load_orgs():
    import psycopg2
    conn = psycopg2.connect(get_database_url(), connect_timeout=20, sslmode="require")
    cur = conn.cursor()
    cur.execute("""
        SELECT w.id, w.title, coalesce(w.aliases, '{}'), w.is_wvwa_member,
               w.produces_wine, w.grows_grapes,
               ST_Y(w.location), ST_X(w.location),
               coalesce(json_agg(json_build_array(ST_Y(t.location), ST_X(t.location)))
                        FILTER (WHERE t.id IS NOT NULL), '[]')
        FROM wineries w
        LEFT JOIN tasting_rooms t ON t.organization_id = w.id
        GROUP BY w.id
    """)
    orgs = []
    for oid, title, aliases, member, produces, grows, lat, lon, rooms in cur.fetchall():
        pts = [tuple(p) for p in rooms]
        if lat is not None:
            pts.append((lat, lon))
        names = {norm(n) for n in [title, *aliases] if n}
        orgs.append({"id": oid, "title": title, "member": member, "produces": produces,
                     "grows": grows, "names": names, "points": pts})
    conn.close()
    return orgs


def classify(r, geo, orgs):
    trade = [n.strip() for n in (r["Operating_Name"] or "").split("/") if n.strip()]
    names = {norm(n) for n in [*trade, r["Owner_Name"]] if n}
    lat = float(geo["lat"]) if geo.get("lat") else None
    lon = float(geo["lon"]) if geo.get("lon") else None

    best = None  # (status rank, score, -dist, org, score, dist)
    nearest = (None, math.inf)
    for o in orgs:
        score = max((name_score(a, b) for a in names for b in o["names"]), default=0.0)
        dist = math.inf
        if lat is not None and o["points"]:
            dist = min(haversine_m(lat, lon, p[0], p[1]) for p in o["points"])
        if dist < nearest[1]:
            nearest = (o, dist)
        located = math.isfinite(dist)
        if ((score == 1.0 and (dist <= 50000 or not located))
                or (score >= 0.88 and dist <= 5000)
                or (score >= 0.8 and dist <= 1000)):
            status = "match"
        elif (score >= 0.92
                or (score >= 0.75 and dist <= 5000)
                or (score >= 0.6 and dist <= 300)
                or (score >= 0.85 and not located)):
            status = "probable"
        else:
            continue
        rank = {"match": 2, "probable": 1}[status]
        key = (rank, score, -dist)
        if best is None or key > best[0]:
            best = (key, status, o, score, dist)

    if best:
        _, status, o, score, dist = best
    elif nearest[0] is not None and nearest[1] <= 150:
        status, (o, dist), score = "same_site", nearest, 0.0
    else:
        status, o, score, dist = "new", None, 0.0, nearest[1]
    return status, o, score, dist


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ttb-csv", required=True)
    ap.add_argument("--out-dir", default="data/ttb")
    args = ap.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = load_ttb(args.ttb_csv)
    print(f"TTB Oregon permits: {len(rows)}")
    geo = geocode(rows, out_dir / "geocoded.csv")
    orgs = load_orgs()
    print(f"organizations: {len(orgs)}")

    fields = ["permit", "status", "operating_name", "owner_name", "street", "city", "zip",
              "county", "lat", "lon", "geocode_method", "org_id", "org_title", "org_member",
              "name_score", "distance_m"]
    out, counts = [], {}
    matched_orgs = set()
    for r in rows:
        g = geo.get(r["Permit_Number"], {})
        status, o, score, dist = classify(r, g, orgs)
        counts[status] = counts.get(status, 0) + 1
        if o and status == "match":
            matched_orgs.add(o["id"])
        out.append({
            "permit": r["Permit_Number"], "status": status,
            "operating_name": r["Operating_Name"], "owner_name": r["Owner_Name"],
            "street": r["Street"], "city": r["City"], "zip": r["Prem_Zip"],
            "county": r["Prem_County"], "lat": g.get("lat", ""), "lon": g.get("lon", ""),
            "geocode_method": g.get("method", "none"),
            "org_id": o["id"] if o else "", "org_title": o["title"] if o else "",
            "org_member": o["member"] if o else "",
            "name_score": round(score, 3) if o else "",
            "distance_m": round(dist) if o and math.isfinite(dist) else "",
        })

    order = {"match": 0, "probable": 1, "same_site": 2, "new": 3}
    out.sort(key=lambda x: (order[x["status"]], x["county"], x["operating_name"] or x["owner_name"]))
    with open(out_dir / "ttb_oregon_matched.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(out)

    features = [{"type": "Feature",
                 "geometry": {"type": "Point", "coordinates": [float(x["lon"]), float(x["lat"])]},
                 "properties": {k: x[k] for k in fields if k not in ("lat", "lon")}}
                for x in out if x["lat"] != ""]
    with open(out_dir / "ttb_oregon_matched.geojson", "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f)

    print("\nstatus counts:", counts)
    print(f"distinct organizations matched: {len(matched_orgs)} of {len(orgs)}")
    print(f"wrote {out_dir / 'ttb_oregon_matched.csv'} and .geojson")


if __name__ == "__main__":
    main()

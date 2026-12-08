#!/usr/bin/env python3
"""
style-naming-staging.py — QGIS forms and a drag-in layer file for the staging GeoPackage
=======================================================================================

Run with QGIS's own Python after build-naming-staging.py:

  /Applications/QGIS-LTR.app/Contents/MacOS/bin/python3 scripts/style-naming-staging.py \\
      [staging.gpkg] [db-snapshot.gpkg]

Sets the dropdowns, read-only hints and default values, colours the worklist by
status, saves each style as the layer's default inside the GeoPackage, and
writes <staging>.qlr next to it. Drag the .qlr into any QGIS project. The style
changes no rows, so it can be re-run on a file that holds hand work.
"""

import glob
import os
import sys

# QGIS's bundled Python doesn't find its projection database by itself
_res = "/Applications/QGIS-LTR.app/Contents/Resources"
for _var, _dir in (("PROJ_LIB", "proj"), ("PROJ_DATA", "proj"), ("GDAL_DATA", "gdal")):
    if os.path.isdir(os.path.join(_res, _dir)):
        os.environ.setdefault(_var, os.path.join(_res, _dir))

from qgis.core import (Qgis, QgsApplication, QgsCategorizedSymbolRenderer, QgsDefaultValue,
                       QgsEditFormConfig, QgsEditorWidgetSetup, QgsFieldConstraints, QgsFillSymbol,
                       QgsLayerDefinition, QgsMapLayer, QgsPalLayerSettings, QgsProject,
                       QgsRendererCategory, QgsTextFormat, QgsVectorLayer,
                       QgsVectorLayerSimpleLabeling)
from qgis.PyQt.QtGui import QColor

STATUS = {"To do": "todo", "Named": "named", "Owner only": "owner_only", "Unknown": "unknown",
          "Follow up": "follow_up", "Road check needed": "road_check", "Not a vineyard": "not_vineyard"}
CONFIDENCE = {"High: a source names it here, or two sources agree": "high",
              "Medium: one indirect source": "medium",
              "Low: inference only": "low"}
SOURCE = {"Historical map": "historical_map", "Google": "google", "Winery site": "winery_site",
          "TTB": "ttb", "Parcel owner": "parcel_owner", "Own knowledge": "own_knowledge",
          "Road check": "road_check", "Other": "other"}
GEOM_METHOD = {"Traced by hand": "traced", "Model outline accepted": "model_accepted"}
# vineyards.org_relationship (migration 039)
RELATIONSHIP = {"Winery estate (the org owns and farms it)": "estate",
                "Independent grower": "independent",
                "Part of a larger company": "parent_company",
                "Leased / farmed by a winery": "leased",
                "Other": "other"}
QGIS_NULL = "{2839923C-8B7D-419E-B84B-CA2FE9B80EC7}"   # QGIS's own marker for "no value" in a value map
STATUS_COLOR = {"todo": "#e4572e", "named": "#2e9e5b", "owner_only": "#3a86c8", "unknown": "#8a8a8a",
                "follow_up": "#f2b134", "road_check": "#9b5de5", "not_vineyard": "#222222"}


def value_map(pairs, allow_null=False):
    entries = [{"(not set)": QGIS_NULL}] if allow_null else []
    return QgsEditorWidgetSetup("ValueMap", {"map": entries + [{k: v} for k, v in pairs.items()]})


def set_widget(layer, field, setup):
    layer.setEditorWidgetSetup(layer.fields().indexFromName(field), setup)


def read_only(layer, fields):
    form = layer.editFormConfig()
    for f in fields:
        if layer.fields().indexFromName(f) >= 0:   # clue columns appear after refresh-staging-hints.py
            form.setReadOnly(layer.fields().indexFromName(f), True)
    layer.setEditFormConfig(form)


def style_vineyards(vy, orgs):
    set_widget(vy, "status", value_map(STATUS))
    set_widget(vy, "name_confidence", value_map(CONFIDENCE, allow_null=True))
    set_widget(vy, "org_confidence", value_map(CONFIDENCE, allow_null=True))
    set_widget(vy, "source", value_map(SOURCE, allow_null=True))
    org_pick = {"Layer": orgs.id(), "LayerName": orgs.name(), "LayerSource": orgs.source(),
                "LayerProviderName": "ogr", "Key": "org_key", "Value": "label", "AllowNull": True,
                "OrderByValue": True, "UseCompleter": True, "CompleterMatchFlags": 2, "AllowMulti": False}
    set_widget(vy, "org_key", QgsEditorWidgetSetup("ValueRelation", dict(org_pick)))
    # owner / parent company; blank means the same as the winery org (added by add-vineyard-org-fields.py)
    if vy.fields().indexFromName("vineyard_org_key") >= 0:
        set_widget(vy, "vineyard_org_key", QgsEditorWidgetSetup("ValueRelation", dict(org_pick)))
        set_widget(vy, "org_relationship", value_map(RELATIONSHIP, allow_null=True))
        vy.setFieldAlias(vy.fields().indexFromName("org_key"), "Winery org")
        vy.setFieldAlias(vy.fields().indexFromName("vineyard_org_key"), "Vineyard org (blank = same as winery)")
        vy.setFieldAlias(vy.fields().indexFromName("org_relationship"), "Relationship to org")
    set_widget(vy, "source_note", QgsEditorWidgetSetup("TextEdit", {"IsMultiline": True}))
    set_widget(vy, "notes", QgsEditorWidgetSetup("TextEdit", {"IsMultiline": True}))
    read_only(vy, ["fid", "work_order", "site_id", "n_outlines", "model_acres", "ava_name", "county",
                   "owners", "owner_looks_wine", "suggested_orgs", "db_neighbor_names",
                   "county_owners", "google_places"])
    vy.setDefaultValueDefinition(vy.fields().indexFromName("status"), QgsDefaultValue("'todo'"))
    vy.setDefaultValueDefinition(vy.fields().indexFromName("vineyard_id"), QgsDefaultValue(
        "coalesce(maximum(\"vineyard_id\"), 0) + 1"))
    vy.setDisplayExpression("\"work_order\" || ' · ' || coalesce(\"vineyard_name\", '(unnamed)')")
    # tracing belongs in staging_blocks: a polygon drawn here has no site, so the form won't accept it
    vy.setFieldConstraint(vy.fields().indexFromName("site_id"),
                          QgsFieldConstraints.ConstraintNotNull, QgsFieldConstraints.ConstraintStrengthHard)
    vy.setFieldConstraint(vy.fields().indexFromName("vineyard_id"),
                          QgsFieldConstraints.ConstraintUnique, QgsFieldConstraints.ConstraintStrengthSoft)
    cats = []
    for label, code in STATUS.items():
        sym = QgsFillSymbol.createSimple({"color": STATUS_COLOR[code] + "55",
                                          "outline_color": STATUS_COLOR[code], "outline_width": "0.5"})
        cats.append(QgsRendererCategory(code, sym, label))
    vy.setRenderer(QgsCategorizedSymbolRenderer("status", cats))


def style_blocks(blocks, vy):
    set_widget(blocks, "geom_method", value_map(GEOM_METHOD))
    set_widget(blocks, "vineyard_id", QgsEditorWidgetSetup("ValueRelation", {
        "Layer": vy.id(), "LayerName": vy.name(), "LayerSource": vy.source(),
        "LayerProviderName": "ogr", "Key": "vineyard_id",
        "Value": "vineyard_id", "AllowNull": True, "OrderByValue": True, "UseCompleter": True}))
    # a new block takes the vineyard under it, else the nearest one. By layer name:
    # a .qlr gets new layer ids on import, and those don't reach default-value expressions.
    blocks.setDefaultValueDefinition(blocks.fields().indexFromName("vineyard_id"), QgsDefaultValue(
        f"coalesce(array_first(overlay_intersects('{vy.name()}', \"vineyard_id\")),"
        f" array_first(overlay_nearest('{vy.name()}', \"vineyard_id\")))"))
    # a block pasted from model_outlines has exactly an outline's shape; anything drawn doesn't
    blocks.setDefaultValueDefinition(blocks.fields().indexFromName("geom_method"), QgsDefaultValue(
        "if(overlay_equals('model_outlines'), 'model_accepted', 'traced')"))
    blocks.setFieldConstraint(blocks.fields().indexFromName("vineyard_id"),
                              QgsFieldConstraints.ConstraintNotNull, QgsFieldConstraints.ConstraintStrengthSoft)
    # no form while tracing: each new block fills in its own vineyard_id and geom_method
    form = blocks.editFormConfig()
    form.setSuppress(QgsEditFormConfig.SuppressOn)
    blocks.setEditFormConfig(form)
    sym = QgsFillSymbol.createSimple({"color": "#ffffff00", "outline_color": "#00e5ff", "outline_width": "0.6"})
    blocks.renderer().setSymbol(sym)


def style_orgs(orgs):
    # orgs you add get a key and label without typing them
    orgs.setDefaultValueDefinition(orgs.fields().indexFromName("org_key"), QgsDefaultValue("'added-' || uuid('WithoutBraces')"))
    orgs.setDefaultValueDefinition(orgs.fields().indexFromName("source"), QgsDefaultValue("'added'"))
    orgs.setDefaultValueDefinition(orgs.fields().indexFromName("label"), QgsDefaultValue(
        "\"name\" || ' · added' || coalesce(' · ' || \"town\", '')", True))
    read_only(orgs, ["fid", "org_key", "source", "org_id", "ttb_permits", "label"])


def style_parcels(parcels):
    """Outline only; owner name (else parcel id) as a label once zoomed in to 1:8,000."""
    parcels.renderer().setSymbol(QgsFillSymbol.createSimple(
        {"color": "#ffffff00", "outline_color": "#ff8c1a", "outline_width": "0.35"}))
    lab = QgsPalLayerSettings()
    lab.isExpression = True
    lab.fieldName = "coalesce(nullif(trim(\"ownername\"), ''), \"parcel_id\")"
    fmt = QgsTextFormat()
    fmt.setSize(8)
    fmt.setColor(QColor("#ffe2c4"))
    buf = fmt.buffer()
    buf.setEnabled(True)
    buf.setColor(QColor("#3a2410"))
    buf.setSize(0.8)
    fmt.setBuffer(buf)
    lab.setFormat(fmt)
    lab.scaleVisibility = True
    lab.minimumScale = 8000
    lab.maximumScale = 1
    parcels.setLabeling(QgsVectorLayerSimpleLabeling(lab))
    parcels.setLabelsEnabled(True)
    parcels.setReadOnly(True)


def style_possible(possible):
    possible.renderer().setSymbol(QgsFillSymbol.createSimple(
        {"color": "#ff00ff22", "outline_color": "#ff00ff", "outline_width": "0.5", "outline_style": "dash"}))
    read_only(possible, ["fid", "vineyard_id", "site_id", "work_order", "outline_acres", "model_acres",
                         "n_outlines", "ava_name", "county", "owners", "county_owners", "google_places",
                         "suggested_orgs", "db_neighbor_names"])


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    data = os.path.join(here, "..", "data")
    gpkg = os.path.abspath(sys.argv[1] if len(sys.argv) > 1
                           else os.path.join(data, "Vineyards_W_Names", "new_vineyards_staging.gpkg"))
    snapshots = sorted(glob.glob(os.path.join(data, "BlocksDB-*", "vineyards-snapshot-*.gpkg")))
    snapshot = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else (snapshots[-1] if snapshots else None)

    app = QgsApplication([], False)
    app.initQgis()
    project = QgsProject.instance()

    def load(path, layer, name):
        lyr = QgsVectorLayer(f"{path}|layername={layer}", name, "ogr")
        if not lyr.isValid():
            sys.exit(f"cannot open {layer} in {path}")
        project.addMapLayer(lyr)
        return lyr

    vy = load(gpkg, "staging_vineyards", "staging_vineyards")
    blocks = load(gpkg, "staging_blocks", "staging_blocks")
    orgs = load(gpkg, "staging_orgs", "staging_orgs")
    outlines = load(gpkg, "model_outlines", "model_outlines")
    in_db = load(gpkg, "outlines_in_db", "outlines_in_db")

    style_orgs(orgs)
    style_vineyards(vy, orgs)
    style_blocks(blocks, vy)
    outlines.renderer().setSymbol(QgsFillSymbol.createSimple(
        {"color": "#ffffff00", "outline_color": "#ffe600", "outline_width": "0.3", "outline_style": "dash"}))
    in_db.renderer().setSymbol(QgsFillSymbol.createSimple(
        {"color": "#ffffff00", "outline_color": "#bbbbbb", "outline_width": "0.2"}))
    for lyr in (outlines, in_db):
        lyr.setReadOnly(True)

    extra = []
    if snapshot:
        snap = load(snapshot, "blocks", "db_snapshot_blocks")
        snap.setReadOnly(True)
        snap.renderer().setSymbol(QgsFillSymbol.createSimple(
            {"color": "#ffffff22", "outline_color": "#ffffff", "outline_width": "0.3"}))
        extra.append(snap)

    folder = os.path.dirname(gpkg)
    parcels_path = os.path.join(folder, "staging_parcels.gpkg")
    possible_path = os.path.join(folder, "possible_vineyards_to_check.gpkg")
    parcels = load(parcels_path, "parcels", "staging_parcels") if os.path.exists(parcels_path) else None
    possible = load(possible_path, "possible_vineyards", "possible_vineyards") if os.path.exists(possible_path) else None
    if parcels:
        style_parcels(parcels)
    if possible:
        style_possible(possible)

    for lyr in (vy, blocks, orgs, outlines, in_db, parcels, possible):
        if lyr is None:
            continue
        msg = lyr.saveStyleToDatabase(lyr.name(), "staging form and colours", True, "")
        if msg:
            print(f"style {lyr.name()}: {msg}")

    group = project.layerTreeRoot().addGroup("New vineyard staging")
    root = project.layerTreeRoot()
    order = [blocks, vy, possible, parcels, outlines, in_db, *extra, orgs]
    for lyr in [l for l in order if l is not None]:
        group.addLayer(lyr)
        root.removeChildNode(root.findLayer(lyr.id()))
    qlr = os.path.splitext(gpkg)[0] + ".qlr"
    ok, err = QgsLayerDefinition.exportLayerDefinition(qlr, [group])
    if not ok:
        sys.exit(f"could not write {qlr}: {err}")
    print(f"→ {qlr}")
    app.exitQgis()


if __name__ == "__main__":
    main()

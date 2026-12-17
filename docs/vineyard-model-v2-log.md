# Vineyard Detection Model v2 — Process Log

A plain-language record of retraining the vineyard detection model on the
hand-traced AVA outlines. Newest entries at the bottom. Technical details
for each step are in the appendix.

## Why retrain

The current model ("0.773") was trained on rough vineyard outlines from the
Chehalem Mountains and Dundee Hills. Its edges come out loose, and every
outline needs hand-tightening in QGIS. Since then we have hand-traced exact
block boundaries for six AVAs across very different landscapes. A model
trained on those should draw tighter edges and handle more kinds of
countryside, which means less hand-correction for the rest of the valley.

## The six training AVAs

Eola-Amity Hills, McMinnville, Mt. Pisgah (Polk County), Van Duzer Corridor,
Lower Long Tom, Tualatin Hills.

Chehalem Mountains, Dundee Hills and Yamhill-Carlton are **left out**. Their
outlines have been cleaned up but are not yet to the same standard.

## Ground rules

- **Only the inside of the official AVA line counts.** Some blocks were
  traced outside the AVA lines, but not all of them, so the area outside is
  incomplete. Anything outside the line is marked "don't grade this" and the
  model is neither rewarded nor penalised there.
- **2022 photos for training.** The tracing was done on 2022 imagery, so
  training uses the same photos.
- **Fair testing.** The model is always graded on an AVA it never saw during
  training.

---

## 2026-10-15 — Photos downloaded

Downloaded the 2022 OSIP aerial photos (30 cm, colour + near-infrared) for
all six AVAs: 1,078 photo tiles, about 72 GB. Checked every tile opens, has
no black or missing areas, and that every part of every AVA is covered.
Result: complete coverage, no gaps. (Last time, download errors left
blacked-out holes in Eola-Amity and McMinnville.)

## 2026-10-15 — Training "flashcards" cut

Cut the photos into 73,678 small squares (256 × 256 pixels, about 78 m
across), each paired with an answer key from the hand tracing: vineyard,
not vineyard, or "outside the AVA, don't grade".

| AVA | Vineyard squares | Non-vineyard squares | …of which dense green (easily confused) |
|---|---|---|---|
| Eola-Amity Hills | 13,775 | 20,662 | 8,309 |
| Van Duzer Corridor | 4,440 | 6,660 | 1,430 |
| Tualatin Hills | 4,162 | 6,243 | 3,529 |
| McMinnville | 2,849 | 4,273 | 2,868 |
| Lower Long Tom | 2,265 | 3,397 | 2,454 |
| Mt. Pisgah | 1,981 | 2,971 | 1,474 |

Eola-Amity has far more vineyard than the others. During training each AVA
is drawn equally often so Eola doesn't dominate what the model learns.

Observation: photo brightness differs between AVAs (Eola-Amity and Van Duzer
are brighter than McMinnville and Lower Long Tom), likely different flight
days. The model is trained with random brightness/colour changes so it
doesn't depend on any one flight's look.

## 2026-10-15 — Test plan decided

Three candidate models will be compared:

- **A — Touch-up:** keep the current model, retrain only its final layers on
  the new outlines.
- **B — Fresh, cautious:** a new model taught only from the new outlines, with
  its general visual knowledge locked.
- **C — Fresh, fully adjustable:** like B, but slowly unlocking that general
  knowledge so it can adapt to vineyard photos. (This is what went wrong last
  time; it is only kept if it actually scores better.)

**Testing method: every AVA takes a turn as the test.** Each candidate is
trained six times, each time hiding a different AVA and grading on it. That
gives every candidate a score in every AVA. The current model is graded on
all six as the baseline to beat (it never saw any of them).

What gets measured:
- **Overlap (IoU):** how well predicted vineyard area matches the tracing.
- **Edge accuracy:** how closely predicted edges follow the traced edges.
- **Missed blocks** and **false alarms** (shapes drawn where there is no
  vineyard). These two are the best guide to how much QGIS clean-up is left.

## 2026-10-15 — Scoring tool and run plan

**Scoring tool built.** For one AVA it compares the model's map with the hand
tracing, inside the AVA line only, and reports overlap, edge accuracy at
1 m and 3 m, missed blocks and false alarms. It also saves the missed blocks
and false alarms as map layers to open in QGIS. A one-tile trial with the
current model on Mt. Pisgah showed edges matching within 3 m 72 % of the
time but within 1 m only 39 % — the loose-edge problem this retraining is
meant to fix.

**Keeping the test honest.** The hidden AVA plays no part in training at all,
not even in choosing which saved version of the model to keep. That choice
is made on a separate 10 % of photo tiles from the training AVAs.

**Running on an 8-GPU machine.** The 18 training runs are independent, so each
GPU runs one at a time from a shared queue: first the current model is
graded on all six AVAs, then candidate A on all six, then B, then C. This
costs the same GPU-hours as one GPU but finishes in about a day instead of
two to three. Re-running the same command after an interruption skips
anything already finished.

Candidate settings:

| | Starts from | Learning | Max rounds (epochs) | Stops early after no gain for |
|---|---|---|---|---|
| A | current model | final layers only, slow | 20 | 5 |
| B | general-purpose starting point | final layers only | 50 | 10 |
| C | general-purpose starting point | all layers, unlocked gradually from round 5 to 20 | 60 | 15 |

## 2026-10-16 — First full run on Lambda (rehearsal)

Ran on an 8-GPU Lambda machine (8× A100 40 GB). Photos were downloaded and
training squares re-cut on the machine itself rather than uploaded; a
300-square spot check showed them pixel-for-pixel identical to the Mac's.
The current model and candidate A finished on all six AVAs; B finished one
before the run was stopped (see next entry).

| AVA | Overlap: current → A | Edges within 1 m: current → A | Missed blocks: current → A | False alarms: current → A |
|---|---|---|---|---|
| Mt. Pisgah | 0.715 → 0.932 | 0.236 → 0.516 | 11 → 1 | 31 → 11 |
| Eola-Amity Hills | 0.739 → 0.900 | 0.234 → 0.606 | 107 → 53 | 268 → 73 |
| Lower Long Tom | 0.633 → 0.870 | 0.123 → 0.393 | 13 → 3 | 112 → 33 |
| McMinnville | 0.731 → 0.788 | 0.204 → 0.444 | 10 → 4 | 68 → 62 |
| Van Duzer | 0.593 → 0.753 | 0.072 → 0.253 | 24 → 1 | 227 → 106 |
| Tualatin Hills | 0.457 → 0.511 | 0.063 → 0.141 | 35 → 10 | 463 → 434 |

Even the simplest new candidate missed far fewer blocks (72 vs 200 of
1,798), drew edges about 2.5× more accurately, and produced 40 % fewer false
alarms. Tualatin Hills remains hard: hundreds of false-alarm shapes in its
large area of non-vineyard farmland and forest.

## 2026-10-16 — Labels switched to the database; run stopped

Comparing the training outlines with the production database showed two
AVAs had drifted. The database holds the latest QGIS edits:

- **McMinnville:** the database has 41 ha of vineyard missing from the
  training file. 34 ha of candidate A's McMinnville "false alarms" were
  these vineyards — the model was right and was marked down.
- **Tualatin Hills:** four vineyards (and one in McMinnville) are stored in
  the database as whole county tax lots rather than traced canopy.

Decision: **the database is the source of truth.** Labels are now a dated
snapshot of the database's traced blocks (2026-10-16, 1,824 blocks). The
five tax-lot polygons are left out of the labels and their areas are marked
"don't grade", like outside the AVA line. Those five vineyards should be
re-traced in the database separately.

The run was stopped so the full comparison can be redone on the corrected
labels. The results above are kept as a rehearsal; they show the method
works, but the final numbers will come from the rerun.

**Paused until the week of 2026-10-19.** To resume: start an 8-GPU instance
with the `ModelTrainingOutput` filesystem attached, run `lambda-prep.sh`
(downloads the photos and cuts the new training squares, ~1 hour), the smoke
test, then the full run.

## 2026-10-26 — Ready to rerun: labels re-checked, training squares re-cut

**Decisions.**
- **All three candidates stay in, including C.** The aim is the best model
  we can make, so the riskier fully-adjustable candidate still gets its
  chance. It is only kept if it actually wins.
- **Tualatin Hills false alarms are accepted for now.** Most are blueberry
  fields, which look a lot like vineyard rows from the air.
- **The five tax-lot vineyards stay ungraded** for this run.

**Labels re-checked.** A fresh export of the database matched the
2026-10-16 snapshot exactly: same 1,824 blocks, no shape changes. The
rerun uses that snapshot.

**Training squares re-cut from the database labels:** 73,178 squares,
compared with 73,678 from the old labels.

| AVA | Vineyard squares (old → new) | Non-vineyard squares |
|---|---|---|
| Eola-Amity Hills | 13,775 → 13,847 | 20,770 |
| Van Duzer Corridor | 4,440 → 4,514 | 6,771 |
| Tualatin Hills | 4,162 → 3,457 | 5,185 |
| McMinnville | 2,849 → 3,162 | 4,743 |
| Lower Long Tom | 2,265 → 2,267 | 3,400 |
| Mt. Pisgah | 1,981 → 2,025 | 3,037 |

McMinnville gained squares from the 41 ha of vineyard that had been missing.
Tualatin lost squares because its four tax-lot polygons are no longer
graded. The old-label squares were deleted from the Mac.

**Idea checked: an elevation floor.** Could we throw out anything predicted
below about 200 ft? Using each traced block's elevation:

| Cut-off | Traced vineyard averaging below the line |
|---|---|
| 150 ft | none, in any of the six AVAs |
| 200 ft | 105 ha in Van Duzer (21 % of its vineyard), 11 ha in Tualatin, under 1 ha elsewhere |
| 250 ft | 268 ha in Van Duzer, 101 ha in Eola-Amity, 67 ha in Tualatin, 27 ha in McMinnville |

So 200 ft would delete real vineyard. 150 ft is safe in these six AVAs, but
it is not yet known how many false alarms it would remove. Shelved for now.
It can be tested against the rerun's false-alarm map layers later, without
retraining.

## 2026-10-26 — Switched to the simplified comparison

The full comparison (every AVA taking a turn as the test, 18 training runs
on an 8-GPU machine) was estimated at about $550–600. That is too much for
this stage, so we are running the simplified version first proposed on
2026-10-15:

1. **Two AVAs are hidden together:** Van Duzer Corridor (hilly, windy) and
   Lower Long Tom (flat valley floor), covering both kinds of landscape.
2. **A, B and C are each trained once** on the other four AVAs (Eola-Amity,
   McMinnville, Mt. Pisgah, Tualatin Hills). C stays in: the aim is the best
   model we can make.
3. **All three, plus the current model, are graded** on Van Duzer and Lower
   Long Tom, and the best one wins.
4. **The winner is trained once on all six AVAs.** This is the new
   production model.

That is 4 training runs instead of 18, small enough for a single GPU
(1× A100 40 GB, $1.99/hr). The estimate is roughly $50–80 and 1.5–2 days,
to be firmed up from the rehearsal's job timings once the machine is
running.

**What we give up:** per-AVA scores for every AVA, and a winner chosen on
two test AVAs rather than six. The rehearsal already scored candidate A in
all six AVAs (on the old labels), which gives a reasonable picture in the
meantime. Testing the winner on every AVA can be added later if needed for
the write-up; it is skipped for now.

## 2026-10-26 — Simplified comparison results: C wins

Ran on a single A100 (Lambda, new filesystem `TrainingRun2`). Photos
downloaded and squares cut on the instance (73,178, identical to the Mac's),
GPU smoke test passed, then the four jobs ran back to back: 5:48–8:57 pm
PDT. Much faster than estimated: A and B took 32 minutes each, C 114
minutes. Total instance time about 4.2 hours, roughly $9.

Graded on Van Duzer Corridor and Lower Long Tom, which no candidate saw in
training:

| | Overlap (IoU) | Edges within 1 m | Edges within 3 m | Missed blocks | False alarms |
|---|---|---|---|---|---|
| Current model | 0.614 | 0.092 | 0.264 | 41 / 329 (67.5 ha) | 334 |
| A — touch-up | 0.822 | 0.315 | 0.554 | 4 / 329 (0.2 ha) | 120 |
| B — fresh, cautious | 0.815 | 0.334 | 0.577 | 4 / 329 (0.7 ha) | 139 |
| **C — fresh, fully adjustable** | **0.845** | **0.407** | **0.662** | 8 / 329 (8.6 ha) | **110** |

(Averages of the two AVAs; block counts and false alarms are totals.)

| | Van Duzer: IoU / edges 1 m / false alarms | Lower Long Tom: IoU / edges 1 m / false alarms |
|---|---|---|
| Current model | 0.595 / 0.062 / 222 | 0.633 / 0.123 / 112 |
| A | 0.785 / 0.278 / 82 | 0.858 / 0.351 / 38 |
| B | 0.789 / 0.313 / 86 | 0.841 / 0.354 / 53 |
| C | 0.803 / 0.365 / 84 | 0.887 / 0.450 / 26 |

**C is best on overlap, edges and false alarms in both AVAs.** Its edges are
about 30 % more accurate than A's at 1 m, and over four times the current
model's. Unlike last time, gradually unlocking the general visual
knowledge helped instead of causing forgetting: this time the labels are
exact, the unlocking is slow, and checkpoints are chosen on held-back
tiles.

**One weakness:** C missed 8 blocks to A's 4. Most of that is 3 blocks
(8.3 ha) in Van Duzer. These are saved as a map layer in
`runs/C-pair/van-duzer-corridor/score/` for a look in QGIS.

## 2026-10-26 — Final model training; whole-valley run scoped

**Final model.** C is being trained on all six AVAs (66,028 squares),
started 9:03 pm PDT. This is the production candidate. There is no AVA left
to test it on, so its quality is taken from the comparison above.

**Do 2024 photos work? Not yet.** C (the version that never saw Van Duzer)
was run on Van Duzer's 2024 photos and graded against the same tracing:

| Van Duzer | Overlap (IoU) | Edges within 1 m | Missed blocks | False alarms |
|---|---|---|---|---|
| 2022 photos | 0.803 | 0.365 | 3 (8.3 ha) | 84 (83 ha) |
| 2024 photos | 0.318 | 0.060 | 11 (43.9 ha) | 881 (858 ha) |

858 ha of false alarms is more than all of Van Duzer's traced vineyard
(494 ha), so this is not new plantings. The 2024 photos are processed very
differently: red, green and blue are about 40 levels brighter on average
(124 → 164 out of 255) and near-infrared slightly darker. The model has
only seen 2022's look. Using 2024 would need either colour-matching the
2024 photos to 2022, or adding 2024 photos to training. **The valley run
uses 2022.**

**Whole Willamette Valley, scoped.** The AVA covers 13,946 km², which is
9,980 photo tiles. Three filters were tested:

| Filter | Tiles removed | Known vineyard lost |
|---|---|---|
| Lowest ground above 1,500 ft (the highest valley vineyard block reaches 1,336 ft) | 37 | none |
| Already hand-traced (6 training AVAs + Chehalem, Dundee, Yamhill-Carlton) | 998 | — |
| Built-up: ≥ 30 % of the tile in lots under 1 acre (county parcel data) | 611 | 1 block, 0.6 ha |

That leaves **8,339 tiles**, 306 of them already downloaded. About 520 GB to
download, more than the instance's ~370 GB free, so it must run in batches
(download, predict, delete). Elevation removes little because the AVA
boundary already follows the foothills.

Estimate on the same 1× A100: downloading takes 3–4.5 hours at the state
server's good speed (up to ~22 hours at its worst), predicting about 4.6
hours, and the two can overlap. Roughly 6–24 hours, **$12–50**.

Needed before running: a batch script (download → predict → delete), and
joining polygons across tile edges. The current vectorizer works tile by
tile, so a vineyard crossing a tile edge would come out in two pieces.

## 2026-10-26 — Whole-valley run built, tested and queued

**Built.**
- `scripts/valley-tiles.py` picks the tiles: the 8,339 from the scoping
  above. It records each tile's measurements, so the cut-offs can be changed
  later without recomputing.
- `ml/predict-valley.py` works through them in batches of 300. It downloads
  the next batch while the GPU predicts the current one, and deletes each
  photo once it has been predicted, so at most about 60 GB of photos are on
  disk at a time. It then turns the predictions into outlines with the
  production clean-up and joins outlines across tile edges. If stopped, it
  carries on where it left off, retrying any tiles whose download failed.

**A bug found and fixed in testing.** The clean-up step that smooths
outlines (a 3 m "closing") treated everything beyond a tile's edge as
non-vineyard. It shaved about 3 m off every shape where it met the edge,
so the two halves of a vineyard crossing the edge never touched and could
not be joined. The valley run now extends each tile's map slightly past its
edges before cleaning up, then trims back. The existing per-tile vectorizer
and the scorer still have this small gap at tile seams. It makes little
difference to the scores, but production outlines have been ~3 m short
wherever they cross a tile edge.

**Tested** on a 2 × 2 square of tiles near the middle of the valley, using
C from the comparison: 66 known vineyard blocks, 16 of them crossing tile
edges.
- 60 of the 66 known blocks were found.
- All 16 edge-crossing blocks came out as a single outline each.
- 2 of the 33 outlines are not on a known block, so either new vineyard or
  false alarms.
- Re-running the same command skipped the finished tiles.

**Queued.** The valley run starts automatically when the final C training
finishes, using the final model and the 2022 photos. Results are copied
to `TrainingRun2/valley-2022/` as each batch finishes.

## 2026-10-27 — Whole-valley run finished

The run started at 10:22 pm PDT on 10-26 and finished at 3:20 am PDT, about
5 hours and roughly $10. A supervisor was watching it but never had to
restart anything.
- All 8,339 tiles were predicted, and every download succeeded.
- Each batch of 300 tiles took about 10 minutes to download and 7–8 to
  predict. Downloading was the slow step.

**Result.** The run produced `valley-vineyards-2022.gpkg`: 9,909 outlines
covering 18,538 ha. Of those, 9,864 outlines (18,525 ha) are inside the
Willamette Valley AVA. A copy is at
`data-pipeline/data/valley/valley-vineyards-2022.gpkg`, and another is in
`TrainingRun2/valley-2022/`.

| Outline size | Outlines | Hectares |
|---|---|---|
| 0.1–0.5 ha | 5,083 | 1,167 |
| 0.5–2 ha | 2,556 | 2,641 |
| 2–10 ha | 1,911 | 8,857 |
| over 10 ha | 359 | 5,874 |

**Not yet checked.** 18,538 ha is more than the valley's reported vineyard
acreage, and the tiles that were already fully traced were left out of the
run. So a large share of these outlines are probably other crops that look
like vineyard rows, such as blueberries, hazelnuts, nurseries and Christmas
trees. The run also included tiles that were only partly traced, so some
outlines repeat blocks already in the database. Next steps:
- remove outlines that overlap known blocks
- look at a sample of the remaining outlines by size band before anything
  goes into the database

---

## 2026-10-29 — Cleaned outlines turned into a naming layer

Hayden deleted the non-vineyards from `data/valley/valley-vineyards-2022.gpkg`
in QGIS (9,909 → 6,846 outlines). `data-pipeline/scripts/prepare-valley-blocks.py`
turns what's left into `data/Vineyards_W_Names/willamette_valley_2022-blocks-owners.gpkg`.
Its fields match the west AVAs' `*-blocks-owners` files, so it can be loaded the same way later.

- **Overlap with the database:** 801 outlines (1,945 ha) were at least 50 % inside existing
  `vineyard_blocks`, almost all 80 %+ (median 97 %). These were dropped to layer `dropped_overlap`.
  8 more were partly inside: the database part was cut off and the rest kept.
  6,045 blocks remain, with no overlap left.
- **AVA:** 5,865 are only in the Willamette Valley AVA; 164 sit in sub-AVAs (mostly edge tiles); 16 are outside it.
- **Naming help:** 35 blocks lie within 30 m of a database vineyard, and their names were pre-filled from it.
  301 have a winery, tasting-room or TTB-permit hint. 469 owner groups were formed.
- **Gap:** the parcel file has owner names for only 1,291 blocks. Marion (3,045
  blocks), Clackamas and Washington have no `ownername`, and Yamhill almost none.
- Re-running the script keeps names typed into the output (matched by `src_fid`).
  Outlines deleted from the output also stay deleted. A run takes about 9 minutes.

## 2026-11-02 — Chehalem Mountains, Dundee Hills and Yamhill-Carlton finished and scored

The whole-valley run skipped most of these three AVAs because they were counted
as already traced, so only about a third of each had run. This pass ran all 468
tiles touching them on a 1× A10 (no filesystem, since TrainingRun2's Arizona
region had no instances free). 0 downloads failed. Instance about 1¼ hours,
under $2; prediction took about 2.6 s a tile, against about 1.5 on the A100.

**Their blocks are not gold labels.** All of them carry `source_dataset = 'tax-lot'`
in the database, but at a median of about 1 ha they are the cleaned-up outlines
left out of training, not whole county lots. They are the comparison here, so
block counts are a fair test of the final model, which never trained on them.
Pixel and edge scores are held back by the looser outlines.

| AVA | IoU | Recall | Edge F1 @1 m | Edge F1 @3 m | Missed blocks | Unmatched outlines | Traced vs predicted |
|---|---|---|---|---|---|---|---|
| Chehalem Mountains | 0.787 | 0.951 | 0.363 | 0.643 | 60 of 990 (16 ha) | 280 of 913 (188 ha) | 1,168 vs 1,349 ha |
| Dundee Hills | 0.902 | 0.938 | 0.429 | 0.802 | 56 of 734 (30 ha) | 31 of 445 (12 ha) | 967 vs 953 ha |
| Yamhill-Carlton | 0.841 | 0.903 | 0.481 | 0.789 | 57 of 859 (83 ha) | 76 of 635 (52 ha) | 1,161 vs 1,135 ha |

**Output.** `scripts/sub-ava-review.py` writes
`data/valley/sub-ava-vineyards-2022.gpkg`: 1,892 outlines, 3,820 ha, kept apart
from the hand-cleaned valley layer. Each is marked by `status` (share inside
`vineyard_blocks`), `first_run` (centre in a tile the valley run already did) and
`ava`. 232 outlines (130 ha) are `new` and not `first_run`, so they have not been
looked at yet: 156 in Chehalem (88 ha), 25 in Dundee (10 ha), 39 in Yamhill-Carlton
(26 ha), 12 outside the three (7 ha). Most are small (177 under 0.5 ha); 17 are
2–10 ha. Whether they are missing vineyards or false alarms is not yet checked.
`first_run` outlines may repeat ones already deleted in the valley clean-up.

Maps and scores are in `data/sub-ava-2022/` on the Mac (510 MB, checksums verified).
The labels are in `data/BlocksDB-unseen-2026-11-02/`. Rerun with
`scripts/run-sub-avas.sh`.

## 2026-11-04 — Staging layer for naming and retracing

Hand-cleaning of the model outlines is finished. Naming and retracing now happen in
one new file, kept apart from both the model output and the database:
`data-pipeline/data/Vineyards_W_Names/new_vineyards_staging.gpkg`, added to a QGIS
project by dragging in `new_vineyards_staging.qlr`.

Built by `scripts/build-naming-staging.py` (refuses to overwrite an existing file) and
`scripts/style-naming-staging.py` (forms only; safe to re-run), against the DB snapshot
`data/BlocksDB-2026-11-04/`.

- Cleaned outlines: 1,873 valley + 1,617 sub-AVA. 2,099 are at least 50 % inside a DB
  block and left out (`outlines_in_db`); 1,391 are on the worklist (`model_outlines`).
- `staging_vineyards`: 754 sites, 8,167 model acres. A site is outlines within 50 m,
  except that two outlines with different known parcel owners are not joined directly.
- `staging_blocks`: empty; retraced blocks go here. `vineyard_id` fills in from the site
  under the new shape.
- `staging_orgs`: 820 dropdown rows: 342 DB orgs (177 carrying matched TTB permits),
  414 TTB `new`, 64 TTB `same_site`.
- Status: todo, named, owner_only, unknown, follow_up, road_check, not_vineyard.
  Confidence is separate for name and org: high, medium, low.
- Clues: 370 of 754 sites have an owner, org suggestion or neighbouring DB name; 224 have
  an owner. Marion, Clackamas, Washington and most Yamhill have no parcel owner names, and
  Google Places has not been run outside the six west AVAs.

Forms were tested without the QGIS interface on a scratch copy. The loader into the
database is not built.

Clues added the same day by `scripts/refresh-staging-hints.py`, which writes only two
read-only columns and keeps a dated backup: `county_owners` (Marion County's own public
parcel service, cached in `data/county-owners/`) and `google_places`. Clackamas says it does
not publish owner names online, Washington's public taxlot layers have no owner field, and
no public Yamhill service was found. Oregon water-right holders were tried and dropped.
Google Places for the sites needs an API key: `data/google-wineries/staging_sites_boundary.geojson`
is the sites plus 500 m (717 search areas, 1,434 calls at the 3 km radius, two place types).

2026-11-05: the first 26 traced polygons had been drawn into `staging_vineyards` instead of
`staging_blocks`, so each got a To do status and its own vineyard id.
`scripts/move-traced-to-blocks.py` moved them to `staging_blocks` (7 sites, 31.4 ac; two with
no overlap linked to the nearest site) and kept a backup. The style now saves new blocks
with no form pop-up, and the worklist rejects a new polygon (hard not-null on `site_id`).
The org field keeps only names that match the list: text that does not match saves as
blank, so a missing org is added as a `staging_orgs` row first.

## 2026-11-16 — Tracing totals, parcel links and the staging loader

Tracing status: 1,505 blocks traced on 587 worklist sites. Willamette Valley AVA total,
overlaps counted once: 15,960.8 ac in the database (16,202.1 before merging its 51
overlapping block pairs) + 6,601.3 ac new from staging = 22,562.1 ac. The 98 sites with
no traced block (855.5 ac of model outline) were split off into
`data/Vineyards_W_Names/possible_vineyards_to_check.gpkg` for checking another way.

Parcels (option B): migration `038_block_parcels_and_staging_loads.sql`, not yet applied.
- `block_parcels`: tax parcels under each block, worked out from geometry, ids only (no
  owner names, no parcel shapes), under a dated `parcel_releases` row
  (`reportall-2026-05`, from `data/Parcel_WIllamette.gpkg`). A parcel counts when it
  covers at least 1 % and 20 m² of the block.
- `staging_loads` + `staging_load_map`: every staging site, block and org mapped to the
  row it became, so a load can be traced or undone.
- `vineyard_blocks.name_source` also allows historical_map, google_maps, ttb_permit,
  own_knowledge and other.
- `scripts/compute-block-parcels.py` backfills existing blocks. Offline on the 2026-11-04
  snapshot: 5,474 links; 4,529 of 4,532 blocks are on a parcel, most on exactly one.

Naming layer: `scripts/build-staging-parcels.py` writes `staging_parcels.gpkg` (3,795
parcels near staging sites, blocks and possible vineyards). ReportAll has almost no
Marion owners, so Marion's are taken from the county's own service by tax lot (772 of
976). Clackamas and Washington still have no owner names. The .qlr now includes the
parcels (owner-name labels below 1:8,000) and the possible vineyards.

Loader: `scripts/load-staging-vineyards.py` — checks only by default, `--rehearse`
(loads in a transaction and rolls back), `--commit`, `--undo TAG`. Loads sites with
traced blocks whose status is not To do or Not a vineyard. Joins an existing database
vineyard only on an exact name match within 1 km. Rehearsed against production with
migration 038 inside a rolled-back transaction on a test copy: 4 vineyards created,
1 joined, 139 blocks (acres from the database trigger), 2 new orgs, 159 parcel links,
undo clean, production unchanged. Checks on the real file today: 489 sites still To do,
and blocks 370, 520 and 1495 point at sites no longer on the worklist (193, 235, 762).

**Applied 2026-11-16 (later that day):** migration 038 applied to production, and
`compute-block-parcels.py --commit` wrote 5,474 parcel links under release
`reportall-2026-05` (id 1). 4,529 of the 4,532 blocks that have a shape sit on at least
one parcel (median 1, max 6). The other 3 (7598 Foothills, 7719 and 7721 Knudsen) are
0-acre shapes, so they are left for the DB block cleanup. 157 blocks have no shape at all.
New staging loads now add their own parcel links when they are written.

**2026-11-17, Google Places search reworked:** `download-places-by-ava.py --staging` now builds
its area straight from the staging file (sites, traced blocks and possible vineyards, plus
500 m: 555 km²). It searches only the grid squares that touch that area, each with the
smallest circle that covers it, and splits a square into quarters whenever Google returns
a full 20. At the 5 km default that is 167 circles, or 334 first-pass searches, compared
with 1,434 before. A mock run with twice the real site density found every test point
in 660 searches. `--dry-run` counts the searches without calling Google, and `--max-calls`
(default 3000) stops a run before it goes over.

**2026-11-17, vineyard org and relationship:** two new staging fields, both on the site,
because the database keeps them on each vineyard. They are added by
`scripts/add-vineyard-org-fields.py` and styled by `style-naming-staging.py`.
- `vineyard_org_key` is the owner or parent company, picked from staging_orgs. Left blank,
  it means the same as the winery org. The 397 existing database `vineyard_org` names that
  aren't organizations were added to staging_orgs as `dbvo-` keys. 'Independent',
  'Unknown' and '??' were left out.
- `org_relationship` takes estate, independent, parent_company, leased or other. It goes to
  the new `vineyards.org_relationship` column (migration 039, not applied).

The loader writes `vineyards.vineyard_org` as text, either the vineyard org or the winery
org, and never makes an org row for it. A site that joins an existing vineyard keeps that
vineyard's values, with a warning if they differ. Rehearsed on production (039 plus 4 test
sites, rolled back): the values were right, the check constraint holds, and production was
unchanged.

Applied the same day. The fields were added to the real staging file (backup
`.backup-20261117-103856`) and the forms restyled. Migration 039 is live on production,
with `org_relationship` NULL on all 1,107 existing vineyards. Google Places ran with 409
searches and 0 smallest circles still full, and found 158 places in the area
(`data/google-wineries/staging_sites_places.geojson`). `refresh-staging-hints.py` then gave
174 sites Google hints (backup `.backup-20261117-104014`). Site 326 had lost its shape
between 5 and 16 November. It is a To do site with no hand work, so its shape was restored
from the 5 November backup, and the hints script now skips sites without a shape.

## 2026-11-18 — Whole-valley retrain on 2022 prepared

**Decisions (Hayden).** Retrain on 2022 photos only, using the database blocks plus the
hand-traced `staging_blocks`, which now cover the whole valley. The point is to see how
much the extra tracing helps, especially at telling vineyards from other crops. 2024 is
*not* added to training: blocks pulled or planted since 2022 would be wrong labels on 2024
photos, and comparing years is how pulled and planted blocks will be found. 2024 is
handled by colour-matching it to 2022 before prediction. Chehalem Mountains, Dundee Hills
and Yamhill-Carlton are now included.

**Labels:** `scripts/build-valley-labels.py` → `data/labels-valley-2022-2026-11-18/`
(read-only on the database; QGIS's GeoPackages are read from temporary copies).
- 4,527 database blocks + 1,515 staging blocks = 9,181 ha. The 5 whole-lot 'tax-lot' blocks
  in the six original AVAs stay ignored, as before. 5 invalid staging shapes were repaired.
  Staging and database overlap by only 2.6 ha.
- **A traced block is always vineyard, even inside an ignored area; only the ground around
  it is ignored.** Hayden spotted half of a block next to Amaterra (staging 441) inside a
  skipped built-up tile. A full check found 51 blocks partly or fully ignored:
  - 5 in skipped tiles
  - 19 under possible-vineyard outlines he has since traced (1042 at 5.7 ha and 836 at
    2.5 ha were wholly ignored)
  - 27 real blocks, about 45 ha, under the 5 whole tax lots: Loeza, Patton Valley,
    Cancilla, Roshni and Bednarik. This one goes back to the six-AVA runs, which ignored
    these blocks too.
  Rebuilt the same day. Tualatin Hills now has 338 ha of vineyard (was 300), and the whole
  tax lots now ignore only 0.1 km² (was 0.5).
- Inside a region, untraced ground counts as "not vineyard". Ignored instead: outside the
  valley AVA; a 3 m ring either side of the 2,600 other 'tax-lot' outlines (loose edges,
  mostly the three newly included AVAs, 7.0 km²); tiles the 2022 run skipped as built-up
  (943 km²) or high ground (56 km²), outside the nine traced AVAs, because only 6 traced
  blocks (1.7 ha) sit there; the 181 possible-vineyard outlines plus 10 m (4.3 km²).
- Regions: the nine traced AVAs, then the rest of the valley by county (9), then a held-out
  test area.
- **Test area "Test - Mt Angel-Monitor"**: a 12.5 km square (10×10 OSIP tiles) between
  Mt. Angel, Monitor and Woodburn, with 298 ha / 65 blocks of vineyard among nurseries,
  berries and hazelnuts. It was picked as the window with the most 2022 false alarms (461)
  that also holds 150–400 ha of traced vineyard. Van Duzer and Lower Long Tom stay held
  out as before, so the new model can be compared with C-pair.
- **Hard negatives:** 8,250 outlines from the 2022 valley run as it came off the model
  (`valley-vineyards-2022.gpkg original`) with at most 20 % on a label, 13,740 ha. Marion
  has 2,528 and Clackamas 1,694.

**Patch cutter** (`scripts/cut-patches-ava.py`):
- `--label-all` gives every region the same label file.
- `--hard-neg` cuts every non-overlapping window where false alarms cover at least 5 %,
  on top of the random negatives (kind `false_alarm`).
- `--stream YEAR` plans from the OSIP tile grid alone (same grid as `predict-valley.py`).
  It then downloads 40 tiles at a time, cuts them and deletes the photos. It can resume
  (`patches/<tile>/_meta.json`). Random negatives are sampled with a per-region probability
  set from the plan.
- `--tiles-dir` output is unchanged: on three Mt. Pisgah tiles, the old and new versions
  wrote byte-identical patches and manifests.
- A live test of `--stream` on 4 tiles in the test area downloaded, cut (74 false-alarm
  patches) and deleted cleanly.

**Training** (`ml/dataset.py`, `ml/train.py`):
- `--sensor-aug`: on half of the training patches, scales and offsets the raw bands before
  NDVI is computed. RGB gets one shared gain of 0.75–1.35 (±5 % per band) and an offset of
  ±10; NIR gets its own gain of 0.80–1.20 and offset of ±10. Only RGB was varied before,
  never NIR. On a real patch the RGB mean ranges 74–167, which covers 2024's 124 → 164 shift.
- `--balance-alpha`: a region's share of an epoch is proportional to its patch count to
  the power alpha. 0 is the old equal draw, which would massively repeat Linn's 15 blocks;
  0.5 is meant for the valley regions.
- Smoke test of one epoch with both options on CPU: ran clean.

**Lambda run set up** (`run-folds.py --plan valley`). Held out and graded: Van Duzer, Lower
Long Tom and the test area, all against the new labels.
- `C-pair-rescore`: the October C-pair checkpoint. It never saw any of the three regions.
  It is on TrainingRun2 only, and the job is skipped if the filesystem doesn't have it.
- `final-C-test-area`: the production model, on the test area only.
- `V-valley`: C's recipe with `--sensor-aug --balance-alpha 0.5`.
- `W-valley`: the same without `--sensor-aug`, to show what it costs on 2022.

Scripts:
- `scripts/lambda-push-valley.sh` sends code, labels, `plan.json` and final-C by tar over ssh.
- `scripts/lambda-prep-valley.sh` installs dependencies, downloads the graded regions'
  2022 photos and cuts the patches in 8 parallel shards (`--shard K/N`, then
  `--finish-only`).
- `scripts/lambda-run-valley.sh` runs prep and then all jobs unattended. It syncs to
  `<fs>/model-v3/`, its own folder so the v2 results stay as they are.
- The cutting plan is made on the Mac (`--plan-only`, about 1.5 h of CPU) and shipped, so
  the GPU instance doesn't pay for it.

Local end-to-end smoke test of the whole flow at miniature scale: 0.64 km² each of
Eola-Amity, Van Duzer, Lower Long Tom and the test area; plan, 2 shards, finish, graded
photos, `run-folds --plan valley --smoke`.

**Whole-valley cutting plan** (`data/patches-valley-2022/plan.json`, made on the Mac): 9,868
of the 9,980 OSIP tiles touch a region. **268,863 patches, about 88 GB**:
- 98,000 positive
- 128,000 random negative
- 43,000 false-alarm windows, 15,658 of them in Marion

The three graded regions take 27,000, which leaves about 242,000 to train on, 3.7× the
six-AVA set. In the county regions, false-alarm windows outnumber vineyard windows
(Marion 15,658 against 8,253). That is deliberate weight on the farm confusion, but if V/W
lose recall on the graded regions, this is the first thing to turn down (`--fa-min-pct`, or
sample the false alarms).

Estimate on 1× A100 40 GB ($1.99/h): cutting 2–3 h; each model about 11 min/epoch, so
roughly 5–6 h if it stops near epoch 30 as final-C did; grading under 1 h. About 14–16 h,
**about $30–35** for both V and W.

## 2026-11-18 — Valley run launched; empty tiles thinned

**Launched** at 22:11 UTC on TrainingRun2 (1× A100 40 GB, Arizona) in tmux
`valley`, log `~/valley.log`. The graded regions' 415 photos downloaded with
0 errors in about 28 minutes.

**The cut was far too slow.** After an hour, 8 shards × 3 download workers had
cut about 240 of 9,868 tiles, which works out to about 2 days of an idle GPU. The
state photo server (`imagery.oregonexplorer.info`) gave only about 9.4 MB/s in
total. One 256-pixel request took 57 seconds to render, so asking for small
windows instead of whole tiles would not help. The server is the bottleneck.

**Two-thirds of the tiles were nearly useless.** 6,695 of the 9,868 tiles hold no
block and no known false alarm. They are downloaded only for random negatives.
Outside the traced AVAs the negative sampling rate is 0.4–6 %, so each 67 MB
photo gave about 1–15 patches.

**Fix: `cut-patches-ava.py --neg-tile-keep 0.2`.**
- Of the tiles with no block and no false alarm, a fixed random fifth is kept.
  The choice is seeded by tile name.
- Each kept tile samples negatives at 5× the rate, so the expected number of
  negatives is unchanged.
- This applies only where every region on the tile samples negatives at
  10 % or less. Eola-Amity, Dundee, Chehalem, Yamhill-Carlton, the two graded
  AVAs and the test area keep every tile.
- Thinning is applied after sharding, so each shard keeps its own tiles and any
  photos it already downloaded.
- Result: **9,868 → 4,925 tiles**. Negatives still come from about 1,275 places
  across the valley.
- About 185 empty tiles were cut before the change. They stay in the patch set
  at the old rate, adding a few hundred extra negatives.

**Prep script safety.** `lambda-prep-valley.sh` now waits on each shard's
process and stops if any shard exits early. Before this, stopping the shards
would have let it build `manifest.json` and start training on a partial patch
set.

**Restarted** at 23:48 UTC with 4,870 tiles to go. Expect about 12 hours of
cutting at the server's current speed, then about 12 hours of training: results
roughly a day later, at about $30–35 more.

**2026-11-19: a server outage stalled the run.** All shards finished by about
13:30 UTC. Between 12:58 and 13:32 UTC the state server failed 1,012 downloads.
The prep script stopped as written ("re-run to retry"), and the instance sat
idle for about 6 hours until the run was restarted at 19:18 UTC. The retries
downloaded normally. `lambda-prep-valley.sh` now retries failed tiles itself:
up to 5 rounds, 10 minutes apart. New estimate: results around 11:00 UTC on
Nov 20, about 37 hours of instance time, roughly $50.

## 2026-11-20 — Whole-valley retrain results (V, W) and threshold sweep

**Run.** The cut finished at 23:59 UTC on Nov 19: 268,920 patches, 84 GB. The
mix was 93,677 positive, 77,980 negative, 54,093 hard negative and 43,170 false
alarm. A second round of server failures (126 tiles) was retried by hand, and
the rest were retried by the new automatic retry. Training: V ran all 60 epochs
in 524 minutes (best val IoU 0.899 at epoch 44). W early-stopped at epoch 39
(best 0.890 at epoch 24). Finished 14:46 UTC. Checkpoints are in
`TrainingRun2/model-v3/checkpoints`. Scores and outlines are in
`data/model-v3-runs` here; the sweep's probability maps are in
`TrainingRun2/model-v3/sweep`.

**Held-out scores at the 0.5 cutoff** (mean IoU over the three regions:
C-pair 0.627, V 0.735, W 0.753):

| Region | Model | IoU | Missed | False alarms |
|---|---|---|---|---|
| Test – Mt Angel-Monitor | final-C | 0.206 | 4 / 65 | 561 (1,136 ha) |
| | C-pair | 0.200 | 5 / 65 | 536 (1,197 ha) |
| | V | 0.542 | 28 / 65 | 90 (44 ha) |
| | W | 0.575 | 23 / 65 | 137 (67 ha) |
| Van Duzer Corridor | C-pair | 0.796 | 3 / 197 | 89 (85 ha) |
| | V | 0.835 | 13 / 197 | 19 (8 ha) |
| | W | 0.846 | 14 / 197 | 23 (8 ha) |
| Lower Long Tom | C-pair | 0.886 | 4 / 131 | 30 (10 ha) |
| | V | 0.829 | 12 / 131 | 7 (2 ha) |
| | W | 0.839 | 8 / 131 | 8 (2 ha) |

**What it shows.** The cleanup fixed farm-country false alarms (about 95 %
fewer hectares; test-area IoU 0.21 → 0.54–0.58). The new models are much more
cautious and miss many more blocks. Colour augmentation (V) costs a little on
2022 imagery against W.

**Threshold sweep** (cutoffs 0.25–0.5, `score-t*` folders):
- **Wine country:** the extra misses are under-confidence. At 0.3, W misses
  4 / 131 in Lower Long Tom (IoU 0.848, 5 ha of false alarms) and 9 / 197 in
  Van Duzer (IoU 0.851, 17 ha), which beats C-pair on both counts in Van Duzer.
- **Test area:** no cutoff recovers the misses. Even at 0.25, V misses 22 / 65
  and W 21 / 65. The model is confident these blocks are not vineyard. Next:
  look at the ~21 missed blocks (`*/test-mt-angel-monitor/score-t0.3/missed.geojson`)
  to tell model errors (look-alikes of the deleted false alarms) from label
  problems (loose tax-lot outlines, blocks pulled since 2022).

## 2026-11-23 — Southern Oregon 2022 run set up

Running the model over the whole Southern Oregon AVA (Rogue, Applegate, Umpqua, Elkton,
Red Hill) on the **2022** photos instead of the Willamette Valley on 2024. The 2022 photo
service covers the whole state with the same four bands, so the 2024 colour problem does not
apply. The risk is new ground: the model has never seen pear orchards, hemp/cannabis plots or
the drier Southern Oregon landscape, and nothing there is hand-traced, so the result can only
be reviewed by eye.

- **Model:** W-valley (best on 2022) at a **0.3 cutoff**, the setting that restored recall in
  wine country.
- **Tiles:** `valley-tiles.py` now takes any outline (`--valley`), and `--parcels ""` /
  `--traced ""` skip the built-up and already-traced tests (no parcel data or tracing down
  there). Southern Oregon: 5,865 tiles touch the AVA; 131 dropped whose lowest point is above
  **3,200 ft** (vineyards there reach ~2,800 ft; Medford sits at ~1,300 ft, so the valley's
  1,500 ft cut would drop most of the region) → **5,734 tiles**, ~300 GB of photos.
  Lower cut-offs: 2,800 ft → 5,613, 2,500 ft → 5,434, 2,000 ft → 4,871.
- **`predict-valley.py`** gained `--threshold` and `--name` (merged layer
  `<name>-<year>.gpkg`). One Applegate tile ran end to end on the Mac.
- **Lambda:** `scripts/lambda-push-southern-oregon.sh` → `lambda-run-southern-oregon.sh <fs>`
  on an instance with **TrainingRun2** attached (W-valley is only there). Retries the run up to
  5× with 10-min pauses for photo-server outages; output in `<fs>/southern-oregon-2022/`.
  Estimate ~4 h on an A100, ~5–7 h on an A10/RTX 6000 (the 2022 valley run did 8,339 tiles in
  ~5 h). Downloads already overlap prediction. Tested 2026-11-23: the state server spends
  ~8–10 s *rendering* each tile and only ~1.3 s sending it, so asking for compressed TIFFs
  (LZ77) doesn't help — the file came back bigger (77 vs 67 MB), with identical pixels.

## 2026-11-24 — Southern Oregon 2022 run finished

Ran on a 1× A100 (Arizona, TrainingRun2) from 11:30 pm to 6:38 am PST, about 7 h, roughly $14.
All 5,734 tiles done, no failed downloads, no restarts. Downloads set the pace (~22 min per
300 tiles); prediction took 7 min per batch. **1,889 outlines, 2,442 ha** (1,865 touch the
AVA), median 0.28 ha, 17 over 20 ha. Not reviewed yet — expect orchards and hemp among them.
Layer: `data-pipeline/data/southern-oregon/southern-oregon-vineyards-2022.gpkg` (also
TrainingRun2/southern-oregon-2022/, with the 5,734 probability maps, 1.5 GB).

## Appendix — technical details

**Imagery.** OSIP 2022 `_SL` ImageServer, 4-band RGBN, 0.3048 m, EPSG:32610,
4096 px tiles. Download extent = the six official AVA outlines
(`data/training/gold6-avas.geojson`, from `data/ava/oregon_avas.geojson`).
Tiles in `data-pipeline/data/osip-2022-gold6/`. `download-osip.py` was fixed
to select tiles by true geometry rather than bounding box (1,803 → 1,078
tiles).

**Labels.** Since 2026-10-16: `data-pipeline/data/BlocksDB-2026-10-16/`,
exported read-only from production `vineyard_blocks` by
`scripts/export-db-labels.py` — one `.gpkg` per AVA (every source except
`tax-lot`) plus `regions.geojson`, the graded area per AVA (official outline
minus tax-lot polygons: ids 7813, 7955, 9330, 9347 in Tualatin Hills, 9574 in
McMinnville). `regions.geojson` is passed as `--avas` to the cutter, predictor
and scorer. Clipped to the graded area at cut time; no inward erosion
(tracing was done on OSIP itself). The rehearsal run used the June files in
`data/BlocksUpdated/` (`Edited_Eola.gpkg`, `Edited_Mac.gpkg`,
`Edit_Mount_Pisgah.gpkg`, `Clipped_vanduzer.gpkg`,
`Lower_long_tom_edited.gpkg`, `clipped_tualatinHills.gpkg`).

**Lambda filesystem (`ModelTrainingOutput`).** `data-pipeline/` (code,
labels, 0.773 model), `rehearsal-old-labels/` (rehearsal results,
checkpoints, `results.md`), and `data-pipeline/data/patches-gold6-2022.tar`
(the rehearsal's training squares, built from the old labels — obsolete).

**Patches.** `scripts/cut-patches-ava.py` → `data-pipeline/data/patches-gold6-db-2022/`
(cut 2026-10-26 from `BlocksDB-2026-10-16`; the old-label `patches-gold6-2022/`
was deleted).
One `.npz` per patch (`img` uint8 4×256×256 RGBN, `mask` uint8 0/1/255),
grouped in one folder per tile (exFAT slows badly with tens of thousands of
files in one folder). Positives: ≥5 % vineyard of in-AVA pixels, stride 128.
Negatives: non-overlapping, 1.5 per positive per AVA, from every tile in the
AVA. "Hard negative" = mean NDVI ≥ 0.35. Patches must be ≥50 % inside the
AVA. `manifest.json` tags each patch with its AVA; `ava_stats.json` holds
per-AVA channel sums so normalisation is computed from training AVAs only.

**Training.** `ml/train.py --ava-patches-dir … --holdout-ava "<AVA>" --run-name …`.
U-Net ResNet34, 5 channels (RGBN + NDVI computed in the loader), Dice + Focal
loss, both ignoring mask value 255. AVA-balanced sampling by default.
Checkpoint selection on 10 % of training-AVA tiles (`--val-tile-frac`, fixed
seed, ~6,200 patches). Normalisation stats from the training AVAs, written to
`ml/checkpoints/<run>/stats.json`; candidate A uses the 0.773 model's own
`data/patches-osip-2022/stats.json` (`--stats`).

**Scoring.** `ml/score-ava.py` on `predict.py --avas … --ava … --prob-dtype uint8`
output. Threshold 0.5; block-level scores after the production clean-up
(fill holes, 3 m closing, 1,000 m² minimum). A traced block is "missed" if
under 50 % of it is predicted; a predicted shape is a "false alarm" if under
20 % of it is traced vineyard.

**Runs.** `ml/run-folds.py` — job queue over all GPUs (`nvidia-smi`), one job
per GPU, resumable (skips jobs whose scores are all written). `--plan pair`
(default since 2026-10-26): jobs `baseline-pair`, `A-pair`, `B-pair`, `C-pair`,
each holding out Van Duzer Corridor + Lower Long Tom (`train.py --holdout-ava`
twice) and scored on each. `--plan six`: the original leave-one-AVA-out.
`--final A|B|C`: trains that candidate on all six (`train.py --no-holdout`),
writes `final.json` with the best checkpoint. Output in
`data/model-v2-runs/<job>/` (`train.log`, plus `<ava>/score/` per graded AVA),
summary in `results.csv` / `results.md`.
`--smoke` runs every step with 3 batches and 1 tile. On macOS, dataloader
workers leave `torch_shm_manager` daemons that stop `train.py` exiting, so
local CPU runs use `--num-workers 0`.

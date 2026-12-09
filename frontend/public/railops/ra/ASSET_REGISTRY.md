# Asset registry

Generated from `assets/manifest.json` by `scripts/build_manifest.py` (do not edit by hand; the lead integration session owns it).
Classification axes are kept separate: **visual** approval, **approval digest** (approval.json vs exports), **mathematical verification** (dimension checks), **engineering** status and **empirical validation**. Software tests are listed per family in the manifest.

## Summary

* assets: 130 (cab_car 2, coach 2, equipment 5, locomotive 2, person 4, platform 1, signal 2, station 69, surroundings 20, track 1, turnout 3, yard 19)
* visual: AWAITING VISUAL REVIEW 113, FOUNDER APPROVED 13, GENERATED (no visual review requested) 3, IN PROGRESS (schematic) 1
* engineering: all PROVISIONAL; empirical validation: none validated
* consists: 5; GLB files not registered to an asset: 0

## Assets

| asset id | kind | visual | approval digest | dimension checks | engineering | empirical | LODs |
|---|---|---|---|---|---|---|---|
| go-transit.bilevel-cab-car | cab_car | FOUNDER APPROVED | MATCH | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.siemens-venture-cab-car | cab_car | FOUNDER APPROVED | MATCH | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go-transit.bilevel-coach | coach | FOUNDER APPROVED | MATCH | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.siemens-venture-coach | coach | FOUNDER APPROVED | MATCH | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| equipment.departure-board | equipment | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| equipment.pa-speaker | equipment | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| equipment.platform-display | equipment | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| equipment.staff-post | equipment | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| equipment.wayfinding-sign | equipment | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| go-transit.mp40ph-3c | locomotive | FOUNDER APPROVED | MATCH | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.siemens-scv42 | locomotive | FOUNDER APPROVED | MATCH | PASS (5/5 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| person.generic | person | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| person.generic-backpack | person | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| person.generic-suitcase | person | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| person.staff | person | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| platform.generic-side | platform | GENERATED (no visual review requested) | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 2 |
| signal.generic-dwarf-2 | signal | FOUNDER APPROVED | MATCH | PASS (2/2 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| signal.generic-mast-3 | signal | FOUNDER APPROVED | MATCH | PASS (2/2 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.acton | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.agincourt | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.ajax | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.aldershot | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.appleby | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.aurora | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.bloor | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.bowmanville | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.bradford | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.bramalea | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.brampton | station | FOUNDER APPROVED | MATCH | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.bronte | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.burlington | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.centennial | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.clarkson | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.cooksville | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.courtice | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.danforth | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.dixie | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.downsview-park | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.east-gwillimbury | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.eglinton | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.erindale | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.etobicoke-north | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.exhibition | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.georgetown | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.gormley | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.guelph-central | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.guildwood | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.kennedy | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.king-city | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.kipling | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.kitchener | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.langstaff | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.lisgar | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.long-branch | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.malton | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.maple | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.markham | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.meadowvale | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.milliken | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.milton | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.mimico | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.mount-joy | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.mount-pleasant | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.newmarket | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.oakville | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (8/8 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.old-cummer | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.old-elm | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.oriole | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.oshawa | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (8/8 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.pickering | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (5/5 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.port-credit | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.richmond-hill | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.rouge-hill | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.rutherford | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.scarborough | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.stouffville | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.streetsville | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.toronto-union.schematic | station | IN PROGRESS (schematic) | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| gta.unionville | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (6/6 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.weston | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| gta.whitby | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| terminal.generic-union-style | station | GENERATED (no visual review requested) | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| via-rail.brockville-station-generic | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.fallowfield-station-generic | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (5/5 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.ottawa-station-generic | station | FOUNDER APPROVED | MATCH | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.ottawa-station-generic-rev2 | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via-rail.smiths-falls-station-generic | station | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| surroundings.corridor.FF | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.corridor.OTT | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.corridor.SF | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.aldershot | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.bloor | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.bramalea | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.brampton | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.burlington | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.etobicoke-north | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.georgetown | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.guelph-central | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.guildwood | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.kitchener | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.malton | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.mount-pleasant | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.oakville | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.oshawa | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.pickering | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.gta.weston | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| surroundings.terminal.generic-union-style | surroundings | AWAITING VISUAL REVIEW | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| track.standard-ballasted | track | GENERATED (no visual review requested) | NO APPROVAL | NONE RECORDED | PROVISIONAL | NOT VALIDATED | 1 |
| track.turnout-up-no15-136-141lb-lh | turnout | FOUNDER APPROVED | MATCH | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| track.turnout-up-no20-136-141lb-lh | turnout | FOUNDER APPROVED | MATCH | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| track.turnout-up-no8-136lb-lh | turnout | FOUNDER APPROVED | MATCH | PASS (3/3 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.barrie-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (19/19 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.bathurst-north-yard | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (22/22 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.bradford-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (10/10 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.don-yard | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (31/31 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.georgetown-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (13/13 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.hamilton-go-centre-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (13/13 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.heritage-road-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (16/16 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.kitchener-park-street-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (7/7 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.kitchener-shirley-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (13/13 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.lakeshore-east-layover-planned | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (16/16 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.lewis-road-layover | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (13/13 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.milton-yard | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (31/31 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.richmond-hill-storage-planned | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (13/13 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.stouffville-yard | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (19/19 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.whitby-layover-yard | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (10/10 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.whitby-rmf | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (53/53 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| go.willowbrook-rmf | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (50/50 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| up.express-storage-track | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (4/4 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |
| via.toronto-maintenance-centre | yard | AWAITING VISUAL REVIEW | NO APPROVAL | PASS (46/46 dimension checks) | PROVISIONAL | NOT VALIDATED | 3 |

## Variants

| asset id | variant | files | status |
|---|---|---|---|
| via-rail.siemens-venture-coach | doors | 3 | AWAITING VISUAL REVIEW |
| via-rail.siemens-venture-cab-car | doors | 3 | AWAITING VISUAL REVIEW |
| go-transit.bilevel-coach | doors | 3 | AWAITING VISUAL REVIEW |

## Consists

| consist | vehicles | positioning |
|---|---|---|
| go-transit.mp40-10-bilevel | 3 | viewer/data/go-transit.mp40-10-bilevel.positioning.json |
| go-transit.mp40-12-bilevel | 3 | viewer/data/go-transit.mp40-12-bilevel.positioning.json |
| go-transit.mp40-bilevel-10 | 2 | viewer/data/go-transit.mp40-bilevel-10.positioning.json |
| via-rail.venture-standard-6-cab-leading | 3 | viewer/data/via-rail.venture-standard-6-cab-leading.positioning.json |
| via-rail.venture-standard-6 | 3 | viewer/data/via-rail.venture-standard-6.positioning.json |

## GLB files not registered to an asset

* none

## Open discrepancies

* **D-1** (Venture mass) Resolved for model inputs: coach 50.8 t and cab car 50,802 kg, both founder-confirmed (2026-12-06). The published trainset weight (524.9 t) is still not reproduced by them and is recorded, not used (see docs/INTEGRATION_REPORT.md, IR-V1).
* Other engineering discrepancies: `OPEN_ISSUES.md`, `VALIDATION.md`, `docs/GO_TRANSIT.md` (GO-1..GO-3).

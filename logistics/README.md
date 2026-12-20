# Logistics add-on (work in progress)

Add-on for this fork of Anno1800Calculator. The calculator's own code is not changed.

## Step 1: load your islands from a save (works now)

`tools/save_to_config.py` reads an Anno 1800 save (.a7s) and writes a config file for the
calculator's own **Import config**:

- every island you own (named with a region prefix: OW, NW, CT, AR, EN)
- houses per residence type and per population tier
- production buildings per type, with their average productivity
- trade-route flows in t/min, measured from each island's ship visit log
- your DLC settings, copied from a config you exported

```
python save_to_config.py "<path>\Autosave 945.a7s" <your_exported_config.json> calculator_import.json
```

Saves are in `Documents\Anno 1800\accounts\<id>\<profile>\`. Python 3, standard library only.
Import replaces the calculator's current data, so export a backup first.

## Save comparison (index.html → Planning → Save comparison)

Every save the planner reads is summarised (`compare.js`, a few KB each) and kept in the browser's
IndexedDB (`anno-snaps`, newest 200). The tab compares the current save with the last one, 20 min,
1 h or 2 h ago, any kept save, or an older autosave read on demand: residents, goods short, routes
that can't keep up, ship upkeep, goods that got better or worse with the reason, and the buildings,
routes, ships and Tobias contracts that changed.

## Modifiers (index.html → Economy → Modifiers)

`data/items.json` and `img/items/` come from `tools/build_items.py`, which reads the community
AssetViewer data (github.com/anno-mods/AssetViewer): 875 trade union, town hall, harbourmaster and
ship items with rarity, effects and the buildings they affect. `modifiers.js` works out each item's
gain on every island (productivity, extra goods, input swaps, workforce, needs it provides) and on
every route (speed, loading, slowdown when loaded), from the save's buildings and measured figures.
Which items you own comes from the save: SocketContainer/SocketItems on buildings and ships, and each island's AreaItemManager storage.

## Population (index.html → Planning → Population)

`population.js`: residents per tier from each island's houses (save: Residence7/ResidentCount), workforce
needed by every staffed building (calculator data × count from the save), islands linked by workforce
transfer balanced together (save: WorkforceTransferManager/linkedAreas). "What if" sliders add or
upgrade houses (residents per house measured on your islands), list the goods (needs × t/min per
resident) and the buildings to add at each good's main site. "Use as planning target" adds those goods
to the island's use, and every tab plans for it (stored in the browser as `anno-target`).

## Planned

- Ships tab: fleet, routes, round trips, capacity against the flow each route has to carry.
- Route suggestions: collector loops (sources to hub), distribution loops (hub to consumers), trunk lines between regions.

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

## Planned

- Ships tab: fleet, routes, round trips, capacity against the flow each route has to carry.
- Route suggestions: collector loops (sources to hub), distribution loops (hub to consumers), trunk lines between regions.

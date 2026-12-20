// Trade ship types: base figures from the game's assets.xml, checked against the in-game build cards
// (Vaidis's screenshots, 19/12/2026). Items fitted to a ship change speed and loading; for ships already
// sailing, the planner measures each ship's real round trip instead, so this table is only used to
// compare ship types that aren't on a route yet.
//   slots        cargo slots
//   t            tonnes per slot, with the "[Gameplay] Ship Capacity" mod (vanilla 50; Oil Tanker 400)
//   speed        ForwardSpeed (relative; turned into map units/min by calibrating against real routes)
//   loading      LoadingSpeedFactor (1 = normal; in-game "Loading Speed" %)
//   openSea      SessionTransferSpeedFactor: speed between regions (in-game "Open Sea Travel Speed")
//   fullFactor   CargoFullFactor: speed when fully loaded (1 = no slowdown)
//   upkeep       ShipMaintenance (in-game "Upkeep costs")
//   influence    as shown in-game for airships (half the file's InfluenceCostPoints); sea ships assumed halved too, to check
//   Atotolin has no ForwardSpeed in the file: 12 worked out from its card (19.2-36.0 kn)
//   air          flies straight lines
//   icon         game icon in logistics/img/ships (from the game files, via anno-mods/AssetViewer)
(function (root) {
    "use strict";
    const SHIPS = {
        100438: { name: "Schooner",      slots: 2, t: 50,  speed: 4.4, loading: 1,   openSea: 1,   fullFactor: 1,   upkeep: 15,   influence: 1,  air: false, icon: "icon_ship_schooner" },
        100441: { name: "Clipper",       slots: 4, t: 75,  speed: 5.5, loading: 1,   openSea: 1,   fullFactor: 1,   upkeep: 175,  influence: 2,  air: false, icon: "icon_ship_clipper" },
        103108: { name: "Clipper",       slots: 4, t: 75,  speed: 5.5, loading: 1,   openSea: 1,   fullFactor: 1,   upkeep: 175,  influence: 2,  air: false, icon: "icon_ship_clipper" },
        1010062:{ name: "Cargo Ship",    slots: 6, t: 100, speed: 5.2, loading: 1,   openSea: 1,   fullFactor: 0.8, upkeep: 500,  influence: 3,  air: false, icon: "icon_ship_collier" },
        132404: { name: "Great White",   slots: 6, t: 100, speed: 5.5, loading: 1,   openSea: 2,   fullFactor: 0.8, upkeep: 750,  influence: 6,  air: false, icon: "icon_ship_great_white" },
        118718: { name: "Great Eastern", slots: 8, t: 100, speed: 5.5, loading: 1,   openSea: 1,   fullFactor: 0.8, upkeep: 1000, influence: 10, air: false, icon: "icon_ship_great_eastern" },
        100853: { name: "Oil Tanker",    slots: 1, t: 500, speed: 4.5, loading: 1,   openSea: 1,   fullFactor: 0.8, upkeep: 500,  influence: 5,  air: false, oilOnly: true, icon: "icon_ship_oil_tanker" },
        1654:   { name: "Colibri",       slots: 2, t: 100, speed: 15,  loading: 0.2, openSea: 0.9, fullFactor: 0.4, upkeep: 975,  influence: 1,  air: true, icon: "icon_airship_cargo_small" },
        1655:   { name: "Alicanto",      slots: 3, t: 100, speed: 13,  loading: 0.2, openSea: 0.8, fullFactor: 1,   upkeep: 1300, influence: 1,  air: true, icon: "icon_airship" },
        1058:   { name: "Atotolin",      slots: 3, t: 100, speed: 12,  loading: 1.2, openSea: 1,   fullFactor: 0.6, upkeep: 900,  influence: 2,  air: true, icon: "icon_airship_artic" },
        1059:   { name: "Dtundtuncan",   slots: 5, t: 100, speed: 11,  loading: 0.5, openSea: 1.3, fullFactor: 0.7, upkeep: 1500, influence: 5,  air: true, icon: "icon_airship_cargo_medium_b" },
        1060:   { name: "Quetzalcoatl",  slots: 8, t: 100, speed: 10,  loading: 0.9, openSea: 1.7, fullFactor: 0.8, upkeep: 1800, influence: 9,  air: true, icon: "icon_airship_cargo_large_a" },
    };
    const api = { SHIPS };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoShips = api;
})(typeof window !== "undefined" ? window : globalThis);

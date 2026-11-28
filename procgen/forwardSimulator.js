/**
 * Forward simulator + target selector — substrate-neutral playthrough
 * walker over rules.json.
 *
 * Two entry points:
 *
 *   generateSphereLog(rulesDoc, opts) — runs the full walk from start
 *     to end, returning a sphere log as an array of JSONL-compatible
 *     entries. Used by the procgen pipeline (Phase 4) to embed a
 *     sphere log into rules.json.
 *
 *   pickNextTarget(model, state) — given current inventory + checked
 *     locations, returns one { region, location, item, accessRule }
 *     triple representing the next sensible thing to seek. Used by
 *     the playthrough visualizer (Phase 3) and the playback bot
 *     (Phase 5) when no sphere log is loaded.
 *
 * Both share the same accessibility primitives. There is exactly one
 * target-selection implementation; the visualizer / bot / sphere log
 * generator never re-implement it.
 *
 * Faithfulness target:
 *   - Integer-sphere contents MUST match Python's MultiWorld.get_spheres
 *     output exactly. "Integer sphere N's contents" = the set of
 *     locations whose pickups appear in fractional entries N.1, N.2, …
 *   - Fractional sphere ordering MAY differ — within an integer
 *     sphere we walk picks alphabetically rather than mirroring
 *     Python's emission order.
 *
 * Format conventions (matched against
 * exporter/sphere_logger.py output):
 *   - Leading metadata entry, then a `0` integer-header entry with
 *     the initial accessible-locations / accessible-regions sets.
 *   - One fractional entry per advancement-item pickup,
 *     `sphere_index = "N.M"`. Sphere boundaries are determined by
 *     get_spheres semantics: snapshot reachability at the start of
 *     a sphere, pick everything reachable then; locations that
 *     become reachable mid-sphere belong to the next sphere.
 *   - Filler items (location.item.advancement === false) are never
 *     emitted as sphere_locations — they're noted in
 *     `new_accessible_locations` deltas but otherwise ignored.
 *
 * See docs/json/developer/procgen/playback-and-debugging.md.
 */

import { evaluateRuleWithInventory, undeterminedRuleKinds } from './library.js';
import { additiveProgressionGains, isAdditiveProgressionCounter } from '../progressionMapping.js';

/**
 * generateSphereLog's refusal: some rule it had to evaluate is not
 * decidable from an inventory plus the regions reached so far (a game
 * helper, CanReachLocation, CanReachEntrance, a setting — see
 * evaluateRuleWithInventory). A log computed by treating those as false
 * would be silently too strict, so none is produced. `kinds` names the
 * undecided rule kinds; `endpoints` the exits/locations carrying them.
 * CanReachRegion is NOT refused: it is decided from the reached set, AP's
 * semantics (⚖ 2026-10-04) — see regionReachability.
 */
export class SphereLogNotEvaluableError extends Error {
    constructor(kinds, endpoints) {
        super(`generateSphereLog: not evaluable from an inventory: ${kinds.join(', ')} `
            + `(${endpoints.length} rule(s), e.g. ${endpoints.slice(0, 3).join('; ')})`);
        this.name = 'SphereLogNotEvaluableError';
        this.kinds = kinds;
        this.endpoints = endpoints;
    }
}

// CanReachRegion(X), decided the way AP's CollectionState.can_reach_region
// decides it: X is in the set of regions reached SO FAR. `reached` is the
// live set the region sweep is growing, so a rule that read `false` is
// re-read on the sweep's next pass and turns true once X is added — the
// sweep's fixed point is AP's. (The stateManager answers the same hook from
// its in-progress `knownReachableRegions`.) A region the rules do not
// define is `undefined` — refused by name, never guessed.
function regionReachability(model, reached) {
    return (regionName) => (model.regions.has(regionName) ? reached.has(regionName) : undefined);
}

// Decide one rule. `reached` is the region set CanReachRegion reads (see
// regionReachability). `undecided` (optional, Map<endpoint, {rule,
// inventory, reached}>) records the first time each endpoint's rule
// evaluated to `undefined`; the rule then counts as unsatisfied, the
// walkers' long-standing reading.
function decide(model, rule, inventory, reached, undecided, endpoint) {
    const verdict = evaluateRuleWithInventory(rule, inventory, model.playerId,
        regionReachability(model, reached), model.progressionMapping);
    if (verdict === undefined && undecided && !undecided.has(endpoint)) {
        undecided.set(endpoint, { rule, inventory: new Map(
            inventory instanceof Map ? inventory : [...inventory].map((n) => [n, 1])),
        reached: new Set(reached) });
    }
    return verdict === true;
}

const DEFAULT_PLAYER_ID = '1';

/**
 * Normalize a rules.json document into the shape the simulator
 * consumes. Decoupled from rules.json key churn — if the rules.json
 * shape changes, this function localizes the impact.
 *
 * Returns {
 *   playerId,
 *   regions: Map<regionName, {
 *     name,
 *     exits: [{ name, connected_region, access_rule }],
 *     locations: [{ name, item, access_rule }],
 *   }>,
 *   startRegions: [regionName, ...],
 *   locationIndex: Map<locationName, locationObject>,
 *   progressionMapping: rulesDoc.progression_mapping[playerId] | null,
 * }
 */
export function buildAccessibilityModel(rulesDoc, playerId = DEFAULT_PLAYER_ID) {
    if (!rulesDoc || typeof rulesDoc !== 'object') {
        throw new Error('buildAccessibilityModel: rulesDoc must be an object');
    }
    const regionsForPlayer = rulesDoc.regions?.[playerId];
    if (!regionsForPlayer || typeof regionsForPlayer !== 'object') {
        throw new Error(`buildAccessibilityModel: rulesDoc.regions[${playerId}] missing or not an object`);
    }
    const regions = new Map();
    const locationIndex = new Map();
    for (const [regionName, region] of Object.entries(regionsForPlayer)) {
        const normalized = {
            name: regionName,
            exits: Array.isArray(region.exits) ? region.exits.map(normalizeExit) : [],
            locations: Array.isArray(region.locations)
                ? region.locations.map(normalizeLocation)
                : [],
        };
        regions.set(regionName, normalized);
        for (const location of normalized.locations) {
            locationIndex.set(location.name, location);
        }
    }
    const startRegions = collectStartRegions(rulesDoc, playerId);
    const mapping = rulesDoc.progression_mapping?.[playerId];
    const progressionMapping = mapping && typeof mapping === 'object' && Object.keys(mapping).length > 0
        ? mapping : null;
    return { playerId, regions, startRegions, locationIndex, progressionMapping };
}

function normalizeExit(exit) {
    return {
        name: exit.name,
        connected_region: exit.connected_region,
        access_rule: exit.access_rule ?? { rule: 'True_' },
    };
}

function normalizeLocation(location) {
    return {
        name: location.name,
        item: location.item ?? null,
        access_rule: location.access_rule ?? { rule: 'True_' },
    };
}

function collectStartRegions(rulesDoc, playerId) {
    const startInfo = rulesDoc.start_regions?.[playerId];
    if (!startInfo) return [];
    if (Array.isArray(startInfo)) return startInfo.slice();
    // ⛓ sdc-tidy-4 item 5 — `.default` only, as the reachability engine reads it. `.available` is the exporter's
    // `can_start_at` list (objects `{name, type, …}`, not names): regions that COULD be chosen as a start, not
    // starts. Counting them would seed reachability past their entry rules.
    return Array.isArray(startInfo.default) ? Array.from(new Set(startInfo.default)) : [];
}

/**
 * Compute the set of regions currently reachable given an inventory.
 * Iteratively walks exits until no new region is added. An exit rule's
 * CanReachRegion reads the set as it grows, so the result is the fixed
 * point AP's update_reachable_regions reaches.
 */
export function computeReachableRegions(model, inventory, undecided = null) {
    const reachable = new Set(model.startRegions);
    let changed = true;
    while (changed) {
        changed = false;
        for (const regionName of [...reachable]) {
            const region = model.regions.get(regionName);
            if (!region) continue;
            for (const exit of region.exits) {
                if (reachable.has(exit.connected_region)) continue;
                if (!model.regions.has(exit.connected_region)) continue;
                if (decide(model, exit.access_rule, inventory, reachable, undecided, `exit ${regionName} -> ${exit.name}`)) {
                    reachable.add(exit.connected_region);
                    changed = true;
                }
            }
        }
    }
    return reachable;
}

/**
 * Compute the set of exit names currently TRAVERSABLE — an exit whose
 * parent region is reachable AND whose access_rule holds, decided by the
 * same `decide` the region sweep uses (CanReachRegion reads
 * `reachableRegions`). The entrance randomizer's `reach` hook needs this
 * set (procgenCore/entranceRandomizer.js: `{regions, exits}`).
 *
 * An UNDECIDED rule (evaluateRuleWithInventory → undefined: a game
 * helper, CanReachLocation, a setting) is NOT traversable — the walkers'
 * reading, and the conservative one for a shuffle: counting an exit the
 * evaluator cannot decide as open could let the randomizer hang the only
 * way on with a requirement nobody priced, and the layout would be
 * unbeatable; counting it shut can only cost a layout that would have
 * worked. Pass `undecided` (a Map, as for computeReachableRegions) to
 * see which exits were read that way.
 */
export function computeTraversableExits(model, inventory, reachableRegions = null, undecided = null) {
    const reach = reachableRegions ?? computeReachableRegions(model, inventory, undecided);
    const exits = new Set();
    for (const regionName of reach) {
        const region = model.regions.get(regionName);
        if (!region) continue;
        for (const exit of region.exits) {
            if (decide(model, exit.access_rule, inventory, reach, undecided, `exit ${regionName} -> ${exit.name}`)) {
                exits.add(exit.name);
            }
        }
    }
    return exits;
}

/**
 * Compute the set of location names currently accessible — i.e.,
 * located in a reachable region AND with their access_rule satisfied.
 */
export function computeAccessibleLocations(model, inventory, reachableRegions = null, undecided = null) {
    const reach = reachableRegions ?? computeReachableRegions(model, inventory, undecided);
    const locs = new Set();
    for (const regionName of reach) {
        const region = model.regions.get(regionName);
        if (!region) continue;
        for (const location of region.locations) {
            if (decide(model, location.access_rule, inventory, reach, undecided, `location ${location.name}`)) {
                locs.add(location.name);
            }
        }
    }
    return locs;
}

/**
 * Pick the next target the bot/visualizer should seek given current
 * state. Deterministic: returns the alphabetically-first
 * accessible-and-unchecked location, preferring advancement items.
 * Returns null if no progress is possible.
 *
 * `state` is { inventory: Set|Iterable, checkedLocations: Set|Iterable }.
 */
export function pickNextTarget(model, state) {
    const inventory = toSet(state?.inventory);
    const checked = toSet(state?.checkedLocations);

    const reachable = computeReachableRegions(model, inventory);
    const advancement = [];
    const filler = [];

    for (const regionName of reachable) {
        const region = model.regions.get(regionName);
        if (!region) continue;
        for (const location of region.locations) {
            if (checked.has(location.name)) continue;
            if (!decide(model, location.access_rule, inventory, reachable, null, null)) continue;
            const candidate = {
                region: regionName,
                location: location.name,
                item: location.item,
                accessRule: location.access_rule,
            };
            if (isAdvancement(location.item)) advancement.push(candidate);
            else filler.push(candidate);
        }
    }
    const pool = advancement.length > 0 ? advancement : filler;
    if (pool.length === 0) return null;
    pool.sort((a, b) => a.location.localeCompare(b.location));
    return pool[0];
}

// Normalize an inventory / checked-location argument into something
// the inventory rule context (library.js) and `.has()` both understand.
//
// A Map<name, count> passes through UNCHANGED. generateSphereLog below
// carries exactly that shape (counts must accumulate so `Has` with
// args.count > 1 evaluates correctly), and `new Set(map)` would build a
// set of [key, value] PAIRS — every `has(itemName)` would then be false
// and the caller would see "nothing is reachable" rather than an error.
// Callers holding counts (the atlas maze bot, any future count-gated
// world) can now hand pickNextTarget the same Map the sphere-log
// generator uses.
function toSet(value) {
    if (value instanceof Set || value instanceof Map) return value;
    if (value == null) return new Set();
    return new Set(value);
}

// Collect one item into the walk's Map<item, count> inventory, the way the
// app's inventory does (stateManager/core/inventoryManager.js) and AP's
// CollectionState.collect does: the item is counted under its own name (a
// PROGRESSIVE name is resolved when a rule reads it — inventoryRuleContext),
// and an ADDITIVE mapping's counter gains the item's value. The counter itself
// is never collected by name.
function collect(model, inventory, itemName) {
    if (isAdditiveProgressionCounter(model.progressionMapping, itemName)) return;
    inventory.set(itemName, (inventory.get(itemName) ?? 0) + 1);
    for (const [counterName, value] of additiveProgressionGains(model.progressionMapping, itemName)) {
        inventory.set(counterName, (inventory.get(counterName) ?? 0) + value);
    }
}

function isAdvancement(item) {
    if (!item) return false;
    // If absent default to true — better to walk a possibly-filler
    // location than to silently skip a real progression item.
    return item.advancement !== false;
}

/**
 * Walk a full playthrough and emit a sphere log. Output is an array
 * of plain objects — each one corresponds to a line in the JSONL
 * format. Caller stringifies as needed.
 *
 * `opts.metadata` is merged into the leading metadata entry. Common
 * fields: { seed, seed_name, event_locations, event_items }.
 *
 * ⛔ Throws SphereLogNotEvaluableError when any rule the walk evaluated
 * is undecidable from an inventory plus the regions reached so far (a game
 * helper, CanReachLocation, …): the log would otherwise be silently too
 * strict. Rules the walk never reaches do not count. CanReachRegion is
 * decided, not refused: within each sphere the region sweep runs to its
 * fixed point (CanReachRegion(X) true iff X is reached so far) before the
 * sphere's locations are collected — AP's semantics.
 */
export function generateSphereLog(rulesDoc, opts = {}) {
    const playerId = opts.playerId ?? DEFAULT_PLAYER_ID;
    const model = buildAccessibilityModel(rulesDoc, playerId);

    const entries = [];
    entries.push({
        type: 'metadata',
        seed: opts.metadata?.seed ?? rulesDoc.generation_seed ?? null,
        seed_name: opts.metadata?.seed_name ?? rulesDoc.seed_name ?? null,
        event_locations: opts.metadata?.event_locations ?? {},
        event_items: opts.metadata?.event_items ?? {},
    });

    // Seed inventory from rulesDoc.starting_items so accessibility on
    // sphere 0 reflects what the player actually starts with. Without
    // this, games that gate every exit on a starting item (e.g. apcalc,
    // which starts with four Buttons) compute zero reachable locations
    // and the loop terminates immediately, leaving the embedded sphere
    // log with only the metadata + an empty sphere "0" entry.
    const startingItems = rulesDoc.starting_items?.[String(playerId)] ?? [];
    // Map<item, count>, not Set — duplicate instances must accumulate
    // so count gates (Has with args.count > 1, emitted by sphere
    // growth for multi-instance pool items) evaluate correctly.
    const inventory = new Map();
    const startingItemCounts = {};
    for (const name of startingItems) {
        collect(model, inventory, name);
        startingItemCounts[name] = (startingItemCounts[name] ?? 0) + 1;
    }
    const checkedLocations = new Set();
    // Every rule the walk evaluated that an inventory cannot decide. Any at
    // all ⇒ the log below would be a guess (each counted as unsatisfied),
    // so the walk REFUSES rather than return it — see the end of this function.
    const undecided = new Map();

    const initialRegions = computeReachableRegions(model, inventory, undecided);
    const initialLocs = computeAccessibleLocations(model, inventory, initialRegions, undecided);

    entries.push({
        type: 'state_update',
        sphere_index: '0',
        player_data: {
            [playerId]: {
                new_inventory_details: {
                    base_items: { ...startingItemCounts },
                    resolved_items: { ...startingItemCounts },
                },
                new_accessible_locations: sortedArray(initialLocs),
                new_accessible_regions: sortedArray(initialRegions),
                sphere_locations: [],
            },
        },
    });

    let sphereIdx = 0;
    const SAFETY_BUDGET = 10000;
    let totalIters = 0;

    while (true) {
        if (++totalIters > SAFETY_BUDGET) {
            throw new Error('generateSphereLog: iteration budget exceeded; possible cycle');
        }

        // Snapshot accessibility at the sphere boundary. Locations
        // accessible NOW with advancement items are this sphere's
        // pick set. Locations that become accessible mid-sphere
        // (from a pickup's item) belong to the NEXT sphere.
        const boundaryRegions = computeReachableRegions(model, inventory, undecided);
        const boundaryLocs = computeAccessibleLocations(model, inventory, boundaryRegions, undecided);

        const spherePicks = [];
        for (const locationName of boundaryLocs) {
            if (checkedLocations.has(locationName)) continue;
            const location = model.locationIndex.get(locationName);
            if (!location) continue;
            if (!isAdvancement(location.item)) continue;
            spherePicks.push(location);
        }
        if (spherePicks.length === 0) break;

        spherePicks.sort((a, b) => a.name.localeCompare(b.name));

        let fractionalIdx = 0;
        for (const location of spherePicks) {
            fractionalIdx += 1;

            const beforeRegions = computeReachableRegions(model, inventory, undecided);
            const beforeLocs = computeAccessibleLocations(model, inventory, beforeRegions, undecided);

            checkedLocations.add(location.name);
            const itemName = location.item?.name;
            if (itemName) collect(model, inventory, itemName);

            const afterRegions = computeReachableRegions(model, inventory, undecided);
            const afterLocs = computeAccessibleLocations(model, inventory, afterRegions, undecided);

            const newRegions = sortedArray(diff(afterRegions, beforeRegions));
            const newLocs = sortedArray(filterSet(diff(afterLocs, beforeLocs), (n) => !checkedLocations.has(n)));

            const baseItems = itemName ? { [itemName]: 1 } : {};
            entries.push({
                type: 'state_update',
                sphere_index: `${sphereIdx}.${fractionalIdx}`,
                player_data: {
                    [playerId]: {
                        new_inventory_details: {
                            base_items: baseItems,
                            resolved_items: { ...baseItems },
                        },
                        new_accessible_locations: newLocs,
                        new_accessible_regions: newRegions,
                        sphere_locations: [location.name],
                    },
                },
            });
        }

        sphereIdx += 1;
    }

    if (undecided.size > 0) {
        const kinds = new Set();
        for (const { rule, inventory: held, reached } of undecided.values()) {
            for (const kind of undeterminedRuleKinds(rule, held, playerId, new Set(),
                regionReachability(model, reached), model.progressionMapping)) kinds.add(kind);
        }
        throw new SphereLogNotEvaluableError([...kinds].sort(), [...undecided.keys()].sort());
    }
    return entries;
}

function sortedArray(set) {
    return [...set].sort((a, b) => a.localeCompare(b));
}

function diff(a, b) {
    const out = new Set();
    for (const x of a) if (!b.has(x)) out.add(x);
    return out;
}

function filterSet(set, pred) {
    const out = new Set();
    for (const x of set) if (pred(x)) out.add(x);
    return out;
}

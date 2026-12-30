/**
 * menuRegion.js: is a region the game's MENU? The ONE predicate.
 *
 * ⚖ the maintainer 2026-12-30: only a region called "Menu" is a menu. A world may begin anywhere, and a start with
 * another name is a place of its game: the Menu panel lists no exits for it, "Skip the menu" does not leave it, and
 * leaving it in Loop mode costs mana like leaving any other region. It stays a START region everywhere else (where a
 * loop begins, where Restart goes, what is discovered).
 *
 * Where the name comes from: "Menu" is Archipelago's own default for a world's `origin_region_name`
 * (`worlds/AutoWorld.py`). Nothing in a rules.json says "this start is a menu", so the name is all there is to go by.
 * Whether the start has locations does NOT tell: some regions called "Menu" have them.
 */
export const MENU_REGION_NAME = 'Menu';

/** @param {string|null|undefined} name @returns {boolean} */
export const isMenuRegion = (name) => name === MENU_REGION_NAME;

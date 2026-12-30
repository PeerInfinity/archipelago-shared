/** The one predicate, and where its name comes from. */
import { describe, it, expect } from 'vitest';
import { MENU_REGION_NAME, isMenuRegion } from './menuRegion.js';

describe('menuRegion: only a region called "Menu" is a menu', () => {
  it('the name decides, exactly', () => {
    expect(isMenuRegion(MENU_REGION_NAME)).toBe(true);
    for (const other of ['Entry', 'menu', 'Menu ', 'Main Menu', '', null, undefined]) expect(isMenuRegion(other)).toBe(false);
  });
});

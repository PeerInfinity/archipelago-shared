/**
 * `shared/queueAnalysis` — the DISPLAY pricer.
 *
 * This module is what the Loops panel's queue analysis (`loopRenderer.js`'s
 * `analyzeQueue`) and the Loop Stats panel both price a queued action with.
 * `loopState._calculateActionCost` is what actually CHARGES; these rows cover
 * the one rule the two must agree about, ⚖ 2026-09-06 model (A): a `regionMove`
 * whose SOURCE is a start region is free, in BOTH the loaded-block branch and
 * the no-block fallback.
 *
 * ⚠ `isStartRegion` is duck-typed off the loop state, so the last row here is
 * the one that matters for old callers: a loop state that has never heard of the
 * rule must price a move exactly as before.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => ({ loaded: true, regionCost: 50, locationCost: 10 }));

vi.mock('../loops/index.js', () => ({
  getCostDataManager: () => ({
    isLoaded: () => store.loaded,
    getRegionCost: () => store.regionCost,
    getLocationCost: () => store.locationCost,
    getRegionXpEffect: () => 'cost',
  }),
}));

const { analyzeQueue, getBaseCost, calculateActionCost, BASE_COSTS } = await import('./queueAnalysis.js');
const {
  DEFAULT_EXPLORE_MULTIPLIER, DEFAULT_LOCATION_COST, DEFAULT_REGION_COST, START_REGION_MOVE_COST,
} = await import('./procgen/loopCostGenerator.js');
const { LoopState } = await import('../loops/loopState.js');

/** A loop state that knows the rule; 'Menu' is the start region, as in every preset. */
const loopStateWithRule = {
  isStartRegion: (region) => region === 'Menu',
  getRegionXP: () => ({ level: 0, xp: 0 }),
};

/** A loop state predating the rule — no `isStartRegion` at all. */
const loopStateWithoutRule = {
  getRegionXP: () => ({ level: 0, xp: 0 }),
};

const move = (sourceRegion) => ({
  type: 'regionMove', sourceRegion, destinationRegion: 'A', exitUsed: 'to_a',
});

describe('queueAnalysis — the start-region move is free by rule', () => {
  beforeEach(() => {
    store.loaded = true;
    store.regionCost = 50;
  });

  it('prices a move OUT of the start region at START_REGION_MOVE_COST even though the block says 50', () => {
    expect(store.regionCost).toBe(50);
    expect(getBaseCost(move('Menu'), loopStateWithRule)).toBe(START_REGION_MOVE_COST);
  });

  it('leaves a move out of a NON-start region priced by the block', () => {
    expect(getBaseCost(move('A'), loopStateWithRule)).toBe(50);
  });

  it('applies the rule in the NO-BLOCK fallback too', () => {
    store.loaded = false;
    expect(getBaseCost(move('Menu'), loopStateWithRule)).toBe(START_REGION_MOVE_COST);
    expect(getBaseCost(move('A'), loopStateWithRule)).toBe(BASE_COSTS.regionMove);
  });

  it('does NOT free an explore in the start region — the rule is about a regionMove only', () => {
    const explore = { type: 'customAction', actionName: 'explore', sourceRegion: 'Menu' };
    expect(getBaseCost(explore, loopStateWithRule)).toBe(100); // block's 50 × 2
  });

  it('does NOT free a location check in the start region', () => {
    const check = { type: 'locationCheck', locationName: 'Loc', sourceRegion: 'Menu' };
    expect(getBaseCost(check, loopStateWithRule)).toBe(10);
  });

  it('threads the loop state through calculateActionCost, so the queue readout shows 0', () => {
    const free = calculateActionCost(move('Menu'), loopStateWithRule);
    expect(free.baseCost).toBe(START_REGION_MOVE_COST);
    expect(free.finalCost).toBe(START_REGION_MOVE_COST);
    const paid = calculateActionCost(move('A'), loopStateWithRule);
    expect(paid.finalCost).toBe(50);
  });

  it('prices exactly as before for a loop state that has no isStartRegion', () => {
    expect(getBaseCost(move('Menu'), loopStateWithoutRule)).toBe(50);
    expect(getBaseCost(move('Menu'), undefined)).toBe(50);
  });
});

/**
 * ⚖ user 2026-09-07: *"I also want to update the 100 location cost."*
 *
 * ⛔ THE DEFECT THIS PINS. `BASE_COSTS` typed `locationCheck: 100` while the
 * runtime has charged `DEFAULT_LOCATION_COST` = 10 since L2 — measured on a
 * world with no block: the panel displayed 100 for a check the queue billed 10.
 * L2 moved the CHARGING copy and this DISPLAY copy typed its own number, so
 * nothing could see them disagree. The parity row below is the one that can.
 */
describe('queueAnalysis — the no-block table is the charging fallback\'s constants', () => {
  beforeEach(() => { store.loaded = false; });

  it('BASE_COSTS names the exported constants', () => {
    expect(BASE_COSTS).toEqual({
      customAction: DEFAULT_REGION_COST,
      locationCheck: DEFAULT_LOCATION_COST,
      regionMove: DEFAULT_REGION_COST,
    });
    // The real datum, not the constant reading itself: a check falls back to 10.
    expect(BASE_COSTS.locationCheck).toBe(10);
  });

  it('displays EXACTLY what loopState charges when no block is loaded', () => {
    const ls = new LoopState();
    const stub = {
      isStartRegion: () => false,
      getRegionXP: () => ({ level: 0, xp: 0, xpForNextLevel: 100 }),
    };
    ls.gameState = { ...stub, getState: () => stub };
    const actions = [
      { type: 'regionMove', sourceRegion: 'A', destinationRegion: 'B' },
      { type: 'locationCheck', sourceRegion: 'A', locationName: 'Loc' },
      { type: 'customAction', sourceRegion: 'A', actionName: 'explore' },
    ];
    for (const action of actions) {
      expect(ls.costDataManager?.isLoaded?.()).toBeFalsy();
      expect(getBaseCost(action, ls)).toBe(ls._calculateActionCost(action));
    }
  });

  it('prices explore off the block by DEFAULT_EXPLORE_MULTIPLIER, not a typed 2', () => {
    store.loaded = true;
    store.regionCost = 21;
    expect(getBaseCost({ type: 'customAction', sourceRegion: 'A' }, null))
      .toBe(21 * DEFAULT_EXPLORE_MULTIPLIER);
  });
});

describe('queueAnalysis — a step between two parts of one level', () => {
    const step = { type: 'regionMove', sourceRegion: 'L__a', destinationRegion: 'L__b' };
    const loopState = { isInnerMove: (a) => a?.destinationRegion === 'L__b', getRegionXP: () => ({ level: 3 }) };

    it('costs nothing', () => {
        expect(getBaseCost(step, loopState)).toBe(0);
        expect(calculateActionCost(step, loopState).finalCost).toBe(0);
    });

    it('any other move is priced as without levels', () => {
        const out = { ...step, destinationRegion: 'X' };
        expect(getBaseCost(out, loopState)).toBe(getBaseCost(out, {}));
        expect(getBaseCost(out, loopState)).toBeGreaterThan(0);
    });
});

describe('queueAnalysis — a block that plays a measured recording', () => {
  const act = (visit, cost, more = {}) => ({ type: 'x', visit, cost, ...more });
  const run = (queue) => {
    const visits = { r: { net: -34 }, gain: { net: 10 } };
    return analyzeQueue(queue, {
      getRegionXP: () => ({ level: 0 }), hasNoPrice: (a) => a.unknown === true, walkPrices: () => (a) => ({ base: a.cost, cost: a.cost }),
      recordedVisits: () => (a) => visits[a?.visit] ?? null,
    }, { maxMana: 100 });
  };
  const left = (a) => a.entries.map((e) => `${e.costLeftOut ? '<' : ''}${e.manaAfterAction}`);

  it('keeps its listed prices, and behind its last row everything goes on from what it did', () => {
    const a = run([act('', 6), act('r', 20), act('r', 30), act('', 16)]);
    expect([a.entries.map((e) => e.finalCost), left(a), a.totalCost, a.finalMana]).toEqual([[6, 20, 30, 16], ['94', '74', '60', '44'], 56, 44]);
    expect(a.entries[3].manaBeforeAction).toBe(60);
  });
  it('one that wins mana, as the last block', () => {
    const a = run([act('', 6), act('gain', 20)]);
    expect([left(a), a.totalCost, a.finalMana]).toEqual([['94', '104'], -4, 104]);
  });
  it('two of them, one behind the other', () => expect(left(run([act('r', 5), act('gain', 5), act('gain', 5)]))).toEqual(['66', '61', '76']));
  it('an Explore without a price inside it: "<" only on its own rows, for its cost is measured with it', () => {
    const a = run([act('r', 0, { unknown: true }), act('r', 9), act('r', 9), act('', 1)]);
    expect([left(a), a.costLeftOut]).toEqual([['100', '<91', '66', '65'], false]);
    expect(run([act('r', 9), act('r', 0, { unknown: true })]).costLeftOut).toBe(false);
  });
  it('one before it stays left out', () => {
    const a = run([act('', 0, { unknown: true }), act('r', 9), act('', 1)]);
    expect([left(a), a.costLeftOut]).toEqual([['100', '<66', '<65'], true]);
  });
});

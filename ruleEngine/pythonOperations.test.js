/**
 * Three Python operations exported helpers use: looping over a dict (its keys, in insertion
 * order), `list + list`, and `state.prog_items[player][item]` (how many are held, 0 for none).
 * Where the rules data cannot vouch for Python's answer, the rule stays undetermined.
 *
 * Evaluated through the real createSnapshotInterface.
 */

import { describe, it, expect } from 'vitest';
import { evaluateRule } from '../ruleEngine.js';
import { createSnapshotInterface } from '../snapshotInterface.js';

const constant = (value) => ({ type: 'constant', value });
const name = (n) => ({ type: 'name', name: n });
const plus = (left, right) => ({ type: 'binary_op', left, op: '+', right });
const block = (...statements) => ({ type: 'block', statements });
const assign = (n, value) => ({ type: 'assign', name: n, value });
const ret = (value) => ({ type: 'return', value });
const forIter = (iterable, body, loop = { var: 'x' }) => ({ type: 'for_iter', iterable, body, ...loop });

function ctx({ inventory = {}, prog_items } = {}) {
  return createSnapshotInterface({ inventory, prog_items, player: { id: 1 } }, { game_name: 'Test Game', helpers: { 1: {} } });
}
const run = (rule, state) => evaluateRule(rule, ctx(state));

/** The values a loop visits, as a list. */
const visited = (iterable, loop) => block(
  assign('seen', { type: 'list', value: [] }),
  forIter(iterable, [{ type: 'aug_assign', target: 'seen', op: '+', value: { type: 'list', value: [name('x')] } }], loop),
  ret(name('seen')),
);
const comprehension = (iterable) => ({
  type: 'generator_expression',
  element: name('x'),
  comprehension: { target: name('x'), iterator: iterable, conditions: [] },
});

describe('looping over a dict', () => {
  it('visits the keys, in insertion order', () => {
    expect(run(visited(constant({ zebra: 1, apple: [2], mango: null })))).toEqual(['zebra', 'apple', 'mango']);
  });

  it('an empty dict: no turns, and the statements after the loop answer', () => {
    expect(run(visited(constant({})))).toEqual([]);
  });

  it('a return inside the loop ends it at the first matching key', () => {
    const rule = block(
      forIter(constant({ Shield: 0, Sword: 0 }), [
        { type: 'if_statement', test: { type: 'item_check', item: name('x') }, body: [ret(name('x'))] },
      ]),
      ret(constant('none')),
    );
    expect(run(rule, { inventory: { Sword: 1 } })).toBe('Sword');
    expect(run(rule)).toBe('none');
  });

  it('a comprehension visits the same keys', () => {
    expect(run(comprehension(constant({ zebra: 1, apple: 2 })))).toEqual(['zebra', 'apple']);
  });

  it('a key that may not have been a string: undetermined (its type and its place are lost)', () => {
    for (const key of ['2', '-1', '1.5', 'true', 'false', 'null']) {
      expect(run(visited(constant({ apple: 1, [key]: 1 }))), key).toBeUndefined();
    }
  });

  it('an object that is not a Python dict (an engine marker): undetermined', () => {
    expect(run(visited(constant({ __regionRef: 'Cave' })))).toBeUndefined();
  });

  it('unpacking the keys: undetermined', () => {
    expect(run(visited(constant({ ab: 1 }), { vars: ['x', 'y'] }))).toBeUndefined();
  });

  it('a list is unchanged', () => {
    expect(run(visited(constant(['b', 'a'])))).toEqual(['b', 'a']);
  });
});

describe('list + list', () => {
  it('joins them in order into a new list', () => {
    const left = ['a', 'b'];
    const right = ['c'];
    expect(run(plus(constant(left), constant(right)))).toEqual(['a', 'b', 'c']);
    expect([left, right]).toEqual([['a', 'b'], ['c']]);
  });

  it('a variable holding one of the lists keeps its own value', () => {
    const rule = block(assign('s', constant(['a'])), assign('t', plus(name('s'), constant(['b']))), ret(name('s')));
    expect(run(rule)).toEqual(['a']);
  });

  it('the joined list works where a list does', () => {
    const rule = { type: 'state_method', method: 'has_all', args: [plus(constant(['Sword']), constant(['Shield']))] };
    expect(run(rule, { inventory: { Sword: 1, Shield: 1 } })).toBe(true);
    expect(run(rule, { inventory: { Sword: 1 } })).toBe(false);
  });

  it('the Rule Builder form', () => {
    const rule = { rule: 'Arithmetic', args: { left: constant(['a']), op: '+', right: constant(['b']) } };
    expect(run(rule)).toEqual(['a', 'b']);
  });

  it('+= on a list, in both statement forms, leaves the rule data alone', () => {
    const start = ['a'];
    const aug = { type: 'aug_assign', target: 's', op: '+', value: constant(['b']) };
    const assigned = { ...assign('s', constant(['b'])), op: '+=' };
    for (const statement of [aug, assigned]) {
      expect(run(block(assign('s', constant(start)), statement, ret(name('s'))))).toEqual(['a', 'b']);
    }
    expect(start).toEqual(['a']);
  });

  it('numbers and strings are unchanged', () => {
    expect(run(plus(constant(1), constant(2)))).toBe(3);
    expect(run(plus(constant('a'), constant('b')))).toBe('ab');
  });
});

describe('state.prog_items[player][item]', () => {
  const read = (player, item) => ({
    type: 'subscript',
    value: { type: 'subscript', value: { type: 'attribute', object: name('state'), attr: 'prog_items' }, index: constant(player) },
    index: constant(item),
  });
  const state = { inventory: { Sword: 2 }, prog_items: { 1: { coins: 5 }, 2: { gems: 9 } } };

  it('an item: how many are held', () => {
    expect(run(read(1, 'Sword'), state)).toBe(2);
  });

  it('a counter the game keeps there: its value', () => {
    expect(run(read(1, 'coins'), state)).toBe(5);
  });

  it('a counter below zero: its value (an item count stops at 0)', () => {
    expect(run(read(1, 'coins'), { prog_items: { 1: { coins: -3 } } })).toBe(-3);
  });

  it('nothing held: 0, also for a name every object has', () => {
    expect(run(read(1, 'Shield'), state)).toBe(0);
    expect(run(read(1, 'constructor'), state)).toBe(0);
  });

  it('another player: never this player\'s items', () => {
    expect(run(read(2, 'Sword'), state)).toBeUndefined();
    expect(run(read(3, 'Sword'), state)).toBeUndefined();
  });

  it('looping over the counter: undetermined (the page lists only part of it)', () => {
    expect(run(visited(read(1, 'x').value), state)).toBeUndefined();
  });

  it('without the counter in the state: undetermined', () => {
    expect(run(read(1, 'Sword'), { inventory: { Sword: 2 } })).toBeUndefined();
    expect(run(read(1, 'Sword'), { inventory: { Sword: 2 }, prog_items: {} })).toBeUndefined();
  });

  it('a dict of the rule\'s own with a missing key is unchanged', () => {
    expect(run({ type: 'subscript', value: constant({ a: 1 }), index: constant('b') }, state)).toBeUndefined();
  });
});

/**
 * The filter of a comprehension: `[x for x in xs if cond]`. The exporter writes it as one
 * `condition` (several `if`s arrive joined in an `and`); other producers write a `conditions`
 * list. An element whose filter is undetermined leaves the whole list undetermined, so nothing
 * counts it as present or as absent.
 *
 * Evaluated through the real createSnapshotInterface.
 */

import { describe, it, expect } from 'vitest';
import { evaluateRule } from '../ruleEngine.js';
import { createSnapshotInterface } from '../snapshotInterface.js';

const constant = (value) => ({ type: 'constant', value });
const name = (n) => ({ type: 'name', name: n });
const list = (...values) => ({ type: 'list', value: values.map(constant) });
const held = { type: 'item_check', item: name('x') };
const not = (n) => ({ type: 'compare', left: name('x'), op: '!=', right: constant(n) });
const unknown = { type: 'no_such_kind' };

const comprehension = (filter, { type = 'generator_expression', iterator = list('A', 'B', 'C') } = {}) => ({
  type,
  element: name('x'),
  comprehension: { type: 'comprehension_details', target: name('x'), iterator, ...filter },
});
const len = (value) => ({ type: 'helper', name: 'len', args: [value] });

function run(rule, inventory = {}, helpers = {}) {
  return evaluateRule(rule, createSnapshotInterface(
    { inventory, player: { id: 1 } },
    { game_name: 'Test Game', helpers: { 1: helpers } },
  ));
}

describe('which elements the filter keeps', () => {
  const inventory = { A: 1, C: 1 };

  it('reads the single form the exporter writes', () => {
    expect(run(comprehension({ condition: held }), inventory)).toEqual(['A', 'C']);
    expect(run(comprehension({ condition: held }))).toEqual([]);
  });

  it('reads the list form; every entry has to pass', () => {
    expect(run(comprehension({ conditions: [held] }), inventory)).toEqual(['A', 'C']);
    expect(run(comprehension({ conditions: [held, not('A')] }), inventory)).toEqual(['C']);
  });

  it('with both forms present, both have to pass', () => {
    expect(run(comprehension({ condition: held, conditions: [not('A')] }), inventory)).toEqual(['C']);
    expect(run(comprehension({ condition: not('A'), conditions: [held] }), inventory)).toEqual(['C']);
    expect(run(comprehension({ condition: held, conditions: [] }), inventory)).toEqual(['A', 'C']);
  });

  it.each([
    ['absent', {}],
    ['an empty list', { conditions: [] }],
    ['null', { condition: null, conditions: null }],
  ])('no filter (%s) keeps every element', (_label, filter) => {
    expect(run(comprehension(filter))).toEqual(['A', 'B', 'C']);
  });

  it('a set comprehension filters the same way', () => {
    const iterator = list('A', 'B', 'A', 'C');
    expect(run(comprehension({ condition: held }, { type: 'set_comprehension', iterator }), inventory)).toEqual(['A', 'C']);
  });

  it('a nested comprehension filters on its own loop variable and the outer one', () => {
    const inner = {
      type: 'generator_expression',
      element: { type: 'binary_op', left: name('x'), op: '+', right: name('y') },
      comprehension: {
        target: name('y'), iterator: list('A', 'B'), condition: { type: 'compare', left: name('y'), op: '!=', right: name('x') },
      },
    };
    const outer = { ...comprehension({ condition: not('C') }), element: inner };
    expect(run(outer)).toEqual([['AB'], ['BA']]);
  });
});

describe('a filter that gives a number', () => {
  const count = { type: 'state_method', method: 'count', args: [name('x')] };

  it('keeps the element for any number but 0, as Python does', () => {
    expect(run(comprehension({ condition: count }), { A: 3, B: 1 })).toEqual(['A', 'B']);
    expect(run(comprehension({ conditions: [count] }), { A: 3, B: 1 })).toEqual(['A', 'B']);
  });
});

describe('an undetermined filter', () => {
  it.each([['single', { condition: unknown }], ['list', { conditions: [unknown] }]])(
    'leaves the list, its set and its length undetermined (%s form)',
    (_label, filter) => {
      expect(run(comprehension(filter))).toBeUndefined();
      expect(run(comprehension(filter, { type: 'set_comprehension' }))).toBeUndefined();
      expect(run(len(comprehension(filter)))).toBeUndefined();
    },
  );

  it('for one element is enough', () => {
    const onlyB = { type: 'conditional', test: not('B'), if_true: constant(true), if_false: unknown };
    expect(run(len(comprehension({ condition: onlyB })))).toBeUndefined();
  });

  it('does not matter where another part of the filter already fails', () => {
    expect(run(comprehension({ conditions: [unknown, constant(false)] }))).toEqual([]);
  });
});

describe('counting held items in a helper', () => {
  // `len([item for item in (...) if state.has(item, player)]) > level / 7`
  const helpers = {
    strong_enough: {
      params: ['level'],
      body: {
        type: 'compare',
        left: len(comprehension({ condition: held })),
        op: '>',
        right: { type: 'binary_op', left: name('level'), op: '/', right: constant(7) },
      },
    },
  };
  const call = { type: 'helper', name: 'strong_enough', args: [constant(14)] };

  it('opens only once enough of them are held', () => {
    expect(run(call, {}, helpers)).toBe(false);
    expect(run(call, { A: 1, B: 1 }, helpers)).toBe(false);
    expect(run(call, { A: 1, B: 1, C: 1 }, helpers)).toBe(true);
  });
});

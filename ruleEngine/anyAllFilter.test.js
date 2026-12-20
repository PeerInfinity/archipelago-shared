/**
 * The filter of `any(f(x) for x in xs if cond)` and `all(...)`: read from `iterator_info` in the
 * same two forms as a comprehension's (comprehensionFilter.test.js). An element that is certainly
 * in the list decides the answer alone; otherwise an undetermined filter leaves it undetermined.
 *
 * Evaluated through the real createSnapshotInterface.
 */

import { describe, it, expect } from 'vitest';
import { evaluateRule } from '../ruleEngine.js';
import { createSnapshotInterface } from '../snapshotInterface.js';

const constant = (value) => ({ type: 'constant', value });
const name = (n) => ({ type: 'name', name: n });
const list = (...values) => ({ type: 'list', value: values.map(constant) });
const held = (item) => ({ type: 'item_check', item });
const key = (n) => ({ type: 'binary_op', left: constant('Key '), op: '+', right: name(n) });
const not = (n) => ({ type: 'compare', left: name('x'), op: '!=', right: constant(n) });
const unknown = { type: 'no_such_kind' };

const over = (type, filter, { iterator = list('A', 'B', 'C'), element = held(name('x')) } = {}) => ({
  type,
  element_rule: element,
  iterator_info: { type: 'comprehension_details', target: name('x'), iterator, ...filter },
});

function run(rule, inventory = {}, helpers = {}) {
  return evaluateRule(rule, createSnapshotInterface(
    { inventory, player: { id: 1 } },
    { game_name: 'Test Game', helpers: { 1: helpers } },
  ));
}
const items = (...names) => Object.fromEntries(names.map((n) => [n, 1]));

// The exporter's output for
//   lambda state: any(state.has(x, player) for x in ("A", "B", "C") if state.has("K " + x, player))
// and for the same rule with all().
const exported = (type) => JSON.parse(`{"type": "${type}", "element_rule": {"type": "item_check", "item": {"type": "name", "name": "x"}}, "iterator_info": {"type": "comprehension_details", "target": {"type": "name", "name": "x"}, "iterator": {"type": "tuple", "elements": [{"type": "constant", "value": "A"}, {"type": "constant", "value": "B"}, {"type": "constant", "value": "C"}]}, "condition": {"type": "item_check", "item": {"type": "binary_op", "left": {"type": "constant", "value": "K "}, "op": "+", "right": {"type": "name", "name": "x"}}}}}`);

describe('rules as the exporter writes them', () => {
  it('any: an element the filter leaves out does not open the rule', () => {
    expect(run(exported('any_of'), items('A'))).toBe(false);
    expect(run(exported('any_of'), items('A', 'K B'))).toBe(false);
    expect(run(exported('any_of'), items('A', 'K A'))).toBe(true);
  });

  it('all: an element the filter leaves out does not close the rule', () => {
    expect(run(exported('all_of'), items('K A'))).toBe(false);
    expect(run(exported('all_of'), items('A', 'K A'))).toBe(true);
    expect(run(exported('all_of'), items('A', 'K A', 'K C'))).toBe(false);
  });

  it('when the filter leaves nothing, all is true and any is false', () => {
    expect(run(exported('all_of'))).toBe(true);
    expect(run(exported('any_of'), items('A', 'B', 'C'))).toBe(false);
  });

  it.each(['all_of', 'any_of'])('the Rule Builder wrapper AST_%s carries the filter', (type) => {
    const { element_rule, iterator_info } = exported(type);
    const wrapped = { rule: `AST_${type}`, args: { element_rule, iterator_info } };
    for (const inventory of [{}, items('A'), items('K A'), items('A', 'K A'), items('A', 'K A', 'K C')]) {
      expect(run(wrapped, inventory)).toBe(run(exported(type), inventory));
    }
  });
});

describe('both forms of the filter', () => {
  const only = held(key('x'));

  it.each([
    ['condition', { condition: only }],
    ['conditions', { conditions: [only] }],
  ])('reads `%s`', (_label, filter) => {
    expect(run(over('any_of', filter), items('A', 'Key B'))).toBe(false);
    expect(run(over('any_of', filter), items('A', 'Key A'))).toBe(true);
    expect(run(over('all_of', filter), items('A', 'Key A'))).toBe(true);
  });

  it('with both present, both have to pass', () => {
    for (const filter of [{ condition: only, conditions: [not('A')] }, { condition: not('A'), conditions: [only] }]) {
      expect(run(over('any_of', filter), items('A', 'Key A', 'B'))).toBe(false);
      expect(run(over('any_of', filter), items('B', 'Key B'))).toBe(true);
    }
  });

  it.each([
    ['absent', {}],
    ['an empty list', { conditions: [] }],
    ['null', { condition: null, conditions: null }],
  ])('no filter (%s) looks at every element', (_label, filter) => {
    expect(run(over('any_of', filter), items('C'))).toBe(true);
    expect(run(over('all_of', filter), items('A', 'B'))).toBe(false);
    expect(run(over('all_of', filter), items('A', 'B', 'C'))).toBe(true);
  });

  it('a count passes when it is not 0', () => {
    const count = { type: 'state_method', method: 'count', args: [key('x')] };
    expect(run(over('any_of', { condition: count }), { A: 1, 'Key A': 3 })).toBe(true);
    expect(run(over('any_of', { condition: count }), { A: 1 })).toBe(false);
    expect(run(over('all_of', { condition: count }), { 'Key A': 3 })).toBe(false);
    expect(run(over('all_of', { condition: count }), { A: 1, 'Key A': 3 })).toBe(true);
  });
});

describe('the names a filter can read', () => {
  it('a helper argument', () => {
    const helpers = (type) => ({ check: { params: ['skip'], body: over(type, { condition: { type: 'compare', left: name('x'), op: '!=', right: name('skip') } }) } });
    const call = { type: 'helper', name: 'check', args: [constant('C')] };
    expect(run(call, items('A', 'B'), helpers('all_of'))).toBe(true);
    expect(run(call, items('C'), helpers('any_of'))).toBe(false);
  });

  it('the loop variable of the rule around it', () => {
    const inner = (type) => ({
      type,
      element_rule: held(name('y')),
      iterator_info: { target: name('y'), iterator: list('A', 'B'), condition: { type: 'compare', left: name('y'), op: '!=', right: name('x') } },
    });
    const nested = (type) => over(type, { condition: not('C') }, { element: { type: 'and', conditions: [held(name('x')), inner(type)] } });
    expect(run(nested('any_of'), items('A', 'C'))).toBe(false);
    expect(run(nested('any_of'), items('A', 'B'))).toBe(true);
    expect(run(nested('all_of'), items('A', 'B'))).toBe(true);
    expect(run(nested('all_of'), items('A'))).toBe(false);
  });
});

// Every list of up to three elements, each with a filter and a value that is true, false or
// undetermined. The expected answer is computed by trying both values for everything
// undetermined: known exactly when plain any()/all() gives the same answer every time. The value
// of an element whose filter is undetermined is not read, so it counts as undetermined too.
describe('undetermined parts', () => {
  const pairs = ['T', 'F', 'U'].flatMap((f) => ['T', 'F', 'U'].map((v) => f + v));
  const lists = [[], ...pairs.map((p) => [p]), ...pairs.flatMap((p) => pairs.map((q) => [p, q])),
    ...pairs.flatMap((p) => pairs.flatMap((q) => pairs.map((r) => [p, q, r])))];
  const read = (index) => {
    const at = { type: 'index', value: name('x'), index: constant(index) };
    const is = (letter) => ({ type: 'compare', left: at, op: '==', right: constant(letter) });
    return { type: 'conditional', test: is('U'), if_true: unknown, if_false: is('T') };
  };
  const values = (letter) => (letter === 'U' ? [true, false] : [letter === 'T']);
  function expected(type, elements) {
    let worlds = [[]];
    for (const [f, v] of elements) {
      worlds = worlds.flatMap((w) => values(f).flatMap((passes) => values(f === 'U' ? 'U' : v).map((value) => [...w, { passes, value }])));
    }
    const answers = new Set(worlds.map((w) => {
      const kept = w.filter((e) => e.passes).map((e) => e.value);
      return type === 'any_of' ? kept.some(Boolean) : kept.every(Boolean);
    }));
    return answers.size === 1 ? [...answers][0] : undefined;
  }

  it.each(['any_of', 'all_of'])('%s is known exactly when they cannot change it', (type) => {
    expect(lists).toHaveLength(1 + 9 + 81 + 729);
    const wrong = lists.filter((elements) => run(over(type, { condition: read(0) }, { iterator: list(...elements), element: read(1) }))
      !== expected(type, elements));
    expect(wrong).toEqual([]);
  });

  it('without a filter, all still stops at the first undetermined element', () => {
    const order = (...elements) => run(over('all_of', {}, { iterator: list(...elements), element: read(1) }));
    expect(order('TU', 'TF')).toBeUndefined();
    expect(order('TF', 'TU')).toBe(false);
  });
});

describe('a list that cannot be worked out', () => {
  const on = (type, iterator) => over(type, {}, { iterator });

  it.each(['any_of', 'all_of'])('leaves %s undetermined, so a `not` around it does not open', (type) => {
    for (const iterator of [unknown, name('nobody_defines_this'), constant(null), constant(3)]) {
      expect(run(on(type, iterator), items('A'))).toBeUndefined();
      expect(run({ type: 'not', condition: on(type, iterator) }, items('A'))).toBeUndefined();
    }
  });

  it('an empty list is known: all is true, any is false', () => {
    expect(run(on('all_of', list()))).toBe(true);
    expect(run(on('any_of', list()))).toBe(false);
  });
});

describe('an element that is not a plain yes or no', () => {
  const count = { type: 'state_method', method: 'count', args: [name('x')] };
  const every = over('all_of', {}, { iterator: list('A', 'B'), element: count });

  it('all: a count of 0 is not met, any other is', () => {
    expect(run(every)).toBe(false);
    expect(run(every, { A: 2 })).toBe(false);
    expect(run(every, { A: 2, B: 1 })).toBe(true);
  });

  it('so a `not` around it opens where Python does', () => {
    expect(run({ type: 'not', condition: every })).toBe(true);
    expect(run({ type: 'not', condition: every }, { A: 2, B: 1 })).toBe(false);
  });

  const some = over('any_of', {}, { iterator: list('A', 'B'), element: count });

  it('any: a count other than 0 is met, so a `not` around it closes', () => {
    expect(run(some)).toBe(false);
    expect(run(some, { B: 2 })).toBe(true);
    expect(run({ type: 'not', condition: some })).toBe(true);
    expect(run({ type: 'not', condition: some }, { B: 2 })).toBe(false);
  });

  it.each([
    [0, false], ['', false], [[], false], [{}, false], [null, false], [false, false], [{ bool: false, difficulty: 0 }, false],
    [1, true], [-1, true], ['no', true], [[0], true], [{ a: 0 }, true], [true, true], [{ bool: true, difficulty: 3 }, true],
  ])('%j as an element or a filter is %s', (value, met) => {
    const iterator = list('A');
    for (const type of ['any_of', 'all_of']) {
      expect(run(over(type, {}, { iterator, element: constant(value) }))).toBe(met);
      // The element gives the other answer than an empty list does, so it shows who was read.
      const read = type === 'any_of' ? met : !met;
      for (const filter of [{ condition: constant(value) }, { conditions: [constant(true), constant(value)] }]) {
        expect(run(over(type, filter, { iterator, element: constant(type === 'any_of') }))).toBe(read);
      }
    }
    const comprehension = { target: name('x'), iterator, condition: constant(value) };
    expect(run({ type: 'generator_expression', element: name('x'), comprehension })).toEqual(met ? ['A'] : []);
  });

  it('a filter with an unknown part fails only on a part that is surely false', () => {
    for (const conditions of [[unknown, constant([])], [constant([]), unknown]]) {
      expect(run(over('any_of', { conditions }, { element: constant(true) }))).toBe(false);
    }
    expect(run(over('any_of', { conditions: [unknown, constant([1])] }, { element: constant(true) }))).toBeUndefined();
    expect(run(over('any_of', { conditions: [constant([1]), unknown] }, { element: constant(true) }))).toBeUndefined();
  });

  it('an undetermined element stays undetermined', () => {
    expect(run(over('all_of', {}, { element: unknown }))).toBeUndefined();
    expect(run(over('any_of', {}, { element: unknown }))).toBeUndefined();
  });
});

// `def f(x): return any(has(x) for x in ("A", "B"))`: inside, x is the list's.
describe('a local with the name of the iterated variable', () => {
  const has = (type, filter = {}, options = {}) => over(type, filter, { iterator: list('A', 'B'), ...options });
  const call = (body, arg, inventory) => run({ type: 'helper', name: 'f', args: [constant(arg)] }, inventory, { f: { params: ['x'], body } });
  const both = (...conditions) => ({ type: 'and', conditions });

  it('does not hide it in the element, in either direction', () => {
    expect(call(has('all_of'), 'Z', items('Z'))).toBe(false);
    expect(call(has('all_of'), 'Z', items('A', 'B'))).toBe(true);
    expect(call(has('any_of'), 'Z', items('Z'))).toBe(false);
    expect(call(has('any_of'), 'Z', items('A'))).toBe(true);
  });

  it('does not hide it in the filter', () => {
    const filter = { condition: held(key('x')) };
    for (const [type, element] of [['any_of', constant(true)], ['all_of', constant(false)]]) {
      const kept = type === 'any_of';
      expect(call(has(type, filter, { element }), 'Z', items('Key Z'))).toBe(!kept);
      expect(call(has(type, filter, { element }), 'Z', items('Key A'))).toBe(kept);
    }
  });

  it('is what the list itself reads, and is back afterwards', () => {
    expect(call(has('any_of', {}, { iterator: name('x') }), ['A', 'B'], items('B'))).toBe(true);
    for (const type of ['any_of', 'all_of']) {
      const after = both(has(type), held(name('x')));
      expect(call(after, 'Z', items('A', 'B'))).toBe(false);
      expect(call(after, 'Z', items('A', 'B', 'Z'))).toBe(true);
    }
  });

  it('does not hide one of two iterated variables, and the other locals stay readable', () => {
    const body = {
      type: 'any_of',
      element_rule: both({ ...held(name('x')), count: name('n') }, { type: 'compare', left: name('other'), op: '==', right: constant(5) }),
      iterator_info: { target: { type: 'tuple', elements: [name('x'), name('n')] }, iterator: list(['A', 2], ['B', 1]) },
    };
    const f = { f: { params: ['x', 'other'], body } };
    const rule = { type: 'helper', name: 'f', args: [constant('Z'), constant(5)] };
    expect(run(rule, { Z: 9, A: 1 }, f)).toBe(false);
    expect(run(rule, { A: 2 }, f)).toBe(true);
  });

  it('nested: each rule reads its own variable', () => {
    const inner = has('any_of', {}, { iterator: list('C') });
    expect(call(has('all_of', {}, { element: both(held(name('x')), inner) }), 'Z', items('A', 'B', 'C'))).toBe(true);
    expect(call(has('all_of', {}, { element: both(inner, held(name('x'))) }), 'Z', items('A', 'C', 'Z'))).toBe(false);
    const generator = { type: 'generator_expression', element: inner, comprehension: { target: name('x'), iterator: list('A', 'B') } };
    expect(run(generator, items('A'))).toEqual([false, false]);
    expect(run(generator, items('C'))).toEqual([true, true]);
  });

  it('a helper called from the element reads its own argument', () => {
    const g = { params: ['x'], body: held(name('x')) };
    const rule = has('any_of', {}, { element: { type: 'helper', name: 'g', args: [key('x')] } });
    expect(run(rule, items('A'), { g })).toBe(false);
    expect(run(rule, items('Key B'), { g })).toBe(true);
  });
});

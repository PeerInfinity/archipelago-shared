/**
 * A helper call's NAMED arguments (`kwargs`) reach the helper, placed the way Python places them:
 * `f(1, d=9)` binds `a=1, d=9` and leaves `b` at its default.
 *
 * Evaluated through the real createSnapshotInterface.
 */

import { describe, it, expect } from 'vitest';
import { evaluateRule } from '../ruleEngine.js';
import { createSnapshotInterface } from '../snapshotInterface.js';

const constant = (value) => ({ type: 'constant', value });
const name = (n) => ({ type: 'name', name: n });
const params = ['a', 'b', 'd'];
const body = { type: 'list', value: params.map(name) };
const HELPERS = {
  f: { params, defaults: { b: 2, d: 3 }, body },
  strict: { params: ['a', 'b'], body: { type: 'and', conditions: [name('a'), name('b')] } },
  bare: constant(7),
  gate: {
    params: ['item', 'flag'],
    defaults: { flag: false },
    body: { type: 'conditional', test: name('flag'), if_true: { type: 'item_check', item: name('item') }, if_false: constant('off') },
  },
};

function ctx() {
  return createSnapshotInterface({ inventory: { Sword: 1 }, player: { id: 1 } }, { game_name: 'Test Game', helpers: { 1: HELPERS } });
}
const call = (n, args, kwargs) => ({ type: 'helper', name: n, args, kwargs });
const run = (rule, context = ctx()) => evaluateRule(rule, context);

describe('AST helper calls', () => {
  it('a named argument is bound, the parameter before it keeps its default', () => {
    expect(run(call('f', [constant(1)], { d: constant(9) }))).toEqual([1, 2, 9]);
  });

  it('every argument named, in any order', () => {
    expect(run(call('f', [], { d: constant(9), a: constant(7), b: constant(8) }))).toEqual([7, 8, 9]);
    expect(run({ type: 'helper', name: 'f', kwargs: { a: constant(7) } })).toEqual([7, 2, 3]);
  });

  it('a named argument may itself be a rule', () => {
    expect(run(call('f', [constant(1)], { b: { type: 'item_check', item: 'Sword' } }))).toEqual([1, true, 3]);
  });

  it('two calls that differ only in a named argument do not share a cached result', () => {
    const context = ctx();
    expect(run(call('gate', [constant('Sword')], { flag: constant(true) }), context)).toBe(true);
    expect(run(call('gate', [constant('Sword')], { flag: constant(false) }), context)).toBe('off');
    expect(run(call('gate', [constant('Shield')], { flag: constant(true) }), context)).toBe(false);
  });

  it('a parameter neither given nor defaulted stays undetermined', () => {
    expect(run(call('strict', [], { b: constant(true) }))).toBeUndefined();
    expect(run(call('strict', [], { b: constant(false) }))).toBe(false);
  });

  it('a name already given by position, and a name that is no parameter, change nothing', () => {
    expect(run(call('f', [constant(1)], { a: constant(5) }))).toEqual([1, 2, 3]);
    expect(run(call('f', [constant(1)], { zz: constant(5) }))).toEqual([1, 2, 3]);
    expect(run(call('bare', [], { zz: constant(5) }))).toBe(7);
  });

  it('a helper with its body in the call', () => {
    const inline = (kwargs) => ({ type: 'helper', name: 'inl', args: [constant(1)], kwargs, params, defaults: { b: 2, d: 3 }, body });
    const context = ctx();
    expect(run(inline({ d: constant(9) }), context)).toEqual([1, 2, 9]);
    expect(run(inline({ d: constant(8) }), context)).toEqual([1, 2, 8]);
  });

  it('the rule data is not modified', () => {
    const rule = call('f', [constant(1)], { d: constant(9) });
    const before = structuredClone(rule);
    run(rule);
    expect(rule).toEqual(before);
  });
});

describe('Rule Builder helper calls', () => {
  it('the converted form: kwargs beside args, True_ as the value', () => {
    const rule = (value) => ({ rule: 'gate', args: [constant('Sword')], kwargs: { flag: { rule: value } }, _original_ast_type: 'helper' });
    expect(run(rule('True_'))).toBe(true);
    expect(run(rule('False_'))).toBe('off');
  });

  it('the converted form without positional arguments', () => {
    expect(run({ rule: 'f', kwargs: { a: constant(4) }, _original_ast_type: 'helper' })).toEqual([4, 2, 3]);
  });

  it('a HelperCall node that names a helper', () => {
    const rule = { rule: 'HelperCall', args: { helper_name: 'f', args: [constant(1)], kwargs: { d: constant(9) } } };
    expect(run(rule)).toEqual([1, 2, 9]);
  });

  it('a HelperCall node that carries its body, with a plain or a rule value', () => {
    const rule = (kwargs) => ({ rule: 'HelperCall', args: { args: [1], kwargs, body_data: { params, defaults: { b: 2, d: 3 }, body } } });
    expect(run(rule({ d: 9 }))).toEqual([1, 2, 9]);
    expect(run(rule({ d: constant(9) }))).toEqual([1, 2, 9]);
    expect(run(rule({ a: 5 }))).toEqual([1, 2, 3]);
    expect(run(rule(undefined))).toEqual([1, 2, 3]);
  });
});

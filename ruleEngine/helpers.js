/**
 * Shared helper utilities for rule evaluation.
 *
 * Contains logging, tracing, boss detection, and context binding helpers
 * used across all rule engine modules.
 *
 * @module shared/ruleEngine/helpers
 */

import { DEFAULT_PLAYER_ID } from '../playerIdUtils.js';

export { DEFAULT_PLAYER_ID };

// Helper function for logging with fallback
export function log(level, message, ...data) {
  if (typeof window !== 'undefined' && window.logger) {
    window.logger[level]('ruleEngine', message, ...data);
  } else {
    // In worker context, only log ERROR and WARN levels to keep console clean
    if (level === 'error' || level === 'warn') {
      const consoleMethod =
        console[level === 'info' ? 'log' : level] || console.log;
      consoleMethod(`[ruleEngine] ${message}`, ...data);
    }
  }
}

/**
 * The level for "this context has no way to answer that". It is a warning,
 * except for a context marked `_inventoryOnly` (`procgen/library.js`
 * `inventoryRuleContext`), where the missing answer is the design and a caller
 * may ask thousands of times.
 */
export function unanswerableLogLevel(context) {
  return context?._inventoryOnly === true ? 'debug' : 'warn';
}

export class RuleTrace {
  constructor(rule, depth) {
    this.type = rule?.type || 'unknown';
    this.rule = rule;
    this.depth = depth;
    this.children = [];
    this.result = null;
    this.startTime = new Date().toISOString();
    this.endTime = null;
  }

  addChild(child) {
    this.children.push(child);
  }

  complete(result) {
    this.result = result;
    this.endTime = new Date().toISOString();
    return this;
  }

  toJSON() {
    return {
      type: this.type,
      rule: this.rule,
      depth: this.depth,
      result: this.result,
      startTime: this.startTime,
      endTime: this.endTime,
      children: this.children,
    };
  }
}

/**
 * Recursively checks if a rule object contains defeat methods in its chain
 * @param {Object} ruleObj - The rule object to check
 * @param {StateSnapshotInterface} stateSnapshotInterface - Provides state access methods
 * @returns {boolean} - True if a defeat method was found in the chain
 */
export function hasDefeatMethod(ruleObj, stateSnapshotInterface) {
  if (!ruleObj || typeof ruleObj !== 'object') return false;

  // Check if this is an attribute access to can_defeat or defeat_rule
  if (
    ruleObj.type === 'attribute' &&
    (ruleObj.attr === 'can_defeat' || ruleObj.attr === 'defeat_rule')
  ) {
    return true;
  }

  // Recursively check object property for attribute chains
  if (ruleObj.object) {
    // Pass the interface down
    return hasDefeatMethod(ruleObj.object, stateSnapshotInterface);
  }

  // Check function property for function calls
  if (ruleObj.function) {
    // Pass the interface down
    return hasDefeatMethod(ruleObj.function, stateSnapshotInterface);
  }

  return false;
}

export function safeLog(message, level = 'debug') {
  // Check if we're in a worker context (no window object)
  const isWorkerContext = typeof window === 'undefined';

  // Use the new logger service if available
  if (!isWorkerContext && window.logger) {
    window.logger[level]('ruleEngine', message);
  } else if (
    !isWorkerContext &&
    window.consoleManager &&
    typeof window.consoleManager[level] === 'function'
  ) {
    window.consoleManager[level](message);
  } else {
    console[level] ? console[level](message) : log('info', message);
  }
}

/**
 * Specifically checks if a rule is a boss defeat check using targeted pattern matching
 * @param {Object} rule - The rule object to check
 * @param {StateSnapshotInterface} stateSnapshotInterface - Provides state access methods
 * @returns {boolean} - True if this is a boss defeat check
 */
export function isBossDefeatCheck(rule, stateSnapshotInterface) {
  // Direct check for simple cases
  if (
    rule.type === 'attribute' &&
    (rule.attr === 'can_defeat' || rule.attr === 'defeat_rule')
  ) {
    return true;
  }

  // Check for the specific nested structure we're seeing in Desert Palace - Prize
  if (
    rule.type === 'function_call' &&
    rule.function &&
    rule.function.type === 'attribute'
  ) {
    // Check if the attribute is 'can_defeat'
    if (
      rule.function.attr === 'can_defeat' ||
      rule.function.attr === 'defeat_rule'
    ) {
      return true;
    }

    // Check deeper in the chain if we have a boss or dungeon reference
    let current = rule.function.object;
    while (current) {
      if (current.type === 'attribute') {
        // If we see boss or dungeon in the chain, consider it a boss defeat check
        if (current.attr === 'boss' || current.attr === 'dungeon') {
          return true;
        }
        current = current.object;
      } else {
        break;
      }
    }
  }

  return false;
}

/**
 * The variables one step of an iteration binds, by name.
 *
 * @param {object} target - The comprehension's target node
 * @param {*} value - The current item
 * @returns {object}
 */
function iteratedVariables(target, value) {
  const boundVariables = {};

  // Handle tuple unpacking (e.g., for key, value in dict.items())
  if (target.type === 'tuple' && target.elements && Array.isArray(target.elements)) {
    // Value should be an array [key, value] for dict items
    if (Array.isArray(value)) {
      target.elements.forEach((element, index) => {
        if (element.type === 'name' && element.name) {
          boundVariables[element.name] = value[index];
        }
      });
    }
  }
  // Handle list type (alternative format for tuple unpacking)
  else if (target.type === 'list' && Array.isArray(target.value) && Array.isArray(value)) {
    for (let i = 0; i < target.value.length && i < value.length; i++) {
      const targetElem = target.value[i];
      if (targetElem && targetElem.type === 'name' && targetElem.name) {
        boundVariables[targetElem.name] = value[i];
      }
    }
  }
  // Handle simple name binding
  else if (target.type === 'name' && target.name) {
    boundVariables[target.name] = value;
  }
  // Fallback for direct name property (legacy format)
  else if (target.name) {
    boundVariables[target.name] = value;
  }

  return boundVariables;
}

/**
 * Creates a new context with bound iterator variables for all_of/any_of comprehensions.
 * Supports both simple names and tuple unpacking (for dict.items() patterns).
 * @param {object} context - The original context
 * @param {object} iterator_info - Iterator information with target and iterator
 * @param {any} value - The value to bind to the iterator variable
 * @returns {object} - A new context with the variable binding
 */
export function createBoundContext(context, iterator_info, value) {
  if (!iterator_info || !iterator_info.target) {
    // No variable to bind, return original context
    return context;
  }

  const boundVariables = iteratedVariables(iterator_info.target, value);

  // If no variables were bound, return original context
  if (Object.keys(boundVariables).length === 0) {
    return context;
  }

  // Create a wrapper context that intercepts resolveName calls
  return {
    ...context,
    resolveName: function(name) {
      // Check if this is one of the bound variables
      if (name in boundVariables) {
        return boundVariables[name];
      }
      // Otherwise delegate to the original context
      if (context && typeof context.resolveName === 'function') {
        return context.resolveName(name);
      }
      return undefined;
    }
  };
}

/**
 * The local scope inside one step of an all_of/any_of. The iterated variables live on the bound
 * context, which a name reaches only after the local scope, so a local of the same name (a helper's
 * argument) would hide them. Such a local is replaced in a copy; the caller's scope is unchanged.
 *
 * @param {object|null} localScope
 * @param {object} iterator_info
 * @param {*} value - The current item
 * @returns {object|null}
 */
export function iterationLocalScope(localScope, iterator_info, value) {
  if (!localScope || !iterator_info?.target) return localScope;
  const boundVariables = iteratedVariables(iterator_info.target, value);
  return Object.keys(boundVariables).some((name) => name in localScope)
    ? { ...localScope, ...boundVariables }
    : localScope;
}

/**
 * Evaluates the elements of a list/tuple/set literal or a call's positional arguments,
 * spreading `starred` (`*x`) elements the way Python does. The exporter emits a starred
 * element either resolved (`unpacked_args`, constants) or unresolved (`value`, an
 * expression that must evaluate to a list).
 * @returns {Array|undefined} The evaluated elements, or undefined when any element (or
 *   a starred element's iterable) is undetermined.
 */
export function evaluateElements(elements, evaluateRule, context, depth, localScope) {
  const values = [];
  for (const element of elements) {
    if (element && element.type === 'starred') {
      const spread = Array.isArray(element.unpacked_args)
        ? element.unpacked_args.map((arg) => evaluateRule(arg, context, depth + 1, localScope))
        : evaluateRule(element.value, context, depth + 1, localScope);
      if (!Array.isArray(spread)) {
        log('warn', '[evaluateRule] starred element is not iterable', { element, spread });
        return undefined;
      }
      values.push(...spread);
    } else {
      values.push(evaluateRule(element, context, depth + 1, localScope));
    }
  }
  return values.some((value) => value === undefined) ? undefined : values;
}

// A key JSON may have made from a Python int, float, bool or None. It comes back as a string, and
// JavaScript moves integer keys to the front, so neither the key nor its place can be trusted.
const NOT_SURELY_A_STRING_KEY = /^(-?\d+(\.\d+)?|true|false|null)$/;

/**
 * What a Python loop over a dict visits: its keys, in insertion order. Undefined when `value` is
 * not a dict the rules data can vouch for: not a plain object, an engine marker (`__regionRef`) or
 * serialised NamedTuple, a key that may not have been a string, or the held-item counter (whose
 * object here lists the accumulators only, not the items).
 * @returns {string[]|undefined}
 */
export function dictKeys(value, context) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return undefined;
  if (isHeldItemCounter(value, context)) return undefined;
  const keys = Object.keys(value);
  return keys.some((key) => key.startsWith('_') || NOT_SURELY_A_STRING_KEY.test(key)) ? undefined : keys;
}

/** True when `value` is the player's `state.prog_items[player]`. */
export function isHeldItemCounter(value, context) {
  const counters = context?.prog_items;
  if (!counters) return false;
  return counters[context.playerId ?? context.getPlayerId?.()] === value;
}

/**
 * Python `state.prog_items[player][item]`: how many are held, 0 for none. It is what `state.count`
 * reads; here the items live in the inventory and only the accumulators in `prog_items`.
 */
export function heldItemCount(counter, item, context) {
  const held = typeof context.countItem === 'function' ? context.countItem(item) : 0;
  return held || (Object.hasOwn(counter, item) ? counter[item] : 0);
}

/** Python `left + right`: two lists are joined into a new one. */
export function pythonAdd(left, right) {
  return Array.isArray(left) && Array.isArray(right) ? [...left, ...right] : left + right;
}

/**
 * A helper call's arguments in the helper's own parameter order, its NAMED arguments
 * (`kwargs`) placed the way Python places them. The result is a positional list, so every
 * reader of `args` (the rules.json body, the helper cache key, the `executeHelper` fallback)
 * sees a named argument. Between the last positional and the last named argument, a parameter
 * the call leaves out takes its exported default, or stays the bare name it was.
 *
 * An argument Python would refuse (a name that is no parameter, or one already given by
 * position) is left out with a warning; so is every named argument of a helper whose
 * parameter names were not exported.
 * @returns {object} the same call with positional `args` (rules, unevaluated) and no `kwargs`
 */
export function bindNamedArguments(call, params, defaults) {
  const positional = call.args || [];
  const named = call.kwargs;
  const names = Array.isArray(params) ? params : [];
  const given = (index) => index >= positional.length && Object.hasOwn(named, names[index]);
  let end = positional.length;
  let used = 0;
  for (let i = positional.length; i < names.length; i++) {
    if (given(i)) {
      end = i + 1;
      used++;
    }
  }
  if (used < Object.keys(named).length) {
    log('warn', '[evaluateRule] named argument(s) match no free parameter of the helper', { named, params });
  }
  const bound = positional.slice();
  for (let i = positional.length; i < end; i++) {
    if (given(i)) bound.push(named[names[i]]);
    else if (defaults && names[i] in defaults) bound.push({ type: 'constant', value: defaults[names[i]] });
    else bound.push({ type: 'name', name: names[i] });
  }
  return { ...call, args: bound, kwargs: undefined };
}

/**
 * Python str() of an evaluated value, for f-string formatted values.
 */
export function pythonStr(value) {
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (value === null) return 'None';
  return String(value);
}

/**
 * Game Logic Registry - Thread-Agnostic Game Detection and Logic Selection
 *
 * This module provides centralized game detection and logic module selection that works
 * identically in both the web worker thread (StateManager) and main thread (UI components).
 * It eliminates duplicate game detection code and ensures consistent helper function usage.
 *
 * **THREAD-AGNOSTIC DESIGN**:
 * This file runs in BOTH thread contexts without modification:
 * - **Worker Thread**: Used by StateManager during initialization and rule evaluation
 * - **Main Thread**: Used by snapshotInterface.js for helper function selection
 *
 * The key to thread-agnostic design:
 * - Pure functional exports - no side effects
 * - No DOM or Worker-specific APIs
 * - Static registry - no runtime state
 * - All imports resolved at load time
 *
 * **DATA FLOW - WORKER THREAD PATH**:
 *
 * StateManager Initialization [worker thread]:
 *   Input: JSON rules loaded, need to initialize game logic
 *   ↓
 * initialization.js - loadFromJSON():
 *   Processing:
 *     ├─> Parses jsonData.settings[playerId] to get game name
 *     ├─> Calls initializeGameLogic(sm, jsonData, selectedPlayerId)
 *     │
 *   Output: Need to select appropriate game logic module
 *   ↓
 * initialization.js - initializeGameLogic():
 *   Processing:
 *     ├─> Extract game name from settings or rules
 *     │     └─> gameName = gameSettingsFromFile.game || sm.rules?.game_name || 'UnknownGame'
 *     ├─> Call getGameLogic(gameName) [THIS FILE]
 *     │
 *   Output: Request game logic for detected game
 *   ↓
 * getGameLogic(gameName) [THIS FILE] (worker thread):
 *   Input:
 *     └─> gameName: 'A Link to the Past' (or other game name)
 *
 *   Processing:
 *     ├─> Lookup in GAME_REGISTRY['A Link to the Past']
 *     │     └─> Not registered (no game has a JS module), so the
 *     │         Generic entry is used: {
 *     │           logicModule: genericLogic.genericStateModule,
 *     │           helperFunctions: genericLogic.helperFunctions
 *     │         }
 *     ├─> Return logic configuration
 *     │
 *   Output:
 *     └─> { logicModule, helperFunctions }
 *   ↓
 * initialization.js:
 *   Processing:
 *     ├─> sm.logicModule = logic.logicModule
 *     ├─> sm.helperFunctions = logic.helperFunctions
 *     ├─> sm.gameStateModule = sm.logicModule.initializeState()
 *     │
 *   Output: StateManager configured with game-specific logic
 *   ↓
 * StateManager Runtime:
 *   - Uses sm.helperFunctions for rule evaluation
 *   - Helper functions called with signature: (snapshot, staticData, ...args)
 *
 * **DATA FLOW - MAIN THREAD PATH**:
 *
 * UI Component Initialization [main thread]:
 *   Input: LocationUI needs to evaluate rules on cached snapshots
 *   ↓
 * LocationUI.updateLocationDisplay():
 *   Processing:
 *     ├─> Gets cached snapshot from proxy
 *     ├─> Gets cached staticData from proxy
 *     ├─> Calls createSnapshotInterface(snapshot, staticData)
 *     │
 *   Output: Need SnapshotInterface with helper execution capability
 *   ↓
 * snapshotInterface.js - createSnapshotInterface():
 *   Processing:
 *     ├─> Detects game name from staticData
 *     │     └─> const gameName = staticData?.game_name || snapshot?.game
 *     ├─> Calls getGameLogic(gameName) [THIS FILE]
 *     │
 *   Output: Request game logic for detected game
 *   ↓
 * getGameLogic(gameName) [THIS FILE] (main thread):
 *   Input:
 *     └─> gameName: 'A Link to the Past'
 *
 *   Processing:
 *     ├─> Lookup in GAME_REGISTRY['A Link to the Past'] → Generic fallback
 *     │     └─> SAME registry as worker thread!
 *     ├─> Return logic configuration
 *     │
 *   Output:
 *     └─> { logicModule, helperFunctions }
 *           └─> SAME helper functions as worker thread!
 *   ↓
 * snapshotInterface.js:
 *   Processing:
 *     ├─> Creates interface with executeHelper() method
 *     │     └─> executeHelper(name, ...args): evaluates the rules.json
 *     │         helpers[player][name] body first; only when there is no
 *     │         body (or it gives undefined) does it call
 *     │         selectedHelpers[name](snapshot, staticData, ...args)
 *     ├─> Returns SnapshotInterface
 *     │
 *   Output: Interface ready for rule evaluation
 *   ↓
 * LocationUI:
 *   Processing:
 *     ├─> Calls evaluateRule(location.access_rule, snapshotInterface)
 *     ├─> Rule engine calls snapshotInterface.executeHelper('has', 'Progressive Sword')
 *     ├─> Interface calls helperFunctions.has(snapshot, staticData, 'Progressive Sword')
 *     │     └─> Uses CACHED snapshot data from proxy
 *     │
 *   Output: boolean result used for UI rendering
 *
 * **KEY DIFFERENCE BETWEEN PATHS**:
 *
 * Worker Thread:
 *   ├─> Called once during StateManager initialization
 *   ├─> Stores helper functions on StateManager instance
 *   ├─> Helper functions operate on live state data
 *   └─> Used for state computation and updates
 *
 * Main Thread:
 *   ├─> Called every time SnapshotInterface is created
 *   ├─> Gets fresh reference to helper functions each time
 *   ├─> Helper functions operate on cached snapshot data
 *   └─> Used for read-only UI rendering
 *
 * IMPORTANT: Both paths use THE SAME helper function implementations!
 *
 * **GAME REGISTRY STRUCTURE**:
 * ```javascript
 * const GAME_REGISTRY = {
 *   'Game Name': {
 *     logicModule: gameStateModule,      // State management (worker only)
 *     helperFunctions: { has, count, ... }, // Rule evaluation (both threads)
 *     worldClasses: ['WorldClassName'],  // Archipelago world class names
 *     aliases: ['Full Name', 'Abbrev']   // Alternative names for detection
 *   }
 * }
 * ```
 *
 * **GAME DETECTION FLOW**:
 *
 * determineGameName({ gameName, settings, worldClass }):
 *   Priority order:
 *     1. Direct gameName from rules.json (most reliable)
 *     2. settings.game field
 *     3. Detection from worldClass via detectGameFromWorldClass()
 *     4. Fallback to 'Generic'
 *
 * detectGameFromWorldClass(worldClass):
 *   Input: a world class name from Archipelago data, e.g. 'ALTTPWorld'
 *   Processing:
 *     ├─> Lookup in WORLD_CLASS_MAPPING[worldClass] (empty while only
 *     │     Generic is registered)
 *     ├─> If not found, check aliases for partial matches
 *     │
 *   Output: Detected game name or 'Generic'
 *
 * **GAMES WITH CUSTOM LOGIC**:
 * None. Generic is the only registered entry, and it serves every game.
 * Game-specific helpers travel as JSON definitions in rules.json `helpers`.
 * The 12 per-game JS modules were removed 2026-11-29 (js-helpers-removal).
 *
 * **HELPER FUNCTION SIGNATURE**:
 * All helper functions follow the standardized signature:
 *   helperFunction(snapshot, staticData, ...args)
 *
 * - snapshot: Current game state (inventory, flags, events, reachability)
 * - staticData: Static game data (items, regions, locations, settings)
 * - ...args: Rule-specific arguments from JSON
 *
 * Example:
 *   has(snapshot, staticData, itemName) {
 *     // Check flags
 *     if (snapshot.flags?.includes(itemName)) return true;
 *     // Check inventory
 *     return (snapshot.inventory[itemName] || 0) > 0;
 *   }
 *
 * **ARCHITECTURE NOTES**:
 * - Static registry built at module load time
 * - No runtime configuration or state changes
 * - World class mapping auto-generated from registry
 * - Fallback to Generic for unknown games
 * - Helper functions are pure - no side effects
 * - Thread-safe by design (no shared mutable state)
 *
 * @module shared/gameLogic/gameLogicRegistry
 * @see snapshotInterface.js - Uses this for helper function selection (both threads)
 * @see stateManager/core/initialization.js - Uses this for StateManager setup (worker)
 * @see ruleEngine.js - Calls helpers returned by this registry
 */

// Only the generic module is registered. Every game runs on it, plus the JSON
// helper definitions its rules.json carries (snapshotInterface.js executeHelper
// evaluates a definition's body first, and falls back to these helpers for
// has/count and the other generic names).
// The per-game JS modules (BRC, Jak and Daxter, Lingo, Pokemon R/B, Pokemon
// Emerald, SoE, SMZ3, SC2, Super Metroid, Stardew Valley, Yacht Dice,
// Yu-Gi-Oh! 2006) were removed on 2026-11-29 together with those games'
// presets and exporters (js-helpers-removal).
import * as genericLogic from './generic/genericLogic.js';

/**
 * Registry of game logic modules. Only Generic is registered; unknown games
 * fall back to it. A future per-game entry takes the shape shown in the
 * header (logicModule, helperFunctions, worldClasses, aliases, and the
 * optional helperPrefixes / helpersWithOptionalArgs / wrapState / constants).
 */
const GAME_REGISTRY = {
  'Generic': {
    logicModule: genericLogic.genericStateModule,
    helperFunctions: genericLogic.helperFunctions,
    worldClasses: [],
    aliases: ['Generic', 'Unknown']
  }
};

/**
 * World class to game name mapping for automatic detection
 */
const WORLD_CLASS_MAPPING = {};

// Build world class mapping from registry
for (const [gameName, config] of Object.entries(GAME_REGISTRY)) {
  for (const worldClass of config.worldClasses) {
    WORLD_CLASS_MAPPING[worldClass] = gameName;
  }
}

/**
 * Detect game name from world class
 * @param {string} worldClass - The world class from Archipelago data
 * @returns {string} The detected game name or 'Generic' as fallback
 */
export function detectGameFromWorldClass(worldClass) {
  if (!worldClass) {
    return 'Generic';
  }

  // Direct mapping
  if (WORLD_CLASS_MAPPING[worldClass]) {
    return WORLD_CLASS_MAPPING[worldClass];
  }

  // Fallback: check if world class contains any game names
  for (const [gameName, config] of Object.entries(GAME_REGISTRY)) {
    for (const alias of config.aliases) {
      if (worldClass.includes(alias)) {
        return gameName;
      }
    }
  }

  return 'Generic';
}

/**
 * Get logic configuration for a game
 * @param {string} gameName - The name of the game
 * @returns {Object} Object containing logicModule, helperFunctions, and optional constants
 */
export function getGameLogic(gameName) {
  let config = GAME_REGISTRY[gameName];

  // Try to find config for " WorldGen" suffixed game names (e.g., "DLCQuest WorldGen" -> "DLCQuest")
  if (!config && gameName && gameName.endsWith(' WorldGen')) {
    const baseGameName = gameName.slice(0, -9); // Remove " WorldGen" suffix
    config = GAME_REGISTRY[baseGameName];
  }

  if (!config) {
    // Fallback to Generic for unknown games
    return {
      logicModule: GAME_REGISTRY['Generic'].logicModule,
      helperFunctions: GAME_REGISTRY['Generic'].helperFunctions,
      stateMethods: GAME_REGISTRY['Generic'].stateMethods,
      stateModule: GAME_REGISTRY['Generic'].logicModule,
      constants: GAME_REGISTRY['Generic'].constants,
      wrapState: GAME_REGISTRY['Generic'].wrapState
    };
  }

  return {
    logicModule: config.logicModule,
    // Fallback to generic helpers if none specified - base helpers like has/count are always needed
    helperFunctions: config.helperFunctions || GAME_REGISTRY['Generic'].helperFunctions,
    helpersWithOptionalArgs: config.helpersWithOptionalArgs,
    stateMethods: config.stateMethods,
    stateModule: config.logicModule, // Expose stateModule for hooks
    constants: config.constants,
    wrapState: config.wrapState
  };
}

/**
 * Get all supported game names
 * @returns {string[]} Array of supported game names
 */
export function getSupportedGames() {
  return Object.keys(GAME_REGISTRY).filter(name => name !== 'Generic');
}

/**
 * Check if a game is supported
 * @param {string} gameName - The name of the game to check
 * @returns {boolean} True if the game is supported
 */
export function isGameSupported(gameName) {
  if (GAME_REGISTRY.hasOwnProperty(gameName)) {
    return true;
  }
  // Also check for " WorldGen" suffixed game names (e.g., "DLCQuest WorldGen" -> "DLCQuest")
  if (gameName && gameName.endsWith(' WorldGen')) {
    const baseGameName = gameName.slice(0, -9); // Remove " WorldGen" suffix
    return GAME_REGISTRY.hasOwnProperty(baseGameName);
  }
  return false;
}

/**
 * Determine game name from various sources
 * @param {Object} options - Detection options
 * @param {string} options.gameName - Direct game name from rules
 * @param {Object} options.settings - Game settings object
 * @param {string} options.worldClass - World class from Archipelago data
 * @returns {string} The determined game name
 */
export function determineGameName({ gameName, settings, worldClass }) {
  // Priority order:
  // 1. Direct gameName from rules (most reliable)
  // 2. Settings.game
  // 3. Detection from world class
  // 4. Fallback to Generic

  // Check for direct gameName first (from rules.json)
  if (gameName && isGameSupported(gameName)) {
    return gameName;
  }

  // Check for direct settings.game
  if (settings && settings.game && isGameSupported(settings.game)) {
    return settings.game;
  }

  // Check for nested player settings structure (e.g., settings["1"].game)
  // TODO - check if this even happens
  if (settings && typeof settings === 'object') {
    for (const playerId in settings) {
      const playerSettings = settings[playerId];
      if (playerSettings && typeof playerSettings === 'object' &&
          playerSettings.game && isGameSupported(playerSettings.game)) {
        return playerSettings.game;
      }
    }
  }

  if (worldClass) {
    const detected = detectGameFromWorldClass(worldClass);
    if (detected !== 'Generic') {
      return detected;
    }
  }

  return 'Generic';
}

/**
 * Initialize game logic for state manager
 * This is the main function that state manager should call
 * @param {Object} options - Initialization options
 * @param {string} options.gameName - Direct game name from rules
 * @param {Object} options.settings - Game settings object
 * @param {string} options.worldClass - World class from Archipelago data
 * @returns {Object} Object containing logicModule, helperFunctions, constants, and detectedGame
 */
export function initializeGameLogic({ gameName, settings, worldClass }) {
  const detectedGame = determineGameName({ gameName, settings, worldClass });
  const logic = getGameLogic(detectedGame);

  return {
    logicModule: logic.logicModule,
    helperFunctions: logic.helperFunctions,
    constants: logic.constants,
    detectedGame: detectedGame
  };
}
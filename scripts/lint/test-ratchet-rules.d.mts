import type { ESLint, Linter } from 'eslint'

export declare const TEST_RATCHET_BASELINE_PATH: URL
export declare const testRatchetPlugin: ESLint.Plugin
export declare function testRatchetRules(baselines?: Record<string, Record<string, number>>): Linter.RulesRecord

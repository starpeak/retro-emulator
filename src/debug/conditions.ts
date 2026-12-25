// Condition, hit count and log message of a breakpoint from user input.
import { t } from '../l10n';
import { parseExpression, type Expr } from './expression';
import type { BreakpointSpec } from './protocol';

export interface ConditionInput { condition?: string; hitCondition?: string; logMessage?: string }

/** What conditions of data breakpoints know besides the registers. */
export const ACCESS_NAMES = ['new', 'old'];

export function parseConditions(b: ConditionInput, labels: ReadonlyMap<string, number>, names: readonly string[] = []): Omit<BreakpointSpec, 'addr'> {
  const parse = (text: string): Expr => parseExpression(text, labels, names);
  const out: Omit<BreakpointSpec, 'addr'> = {};
  if (b.condition?.trim()) out.condition = parse(b.condition);
  if (b.hitCondition?.trim()) {
    const m = /^\s*(>=|%)?\s*(\d+)\s*$/.exec(b.hitCondition);
    if (!m || !Number(m[2])) throw new Error(t('Hit count: 5 (from the fifth time on) or % 50 (every fiftieth time).'));
    out.hit = m[1] === '%' ? { every: Number(m[2]) } : { from: Number(m[2]) };
  }
  if (b.logMessage) {
    out.log = b.logMessage.split(/(\{[^}]*\})/).filter(Boolean).map((p) => (/^\{.*\}$/.test(p) ? parse(p.slice(1, -1)) : p));
  }
  return out;
}

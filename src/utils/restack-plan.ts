import { msg, str } from '@lit/localize';
import type { RestackPlan } from '../types/git.types.ts';

/** The first conflict in a plan, as a sentence, or null when it applies cleanly. */
export function restackConflictMessage(plan: RestackPlan): string | null {
  const step = plan.steps.find((s) => s.status === 'conflict');
  if (!step) return null;
  const where = step.conflictCommit ? msg(str` at "${step.conflictCommit}"`) : '';
  const blocked = plan.steps.filter((s) => s.status === 'blocked').map((s) => s.branch);
  const tail = blocked.length > 0 ? msg(str` (${blocked.join(', ')} above it would wait on it)`) : '';
  return msg(str`Restacking would conflict: ${step.branch}${where} in ${step.conflictFiles.join(', ')}${tail}. Nothing was changed — rebase ${step.branch} onto ${step.onto} to resolve it, then restack again.`);
}

/** One line per branch that would change, for the confirmation dialog. */
export function restackSummaryLines(plan: RestackPlan): string[] {
  return plan.steps.flatMap((s) => {
    switch (s.status) {
      case 'restacked':
        return [
          s.commits === 1
            ? msg(str`• ${s.branch} → onto ${s.onto} (${s.commits} commit)`)
            : msg(str`• ${s.branch} → onto ${s.onto} (${s.commits} commits)`),
        ];
      case 'merged':
        return [msg(str`• ${s.branch} is already merged into ${s.onto} — skipped; branches above it move onto ${s.onto}`)];
      default:
        return [];
    }
  });
}

/** Branches a successful restack moved. */
export function restackedCount(plan: RestackPlan): number {
  return plan.steps.filter((s) => s.status === 'restacked').length;
}

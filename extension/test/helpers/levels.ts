// The three-level result (Session 28). The suites that compare with the Python engine, or that lock a red rule, judge
// the red level alone: for them hidden text without proof of intent (`review`) is the former `clean`. What the yellow
// level shows on those same files is frozen text by text in three-levels.test.ts.
import type { Report } from '../../src/engine/schema';

export function redVerdict(report: Report): Exclude<Report['verdict'], 'review'> {
  return report.verdict === 'review' ? 'clean' : report.verdict;
}

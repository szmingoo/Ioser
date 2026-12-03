import { diffLines } from 'diff';
import type { AppDiffEvidence } from './app-version-diff';

export function compareAppEvidence({ baseline, target }: AppDiffEvidence) {
  const lines = diffLines(baseline ?? '', target ?? '', { timeout: 25, maxEditLength: 128 });
  return lines && { baseline: lines.filter(line => !line.added), target: lines.filter(line => !line.removed) };
}

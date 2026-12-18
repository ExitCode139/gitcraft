/**
 * The sidebar ref filter: which ref the center history list is currently
 * limited to. The shell owns the instance (applyRefFilter); the sidebar passes
 * it straight through; the branch and tag lists read it to highlight the row
 * that produced it (user-reported 2026-12-18: clicking a tag left the tree
 * with no selection feedback at all). Shared module so shell, sidebar and
 * both lists agree on one shape.
 */
export type RefFilterType = 'localBranch' | 'remoteBranch' | 'tag';

export interface RefFilter {
  refType: RefFilterType;
  name: string;
  oid: string;
}
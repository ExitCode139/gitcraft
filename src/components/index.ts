/**
 * Component exports
 * All GitCraft web components are registered here
 */

// Common components
export * from './common/index.ts';

// Tower rewrite Task 5: the graph components (canvas + drill-down view)
// are gone — the Tower list and ui-commit-detail live under src/ui/center.

// Panel components
export * from './panels/index.ts';

// Welcome components
export * from './welcome/index.ts';

// Tower rewrite Task 8: the sidebar barrel is gone — the Tower sidebar lives
// under src/ui/sidebar/ and registers itself through ui-shell's imports.
// gn-commit-panel (the composer host, Task 6 ruling) stays in
// components/sidebar/ and is side-effect imported by ui-shell directly.

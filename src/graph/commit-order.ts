/**
 * Commit Order Engine
 *
 * The commit list is ordered topologically — a parent never appears above
 * its child — and each commit carries a stable color identity that the
 * renderer paints as the selected/hovered row stripe and the merge badge.
 *
 * History: this module began as the lane-assignment engine of the graph
 * visualization. The lane graph itself was removed on 2026-12-14 (user
 * ruling: "直接删了的好"); what remains is exactly what the commit list
 * consumes: row ordering, row indices, the total row count, color identity,
 * and the append state that lets pagination extend the list without
 * reordering already-visible rows.
 */

/**
 * Commit data required for ordering
 */
export interface GraphCommit {
  oid: string;
  parentIds: string[];
  timestamp: number;
  message: string;
  author: string;
  branch?: string;
}

export interface LayoutNode {
  oid: string;
  row: number;
  commit: GraphCommit;
  /**
   * Stable color identity for the branch line this commit belongs to.
   * Propagated along first-parent chains so a branch keeps one color even
   * when later pages arrive; unrelated branches get different colors.
   * Index 0 is the HEAD mainline.
   */
  colorIndex: number;
  /** True for commits on the HEAD first-parent chain (color 0). */
  mainline: boolean;
}

export interface GraphLayout {
  nodes: Map<string, LayoutNode>;
  totalRows: number;
  /**
   * Engine state at the end of the layout, enabling appendOrder() to extend
   * it with older pages without recomputing existing rows.
   */
  appendState?: LayoutAppendState;
}

export interface LayoutAppendState {
  /** Next unused branch color index */
  nextColorIndex: number;
  /** First-parent OID continuing the mainline beyond the laid-out set */
  mainlineContinuation?: string;
}

export interface CommitOrderOptions {
  /**
   * OID of the commit HEAD points at. Its first-parent chain is the
   * mainline and keeps color 0.
   */
  headOid?: string;
}

/**
 * Order commits topologically, children before parents, using commit
 * timestamps only as a tie-break among commits whose children are all
 * placed. Unlike a plain timestamp sort this is robust to clock skew and
 * rewritten history, where a parent can carry a NEWER timestamp than its
 * child.
 */
function topologicalOrder(commits: GraphCommit[]): GraphCommit[] {
  const commitMap = new Map<string, GraphCommit>();
  for (const commit of commits) {
    commitMap.set(commit.oid, commit);
  }

  // Number of children (within the loaded set) still unplaced per commit
  const pendingChildren = new Map<string, number>();
  for (const commit of commits) {
    for (const pid of commit.parentIds) {
      if (commitMap.has(pid)) {
        pendingChildren.set(pid, (pendingChildren.get(pid) ?? 0) + 1);
      }
    }
  }

  // Max-heap on timestamp (oid as deterministic tie-break)
  const heap: GraphCommit[] = [];
  const newer = (a: GraphCommit, b: GraphCommit): boolean =>
    a.timestamp !== b.timestamp ? a.timestamp > b.timestamp : a.oid < b.oid;
  const push = (c: GraphCommit): void => {
    heap.push(c);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (newer(heap[i], heap[parent])) {
        [heap[i], heap[parent]] = [heap[parent], heap[i]];
        i = parent;
      } else {
        break;
      }
    }
  };
  const pop = (): GraphCommit => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = 2 * i + 2;
        let largest = i;
        if (left < heap.length && newer(heap[left], heap[largest])) largest = left;
        if (right < heap.length && newer(heap[right], heap[largest])) largest = right;
        if (largest === i) break;
        [heap[i], heap[largest]] = [heap[largest], heap[i]];
        i = largest;
      }
    }
    return top;
  };

  // Start from tips: commits with no children in the set
  for (const commit of commits) {
    if (!pendingChildren.has(commit.oid)) {
      push(commit);
    }
  }

  const order: GraphCommit[] = [];
  const placed = new Set<string>();
  while (heap.length > 0) {
    const commit = pop();
    if (placed.has(commit.oid)) continue;
    placed.add(commit.oid);
    order.push(commit);
    for (const pid of commit.parentIds) {
      const remaining = pendingChildren.get(pid);
      if (remaining === undefined) continue;
      if (remaining <= 1) {
        pendingChildren.delete(pid);
        const parent = commitMap.get(pid);
        if (parent && !placed.has(pid)) {
          push(parent);
        }
      } else {
        pendingChildren.set(pid, remaining - 1);
      }
    }
  }

  // Defensive: git history is acyclic, but corrupt input must not drop
  // commits from the graph
  if (order.length < commits.length) {
    const remaining = commits
      .filter((c) => !placed.has(c.oid))
      .sort((a, b) => b.timestamp - a.timestamp);
    order.push(...remaining);
  }

  return order;
}

/**
 * Compute the first-parent chain of a commit within the given set.
 * `continuation` is the first-parent OID where the chain leaves the set
 * (undefined when the chain ends at a root).
 */
function firstParentChain(
  startOid: string | undefined,
  commitMap: Map<string, GraphCommit>
): { chain: Set<string>; continuation?: string } {
  const chain = new Set<string>();
  let current = startOid;
  while (current !== undefined && commitMap.has(current) && !chain.has(current)) {
    chain.add(current);
    current = commitMap.get(current)!.parentIds[0];
  }
  return {
    chain,
    continuation: current !== undefined && !chain.has(current) ? current : undefined,
  };
}

/**
 * Assign rows and colors to commits.
 *
 * - Rows follow a topological order (children above parents), one commit
 *   per row.
 * - The HEAD first-parent chain is the mainline and keeps color 0.
 * - Other commits inherit the color of a child they are the first parent
 *   of; commits starting a new branch line get a fresh color.
 *
 * The returned layout carries `appendState`, which lets `appendOrder()`
 * extend it with older pages without disturbing already-assigned rows or
 * colors.
 */
export function assignOrder(
  commits: GraphCommit[],
  options: CommitOrderOptions = {}
): GraphLayout {
  const layout: GraphLayout = { nodes: new Map(), totalRows: 0 };

  const commitMap = new Map<string, GraphCommit>(commits.map((c) => [c.oid, c]));
  const { chain, continuation } = firstParentChain(options.headOid, commitMap);
  // Color 0 belongs to the mainline whenever a HEAD exists — even when its
  // chain is not in THIS page (e.g. detached HEAD on an older commit): the
  // mainline may arrive via appendOrder later and must not collide with an
  // unrelated branch that took color 0 in the first page.
  const hasMainline = options.headOid !== undefined;
  const state: LayoutAppendState = {
    nextColorIndex: hasMainline ? 1 : 0,
    mainlineContinuation: continuation,
  };

  layoutInto(layout, commits, chain, state);
  return layout;
}

/**
 * Append a page of OLDER commits to an existing layout without recomputing
 * it: rows and colors of already-laid-out commits stay exactly as they are,
 * so "load more" doesn't make the visible list jump.
 *
 * Falls back are the caller's job: a changed filter or a refresh needs a
 * full `assignOrder()` recompute.
 */
export function appendOrder(layout: GraphLayout, newCommits: GraphCommit[]): GraphLayout {
  const state = layout.appendState;
  if (!state) {
    throw new Error('appendOrder requires a layout produced by assignOrder');
  }

  const fresh = newCommits.filter((c) => !layout.nodes.has(c.oid));
  if (fresh.length === 0) {
    return layout;
  }

  // Continue the mainline chain into the new page
  const freshMap = new Map<string, GraphCommit>(fresh.map((c) => [c.oid, c]));
  const { chain, continuation } = firstParentChain(state.mainlineContinuation, freshMap);
  state.mainlineContinuation = continuation;

  layoutInto(layout, fresh, chain, state);
  return layout;
}

/**
 * Core ordering pass shared by assignOrder (empty layout) and appendOrder
 * (existing layout). Places `commits` below the current rows, threading
 * color allocation through `state`.
 */
function layoutInto(
  layout: GraphLayout,
  commits: GraphCommit[],
  mainline: Set<string>,
  state: LayoutAppendState
): void {
  layout.appendState = state;
  if (commits.length === 0) {
    return;
  }

  const { nodes } = layout;
  const freshOids = new Set(commits.map((c) => c.oid));

  // Children within this batch...
  const childrenMap = new Map<string, string[]>();
  for (const commit of commits) {
    for (const parentId of commit.parentIds) {
      const children = childrenMap.get(parentId) || [];
      children.push(commit.oid);
      childrenMap.set(parentId, children);
    }
  }
  // ...plus already-laid-out boundary nodes whose parents arrive in this
  // batch, so a parent placed now still inherits the color of a child that
  // was laid out earlier.
  for (const node of nodes.values()) {
    if (!node.commit.parentIds.some((pid) => !nodes.has(pid))) continue;
    for (const pid of node.commit.parentIds) {
      if (freshOids.has(pid)) {
        const children = childrenMap.get(pid) || [];
        children.push(node.oid);
        childrenMap.set(pid, children);
      }
    }
  }

  const sortedCommits = topologicalOrder(commits);
  const startRow = layout.totalRows;

  // Process commits from newest to oldest, rows continuing below the
  // existing layout
  for (let i = 0; i < sortedCommits.length; i++) {
    const commit = sortedCommits[i];
    const row = startRow + i;
    const children = childrenMap.get(commit.oid) || [];
    const isMainline = mainline.has(commit.oid);

    let colorIndex: number | undefined;
    if (isMainline) {
      // Mainline commits always keep color 0
      colorIndex = 0;
    } else {
      // Inherit the branch color from a child this commit is the first
      // parent of — that child's branch line continues through it
      for (const childOid of children) {
        const childNode = nodes.get(childOid);
        if (childNode && childNode.commit.parentIds[0] === commit.oid) {
          // Mainline color 0 never leaks sideways into a branch line
          if (childNode.mainline) continue;
          colorIndex = childNode.colorIndex;
          break;
        }
      }
    }
    if (colorIndex === undefined) {
      colorIndex = state.nextColorIndex++;
    }

    nodes.set(commit.oid, {
      oid: commit.oid,
      row,
      commit,
      colorIndex,
      mainline: isMainline,
    });
  }

  layout.totalRows = startRow + sortedCommits.length;
}
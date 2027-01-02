import { expect } from '@open-wc/testing';

import {
  runProviderListLoad,
  type ProviderListLoadOptions,
  type ProviderListTarget,
} from '../provider-list-controller.ts';

/**
 * Unit tests for the shared provider-list fetch controller.
 *
 * The controller owns the skeleton all twelve provider list loads share:
 * entry guard, 3-field identity capture, the staleness re-check in BOTH
 * the try and the catch paths, the requestId guard (github, per list),
 * the start/settle flag hooks, and the error fallback plumbing. Page
 * bookkeeping (counter hasMore, cursor nextPage, capped) is dialog-side
 * and rides the onSuccess closure -- these tests pin that the controller
 * hands the payload through untouched.
 */

interface TestResult<T> {
  success: boolean;
  data?: T;
  error?: { message?: string };
}

interface TestState {
  repoPath: string | null;
  detectedRepo: object | null;
  accountId: string | null;
}

function statefulTarget(initial: Partial<TestState> = {}): {
  state: TestState;
  capture: () => ProviderListTarget;
  isStale: (target: ProviderListTarget) => boolean;
  mutate: (patch: Partial<TestState>) => void;
} {
  const state: TestState = {
    repoPath: initial.repoPath ?? '/repo',
    detectedRepo: initial.detectedRepo ?? { id: 1 },
    accountId: initial.accountId ?? 'acc-1',
  };
  return {
    state,
    capture: () => ({
      repoPath: state.repoPath,
      detectedRepo: state.detectedRepo,
      accountId: state.accountId,
    }),
    isStale: (target: ProviderListTarget) =>
      state.repoPath !== target.repoPath ||
      state.detectedRepo !== target.detectedRepo ||
      state.accountId !== target.accountId,
    mutate: (patch: Partial<TestState>) => {
      Object.assign(state, patch);
    },
  };
}

function baseOptions<T>(
  overrides: Partial<ProviderListLoadOptions<T>> = {},
): ProviderListLoadOptions<T> {
  const fx = statefulTarget();
  return {
    capture: fx.capture,
    canLoad: () => true,
    isStale: fx.isStale,
    resolveAccountId: () => 'acc-1',
    call: () => Promise.resolve<TestResult<T>>({ success: true, data: [] as T }),
    onSuccess: () => {},
    errorFallback: 'fallback!',
    setError: () => {},
    ...overrides,
  };
}

describe('runProviderListLoad', () => {
  it('success path: onStart fires, onSuccess receives the data, onSettled fires, no error', async () => {
    const calls: string[] = [];
    let received: unknown;
    const options = baseOptions<string[]>({
      onStart: () => calls.push('start'),
      onSettled: () => calls.push('settled'),
      call: () => {
        calls.push('call');
        return Promise.resolve({ success: true, data: ['pr-1'] });
      },
      onSuccess: (data) => {
        received = data;
      },
      setError: () => calls.push('error'),
    });

    await runProviderListLoad(options);

    expect(received).to.deep.equal(['pr-1']);
    expect(calls).to.deep.equal(['start', 'call', 'settled']);
  });

  it('service error without a message uses the errorFallback', async () => {
    const errors: Array<string | null> = [];
    const options = baseOptions<string[]>({
      call: () => Promise.resolve({ success: false }),
      setError: (message) => errors.push(message),
    });

    await runProviderListLoad(options);

    expect(errors).to.deep.equal(['fallback!']);
  });

  it('service error prefers result.error.message; the errorBranch axis decides success-without-data', async () => {
    // Prefer the service message over the fallback.
    const preferred: Array<string | null> = [];
    await runProviderListLoad(
      baseOptions<string[]>({
        call: () => Promise.resolve({ success: false, error: { message: 'boom' } }),
        setError: (message) => preferred.push(message),
      }),
    );
    expect(preferred).to.deep.equal(['boom']);

    // 'any-miss' (bare else): success with falsy data still errors.
    const anyMiss: Array<string | null> = [];
    await runProviderListLoad(
      baseOptions<string[]>({
        errorBranch: 'any-miss',
        call: () => Promise.resolve({ success: true, data: undefined }),
        setError: (message) => anyMiss.push(message),
      }),
    );
    expect(anyMiss).to.deep.equal(['fallback!']);

    // 'unsuccessful-only' (else if (!result.success)): stays silent.
    const guarded: Array<string | null> = [];
    await runProviderListLoad(
      baseOptions<string[]>({
        errorBranch: 'unsuccessful-only',
        call: () => Promise.resolve({ success: true, data: undefined }),
        setError: (message) => guarded.push(message),
      }),
    );
    expect(guarded).to.deep.equal([]);
  });

  it('thrown errors use err.message, falling back to the errorFallback for non-Errors', async () => {
    const errors: Array<string | null> = [];
    const options = baseOptions<string[]>({
      setError: (message) => errors.push(message),
    });

    await runProviderListLoad({
      ...options,
      call: () => Promise.reject(new Error('x')),
    });
    await runProviderListLoad({
      ...options,
      call: () => Promise.reject('not an error'),
    });

    expect(errors).to.deep.equal(['x', 'fallback!']);
  });

  it('a stale repoPath discards the result (try path)', async () => {
    const fx = statefulTarget();
    let successCalled = false;
    let settledCalled = false;
    await runProviderListLoad(
      baseOptions<string[]>({
        capture: fx.capture,
        isStale: fx.isStale,
        call: async () => {
          fx.mutate({ repoPath: '/other-repo' });
          return { success: true, data: ['pr-1'] };
        },
        onSuccess: () => {
          successCalled = true;
        },
        setError: () => {
          throw new Error('error must not be written when stale');
        },
        onSettled: () => {
          settledCalled = true;
        },
      }),
    );

    expect(successCalled).to.equal(false);
    expect(settledCalled).to.equal(false);
  });

  it('a stale detectedRepo discards the result', async () => {
    const fx = statefulTarget();
    let successCalled = false;
    await runProviderListLoad(
      baseOptions<string[]>({
        capture: fx.capture,
        isStale: fx.isStale,
        call: async () => {
          fx.mutate({ detectedRepo: { id: 2 } });
          return { success: true, data: ['pr-1'] };
        },
        onSuccess: () => {
          successCalled = true;
        },
        setError: () => {
          throw new Error('error must not be written when stale');
        },
      }),
    );

    expect(successCalled).to.equal(false);
  });

  it('a stale accountId discards the result', async () => {
    const fx = statefulTarget();
    let successCalled = false;
    await runProviderListLoad(
      baseOptions<string[]>({
        capture: fx.capture,
        isStale: fx.isStale,
        call: async () => {
          fx.mutate({ accountId: 'acc-2' });
          return { success: true, data: ['pr-1'] };
        },
        onSuccess: () => {
          successCalled = true;
        },
        setError: () => {
          throw new Error('error must not be written when stale');
        },
      }),
    );

    expect(successCalled).to.equal(false);
  });

  it('the staleness check also runs in the CATCH path', async () => {
    const fx = statefulTarget();
    await runProviderListLoad(
      baseOptions<string[]>({
        capture: fx.capture,
        isStale: fx.isStale,
        call: async () => {
          fx.mutate({ repoPath: '/other-repo' });
          throw new Error('x');
        },
        setError: () => {
          throw new Error('error must not be written when stale');
        },
      }),
    );
    // Reaching here without throwing is the assertion.
    expect(true).to.equal(true);
  });

  it('canLoad false skips the call and the start hook entirely', async () => {
    let started = false;
    let called = false;
    await runProviderListLoad(
      baseOptions<string[]>({
        canLoad: () => false,
        onStart: () => {
          started = true;
        },
        call: () => {
          called = true;
          return Promise.resolve({ success: true, data: [] });
        },
      }),
    );

    expect(started).to.equal(false);
    expect(called).to.equal(false);
  });

  it('onStart fires before the call; without it the controller touches nothing first', async () => {
    const order: string[] = [];
    await runProviderListLoad(
      baseOptions<string[]>({
        onStart: () => order.push('start'),
        call: () => {
          order.push('call');
          return Promise.resolve({ success: true, data: [] });
        },
      }),
    );
    expect(order).to.deep.equal(['start', 'call']);

    order.length = 0;
    await runProviderListLoad(
      baseOptions<string[]>({
        call: () => {
          order.push('call');
          return Promise.resolve({ success: true, data: [] });
        },
      }),
    );
    expect(order).to.deep.equal(['call']);
  });

  it('requestId guard: a superseded first load is discarded', async () => {
    let counter = 0;
    const requestId = {
      next: () => ++counter,
      current: () => counter,
    };
    let resolveFirst: ((value: TestResult<string[]>) => void) | undefined;
    const firstCall = new Promise<TestResult<string[]>>((resolve) => {
      resolveFirst = resolve;
    });

    const landed: string[][] = [];
    const options = baseOptions<string[]>({
      requestId,
      call: () => firstCall,
      onSuccess: (data) => landed.push(data),
    });

    const first = runProviderListLoad(options);
    // The second load supersedes the first (bumps the requestId) and lands.
    const second = runProviderListLoad({
      ...options,
      call: () => Promise.resolve({ success: true, data: ['second'] }),
    });
    await second;
    resolveFirst?.({ success: true, data: ['first'] });
    await first;

    expect(landed).to.deep.equal([['second']]);
  });

  it('onSuccess receives the payload untouched (array and cursor object)', async () => {
    const received: unknown[] = [];
    await runProviderListLoad(
      baseOptions<string[]>({
        call: () => Promise.resolve({ success: true, data: ['a', 'b'] }),
        onSuccess: (data) => received.push(data),
      }),
    );
    await runProviderListLoad(
      baseOptions<{ issues: string[]; nextPage: number | null }>({
        call: () =>
          Promise.resolve({
            success: true,
            data: { issues: ['i-1'], nextPage: 3 },
          }),
        onSuccess: (data) => received.push(data),
      }),
    );

    expect(received).to.deep.equal([['a', 'b'], { issues: ['i-1'], nextPage: 3 }]);
  });

  it('settledGuard overrides the finally gate (the github PR two-field shape)', async () => {
    const fx = statefulTarget();
    // Stale target, but settledGuard says the flag still clears.
    let settledWhenStale = false;
    await runProviderListLoad(
      baseOptions<string[]>({
        capture: fx.capture,
        isStale: fx.isStale,
        call: async () => {
          fx.mutate({ repoPath: '/other-repo' });
          return { success: true, data: [] };
        },
        onSettled: () => {
          settledWhenStale = true;
        },
        settledGuard: () => true,
      }),
    );
    expect(settledWhenStale).to.equal(true);

    // Default gate: the stale target blocks the settle hook.
    let settledByDefault = false;
    const fx2 = statefulTarget();
    await runProviderListLoad(
      baseOptions<string[]>({
        capture: fx2.capture,
        isStale: fx2.isStale,
        call: async () => {
          fx2.mutate({ repoPath: '/other-repo' });
          return { success: true, data: [] };
        },
        onSettled: () => {
          settledByDefault = true;
        },
      }),
    );
    expect(settledByDefault).to.equal(false);
  });

  it('the resolved accountId threads into the call, not the captured one', async () => {
    const seen: Array<string | null> = [];
    await runProviderListLoad(
      baseOptions<string[]>({
        resolveAccountId: () => 'resolved-account',
        call: (_target, accountId) => {
          seen.push(accountId);
          return Promise.resolve({ success: true, data: [] });
        },
      }),
    );

    expect(seen).to.deep.equal(['resolved-account']);
  });
});
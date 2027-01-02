/**
 * Shared base class for Git hosting provider integration dialogs
 * (`ui-github-dialog`, `ui-gitlab-dialog`, `ui-bitbucket-dialog`, `ui-azure-devops-dialog`).
 *
 * Centralizes:
 * - Dialog open / repositoryPath lifecycle (`willUpdate`, `updated`, `disconnectedCallback`)
 * - Generation counters (`loadGeneration`, `detectGeneration`, `repoGeneration`,
 *   `commentLoadGeneration`, `commentPostGeneration`) and in-flight account operation
 *   tracking (`initInFlight`, `accountOpInFlight`, `pendingRepoReconcile`)
 * - Repository-scoped draft reset and deferred repo reconciliation when a repository
 *   switch occurs mid-account-operation
 * - Race-safe create operation runner (`runCreateOperation`) that pins repository,
 *   generation, and selected account across async token retrieval and API execution
 * - Inline PR/MR review comments drawer state, loading, posting, and rendering
 * - Common empty states (`renderNoRepo`) and formatting utilities
 */

import { LitElement, html, css, nothing, unsafeCSS, type TemplateResult } from 'lit';
import { property, state } from 'lit/decorators.js';
import { msg, str } from '@lit/localize';
import * as gitService from '../../services/git.service.ts';
import * as aiReviewService from '../../services/ai-review.service.ts';
import type {
  AiBranchReviewResult,
  AiReviewFinding,
  CommentResolutionPatch,
  CiFailureExplanation,
} from '../../services/ai-review.service.ts';
import * as unifiedProfileService from '../../services/unified-profile.service.ts';
import {
  unifiedProfileStore,
  getAccountsByType,
  selectDefaultGlobalAccount,
  getActiveProfilePreferredAccount,
} from '../../stores/unified-profile.store.ts';
import { showConfirm } from '../../services/dialog.service.ts';
import { showToast } from '../../services/notification.service.ts';
import { openExternalUrl, handleExternalLink } from '../../utils/external-link.ts';
import type { CommandResult } from '../../types/api.types.ts';
import type { IntegrationAccount, IntegrationType } from '../../types/unified-profile.types.ts';
import './ui-ai-review-panel.ts';

/**
 * Shared CSS rules for all Git hosting provider dialogs:
 * - Dialog content & tab bar layout
 * - Connection status header & token form fields
 * - Inline PR/MR review comments drawer
 * - Empty, loading, and error states
 */

/**
 * The list-item card body shared by the four provider dialogs' PR/MR,
 * issue and work-item lists (D4 Task 1). The declaration bodies were
 * byte-identical across all four; only the selector lists diverge
 * (github `.pr-item` + a separate `.issue-item`, gitlab `.mr-item,
 * .issue-item`, bitbucket `.pr-item, .issue-item`, azure `.pr-item` +
 * `.work-item`), so the factory takes the selectors. `wrapperSelector`
 * restores the card border-radius inside a `.pr-card-wrapper` (gitlab
 * wraps `.mr-item`, the others `.pr-item`; github's `.issue-item` has
 * no wrapper rule).
 */
export function providerListItemStyles(
  selectors: string,
  wrapperSelector?: string,
): ReturnType<typeof css> {
  const wrapper = wrapperSelector
    ? css`
        .pr-card-wrapper ${unsafeCSS(wrapperSelector)} {
          border-radius: 0;
        }
      `
    : css``;
  return css`
    ${unsafeCSS(selectors)} {
      display: flex;
      align-items: flex-start;
      gap: var(--spacing-md);
      padding: var(--spacing-md);
      background: var(--bg-tertiary);
      border-radius: var(--radius-md);
      cursor: pointer;
      transition: background var(--transition-fast);
    }

    ${unsafeCSS(selectors)}:hover {
      background: var(--bg-hover);
    }

    ${wrapper}
  `;
}

/**
 * The pipeline-list card body (align-items: center — the one family
 * difference from providerListItemStyles), shared by gitlab, bitbucket
 * and azure DevOps.
 */
export function providerPipelineItemStyles(): ReturnType<typeof css> {
  return css`
    .pipeline-item {
      display: flex;
      align-items: center;
      gap: var(--spacing-md);
      padding: var(--spacing-md);
      background: var(--bg-tertiary);
      border-radius: var(--radius-md);
      cursor: pointer;
      transition: background var(--transition-fast);
    }

    .pipeline-item:hover {
      background: var(--bg-hover);
    }
  `;
}

export const providerDialogBaseStyles = css`
  .content {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-md);
    min-height: 400px;
    max-height: 70vh;
  }

  .tabs {
    display: flex;
    gap: var(--spacing-xs);
    border-bottom: 1px solid var(--border);
    padding-bottom: var(--spacing-sm);
  }

  .tab {
    padding: var(--spacing-xs) var(--spacing-md);
    border: none;
    background: none;
    color: var(--text-2);
    font-size: var(--font-size-sm);
    cursor: pointer;
    border-radius: var(--radius-sm);
    transition: all var(--transition-fast);
  }

  .tab:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .tab.active {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: var(--font-weight-medium);
  }

  .tab-content {
    flex: 1;
    overflow: auto;
  }

  .connection-status {
    display: flex;
    align-items: center;
    gap: var(--spacing-md);
    padding: var(--spacing-md);
    background: var(--bg-tertiary);
    border-radius: var(--radius-md);
  }

  .user-info {
    flex: 1;
  }

  .user-name {
    font-weight: var(--font-weight-semibold);
    color: var(--text);
  }

  .token-form {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-md);
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-xs);
  }

  .form-group label {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    color: var(--text-2);
  }

  .form-group input,
  .form-group textarea,
  .form-group select {
    padding: 7px 10px;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--bg-input);
    color: var(--text);
    font-size: 13px;
  }

  .form-group textarea {
    min-height: 100px;
    resize: vertical;
    font-family: inherit;
  }

  .form-group input:focus,
  .form-group textarea:focus,
  .form-group select:focus {
    outline: none;
    border-color: var(--accent);
  }

  .help-text {
    font-size: var(--font-size-xs);
    color: var(--text-3);
  }

  .help-link {
    color: var(--accent);
    text-decoration: none;
  }

  .help-link:hover {
    text-decoration: underline;
  }

  .pr-card-wrapper {
    display: flex;
    flex-direction: column;
    background: var(--bg-tertiary);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .pr-comments-drawer {
    border-top: 1px solid var(--border);
    padding: var(--spacing-md);
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-sm);
  }

  .pr-comments-list {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-sm);
    max-height: 240px;
    overflow-y: auto;
  }

  .pr-comment-item {
    padding: var(--spacing-sm);
    background: var(--bg-tertiary);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
  }

  .pr-comment-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-sm);
    margin-bottom: var(--spacing-xs);
    font-size: var(--font-size-xs);
    color: var(--text-3);
  }

  .pr-comment-author {
    font-weight: var(--font-weight-semibold);
    color: var(--text);
  }

  .pr-comment-location {
    font-family: var(--font-family-mono);
    background: var(--bg-hover);
    color: var(--accent);
    padding: 1px 6px;
    border-radius: var(--radius-sm);
  }

  .pr-comment-body {
    font-size: var(--font-size-sm);
    color: var(--text);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .pr-comments-empty {
    font-size: var(--font-size-xs);
    color: var(--text-3);
    padding: var(--spacing-xs) 0;
  }

  .pr-comment-form {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-xs);
    margin-top: var(--spacing-xs);
  }

  .pr-comment-inline-fields {
    display: flex;
    gap: var(--spacing-xs);
  }

  .pr-comment-file-input {
    flex: 1;
    padding: 6px var(--spacing-sm);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--text);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
  }

  .pr-comment-line-input {
    width: 90px;
    padding: 6px var(--spacing-sm);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--text);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
  }

  .pr-comment-input-row {
    display: flex;
    gap: var(--spacing-xs);
    align-items: flex-end;
  }

  .pr-comment-body-input {
    flex: 1;
    padding: var(--spacing-xs) var(--spacing-sm);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--text);
    font-size: var(--font-size-sm);
    font-family: inherit;
    resize: vertical;
    min-height: 48px;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: var(--spacing-xl);
    color: var(--text-3);
    text-align: center;
  }

  .empty-state svg {
    width: 48px;
    height: 48px;
    margin-bottom: var(--spacing-md);
    opacity: 0.5;
  }

  .loading {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--spacing-xl);
    color: var(--text-3);
  }

  .connection-actions {
    display: flex;
    gap: var(--spacing-sm);
    margin-left: auto;
  }

  .pr-comments-drawer-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-sm);
  }

  .pr-comments-drawer-title {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--text-2);
  }

  .pr-ai-review-btn,
  .pr-generate-fix-btn,
  .ci-explain-btn {
    font-size: var(--font-size-xs);
    padding: 2px 8px;
  }

  .pr-generate-fix-btn {
    margin-left: auto;
  }

  .ci-explainer-container {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-xs);
    margin-top: var(--spacing-xs);
  }
`;

export interface PrReviewComment {
  id: string | number;
  body: string;
  author: string;
  avatarUrl?: string | null;
  createdAt: string;
  filePath?: string | null;
  line?: number | null;
}

export interface CreateOperationConfig<TDetectedRepo, TResult> {
  successMessage: string;
  failureMessage: string;
  execute: (
    repo: TDetectedRepo,
    accountId: string | null,
  ) => Promise<CommandResult<TResult>>;
  onSuccess: (result: TResult) => Promise<void> | void;
}

export abstract class UiProviderDialogBase<
  TDetectedRepo,
  TConnectionStatus extends { connected?: boolean },
  TTab extends string,
> extends LitElement {
  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: String }) repositoryPath = '';
  @property({ type: Boolean }) backButton = false;
  @property({ type: String }) attachToProfileName = '';

  @state() protected activeTab: TTab = 'connection' as TTab;
  @state() protected connectionStatus: TConnectionStatus | null = null;
  @state() protected detectedRepo: TDetectedRepo | null = null;
  @state() protected isLoading = false;
  @state() protected isDetectingRepo = false;
  @state() protected error: string | null = null;

  @state() protected accounts: IntegrationAccount[] = [];
  @state() protected selectedAccountId: string | null = null;

  // True after the user clicked "+ Add Account" and before the new account is saved.
  protected isAddingAccount = false;
  // True after the user explicitly picked an account via the selector in this session.
  protected hasManualAccountSelection = false;

  // Monotonic counters so superseded async operations cannot overwrite newer state.
  protected loadGeneration = 0;
  protected detectGeneration = 0;
  protected repoGeneration = 0;
  protected initInFlight = false;
  protected accountOpInFlight = 0;
  protected pendingRepoReconcile = false;

  // Inline PR/MR review comments state
  @state() protected expandedPrNumber: number | null = null;
  @state() protected prComments: Record<number, PrReviewComment[]> = {};
  @state() protected loadingCommentsForPr: number | null = null;
  @state() protected commentBodyInput = '';
  @state() protected commentFilePathInput = '';
  @state() protected commentLineInput = '';
  @state() protected postingCommentForPr: number | null = null;
  protected commentLoadGeneration = 0;
  protected commentPostGeneration = 0;

  // AI Branch Review, Comment-to-Patch, and CI Failure Explainer state (#623, #624, #626)
  @state() protected aiReviewByPr: Record<number, AiBranchReviewResult> = {};
  @state() protected aiReviewLoadingForPr: number | null = null;
  @state() protected aiPatchByPr: Record<number, CommentResolutionPatch> = {};
  @state() protected aiPatchLoadingForPr: number | null = null;
  @state() protected aiPatchLoadingForCommentId: string | number | null = null;
  @state() protected applyingAiPatchForPr: number | null = null;
  @state() protected aiReviewErrorByPr: Record<number, string> = {};
  @state() protected activeCiCheckName: string | null = null;
  @state() protected aiCiExplanation: CiFailureExplanation | null = null;
  @state() protected aiCiLoading = false;
  @state() protected aiCiError: string | null = null;
  protected aiReviewGeneration = 0;
  protected aiPatchGeneration = 0;
  protected aiCiExplainGeneration = 0;

  protected unsubscribeStore?: () => void;

  /** Human-readable provider name used in common empty-state copy. */
  protected abstract readonly providerDisplayName: string;

  /** Canonical integration type for account management events. */
  protected abstract readonly integrationType: IntegrationType;

  /** Noun used in comment error messages ('PR' or 'MR'). */
  protected readonly reviewCommentNoun: 'PR' | 'MR' = 'PR';

  /** Load initial account/connection/repo state when the dialog opens or switches account. */
  protected abstract loadInitialData(): Promise<void>;

  /** Detect the provider repository for `this.repositoryPath`. */
  protected abstract detectRepo(loadData?: boolean, selectAccount?: boolean): Promise<void>;

  /** Clear provider-specific repo-scoped drafts, lists, pagination flags, and request IDs. */
  protected abstract resetProviderRepoScopedState(): void;

  /** Outbound host to check before loading/posting review comments. */
  protected abstract getCommentsOutboundHost(repo: TDetectedRepo): string;

  /** Fetch review comments for a PR/MR. */
  protected abstract fetchPrComments(
    repo: TDetectedRepo,
    prNumber: number,
    accountId: string | null,
  ): Promise<CommandResult<PrReviewComment[]>>;

  /** Post a review comment on a PR/MR. */
  protected abstract postPrComment(
    repo: TDetectedRepo,
    prNumber: number,
    body: string,
    path: string | undefined,
    line: number | undefined,
    commitId: string | undefined,
    accountId: string | null,
  ): Promise<CommandResult<PrReviewComment>>;

  /** Whether the dialog is currently connected for the detected repository. */
  protected isConnectedForComments(): boolean {
    return Boolean(this.connectionStatus?.connected);
  }

  /** Optional hook invoked when `open` transitions to `true` before `loadInitialData()`. */
  protected onBeforeOpen(): void {
    // Subclasses can override (e.g. Bitbucket data-ready attribute, ADO Entra flow cleanup)
  }

  /** Optional hook invoked before closing or navigating to manage-accounts. */
  protected onBeforeCloseOrNavigate(): void {
    // Subclasses can override (e.g. ADO Entra flow cleanup)
  }

  /**
   * Sync `this.accounts` from `unifiedProfileStore` for `this.integrationType`.
   * Subclasses may override to avoid replacing `this.accounts` when shallowly unchanged.
   */
  protected syncAccountsFromStore(): void {
    this.accounts = getAccountsByType(this.integrationType);
  }

  /**
   * Apply a store-selected account to component state (e.g. setting `selectedAccountId`
   * and any account-specific form inputs like `instanceUrlInput` or `organizationInput`).
   */
  protected applyStoreSelectedAccount(account: IntegrationAccount | undefined): void {
    this.selectedAccountId = account?.id ?? null;
  }

  /**
   * Resolve the preferred account when `unifiedProfileStore` emits a profile switch or
   * initial account list. Subclasses can override to match against `this.detectedRepo`
   * (e.g. GitLab instance URL or Azure DevOps organization).
   */
  protected resolveStorePreferredAccount(includeGlobalDefault: boolean): IntegrationAccount | undefined {
    const preferred = getActiveProfilePreferredAccount(this.integrationType);
    if (preferred) return preferred;
    if (includeGlobalDefault) {
      return selectDefaultGlobalAccount(this.integrationType) ?? this.accounts[0];
    }
    return this.accounts[0];
  }

  /**
   * Whether a store subscription update should skip re-selecting an account while
   * `initInFlight` is active (used by host-matching providers like GitLab and ADO).
   */
  protected readonly deferStoreSelectionDuringInit: boolean = false;

  /**
   * Subscribe to `unifiedProfileStore` and initialize `accounts` / `selectedAccountId`.
   * Automatically cleaned up in `disconnectedCallback()`.
   */
  protected setupUnifiedProfileSubscription(options?: { skipInitialSelectionWhenOpen?: boolean }): void {
    let lastActiveProfileId = unifiedProfileStore.getState().activeProfile?.id ?? null;
    this.unsubscribeStore = unifiedProfileStore.subscribe((state) => {
      this.syncAccountsFromStore();
      if (this.selectedAccountId && !this.accounts.some((a) => a.id === this.selectedAccountId)) {
        this.selectedAccountId = null;
      }
      const activeProfileId = state.activeProfile?.id ?? null;
      const deferForInit = this.deferStoreSelectionDuringInit && this.initInFlight;
      if (activeProfileId !== lastActiveProfileId) {
        lastActiveProfileId = activeProfileId;
        if (!this.isAddingAccount && !deferForInit && this.accounts.length > 0) {
          this.applyStoreSelectedAccount(
            this.resolveStorePreferredAccount(this.deferStoreSelectionDuringInit),
          );
        } else if (!this.isAddingAccount && !deferForInit && this.accounts.length === 0) {
          this.selectedAccountId = null;
        }
      } else if (
        !this.isAddingAccount &&
        !deferForInit &&
        !this.selectedAccountId &&
        this.accounts.length > 0
      ) {
        this.applyStoreSelectedAccount(this.resolveStorePreferredAccount(true));
      }
    });

    this.syncAccountsFromStore();
    if (
      this.accounts.length > 0 &&
      !this.selectedAccountId &&
      !(options?.skipInitialSelectionWhenOpen && this.open)
    ) {
      const initial =
        getActiveProfilePreferredAccount(this.integrationType) ??
        selectDefaultGlobalAccount(this.integrationType) ??
        this.accounts[0];
      this.applyStoreSelectedAccount(initial);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribeStore?.();
  }

  /**
   * Mirror a verified connection result into the shared unified-profile store so
   * other views (e.g. the profile manager's status dots) reflect it immediately.
   */
  protected syncSharedConnectionStatus(connected: boolean, accountId: string | null = this.selectedAccountId): void {
    if (accountId) {
      unifiedProfileStore
        .getState()
        .setAccountConnectionStatus(accountId, connected ? 'connected' : 'disconnected');
    }
  }

  protected handleManageAccounts(e: Event): void {
    this.onBeforeCloseOrNavigate();
    e.stopPropagation();
    this.dispatchEvent(
      new CustomEvent('manage-accounts', {
        detail: { integrationType: this.integrationType },
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected handleClose(): void {
    this.onBeforeCloseOrNavigate();
    this.dispatchEvent(new CustomEvent('close'));
  }

  protected renderAttachBreadcrumb(): TemplateResult | typeof nothing {
    return this.attachToProfileName
      ? html`<div class="attach-breadcrumb" data-testid="attach-breadcrumb">${msg('Adding to')} <strong>${this.attachToProfileName}</strong></div>`
      : nothing;
  }

  /** Whether interactive account setup (e.g. "+ Add Account" or org picker) is still pending. */
  protected isAccountSetupPending(): boolean {
    return this.isAddingAccount;
  }

  override async updated(changedProperties: Map<string, unknown>): Promise<void> {
    if (changedProperties.has('repositoryPath')) {
      this.resetRepoScopedDrafts();
      this.detectedRepo = null;
    }
    if (changedProperties.has('open') && this.open) {
      // Fresh open: re-derive the preferred account so a profile switch since
      // the last open is reflected. handleAccountChange() also calls
      // loadInitialData(), and we must NOT re-derive in that path or a manual
      // switch would immediately be overwritten.
      this.onBeforeOpen();
      this.isAddingAccount = false;
      this.hasManualAccountSelection = false;
      this.pendingRepoReconcile = false;
      this.selectedAccountId = null;
      await this.loadInitialData();
    } else if (changedProperties.has('repositoryPath') && this.open) {
      if (this.isAccountSetupPending() || this.accountOpInFlight > 0) {
        this.pendingRepoReconcile = true;
        if (this.repositoryPath) {
          await this.detectRepo(false, false);
        }
      } else if (
        this.initInFlight ||
        !this.connectionStatus ||
        (!this.repositoryPath && !this.selectedAccountId && !this.isAddingAccount && this.accounts.length > 0)
      ) {
        if (!this.isAddingAccount && !this.hasManualAccountSelection) {
          this.selectedAccountId = null;
        }
        await this.loadInitialData();
      } else if (this.repositoryPath) {
        await this.detectRepo();
      }
    }
  }

  /**
   * Reset inline PR/MR review comment drawer state and invalidate any
   * in-flight comment loads or posts.
   */
  protected resetCommentDrawerState(): void {
    this.commentLoadGeneration++;
    this.commentPostGeneration++;
    this.aiReviewGeneration++;
    this.aiPatchGeneration++;
    this.aiCiExplainGeneration++;
    this.expandedPrNumber = null;
    this.prComments = {};
    this.loadingCommentsForPr = null;
    this.commentBodyInput = '';
    this.commentFilePathInput = '';
    this.commentLineInput = '';
    this.postingCommentForPr = null;
    this.aiReviewByPr = {};
    this.aiReviewLoadingForPr = null;
    this.aiPatchByPr = {};
    this.aiPatchLoadingForPr = null;
    this.aiPatchLoadingForCommentId = null;
    this.applyingAiPatchForPr = null;
    this.aiReviewErrorByPr = {};
    this.activeCiCheckName = null;
    this.aiCiExplanation = null;
    this.aiCiLoading = false;
    this.aiCiError = null;
  }

  /**
   * Shared state transition when the user manually selects an account in the
   * account selector.
   */
  protected beginAccountSwitch(accountId: string): void {
    this.isAddingAccount = false;
    this.hasManualAccountSelection = true;
    this.pendingRepoReconcile = false;
    this.selectedAccountId = accountId;
    this.resetCommentDrawerState();
    this.connectionStatus = null;
    this.error = null;
  }

  /**
   * Shared state transition when the user clicks "+ Add Account".
   */
  protected beginAddAccount(): void {
    this.loadGeneration++;
    this.detectGeneration++;
    this.hasManualAccountSelection = false;
    this.pendingRepoReconcile = false;
    this.resetCommentDrawerState();
    this.initInFlight = false;
    this.isLoading = false;
    this.isDetectingRepo = false;
    this.isAddingAccount = true;
    this.activeTab = 'connection' as TTab;
    this.connectionStatus = null;
    this.selectedAccountId = null;
  }

  /**
   * Drop every create-* draft, leave any create-* tab, and reset repo-bound
   * lists when `repositoryPath` changes.
   */
  protected resetRepoScopedDrafts(): void {
    if (this.activeTab.startsWith('create-')) {
      this.activeTab = 'connection' as TTab;
    }
    this.repoGeneration++;
    this.detectGeneration++;
    this.isDetectingRepo = Boolean(this.open && this.repositoryPath);
    if (!this.initInFlight && this.accountOpInFlight === 0) {
      this.isLoading = false;
      this.error = null;
    }
    this.resetCommentDrawerState();
    this.detectedRepo = null;
    this.resetProviderRepoScopedState();
  }

  protected beginAccountOp(invalidateCurrentLoad = true): number {
    this.accountOpInFlight++;
    if (!invalidateCurrentLoad) {
      return this.loadGeneration;
    }
    const generation = ++this.loadGeneration;
    this.initInFlight = false;
    this.isLoading = true;
    this.error = null;
    return generation;
  }

  protected finishAccountOp(generation?: number): void {
    this.accountOpInFlight = Math.max(0, this.accountOpInFlight - 1);
    if (generation !== undefined && generation === this.loadGeneration) {
      this.isLoading = false;
    }
    if (
      this.accountOpInFlight === 0 &&
      !this.isAccountSetupPending() &&
      this.pendingRepoReconcile
    ) {
      this.pendingRepoReconcile = false;
      if (this.open && this.repositoryPath) {
        void this.detectRepo();
      }
    }
  }

  protected async runDisconnectOperation(
    deleteCredentials: () => Promise<void>,
    onDisconnected?: () => void,
  ): Promise<void> {
    const generation = this.beginAccountOp();
    const targetAccountId = this.selectedAccountId;

    try {
      await deleteCredentials();

      if (targetAccountId) {
        unifiedProfileStore
          .getState()
          .setAccountConnectionStatus(targetAccountId, 'disconnected');
      }
      if (generation !== this.loadGeneration || this.selectedAccountId !== targetAccountId) {
        return;
      }
      this.connectionStatus = null;
      this.resetCommentDrawerState();
      onDisconnected?.();
    } catch (err) {
      if (generation !== this.loadGeneration) return;
      this.error = err instanceof Error ? err.message : msg('Failed to disconnect');
      showToast(this.error, 'error');
    } finally {
      this.finishAccountOp(generation);
    }
  }

  protected async runDeleteIntegrationOperation<
    TAccount extends { id: string; name: string },
  >(options: {
    account: TAccount | undefined;
    providerLabel: string;
    deleteCredentials: (account: TAccount) => Promise<void>;
    getRemainingAccounts: () => TAccount[];
    onDeleted: (nextAccountId: string | null) => Promise<void>;
  }): Promise<void> {
    if (!options.account) return;
    const targetAccount = options.account;

    const confirmed = await showConfirm(
      msg(str`Delete ${options.providerLabel} Integration`),
      msg(str`Delete ${targetAccount.name || msg('this account')}? The stored token will be removed and any profile that uses this account as its default will lose that reference.`),
      'warning',
    );
    if (!confirmed) return;

    const generation = this.beginAccountOp();

    try {
      await unifiedProfileService.deleteGlobalAccount(targetAccount.id);
      await unifiedProfileService.loadUnifiedProfiles();

      // Account is already deleted in the backend; attempt token cleanup separately so a
      // keyring failure surfaces as a partial-cleanup warning rather than aborting UI transition.
      try {
        await options.deleteCredentials(targetAccount);
      } catch (tokenErr) {
        const detail =
          tokenErr instanceof Error ? tokenErr.message : String(tokenErr);
        const errMsg = msg(str`Account deleted, but its stored token could not be removed: ${detail}`);
        if (generation === this.loadGeneration) {
          this.error = errMsg;
        }
        showToast(errMsg, 'error');
      }

      if (generation !== this.loadGeneration) return;

      const remainingAccounts = options.getRemainingAccounts();
      this.accounts = remainingAccounts as unknown as IntegrationAccount[];
      const nextAccountId = remainingAccounts[0]?.id ?? null;
      this.hasManualAccountSelection = false;
      this.selectedAccountId = nextAccountId;
      this.connectionStatus = null;
      this.resetCommentDrawerState();
      await options.onDeleted(nextAccountId);
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : msg(str`Failed to delete ${options.providerLabel} integration`);
      if (generation === this.loadGeneration) {
        this.error = errMsg;
      }
      showToast(errMsg, 'error');
    } finally {
      this.finishAccountOp(generation);
    }
  }

  protected isCurrentRepoAndAccount(
    repoPath: string,
    repoGen: number,
    targetRepo: TDetectedRepo,
    targetAccountId: string | null,
  ): boolean {
    return (
      this.repositoryPath === repoPath &&
      this.repoGeneration === repoGen &&
      this.detectedRepo === targetRepo &&
      this.selectedAccountId === targetAccountId
    );
  }

  protected async runCreateOperation<TResult>(
    config: CreateOperationConfig<TDetectedRepo, TResult>,
  ): Promise<void> {
    if (!this.detectedRepo) return;

    const targetRepoPath = this.repositoryPath;
    const repoGen = this.repoGeneration;
    const targetDetectedRepo = this.detectedRepo;
    const targetAccountId = this.selectedAccountId;

    this.isLoading = true;
    this.error = null;

    try {
      // The backend resolves the account at the point of use; the base already
      // pins the selection and re-checks it around every await.
      const result = await config.execute(targetDetectedRepo, targetAccountId);

      if (result.success && result.data) {
        showToast(config.successMessage, 'success');
        if (
          this.isCurrentRepoAndAccount(
            targetRepoPath,
            repoGen,
            targetDetectedRepo,
            targetAccountId,
          )
        ) {
          await config.onSuccess(result.data);
        }
      } else {
        const errMsg = result.error?.message ?? config.failureMessage;
        if (
          this.isCurrentRepoAndAccount(
            targetRepoPath,
            repoGen,
            targetDetectedRepo,
            targetAccountId,
          )
        ) {
          this.error = errMsg;
        } else {
          showToast(errMsg, 'error');
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : config.failureMessage;
      if (
        this.isCurrentRepoAndAccount(
          targetRepoPath,
          repoGen,
          targetDetectedRepo,
          targetAccountId,
        )
      ) {
        this.error = errMsg;
      } else {
        showToast(errMsg, 'error');
      }
    } finally {
      if (
        this.isCurrentRepoAndAccount(
          targetRepoPath,
          repoGen,
          targetDetectedRepo,
          targetAccountId,
        )
      ) {
        this.isLoading = false;
      }
    }
  }

  protected async togglePrComments(prNumber: number): Promise<void> {
    if (this.expandedPrNumber === prNumber) {
      this.commentLoadGeneration++;
      this.loadingCommentsForPr = null;
      this.expandedPrNumber = null;
      return;
    }
    this.expandedPrNumber = prNumber;
    this.commentBodyInput = '';
    this.commentFilePathInput = '';
    this.commentLineInput = '';
    await this.loadPrComments(prNumber);
  }

  protected async loadPrComments(prNumber: number): Promise<void> {
    if (!this.detectedRepo || !this.isConnectedForComments()) return;
    const targetRepoPath = this.repositoryPath;
    const targetDetectedRepo = this.detectedRepo;
    const targetAccountId = this.selectedAccountId;
    const repoGen = this.repoGeneration;
    const loadGen = ++this.commentLoadGeneration;
    this.loadingCommentsForPr = prNumber;
    this.error = null;

    try {
      if (
        await gitService.checkOutboundHostAllowed(
          this.getCommentsOutboundHost(targetDetectedRepo),
          false,
        )
      ) {
        return;
      }
      if (
        this.repositoryPath !== targetRepoPath ||
        this.repoGeneration !== repoGen ||
        this.commentLoadGeneration !== loadGen ||
        this.selectedAccountId !== targetAccountId
      ) {
        return;
      }

      const result = await this.fetchPrComments(targetDetectedRepo, prNumber, targetAccountId);
      if (
        this.repositoryPath !== targetRepoPath ||
        this.repoGeneration !== repoGen ||
        this.commentLoadGeneration !== loadGen ||
        this.selectedAccountId !== targetAccountId
      ) {
        return;
      }

      if (result.success && result.data) {
        this.prComments = {
          ...this.prComments,
          [prNumber]: result.data,
        };
      } else if (!gitService.isNetworkGateRefusal(result.error)) {
        this.error =
          result.error?.message ?? msg(str`Failed to load ${this.reviewCommentNoun} comments`);
        showToast(this.error, 'error');
      }
    } catch (err) {
      if (
        this.repositoryPath !== targetRepoPath ||
        this.repoGeneration !== repoGen ||
        this.commentLoadGeneration !== loadGen ||
        this.selectedAccountId !== targetAccountId
      ) {
        return;
      }
      this.error =
        err instanceof Error
          ? err.message
          : msg(str`Failed to load ${this.reviewCommentNoun} comments`);
      showToast(this.error, 'error');
    } finally {
      if (this.commentLoadGeneration === loadGen && this.loadingCommentsForPr === prNumber) {
        this.loadingCommentsForPr = null;
      }
    }
  }

  protected async handleAddPrComment(prNumber: number, commitId?: string): Promise<void> {
    const body = this.commentBodyInput.trim();
    if (!body || !this.detectedRepo || !this.isConnectedForComments()) return;

    const targetRepoPath = this.repositoryPath;
    const targetDetectedRepo = this.detectedRepo;
    const targetAccountId = this.selectedAccountId;
    const repoGen = this.repoGeneration;
    const drawerLoadGen = this.commentLoadGeneration;
    const postGen = ++this.commentPostGeneration;
    const path = this.commentFilePathInput.trim() || undefined;
    const parsedLine = parseInt(this.commentLineInput.trim(), 10);
    const line = !Number.isNaN(parsedLine) && parsedLine > 0 ? parsedLine : undefined;

    this.postingCommentForPr = prNumber;
    this.error = null;

    try {
      if (
        await gitService.checkOutboundHostAllowed(
          this.getCommentsOutboundHost(targetDetectedRepo),
          false,
        )
      ) {
        return;
      }
      if (
        this.repositoryPath !== targetRepoPath ||
        this.repoGeneration !== repoGen ||
        this.commentPostGeneration !== postGen ||
        this.selectedAccountId !== targetAccountId
      ) {
        return;
      }

      const result = await this.postPrComment(
        targetDetectedRepo,
        prNumber,
        body,
        path,
        line,
        commitId,
        targetAccountId,
      );

      if (result.success) {
        showToast(msg('Comment posted'), 'success');
        if (
          this.repositoryPath === targetRepoPath &&
          this.repoGeneration === repoGen &&
          this.selectedAccountId === targetAccountId &&
          this.commentPostGeneration === postGen &&
          this.expandedPrNumber === prNumber
        ) {
          if (this.commentLoadGeneration === drawerLoadGen) {
            this.commentBodyInput = '';
            this.commentFilePathInput = '';
            this.commentLineInput = '';
          }
          await this.loadPrComments(prNumber);
        }
      } else if (!gitService.isNetworkGateRefusal(result.error)) {
        const message =
          result.error?.message ?? msg(str`Failed to post ${this.reviewCommentNoun} comment`);
        if (
          this.repositoryPath === targetRepoPath &&
          this.repoGeneration === repoGen &&
          this.commentPostGeneration === postGen &&
          this.selectedAccountId === targetAccountId &&
          this.expandedPrNumber === prNumber
        ) {
          this.error = message;
        }
        showToast(message, 'error');
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : msg(str`Failed to post ${this.reviewCommentNoun} comment`);
      if (
        this.repositoryPath === targetRepoPath &&
        this.repoGeneration === repoGen &&
        this.commentPostGeneration === postGen &&
        this.selectedAccountId === targetAccountId &&
        this.expandedPrNumber === prNumber
      ) {
        this.error = message;
      }
      showToast(message, 'error');
    } finally {
      if (this.commentPostGeneration === postGen && this.postingCommentForPr === prNumber) {
        this.postingCommentForPr = null;
      }
    }
  }

  protected async handleAiReviewBranch(
    prNumber: number,
    baseRef = 'main',
    headRef?: string,
  ): Promise<void> {
    if (!this.repositoryPath || this.aiReviewLoadingForPr === prNumber) return;

    const targetRepoPath = this.repositoryPath;
    const gen = ++this.aiReviewGeneration;
    this.aiReviewLoadingForPr = prNumber;
    const nextErrors = { ...this.aiReviewErrorByPr };
    delete nextErrors[prNumber];
    this.aiReviewErrorByPr = nextErrors;

    try {
      const result = await aiReviewService.reviewBranchDiff(
        targetRepoPath,
        baseRef || 'main',
        headRef ?? null,
      );
      if (this.repositoryPath !== targetRepoPath || this.aiReviewGeneration !== gen) {
        return;
      }

      if (result.success && result.data) {
        this.aiReviewByPr = {
          ...this.aiReviewByPr,
          [prNumber]: result.data,
        };
      } else {
        const message = result.error?.message ?? msg('Failed to run AI branch review');
        this.aiReviewErrorByPr = {
          ...this.aiReviewErrorByPr,
          [prNumber]: message,
        };
        if (!gitService.isNetworkGateRefusal(result.error)) {
          showToast(message, 'error');
        }
      }
    } catch (err) {
      if (this.repositoryPath !== targetRepoPath || this.aiReviewGeneration !== gen) {
        return;
      }
      const message =
        err instanceof Error ? err.message : msg('Failed to run AI branch review');
      this.aiReviewErrorByPr = {
        ...this.aiReviewErrorByPr,
        [prNumber]: message,
      };
      showToast(message, 'error');
    } finally {
      if (this.aiReviewGeneration === gen && this.aiReviewLoadingForPr === prNumber) {
        this.aiReviewLoadingForPr = null;
      }
    }
  }

  protected async handlePostAiFindingComment(
    prNumber: number,
    finding: AiReviewFinding,
    commitId?: string,
  ): Promise<void> {
    const fixSnippet = finding.suggestedFix
      ? `\n\nSuggested fix:\n\`\`\`\n${finding.suggestedFix}\n\`\`\``
      : '';
    this.commentFilePathInput = finding.filePath || '';
    this.commentLineInput = finding.line ? String(finding.line) : '';
    this.commentBodyInput = `[**${finding.severity.toUpperCase()}** · ${finding.category}] **${finding.title}**\n\n${finding.message}${fixSnippet}`;
    await this.handleAddPrComment(prNumber, commitId);
  }

  protected async handleGenerateCommentFix(
    prNumber: number,
    comment: PrReviewComment,
  ): Promise<void> {
    if (!this.repositoryPath || this.aiPatchLoadingForPr === prNumber) return;

    const targetRepoPath = this.repositoryPath;
    const gen = ++this.aiPatchGeneration;
    this.aiPatchLoadingForPr = prNumber;
    this.aiPatchLoadingForCommentId = comment.id;
    const nextErrors = { ...this.aiReviewErrorByPr };
    delete nextErrors[prNumber];
    this.aiReviewErrorByPr = nextErrors;

    try {
      const result = await aiReviewService.suggestCommentResolutionPatch(
        targetRepoPath,
        comment.filePath ?? '',
        comment.line ?? null,
        comment.body,
      );
      if (this.repositoryPath !== targetRepoPath || this.aiPatchGeneration !== gen) {
        return;
      }

      if (result.success && result.data) {
        this.aiPatchByPr = {
          ...this.aiPatchByPr,
          [prNumber]: result.data,
        };
      } else {
        const message =
          result.error?.message ?? msg('Failed to generate fix patch with AI');
        this.aiReviewErrorByPr = {
          ...this.aiReviewErrorByPr,
          [prNumber]: message,
        };
        if (!gitService.isNetworkGateRefusal(result.error)) {
          showToast(message, 'error');
        }
      }
    } catch (err) {
      if (this.repositoryPath !== targetRepoPath || this.aiPatchGeneration !== gen) {
        return;
      }
      const message =
        err instanceof Error
          ? err.message
          : msg('Failed to generate fix patch with AI');
      this.aiReviewErrorByPr = {
        ...this.aiReviewErrorByPr,
        [prNumber]: message,
      };
      showToast(message, 'error');
    } finally {
      if (this.aiPatchGeneration === gen && this.aiPatchLoadingForPr === prNumber) {
        this.aiPatchLoadingForPr = null;
        this.aiPatchLoadingForCommentId = null;
      }
    }
  }

  protected async handleApplyCommentPatch(
    prNumber: number,
    patch: CommentResolutionPatch,
  ): Promise<void> {
    if (!this.repositoryPath || this.applyingAiPatchForPr === prNumber) return;

    const targetRepoPath = this.repositoryPath;
    this.applyingAiPatchForPr = prNumber;

    try {
      const result = await aiReviewService.applyCommentResolutionPatch(
        targetRepoPath,
        patch.unifiedDiff,
      );
      if (result.success) {
        showToast(msg('Applied suggested patch to working tree'), 'success');
        const nextPatches = { ...this.aiPatchByPr };
        delete nextPatches[prNumber];
        this.aiPatchByPr = nextPatches;
        this.dispatchEvent(
          new CustomEvent('repository-refresh', {
            bubbles: true,
            composed: true,
          }),
        );
        window.dispatchEvent(new CustomEvent('repository-refresh'));
      } else {
        const message =
          result.error?.message ?? msg('Failed to apply patch to working tree');
        this.aiReviewErrorByPr = {
          ...this.aiReviewErrorByPr,
          [prNumber]: message,
        };
        showToast(message, 'error');
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : msg('Failed to apply patch to working tree');
      this.aiReviewErrorByPr = {
        ...this.aiReviewErrorByPr,
        [prNumber]: message,
      };
      showToast(message, 'error');
    } finally {
      if (this.applyingAiPatchForPr === prNumber) {
        this.applyingAiPatchForPr = null;
      }
    }
  }

  protected async handleExplainCiFailure(
    checkName: string,
    summary: string,
    e?: Event,
  ): Promise<void> {
    e?.stopPropagation();
    const gen = ++this.aiCiExplainGeneration;
    this.activeCiCheckName = checkName;
    this.aiCiLoading = true;
    this.aiCiExplanation = null;
    this.aiCiError = null;

    try {
      const result = await aiReviewService.explainCiFailure(
        checkName,
        summary,
        this.repositoryPath || null,
      );
      if (this.aiCiExplainGeneration !== gen) return;

      if (result.success && result.data) {
        this.aiCiExplanation = result.data;
      } else {
        const message = result.error?.message ?? msg('Failed to explain CI failure');
        this.aiCiError = message;
        if (!gitService.isNetworkGateRefusal(result.error)) {
          showToast(message, 'error');
        }
      }
    } catch (err) {
      if (this.aiCiExplainGeneration !== gen) return;
      const message =
        err instanceof Error ? err.message : msg('Failed to explain CI failure');
      this.aiCiError = message;
      showToast(message, 'error');
    } finally {
      if (this.aiCiExplainGeneration === gen) {
        this.aiCiLoading = false;
      }
    }
  }

  protected renderCiFailureExplainerButton(
    checkName: string,
    summary: string,
  ): TemplateResult {
    const isActive = this.activeCiCheckName === checkName;
    const isLoading = isActive && this.aiCiLoading;

    return html`
      <div
        class="ci-explainer-container"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <button
          class="btn btn-secondary ci-explain-btn"
          data-testid="explain-ci-failure-btn"
          ?disabled=${isLoading}
          @click=${(e: Event) => this.handleExplainCiFailure(checkName, summary, e)}
        >
          ${isLoading ? msg('Analyzing...') : msg('Explain Failure')}
        </button>
        ${isActive && (this.aiCiLoading || this.aiCiExplanation || this.aiCiError)
          ? html`
              <ui-ai-review-panel
                .ciLoading=${this.aiCiLoading}
                .ciExplanation=${this.aiCiExplanation}
                .error=${this.aiCiError}
                @dismiss-ci=${() => {
                  this.activeCiCheckName = null;
                  this.aiCiExplanation = null;
                  this.aiCiError = null;
                }}
              ></ui-ai-review-panel>
            `
          : nothing}
      </div>
    `;
  }

  /**
   * The "Showing the first N ...; more may exist." disclosure shown
   * when a capped list hits its page ceiling (D4 Task 1 hoist). The
   * four dialogs carried copy-pasted variants: gitlab and bitbucket
   * shared the signature and markup shape, azure DevOps had three
   * inline blocks with two custom messages and a `?_a=` query form.
   * Everything parameterizes: the URL, the link label, the query
   * builder (azure DevOps uses `?_a=<filter>`, the others
   * `?state=<filter>`) and the message (azure's work-items and
   * pipelines hints use their own strings). The strings ride verbatim
   * -- msg ids are source-text hashes.
   */
  protected renderCappedListHint(
    count: number,
    limit: number,
    label: string | TemplateResult,
    url: string,
    linkLabel: string | TemplateResult,
    state?: string,
    queryBuilder?: (state: string) => string,
    message?: string | TemplateResult,
  ): TemplateResult | typeof nothing {
    if (count < limit || !this.detectedRepo) return nothing;
    const query = state
      ? (queryBuilder ? queryBuilder(state) : `?state=${encodeURIComponent(state)}`)
      : '';
    return html`
      <p class="help-text capped-list-hint" style="text-align:center;padding-top:8px">
        ${message ?? msg(str`Showing the first ${limit} ${label}; more may exist.`)}
        <a
          class="help-link"
          href="${url}${query}"
          @click=${handleExternalLink}
        >${linkLabel}</a> ${msg('for the full list.')}
      </p>
    `;
  }

  protected renderPrCommentDrawer(
    prNumber: number,
    commitId?: string,
    prBranches?: { baseRef: string; headRef?: string },
  ): TemplateResult {
    return this.renderPrCommentsDrawer(prNumber, commitId, prBranches);
  }

  protected renderPrCommentsDrawer(
    prNumber: number,
    commitId?: string,
    prBranches?: { baseRef: string; headRef?: string },
  ): TemplateResult {
    const comments = this.prComments[prNumber] ?? [];
    const isLoadingComments = this.loadingCommentsForPr === prNumber;
    const isPosting = this.postingCommentForPr === prNumber;
    const isReviewLoading = this.aiReviewLoadingForPr === prNumber;
    const reviewResult = this.aiReviewByPr[prNumber] ?? null;
    const isPatchLoading = this.aiPatchLoadingForPr === prNumber;
    const patchPreview = this.aiPatchByPr[prNumber] ?? null;
    const isApplyingPatch = this.applyingAiPatchForPr === prNumber;
    const aiError = this.aiReviewErrorByPr[prNumber] ?? null;

    return html`
      <div class="pr-comments-drawer" data-testid="pr-comments-drawer-${prNumber}" @click=${(e: Event) => e.stopPropagation()}>
        ${this.repositoryPath
          ? html`
              <div class="pr-comments-drawer-header">
                <span class="pr-comments-drawer-title">${msg('Review Comments')}</span>
                <button
                  class="btn btn-secondary pr-ai-review-btn"
                  data-testid="ai-review-branch-btn-${prNumber}"
                  ?disabled=${isReviewLoading}
                  @click=${() =>
                    this.handleAiReviewBranch(
                      prNumber,
                      prBranches?.baseRef ?? 'main',
                      prBranches?.headRef,
                    )}
                >
                  ${isReviewLoading ? msg('Reviewing...') : msg('AI Review Branch')}
                </button>
              </div>
            `
          : nothing}
        ${isLoadingComments ? html`
          <div class="pr-comments-empty">${msg('Loading comments...')}</div>
        ` : comments.length === 0 ? html`
          <div class="pr-comments-empty">${msg('No comments yet')}</div>
        ` : html`
          <div class="pr-comments-list">
            ${comments.map(c => html`
              <div class="pr-comment-item" data-testid="pr-comment-item-${c.id}">
                <div class="pr-comment-header">
                  <span class="pr-comment-author">${c.author}</span>
                  ${c.filePath ? html`
                    <span class="pr-comment-location">${c.filePath}${c.line ? `:${c.line}` : ''}</span>
                  ` : nothing}
                  <span class="pr-comment-date">${this.formatDate(c.createdAt)}</span>
                  ${this.repositoryPath
                    ? html`
                        <button
                          class="btn btn-secondary pr-generate-fix-btn"
                          data-testid="generate-fix-btn-${c.id}"
                          ?disabled=${isPatchLoading &&
                          this.aiPatchLoadingForCommentId === c.id}
                          @click=${() =>
                            this.handleGenerateCommentFix(prNumber, c)}
                        >
                          ${isPatchLoading &&
                          this.aiPatchLoadingForCommentId === c.id
                            ? msg('Generating...')
                            : msg('Generate Fix with AI')}
                        </button>
                      `
                    : nothing}
                </div>
                <div class="pr-comment-body">${c.body}</div>
              </div>
            `)}
          </div>
        `}
        <ui-ai-review-panel
          .reviewResult=${reviewResult}
          .reviewLoading=${isReviewLoading}
          .patchPreview=${patchPreview}
          .patchLoading=${isPatchLoading}
          .applyingPatch=${isApplyingPatch}
          .error=${aiError}
          .canPostComment=${true}
          @post-finding-comment=${(
            e: CustomEvent<{ finding: AiReviewFinding }>,
          ) =>
            this.handlePostAiFindingComment(
              prNumber,
              e.detail.finding,
              commitId,
            )}
          @apply-patch=${(e: CustomEvent<{ patch: CommentResolutionPatch }>) =>
            this.handleApplyCommentPatch(prNumber, e.detail.patch)}
          @dismiss-review=${() => {
            const next = { ...this.aiReviewByPr };
            delete next[prNumber];
            this.aiReviewByPr = next;
          }}
          @dismiss-patch=${() => {
            const next = { ...this.aiPatchByPr };
            delete next[prNumber];
            this.aiPatchByPr = next;
          }}
        ></ui-ai-review-panel>
        <div class="pr-comment-form">
          <div class="pr-comment-inline-fields">
            <input
              type="text"
              class="pr-comment-file-input"
              placeholder=${msg('File path (optional, for inline comment)')}
              .value=${this.commentFilePathInput}
              @input=${(e: Event) => {
                this.commentFilePathInput = (e.target as HTMLInputElement).value;
              }}
            />
            <input
              type="number"
              min="1"
              class="pr-comment-line-input"
              placeholder=${msg('Line #')}
              .value=${this.commentLineInput}
              @input=${(e: Event) => {
                this.commentLineInput = (e.target as HTMLInputElement).value;
              }}
            />
          </div>
          <div class="pr-comment-input-row">
            <textarea
              class="pr-comment-body-input"
              rows="2"
              placeholder=${msg('Write a review comment...')}
              .value=${this.commentBodyInput}
              @input=${(e: Event) => {
                this.commentBodyInput = (e.target as HTMLTextAreaElement).value;
              }}
            ></textarea>
            <button
              class="btn btn-primary pr-comment-submit"
              data-testid="pr-comment-submit-${prNumber}"
              ?disabled=${!this.commentBodyInput.trim() || isPosting}
              @click=${() => this.handleAddPrComment(prNumber, commitId)}
            >
              ${isPosting ? msg('Posting...') : msg('Post Comment')}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  protected renderNoRepo(): TemplateResult {
    if (this.isDetectingRepo || (this.isLoading && Boolean(this.repositoryPath))) {
      return html`<div class="loading">${msg('Detecting repository...')}</div>`;
    }
    return html`
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"></circle>
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
        <p>${msg(str`No ${this.providerDisplayName} repository detected`)}</p>
      </div>
    `;
  }

  protected openInBrowser(url: string): void {
    openExternalUrl(url);
  }

  protected formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));

    if (days === 0) return msg('today');
    if (days === 1) return msg('yesterday');
    if (days < 7) return msg(str`${days} days ago`);
    if (days < 30) return msg(str`${Math.floor(days / 7)} weeks ago`);
    return date.toLocaleDateString();
  }

  protected getInitials(name: string): string {
    return name
      .split(' ')
      .map(n => n[0])
      .join('')
      .substring(0, 2)
      .toUpperCase();
  }
}

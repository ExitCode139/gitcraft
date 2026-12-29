/**
 * PR detail view (P3-c) — the center-pane drill-down for the pull-requests
 * mode. The list hands it one row (`SidebarPullRequest`); it shows the
 * provider-common metadata set immediately, then loads the description
 * (`getPullRequestBody`) and the flat review-comment list
 * (`getPrCommentsFor`) on its own. Posting goes through `postPrCommentFor`
 * and refetches the list.
 *
 * Deliberately NOT the provider dialogs' comment drawer: that one is a
 * protected render method wired to four dialogs' account state, and this
 * mirrors its UX semantics (flat list + single post form) instead — no
 * reply-thread model, no AI review parts (S5C-R1/R3). The element is
 * self-contained: it detects the provider and resolves the token itself
 * (detection is cached per repo), so the shell only mounts it and listens
 * for `pr-detail-back`.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles, buttonStyles } from '../../styles/shared-styles.ts';
import { openExternalUrl } from '../../utils/external-link.ts';
import { showToast } from '../../services/notification.service.ts';
import {
  detectPullRequestProvider,
  getProviderAccount,
  getPullRequestBody,
  getPrCommentsFor,
  postPrCommentFor,
  type SidebarPullRequest,
} from '../../services/pull-request.service.ts';
import type { PrReviewComment } from '../../services/git.service.ts';

@customElement('ui-pr-detail')
@localized()
export class UiPrDetail extends LitElement {
  static styles = [
    sharedStyles,
    buttonStyles,
    css`
      :host {
        display: block;
        height: 100%;
        overflow-y: auto;
      }

      .detail-header {
        position: sticky;
        top: 0;
        z-index: 1;
        background: var(--surface, #fff);
        border-bottom: 1px solid var(--border, #e2e2e2);
        padding: 10px 14px;
        display: flex;
        align-items: flex-start;
        gap: 10px;
      }

      .pr-detail-back {
        flex: none;
        margin-top: 2px;
      }

      .header-text {
        min-width: 0;
        flex: 1;
      }

      .pr-title {
        font-size: 15px;
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .pr-meta {
        margin-top: 4px;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        font-size: 12px;
        color: var(--text-muted, #777);
      }

      .pr-badge {
        flex: none;
        font-size: 11px;
        padding: 1px 7px;
        border-radius: 10px;
        border: 1px solid var(--border, #d0d0d0);
        color: var(--text-muted, #666);
        white-space: nowrap;
      }

      .pr-badge.conflicts {
        color: var(--danger, #c0392b);
        border-color: var(--danger, #c0392b);
      }

      .view-on-provider {
        flex: none;
      }

      .detail-section {
        padding: 12px 14px;
      }

      .section-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--text-muted, #777);
        margin-bottom: 8px;
      }

      .pr-body-text {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 13px;
        line-height: 1.5;
      }

      .pr-body-error,
      .comments-error {
        color: var(--danger, #c0392b);
        font-size: 13px;
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .pr-comment {
        border: 1px solid var(--border, #e2e2e2);
        border-radius: 6px;
        padding: 8px 10px;
        margin-bottom: 8px;
        font-size: 13px;
      }

      .pr-comment .comment-meta {
        font-size: 12px;
        color: var(--text-muted, #777);
        margin-bottom: 4px;
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }

      .pr-comment .comment-body {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }

      .comment-form {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 10px;
      }

      .comment-form textarea {
        width: 100%;
        min-height: 64px;
        resize: vertical;
        font: inherit;
        font-size: 13px;
        padding: 6px 8px;
        border: 1px solid var(--border, #d0d0d0);
        border-radius: 6px;
        box-sizing: border-box;
      }

      .comment-form .comment-submit {
        align-self: flex-end;
      }

      .comments-empty {
        font-size: 13px;
        color: var(--text-muted, #888);
      }
    `,
  ];

  @property({ attribute: false })
  repositoryPath = '';

  @property({ attribute: false })
  pullRequest: SidebarPullRequest | null = null;

  @state() private body: string | null = null;
  @state() private bodyError: string | null = null;
  @state() private comments: PrReviewComment[] = [];
  @state() private commentsLoaded = false;
  @state() private commentsError: string | null = null;
  @state() private commentBody = '';
  @state() private posting = false;

  /** What the last load cycle produced, for the retry path. */
  private loadSeq = 0;
  /** Identity of the request currently loaded — guards updated() against
   *  re-running the load after every state flip it caused itself. */
  private loadedKey = '';
  /** The detection result, for the provider name in the button label. */
  @state() private targetName: string | null = null;

  override updated(): void {
    if (!this.repositoryPath || !this.pullRequest) return;
    const key = `${this.repositoryPath}:${this.pullRequest.key}`;
    if (key === this.loadedKey) return;
    this.loadedKey = key;
    void this.load();
  }

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    const pr = this.pullRequest!;
    const repoPath = this.repositoryPath;

    const target = await detectPullRequestProvider(repoPath);
    if (seq !== this.loadSeq) return;
    if (!target) {
      this.bodyError = msg('No hosting provider detected for this repository.');
      return;
    }
    this.targetName = target.providerName;

    const account = await getProviderAccount(target);
    if (seq !== this.loadSeq) return;
    const accountId = account?.accountId ?? null;

    const [bodyResult, commentsResult] = await Promise.all([
      getPullRequestBody(target, accountId, pr.number),
      getPrCommentsFor(target, accountId, pr.number),
    ]);
    if (seq !== this.loadSeq) return;

    this.bodyError = bodyResult.success ? null : bodyResult.error?.message ?? msg('Failed to load the description');
    this.body = bodyResult.success ? bodyResult.data ?? '' : null;

    this.commentsError = commentsResult.success ? null : commentsResult.error?.message ?? msg('Failed to load comments');
    this.comments = commentsResult.success ? commentsResult.data ?? [] : [];
    this.commentsLoaded = commentsResult.success;
  }

  private async retryBody(): Promise<void> {
    const target = await detectPullRequestProvider(this.repositoryPath);
    if (!target) return;
    const account = await getProviderAccount(target);
    const result = await getPullRequestBody(target, account?.accountId ?? null, this.pullRequest!.number);
    this.bodyError = result.success ? null : result.error?.message ?? msg('Failed to load the description');
    this.body = result.success ? result.data ?? '' : null;
  }

  private async submitComment(): Promise<void> {
    if (this.posting) return;
    const bodyText = this.commentBody.trim();
    if (!bodyText) return;
    const target = await detectPullRequestProvider(this.repositoryPath);
    if (!target) return;
    const account = await getProviderAccount(target);
    const accountId = account?.accountId ?? null;

    this.posting = true;
    try {
      const result = await postPrCommentFor(target, accountId, this.pullRequest!.number, {
        body: bodyText,
      });
      if (!result.success) {
        showToast(result.error?.message ?? msg('Failed to post the comment'), 'error');
        return;
      }
      // Success: clear the form and refetch so the server's copy (id,
      // timestamps) is the one on screen.
      this.commentBody = '';
      const refreshed = await getPrCommentsFor(target, accountId, this.pullRequest!.number);
      if (refreshed.success) {
        this.comments = refreshed.data ?? [];
        this.commentsLoaded = true;
      }
    } finally {
      this.posting = false;
    }
  }

  private renderBodySection(): ReturnType<LitElement['render']> {
    if (this.bodyError) {
      return html`
        <div class="detail-section">
          <div class="section-title">${msg('Description')}</div>
          <div class="pr-body-error">
            <span>${this.bodyError}</span>
            <button
              class="btn btn-secondary btn-sm pr-body-retry"
              @click=${() => void this.retryBody()}
            >
              ${msg('Retry')}
            </button>
          </div>
        </div>
      `;
    }
    if (this.body === null) {
      return html`
        <div class="detail-section">
          <div class="section-title">${msg('Description')}</div>
          <div class="comments-empty">${msg('Loading…')}</div>
        </div>
      `;
    }
    return html`
      <div class="detail-section">
        <div class="section-title">${msg('Description')}</div>
        ${this.body
          ? html`<div class="pr-body-text">${this.body}</div>`
          : html`<div class="comments-empty">${msg('No description provided.')}</div>`}
      </div>
    `;
  }

  private renderCommentsSection(): ReturnType<LitElement['render']> {
    return html`
      <div class="detail-section">
        <div class="section-title">${msg('Comments')}</div>
        ${this.commentsError
          ? html`<div class="comments-error">${this.commentsError}</div>`
          : this.comments.length === 0
            ? html`<div class="comments-empty">
                ${this.commentsLoaded ? msg('No comments yet.') : msg('Loading…')}
              </div>`
            : this.comments.map(
                (c) => html`
                  <div class="pr-comment">
                    <div class="comment-meta">
                      <span>${c.author}</span>
                      ${c.filePath
                        ? html`<span>${c.filePath}${c.line ? `:${c.line}` : ''}</span>`
                        : nothing}
                      <span>${c.createdAt}</span>
                    </div>
                    <div class="comment-body">${c.body}</div>
                  </div>
                `,
              )}
        <div class="comment-form">
          <textarea
            class="comment-body-input"
            placeholder=${msg('Leave a comment…')}
            .value=${this.commentBody}
            @input=${(e: Event) => {
              this.commentBody = (e.target as HTMLTextAreaElement).value;
            }}
          ></textarea>
          <button
            class="btn btn-primary btn-sm comment-submit"
            ?disabled=${this.posting || !this.commentBody.trim()}
            @click=${() => void this.submitComment()}
          >
            ${this.posting ? msg('Posting…') : msg('Comment')}
          </button>
        </div>
      </div>
    `;
  }

  render(): ReturnType<LitElement['render']> {
    const pr = this.pullRequest;
    if (!pr) return nothing;
    return html`
      <div class="detail-header">
        <button
          class="btn btn-secondary btn-sm pr-detail-back"
          @click=${() =>
            this.dispatchEvent(
              new CustomEvent('pr-detail-back', {
                detail: { number: pr.number },
                bubbles: true,
                composed: true,
              }),
            )}
        >
          ← ${msg('Back')}
        </button>
        <div class="header-text">
          <div class="pr-title">${pr.title}</div>
          <div class="pr-meta">
            <span class="pr-number">#${pr.number}</span>
            ${pr.author ? html`<span>${pr.author}</span>` : nothing}
            <span>${pr.sourceBranch} → ${pr.targetBranch}</span>
          </div>
        </div>
        ${pr.draft ? html`<span class="pr-badge">${msg('Draft')}</span>` : nothing}
        ${pr.status
          ? html`<span class="pr-badge conflicts">${pr.status}</span>`
          : nothing}
        <button
          class="btn btn-secondary btn-sm view-on-provider"
          title=${msg('Open this request in your browser')}
          @click=${() => void openExternalUrl(pr.url)}
        >
          ${msg(str`View on ${this.targetName ?? msg('provider')}`)}
        </button>
      </div>
      ${this.renderBodySection()}
      ${this.renderCommentsSection()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-pr-detail': UiPrDetail;
  }
}
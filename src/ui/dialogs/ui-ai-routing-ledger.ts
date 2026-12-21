import { LitElement, html, css, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import * as aiService from '../../services/ai.service.ts';
import type {
  AiLedgerEntry,
  AiPrivacySummary,
  AiProviderInfo,
  AiProviderType,
  AiTaskRoute,
  AiTaskTier,
} from '../../services/ai.service.ts';

interface TierMetadata {
  tier: AiTaskTier;
  label: string;
  description: string;
}

// A getter, not a module-level const: msg() resolves against the active
// locale AT CALL TIME, so a module-level table would freeze the startup
// locale's labels for the life of the process. Rebuilt per call instead.
function routingCategories(): TierMetadata[] {
  return [
    {
      tier: 'fast_text',
      label: msg('Commit & Naming (Fast Text)'),
      description: msg('Commit messages, PR descriptions, changelogs, and reflog matching'),
    },
    {
      tier: 'code_review',
      label: msg('Review & Explain (Code Review)'),
      description: msg('Pre-commit Vibe Check, staged change analysis, and conflict explanations'),
    },
    {
      tier: 'reasoning_merge',
      label: msg('Conflict & History Recompose (Reasoning)'),
      description: msg('Three-way merge conflict resolution and multi-commit history recomposition'),
    },
  ];
}

@customElement('ui-ai-routing-ledger')
@localized()
export class UiAiRoutingLedger extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        margin-top: var(--spacing-md);
      }

      .panel-card {
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        padding: var(--spacing-md);
        margin-bottom: var(--spacing-md);
        background: var(--bg);
      }

      .card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-sm);
        margin-bottom: var(--spacing-sm);
      }

      .card-title {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-semibold);
        color: var(--text);
      }

      .card-subtitle {
        font-size: var(--font-size-xs);
        color: var(--text-2);
        margin-bottom: var(--spacing-sm);
      }

      .privacy-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: var(--radius-full);
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
      }

      .privacy-badge.local {
        background: rgba(34, 197, 94, 0.14);
        color: var(--green);
      }

      .privacy-badge.cloud {
        background: rgba(59, 130, 246, 0.14);
        color: var(--accent);
      }

      .summary-stats {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: var(--spacing-sm);
        margin-top: var(--spacing-xs);
      }

      .stat-box {
        background: var(--bg-tertiary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: var(--spacing-xs) var(--spacing-sm);
      }

      .stat-label {
        font-size: 11px;
        color: var(--text-3);
      }

      .stat-value {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-semibold);
        color: var(--text);
      }

      .tier-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        /* The pill row's intrinsic width (one button per provider) exceeds a
           narrow settings dialog. Without wrapping, the label column (flex
           basis 0) is squeezed to ~0 and the buttons paint over its
           overflowing text; wrapping lets the pills drop below the label. */
        flex-wrap: wrap;
        gap: var(--spacing-md);
        padding: var(--spacing-sm) 0;
        border-bottom: 1px solid var(--border);
      }

      .tier-row:last-child {
        border-bottom: none;
      }

      .tier-info {
        display: flex;
        flex-direction: column;
        gap: 2px;
        flex: 1;
        min-width: 0;
      }

      .tier-name {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        color: var(--text);
      }

      .tier-desc {
        font-size: var(--font-size-xs);
        color: var(--text-2);
      }

      .tier-controls {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--spacing-xs);
      }

      .tier-provider-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }

      .tier-provider-btn {
        padding: 3px 8px;
        background: var(--bg-tertiary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        color: var(--text-2);
        font-size: var(--font-size-xs);
        cursor: pointer;
        transition: all var(--transition-fast);
      }

      .tier-provider-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .tier-provider-btn.active {
        background: var(--accent);
        border-color: var(--accent);
        color: white;
      }

      input[type='text'] {
        padding: 5px 8px;
        background: var(--bg-tertiary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        color: var(--text);
        font-size: var(--font-size-xs);
      }

      .ledger-actions {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
      }

      button.small-btn {
        padding: 4px 10px;
        background: var(--bg-tertiary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        color: var(--text);
        font-size: var(--font-size-xs);
        cursor: pointer;
      }

      button.small-btn:hover:not(:disabled) {
        background: var(--bg-hover);
      }

      button.small-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .ledger-table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--font-size-xs);
      }

      .ledger-table th,
      .ledger-table td {
        text-align: left;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
      }

      .ledger-table th {
        color: var(--text-3);
        font-weight: var(--font-weight-medium);
      }

      .route-pill {
        display: inline-block;
        padding: 2px 6px;
        border-radius: var(--radius-full);
        font-size: 10px;
        font-weight: var(--font-weight-medium);
      }

      .route-pill.local {
        background: rgba(34, 197, 94, 0.14);
        color: var(--green);
      }

      .route-pill.cloud {
        background: rgba(59, 130, 246, 0.14);
        color: var(--accent);
      }

      .prompt-preview {
        margin-top: 4px;
        padding: 6px 8px;
        border-radius: var(--radius-sm);
        background: var(--bg-tertiary);
        font-family: var(--font-mono, monospace);
        font-size: 11px;
        white-space: pre-wrap;
        word-break: break-word;
        color: var(--text-2);
      }

      .empty-ledger {
        padding: var(--spacing-sm) 0;
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }
    `,
  ];

  @state() public providers: AiProviderInfo[] = [];
  @state() public activeProvider: AiProviderType | null = null;
  @state() public taskRoutes: Partial<Record<AiTaskTier, AiTaskRoute>> = {};
  @state() public ledgerEntries: AiLedgerEntry[] = [];
  @state() public privacySummary: AiPrivacySummary = {
    totalCalls: 0,
    localCalls: 0,
    cloudCalls: 0,
    totalEstimatedTokens: 0,
    localPercentage: 100,
  };
  @state() private expandedEntryIds: Set<number> = new Set();

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refreshAll();
  }

  public async refreshAll(): Promise<void> {
    const [providersRes, activeRes, routesRes, ledgerRes, summaryRes] = await Promise.all([
      aiService.getAiProviders(),
      aiService.getActiveAiProvider(),
      aiService.getAiTaskRoutes(),
      aiService.getAiLedger(),
      aiService.getAiPrivacySummary(),
    ]);

    if (providersRes.success && providersRes.data) {
      this.providers = providersRes.data;
    }
    if (activeRes.success) {
      this.activeProvider = activeRes.data ?? null;
    }
    if (routesRes.success && routesRes.data) {
      this.taskRoutes = routesRes.data;
    }
    if (ledgerRes.success && ledgerRes.data) {
      this.ledgerEntries = ledgerRes.data;
    }
    if (summaryRes.success && summaryRes.data) {
      this.privacySummary = summaryRes.data;
    }
  }

  private isCompletelyLocal(): boolean {
    if (this.privacySummary.totalCalls > 0) {
      return this.privacySummary.cloudCalls === 0;
    }
    const configuredProviders: AiProviderType[] = [];
    if (this.activeProvider) {
      configuredProviders.push(this.activeProvider);
    }
    for (const route of Object.values(this.taskRoutes)) {
      if (route) configuredProviders.push(route.provider);
    }
    return configuredProviders.every((p) => aiService.isLocalProvider(p));
  }

  public async handleTierProviderChange(tier: AiTaskTier, providerValue: string): Promise<void> {
    const normalized = providerValue.startsWith('route:')
      ? providerValue.slice('route:'.length)
      : providerValue;
    if (!normalized) {
      const res = await aiService.setAiTaskRoute(tier, null);
      if (res.success) {
        const updated = { ...this.taskRoutes };
        delete updated[tier];
        this.taskRoutes = updated;
      }
      return;
    }

    const provider = normalized as AiProviderType;
    const existingModel = this.taskRoutes[tier]?.model ?? null;
    const route: AiTaskRoute = { provider, model: existingModel };
    const res = await aiService.setAiTaskRoute(tier, route);
    if (res.success) {
      this.taskRoutes = { ...this.taskRoutes, [tier]: route };
    }
  }

  public async handleTierModelChange(tier: AiTaskTier, modelValue: string): Promise<void> {
    const current = this.taskRoutes[tier];
    if (!current) return;
    const trimmed = modelValue.trim();
    const route: AiTaskRoute = {
      provider: current.provider,
      model: trimmed.length > 0 ? trimmed : null,
    };
    const res = await aiService.setAiTaskRoute(tier, route);
    if (res.success) {
      this.taskRoutes = { ...this.taskRoutes, [tier]: route };
    }
  }

  public async handleClearLedger(): Promise<void> {
    const res = await aiService.clearAiLedger();
    if (res.success) {
      this.ledgerEntries = [];
      this.expandedEntryIds = new Set();
      this.privacySummary = {
        totalCalls: 0,
        localCalls: 0,
        cloudCalls: 0,
        totalEstimatedTokens: 0,
        localPercentage: 100,
      };
    }
  }

  private togglePreview(id: number): void {
    const next = new Set(this.expandedEntryIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    this.expandedEntryIds = next;
  }

  private formatTimestamp(unixSeconds: number): string {
    try {
      return new Date(unixSeconds * 1000).toLocaleTimeString();
    } catch {
      return String(unixSeconds);
    }
  }

  override render() {
    const isLocal = this.isCompletelyLocal();
    const badgeClass = isLocal ? 'local' : 'cloud';
    const badgeLabel = isLocal ? msg('100% Local') : msg('Cloud Routing');

    return html`
      <div class="panel-card" id="privacy-guarantee-card">
        <div class="card-header">
          <span class="card-title">${msg('Privacy Guarantee & Routing Summary')}</span>
          <span class="privacy-badge ${badgeClass}" id="privacy-guarantee-badge">
            ${badgeLabel}
          </span>
        </div>
        <div class="card-subtitle">
          ${msg('Live breakdown of local vs. cloud AI execution in this session')}
        </div>
        <div class="summary-stats">
          <div class="stat-box">
            <div class="stat-label">${msg('Total Calls')}</div>
            <div class="stat-value" id="stat-total-calls">${this.privacySummary.totalCalls}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${msg('Local Calls')}</div>
            <div class="stat-value" id="stat-local-calls">${this.privacySummary.localCalls}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${msg('Cloud Calls')}</div>
            <div class="stat-value" id="stat-cloud-calls">${this.privacySummary.cloudCalls}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${msg('Est. Tokens')}</div>
            <div class="stat-value" id="stat-est-tokens">${this.privacySummary.totalEstimatedTokens}</div>
          </div>
        </div>
      </div>

      <div class="panel-card" id="per-task-routing-card">
        <div class="card-header">
          <span class="card-title">${msg('Per-Task Model Routing')}</span>
        </div>
        <div class="card-subtitle">
          ${msg('Route specific AI task tiers to local or cloud models, or leave on Default to use the active provider')}
        </div>
        ${routingCategories().map((meta) => {
          const route = this.taskRoutes[meta.tier];
          const selectedProvider = route?.provider ?? '';
          const selectedModel = route?.model ?? '';
          return html`
            <div class="tier-row" data-tier=${meta.tier}>
              <div class="tier-info">
                <span class="tier-name">${meta.label}</span>
                <span class="tier-desc">${meta.description}</span>
              </div>
              <div class="tier-controls">
                <div class="tier-provider-pills" role="group" aria-label=${msg(str`${meta.label} provider routing`)}>
                  <button
                    type="button"
                    class="tier-provider-btn ${!selectedProvider ? 'active' : ''}"
                    data-tier=${meta.tier}
                    data-provider=""
                    @click=${() => this.handleTierProviderChange(meta.tier, '')}
                  >
                    ${msg('Default')}
                  </button>
                  ${this.providers.map(
                    (p) => html`
                      <button
                        type="button"
                        class="tier-provider-btn ${selectedProvider === p.providerType ? 'active' : ''}"
                        data-tier=${meta.tier}
                        data-provider=${p.providerType}
                        @click=${() => this.handleTierProviderChange(meta.tier, p.providerType)}
                        title=${msg(str`${p.name} (${aiService.isLocalProvider(p.providerType) ? msg('Local') : msg('Cloud')})`)}
                      >
                        ${p.name}
                      </button>
                    `,
                  )}
                </div>
                ${selectedProvider
                  ? html`
                      <input
                        type="text"
                        class="tier-model-input"
                        data-tier=${meta.tier}
                        placeholder=${msg('Model override (optional)')}
                        .value=${selectedModel}
                        @change=${(e: Event) =>
                          this.handleTierModelChange(
                            meta.tier,
                            (e.target as HTMLInputElement).value,
                          )}
                        style="width: 150px;"
                      />
                    `
                  : nothing}
              </div>
            </div>
          `;
        })}
      </div>

      <div class="panel-card" id="ai-activity-ledger-card">
        <div class="card-header">
          <span class="card-title">${msg('AI Privacy & Activity Ledger')}</span>
          <div class="ledger-actions">
            <button
              class="small-btn"
              id="refresh-ledger-btn"
              @click=${() => this.refreshAll()}
            >
              ${msg('Refresh')}
            </button>
            <button
              class="small-btn"
              id="clear-ledger-btn"
              ?disabled=${this.ledgerEntries.length === 0}
              @click=${() => this.handleClearLedger()}
            >
              ${msg('Clear Ledger')}
            </button>
          </div>
        </div>
        <div class="card-subtitle">
          ${msg('Every AI request is logged with its provider, route locality, token estimate, latency, and redacted prompt preview')}
        </div>
        ${this.ledgerEntries.length === 0
          ? html`<div class="empty-ledger">${msg('No AI activity recorded in this session.')}</div>`
          : html`
              <table class="ledger-table">
                <thead>
                  <tr>
                    <th>${msg('Time')}</th>
                    <th>${msg('Feature')}</th>
                    <th>${msg('Tier')}</th>
                    <th>${msg('Provider')}</th>
                    <th>${msg('Locality')}</th>
                    <th>${msg('Tokens')}</th>
                    <th>${msg('Latency')}</th>
                    <th>${msg('Prompt')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${this.ledgerEntries.map((entry) => {
                    const expanded = this.expandedEntryIds.has(entry.id);
                    return html`
                      <tr class="ledger-row" data-entry-id=${entry.id}>
                        <td>${this.formatTimestamp(entry.timestamp)}</td>
                        <td>${entry.feature}</td>
                        <td>${entry.taskTier}</td>
                        <td>${aiService.getProviderDisplayName(entry.providerType)} (${entry.model})</td>
                        <td>
                          <span class="route-pill ${entry.isLocal ? 'local' : 'cloud'}">
                            ${entry.isLocal ? msg('Local') : msg('Cloud')}
                          </span>
                        </td>
                        <td>~${entry.estimatedTokens}</td>
                        <td>${entry.durationMs} ms</td>
                        <td>
                          <button
                            class="small-btn toggle-preview-btn"
                            @click=${() => this.togglePreview(entry.id)}
                          >
                            ${expanded ? msg('Hide') : msg('Preview')}
                          </button>
                          ${expanded
                            ? html`<div class="prompt-preview">${entry.promptPreview}</div>`
                            : nothing}
                        </td>
                      </tr>
                    `;
                  })}
                </tbody>
              </table>
            `}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-ai-routing-ledger': UiAiRoutingLedger;
  }
}

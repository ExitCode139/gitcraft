/**
 * GitCraft - Git GUI Client
 * Application entry point
 */

// Self-hosted typefaces (SIL OFL, src/styles/FONTS-LICENSE.txt): registered
// before the token sheet so the first paint can resolve the font families.
import '@fontsource-variable/geist';
import '@fontsource-variable/jetbrains-mono';

// Import styles
import './styles/tokens.css';

// Localization runtime. Importing this configures @lit/localize in runtime
// mode. The persisted language is applied at the bottom of this file, but a
// locale's templates arrive through a dynamic import(), so the first paint is
// in the source locale and the @localized() surfaces re-render a frame or two
// later, once the module resolves. Blocking the app shell on that import to
// avoid the swap would trade a brief re-render for an empty window on every
// launch. Language changes made later take exactly the same path, so they
// apply without a restart.
import './i18n/index.ts';
import { applyPersistedLocale } from './stores/settings.store.ts';

// Import app shell
import './ui/chrome/ui-shell.ts';

import { loggers } from './utils/logger.ts';
// Tower UI theme: tokens injected before the shell mounts. The THEME itself
// is owned by settings.store (persisted, applied on rehydrate — synchronous
// with module evaluation, so the first paint is already in the right theme).
// The retired themeService/gitcraft-theme path used to run here and clobbered
// the persisted choice with light on EVERY startup, which is why the Settings
// theme select looked broken (the choice reset on restart).
import { applyUiTokens } from './ui/styles/ui-theme.ts';
import { composeTitle, getBuildInfo } from './ui/build-info.ts';

applyUiTokens();

// Build marker in the window title (spec 2026-12-21-build-marker): the
// document title covers the browser/e2e context; the native window title
// (installed app) needs the Tauri window API, pushed best-effort when a
// Tauri runtime is present. The e2e mock warns on unmocked commands but
// does not fail, so the reject path is safe to swallow.
const buildTitle = composeTitle(getBuildInfo());
document.title = buildTitle;
if ((globalThis as Record<string, unknown>).__TAURI_INTERNALS__) {
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(buildTitle))
    .catch(() => {});
}

// Through the store action, not setAppLocale(): a persisted language whose
// templates cannot be loaded must be written back as the locale that really
// rendered, or Settings would keep naming a language the UI is not in.
void applyPersistedLocale();

loggers.app.info('GitCraft initialized');

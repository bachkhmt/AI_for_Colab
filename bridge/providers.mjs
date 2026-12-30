// Transfers go through the shared handoff memory, so a new provider never refers to the others.
// It needs: an entry here, a runtime in SidebarService's chatFactories that takes importedContext,
// and its name and sign-in help in the sidebar (providers in sidepanel.js, a [data-provider] button).
// A reader in native-history.mjs is optional.
export const PROVIDERS = { codex: 'Codex', opencode: 'OpenCode', claude: 'Claude', antigravity: 'Antigravity' };
export const PROJECT_PROVIDERS = ['codex', 'claude'];

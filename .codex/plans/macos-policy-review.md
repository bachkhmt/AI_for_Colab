# macOS compatibility and Colab/Chrome policy review

## Scope and acceptance criteria
- Updated main from d9dc9a3 to origin/main 445b340 by fast-forward; preserve existing local files and secrets.
- Support per-user Native Messaging installation/removal on macOS, with an executable wrapper, absolute paths, fixed arguments, exact extension-origin allowlist, and no privilege escalation or login agents.
- Chrome launched from Finder can find dependencies via the install-time PATH, the selected Node directory, Homebrew Apple Silicon/Intel, ~/.local/bin, ~/.cargo/bin and ~/.opencode/bin without evaluating shell profiles. Support custom installations through CODEX_BINARY, UVX_BINARY and OPENCODE_BINARY captured when installing. Keep Windows behavior and tests.
- Installation guidance and the copied sidebar command work on macOS. Document how to reload the extension after updating.
- Review the upstream diff and current extension/bridge against official Colab restrictions, Chrome minimum permissions, MV3 remote-code rules and user-data handling. Preserve execution opt-in, explicit notebook connection and stop-on-access-restriction behavior. Do not claim legal compliance or Store approval.
- No real Colab execution, external-model prompts or reading account credentials for verification. Preserve current Chrome profile registrations; use temporary home/profile directories for installation tests.

## Affected files
- scripts/native-installation.mjs, scripts/install-autostart.mjs: platform-aware discovery/registration and safe executable wrapper.
- bridge/native-launcher.mjs, bridge/runtime.mjs, bridge/opencode-runtime.mjs and bridge/executables.mjs: GUI dependency lookup/environment, platform-correct optional OpenCode CLI package resolution.
- scripts/package.mjs: include the new runtime helper; verify required contents after archive extraction.
- extension/sidepanel.js, extension/bridge-launcher.js, extension/sidepanel.html: platform-correct installation text/command if required.
- tests/bridge-launcher.test.mjs and new targeted platform tests: regression and security behavior before implementation.
- README.md, docs/autostart.md, docs/privacy.md, docs/terms-review.md, .gitignore: macOS instructions, policy evidence and local generated files.

## Verification
1. Independent kit-plan-critic before implementation; address findings.
2. Add regression tests first for macOS native installation, actually executing wrappers with minimal PATH and paths containing spaces/apostrophes/$(), preserving arguments and native frames, user registration paths, exact origin list, uninstall ownership, case-sensitive checkout comparison, dependency lookup and platform-specific command. Inject platform for mocked Windows tests so they run on macOS without touching registry or user registrations.
3. Run targeted tests and show they expose missing macOS support, then implement.
4. Run npm ci, complete npm test, offline browser UI tests as appropriate, npm run package and inspect archive for secrets/generated state. Run isolated native-host protocol smoke with installed wrapper on macOS without connecting a real notebook/model.
5. Independent kit-reviewer on final diff, focused on shell quoting, permissions, registration ownership and unchanged Colab access/execute safeguards. Address actionable findings and repeat relevant checks.
6. Record actual results, blockers and user reload steps. Do not push or publish.

## Sources checked 2026-11-07 (Asia/Ho_Chi_Minh)
- https://research.google.com/colaboratory/faq.html#limitations-and-restrictions
- https://research.google.com/colaboratory/tos_v5.html
- https://github.com/googlecolab/colab-mcp
- https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- https://developer.chrome.com/docs/webstore/program-policies/user-data-faq
- https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements

## Results
Plan critic: REVISE; incorporated OpenCode package resolution, runtime helper packaging, case-sensitive path comparison, actual wrapper execution and explicit CLI locations. Reading the real @opencode/cli package showed its postinstall can name Unix executables .exe too; resolution now follows package bin metadata and probes the actual version rather than guessing from suffix.

Completed 2026-11-07:
- npm ci: success, audit reported 0 vulnerabilities.
- Regression tests first: observed missing macOS discovery, non-executable Windows wrapper, unsupported registration and OpenCode lookup failures before implementation.
- Targeted native/launcher/browser suite: 48/48 passed before final additions.
- Final npm test: 145 passed, 0 failed, 0 skipped on macOS. Unix-only fixtures are scoped to darwin; mocked Windows registration tests run on macOS. Real Windows execution was not available.
- Real isolated macOS wrapper: fixed Node/host, exact native framing, minimal PATH, literal special characters, rejected foreign origin/action, bridge start/authentication/reuse/stop passed without model/Colab calls.
- npm run package: success; extracted 91 entries and verified new helper, docs and notices; no actual pairing token, state/history, node_modules, local-config.js or macOS metadata.
- git diff --check: passed.
- kit-reviewer initially flagged Windows portability in the new tests; corrected, then final independent verdict PASS. No unresolved findings.
- Detected the installed extension in the actual Chrome profile. An existing regular native manifest already belonged to this exact checkout and origin set; added tested retention support and installed autostart successfully without rewriting it. Installed wrapper status under PATH=/usr/bin:/bin passed with exactly one native frame. Bridge remains stopped.
- User must Reload the extension in chrome://extensions for running Chrome to load updated scripts. No real notebook, runtime, model prompt, account credentials, Store submission, push or publication was used.

/** The names shown for known agents. An agent's name is never taken from its own request: an unknown one is shown by its id. */
export const AGENTS: Record<string, string> = { agent: "Agent", "claude-code": "Claude Code", codex: "Codex", "grok-build": "Grok Build", opencode: "OpenCode", antigravity: "Antigravity", copilot: "GitHub Copilot" };
export const agentName = (id: string) => Object.hasOwn(AGENTS, id) ? AGENTS[id] : id;
/** The browsers the Vault extension runs in. A browser is an app whose id is one of these, and its name comes from the id, as an agent's does. */
export const BROWSERS: Record<string, string> = { "browser-edge": "Edge", "browser-chrome": "Chrome", "browser-opera": "Opera", "browser-brave": "Brave", "browser-vivaldi": "Vivaldi", "browser-chromium": "Chromium" };
export const isBrowserId = (id: string) => Object.hasOwn(BROWSERS, id);
export const browserName = (id: string) => isBrowserId(id) ? BROWSERS[id] : id;

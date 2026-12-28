/** The names shown for known agents. An agent's name is never taken from its own request: an unknown one is shown by its id. */
export const AGENTS: Record<string, string> = { agent: "Agent", "claude-code": "Claude Code", codex: "Codex", "grok-build": "Grok Build", opencode: "OpenCode", antigravity: "Antigravity", copilot: "GitHub Copilot" };
export const agentName = (id: string) => Object.hasOwn(AGENTS, id) ? AGENTS[id] : id;

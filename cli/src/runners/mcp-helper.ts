/**
 * MCP Helper
 *
 * Generates and manages .mcp.json files for MCP server configuration
 * inside agent containers.
 */

import { writeFileSync, unlinkSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import type { McpServer, McpTransportType, AgentType } from "../types/agent-profile";
import { getLogger } from "../logger";

const logger = getLogger();

/**
 * Get the container paths where MCP config should be mounted based on agent type
 *
 * @param agentType - The type of agent (claude, aider, copilot-cli, generic)
 * @returns Array of container paths for MCP config
 */
export function getMcpMountPaths(agentType: AgentType): string[] {
  switch (agentType) {
    case "copilot-cli":
      // Copilot CLI expects mcp-config.json in ~/.copilot/
      // Mount to both /root and /home/agent for different container users
      return ["/root/.copilot/mcp-config.json", "/home/agent/.copilot/mcp-config.json"];
    case "claude":
      // Claude Code expects .mcp.json in the workspace root
      return ["/workspace/.mcp.json"];
    case "aider":
      // Aider - for future implementation
      return ["/workspace/.mcp.json"];
    case "generic":
    default:
      // Generic agents use workspace root
      return ["/workspace/.mcp.json"];
  }
}

/**
 * Get the path to check for existing MCP config in the workspace
 *
 * @param agentType - The type of agent
 * @param projectDir - Absolute path to the project directory
 * @returns Absolute path to the existing MCP config file to check
 */
export function getExistingMcpPath(agentType: AgentType, projectDir: string): string {
  switch (agentType) {
    case "copilot-cli":
      // Copilot CLI uses .copilot/mcp-config.json in the project
      return join(projectDir, ".copilot", "mcp-config.json");
    default:
      return join(projectDir, ".mcp.json");
  }
}

/**
 * Read the server names an existing MCP config file declares under `mcpServers`.
 *
 * @param filePath - Absolute path to the MCP config file
 * @returns Server names; empty when the file is missing, empty, unparseable, or declares none
 */
export function readMcpServerNames(filePath: string): string[] {
  if (!existsSync(filePath)) {
    return [];
  }

  let parsed: unknown;
  try {
    const raw = readFileSync(filePath, "utf-8").trim();
    if (raw === "") {
      return [];
    }
    parsed = JSON.parse(raw);
  } catch {
    logger.debug(
      { filePath },
      "Existing MCP config is unreadable or invalid JSON - treating as absent"
    );
    return [];
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }

  const servers = (parsed as Record<string, unknown>).mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    return [];
  }

  return Object.keys(servers);
}

/**
 * Check whether an existing MCP config file holds usable server definitions.
 *
 * A file that is missing, empty, whitespace-only, unparseable, or that declares
 * no servers is treated as absent. Without this check a stray 0-byte `.mcp.json`
 * in the project root silently suppresses the profile's MCP mount, leaving the
 * agent with no MCP servers at all.
 *
 * @param filePath - Absolute path to the existing MCP config file to check
 * @returns True when the file declares at least one MCP server
 */
export function hasUsableMcpConfig(filePath: string): boolean {
  return readMcpServerNames(filePath).length > 0;
}

/**
 * Names of the MCP servers the agent gets in this run — the same choice the
 * runners make when mounting: the profile's servers when they are mounted
 * (`mcp_override`, or no usable project MCP config), otherwise the project's own.
 *
 * @param mcp - The profile's MCP servers
 * @param agentType - The type of agent
 * @param projectDir - Absolute path to the project directory
 * @param mcpOverride - Whether the profile's servers replace an existing project config
 * @returns Server names, deduplicated
 */
export function getRunMcpServerNames(
  mcp: McpServer[] | undefined,
  agentType: AgentType,
  projectDir: string,
  mcpOverride: boolean
): string[] {
  const profileNames = (mcp ?? []).map((server) => server.name);
  const projectNames = readMcpServerNames(getExistingMcpPath(agentType, projectDir));
  const names =
    profileNames.length > 0 && (mcpOverride || projectNames.length === 0)
      ? profileNames
      : projectNames;
  return [...new Set(names)];
}

/**
 * Whether a permission rule globs the MCP server name, e.g. `mcp__*`.
 * Claude Code skips such allow rules: it accepts a glob only after a literal
 * `mcp__<server>__` prefix.
 */
function globsMcpServerName(rule: unknown): boolean {
  if (typeof rule !== "string" || !rule.startsWith("mcp__")) {
    return false;
  }
  const rest = rule.slice("mcp__".length);
  const separator = rest.indexOf("__");
  return (separator === -1 ? rest : rest.slice(0, separator)).includes("*");
}

/**
 * Expand `mcp__*` in Claude settings `permissions.allow` into one rule per MCP server.
 *
 * Settings written by `heretic-cli init` allow `mcp__*`, which Claude Code skips
 * ("Wildcard tool name ... is not supported in allow rules"), so no MCP tool was
 * pre-approved. When the allow list holds such a rule it is replaced by
 * `mcp__<server>` for each server of the run (the name normalized the way Claude
 * Code builds MCP tool names); settings without one are returned unchanged.
 *
 * @param settings - Parsed Claude settings.json
 * @param serverNames - MCP server names the agent gets in this run
 * @returns Settings with a valid allow list
 */
export function expandMcpPermissionRules(
  settings: Record<string, unknown>,
  serverNames: string[]
): Record<string, unknown> {
  const permissions = settings.permissions;
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) {
    return settings;
  }
  const allow = (permissions as Record<string, unknown>).allow;
  if (!Array.isArray(allow) || !allow.some(globsMcpServerName)) {
    return settings;
  }

  const kept = allow.filter((rule) => !globsMcpServerName(rule));
  const perServer = serverNames.map((name) => `mcp__${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
  return {
    ...settings,
    permissions: { ...permissions, allow: [...new Set([...kept, ...perServer])] },
  };
}

/**
 * Write MCP server configuration to a temp .mcp.json file.
 *
 * When sessionDir is provided, writes to `<sessionDir>/.mcp.json`.
 * Otherwise falls back to `.heretic/cli/temp/.mcp.json` in the project.
 *
 * @param projectDir - Absolute path to the project directory
 * @param mcpServers - Array of MCP server configurations
 * @param sessionDir - Optional session directory to write into
 * @returns Absolute path to the generated .mcp.json file
 */
export function writeMcpFile(
  projectDir: string,
  mcpServers: McpServer[],
  sessionDir?: string,
  agentType?: AgentType
): string {
  const filepath = sessionDir
    ? join(sessionDir, ".mcp.json")
    : join(projectDir, ".heretic", "cli", "temp", ".mcp.json");

  // Ensure .heretic/cli/temp/ directory exists
  const dir = dirname(filepath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  // Build the MCP JSON structure
  const mcpConfig: Record<string, unknown> = {
    mcpServers: {} as Record<string, unknown>,
  };

  const servers = mcpConfig.mcpServers as Record<string, unknown>;
  for (const server of mcpServers) {
    const entry: Record<string, unknown> = {};

    if (server.type === "http") {
      // HTTP transport: type + url + optional headers
      entry.type = "http";
      entry.url = server.url;
      if (server.headers && Object.keys(server.headers).length > 0) {
        entry.headers = server.headers;
      }
    } else {
      // stdio transport (default): command + optional args
      entry.command = server.command;
      if (server.args && server.args.length > 0) {
        entry.args = server.args;
      }
    }

    if (server.env && Object.keys(server.env).length > 0) {
      entry.env = server.env;
    }
    // Copilot CLI requires type and tools fields on every server entry
    if (agentType === "copilot-cli") {
      if (!entry.type) entry.type = "stdio";
      entry.tools = ["*"];
    }
    servers[server.name] = entry;
  }

  writeFileSync(filepath, JSON.stringify(mcpConfig, null, 2), "utf-8");
  logger.debug({ filepath, agentType }, "Wrote MCP config file");

  return filepath;
}

/**
 * Remove an MCP config file if it exists
 *
 * @param filepath - Absolute path to the .mcp.json file to remove
 */
export function cleanupMcpFile(filepath: string): void {
  if (existsSync(filepath)) {
    try {
      unlinkSync(filepath);
      logger.debug({ filepath }, "Cleaned up MCP config file");
    } catch (error) {
      logger.debug({ error, filepath }, "Failed to cleanup MCP config file");
    }
  }
}

/**
 * Parse an already-parsed JSON object into McpServer array.
 *
 * Auto-detects three formats:
 * - `{ "mcpServers": { ... } }` — Claude/Copilot CLI format
 * - `{ "servers": { ... } }` — VS Code format
 * - `{ "name": { "command": ... } }` — bare server map
 *
 * @param parsed - Already-parsed JSON object
 * @param source - Optional label for error messages (default: "input")
 * @returns Array of McpServer objects
 * @throws Error if input is invalid or contains invalid entries
 */
export function parseMcpJson(parsed: unknown, source?: string): McpServer[] {
  const label = source || "input";

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`MCP ${label} must be a JSON object`);
  }

  const obj = parsed as Record<string, unknown>;

  // Auto-detect format
  let serversMap: Record<string, unknown>;
  if (obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)) {
    serversMap = obj.mcpServers as Record<string, unknown>;
    logger.debug({ source: label }, "Detected mcpServers (Claude/Copilot CLI) format");
  } else if (obj.servers && typeof obj.servers === "object" && !Array.isArray(obj.servers)) {
    serversMap = obj.servers as Record<string, unknown>;
    logger.debug({ source: label }, "Detected servers (VS Code) format");
  } else {
    serversMap = obj;
    logger.debug({ source: label }, "Detected bare server map format");
  }

  return convertServersMap(serversMap, label);
}

/**
 * Load MCP server definitions from a JSON file.
 *
 * Auto-detects three formats:
 * - `{ "mcpServers": { ... } }` — Claude/Copilot CLI format
 * - `{ "servers": { ... } }` — VS Code format
 * - `{ "name": { "command": ... } }` — bare server map
 *
 * @param filePath - Path to the JSON file (supports ~ expansion)
 * @returns Array of McpServer objects
 * @throws Error if file cannot be read, parsed, or contains invalid entries
 */
export function loadMcpFromFile(filePath: string): McpServer[] {
  // Expand ~ to home directory
  const expandedPath = filePath.startsWith("~")
    ? resolve(join(homedir(), filePath.slice(1)))
    : resolve(filePath);

  if (!existsSync(expandedPath)) {
    throw new Error(`MCP file not found: ${expandedPath}`);
  }

  let raw: string;
  try {
    raw = readFileSync(expandedPath, "utf-8");
  } catch (error) {
    throw new Error(
      `Failed to read MCP file: ${expandedPath}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Failed to parse MCP file as JSON: ${expandedPath}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return parseMcpJson(parsed, expandedPath);
}

/**
 * Convert a keyed server map to McpServer array
 */
function convertServersMap(serversMap: Record<string, unknown>, filePath: string): McpServer[] {
  const servers: McpServer[] = [];

  for (const [name, entry] of Object.entries(serversMap)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`MCP server '${name}' in ${filePath} must be an object`);
    }

    const serverEntry = entry as Record<string, unknown>;

    // Detect transport type: explicit "type" field or infer from presence of "url"
    const explicitType = serverEntry.type as string | undefined;
    const isHttp =
      explicitType === "http" ||
      (!explicitType && serverEntry.url && typeof serverEntry.url === "string");

    const server: McpServer = { name };

    if (isHttp) {
      // HTTP transport — requires url
      if (!serverEntry.url || typeof serverEntry.url !== "string") {
        throw new Error(
          `MCP server '${name}' in ${filePath} is missing required field 'url' for http transport`
        );
      }
      server.type = "http" as McpTransportType;
      server.url = serverEntry.url;

      if (
        serverEntry.headers &&
        typeof serverEntry.headers === "object" &&
        !Array.isArray(serverEntry.headers)
      ) {
        server.headers = serverEntry.headers as Record<string, string>;
      }
    } else {
      // stdio transport (default) — requires command
      if (!serverEntry.command || typeof serverEntry.command !== "string") {
        throw new Error(`MCP server '${name}' in ${filePath} is missing required field 'command'`);
      }
      server.command = serverEntry.command;

      if (Array.isArray(serverEntry.args)) {
        server.args = serverEntry.args as string[];
      }
    }

    if (serverEntry.env && typeof serverEntry.env === "object" && !Array.isArray(serverEntry.env)) {
      server.env = serverEntry.env as Record<string, string>;
    }

    servers.push(server);
  }

  return servers;
}

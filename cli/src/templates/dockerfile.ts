/**
 * Dockerfile generation for Heretic Agent images.
 *
 * Uses a Handlebars template (assets/Dockerfile.hbs) with a pre-computed
 * context object. Pure functions — no I/O.
 */

import Handlebars from "handlebars";
import { DEFAULT_BASE_IMAGE, type ImageAgentType, type ImageBuildConfig } from "./types";

// @ts-expect-error -- Bun text import (see types/text-imports.d.ts)
import dockerfileTemplate from "./assets/Dockerfile.hbs" with { type: "text" };
// @ts-expect-error -- Bun text import (see types/text-imports.d.ts)
import customDockerfileTemplate from "./assets/Dockerfile.custom.hbs" with { type: "text" };

/**
 * Truncate a version string to at most `depth` dot-separated segments.
 *
 *   normalizeVersion("3.14.3", 2) → "3.14"   (Python: deadsnakes PPA)
 *   normalizeVersion("22.1.0", 1) → "22"      (Node: nodesource setup)
 *   normalizeVersion("21.0.2", 1) → "21"      (Java: temurin naming)
 *   normalizeVersion("1.23.4", 3) → "1.23.4"  (Go: exact download URL)
 *   normalizeVersion("stable", 1) → "stable"  (Rust: keyword passthrough)
 */
function normalizeVersion(version: string, depth: number): string {
  const parts = version.split(".");
  if (parts.length > depth) {
    return parts.slice(0, depth).join(".");
  }
  return version;
}

// Pinned python-build-standalone release used as a Debian/non-Ubuntu fallback
// for specific Python versions. Tarballs live at:
//   https://github.com/astral-sh/python-build-standalone/releases/download/<release>/cpython-<full>+<release>-<arch>-unknown-linux-gnu-install_only_stripped.tar.gz
const PYTHON_STANDALONE_RELEASE = "20250918";
const PYTHON_STANDALONE_FULL: Record<string, string> = {
  "3.11": "3.11.13",
  "3.12": "3.12.11",
  "3.13": "3.13.7",
};

const compiledTemplate = Handlebars.compile(dockerfileTemplate, { noEscape: true });
const compiledCustomTemplate = Handlebars.compile(customDockerfileTemplate, { noEscape: true });

/**
 * Return the npm packages to install for a given agent type.
 */
export function agentNpmPackages(agent: ImageAgentType): string[] {
  switch (agent) {
    case "claude":
      return ["@anthropic-ai/claude-code", "mcp-remote"];
    case "copilot":
      return ["@github/copilot"];
    case "opencode":
      return ["opencode-ai"];
    case "gemini":
      return ["@google/gemini-cli", "mcp-remote"];
    case "kilocode":
      return ["@kilocode/cli"];
  }
}

/**
 * Compute the directories to create per agent type.
 */
function agentDirsForType(agentType: ImageAgentType): string {
  const dirMap: Record<ImageAgentType, string> = {
    claude: "/home/${AGENT_USER}/.claude /workspace",
    copilot: "/workspace",
    opencode: "/home/${AGENT_USER}/.config/opencode /workspace",
    gemini: "/home/${AGENT_USER}/.gemini /workspace",
    kilocode: "/home/${AGENT_USER}/.kilocode /workspace",
  };
  return dirMap[agentType];
}

/**
 * Generate a complete Dockerfile for the given configuration.
 */
export function generateDockerfile(
  config: ImageBuildConfig,
  agentType: ImageAgentType,
  combinedMode: boolean
): string {
  const agents = combinedMode ? config.agentTypes : [agentType];
  const agentLabel = combinedMode ? agents.join("+") : agentType;

  // Pre-compute npm packages
  let npmPackages: string;
  let npmInstallComment: string;
  if (combinedMode) {
    const pkgs = new Set<string>();
    for (const a of agents) {
      for (const p of agentNpmPackages(a)) pkgs.add(p);
    }
    npmPackages = [...pkgs].join(" ");
    npmInstallComment = "Install Agent CLIs (Combined Mode)";
  } else {
    npmPackages = agentNpmPackages(agentType).join(" ");
    npmInstallComment = `Install ${agentType} CLI`;
  }

  // Pre-compute directories
  let agentDirs: string;
  let dirSectionComment: string;
  if (combinedMode) {
    agentDirs =
      "/workspace /home/${AGENT_USER}/.claude /home/${AGENT_USER}/.config/opencode /home/${AGENT_USER}/.gemini /home/${AGENT_USER}/.kilocode";
    dirSectionComment = "Setup directories for all agents (Combined Mode)";
  } else {
    agentDirs = agentDirsForType(agentType);
    dirSectionComment = `Setup ${agentType}-specific directories`;
  }

  const context = {
    agents,
    agentsList: agents.join(", "),
    agentLabel,
    agentType,
    agentUser: config.agentUser,
    agentUid: config.agentUid,
    agentGid: config.agentGid,
    defaultBaseImage: DEFAULT_BASE_IMAGE,
    isUbuntuBase: config.baseImage.startsWith("ubuntu:"),
    isNodeBase: config.baseImage.startsWith("node:"),
    nodeVersion: normalizeVersion(config.nodeVersion, 1),
    withPython: config.withPython,
    pythonVersion: normalizeVersion(config.pythonVersion, 2),
    pythonVersionSpecific: config.pythonVersion && config.pythonVersion !== "default",
    pythonStandaloneRelease: PYTHON_STANDALONE_RELEASE,
    pythonStandaloneFull:
      PYTHON_STANDALONE_FULL[normalizeVersion(config.pythonVersion, 2)] ?? config.pythonVersion,
    withGo: config.withGo,
    goVersion: config.goVersion,
    withJava: config.withJava,
    javaVersion: normalizeVersion(config.javaVersion, 1),
    withRust: config.withRust,
    rustVersion: config.rustVersion,
    // Rust links build scripts (serde/thiserror) with the system C toolchain,
    // so any Rust image needs build-essential + pkg-config even if --with-cpp
    // was not passed explicitly.
    withCpp: config.withCpp || config.withRust,
    withDocker: config.withDocker,
    withGithubCli: config.withGithubCli,
    combinedMode,
    npmInstallComment,
    npmPackages,
    dirSectionComment,
    agentDirs,
  };

  return compiledTemplate(context);
}

/**
 * Generate a custom extension Dockerfile for layering on top of a base image.
 */
export function generateCustomDockerfile(baseImage: string, agentUser: string): string {
  return compiledCustomTemplate({ baseImage, agentUser });
}

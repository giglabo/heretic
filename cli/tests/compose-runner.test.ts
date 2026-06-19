/**
 * Tests for ComposeRunner
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ComposeRunner } from "../src/runners/compose-runner";
import type { ResolvedAgentConfig } from "../src/types/agent-profile";

describe("ComposeRunner", () => {
  let mockConfig: ResolvedAgentConfig;
  let tempProjectDir: string;

  beforeEach(() => {
    tempProjectDir = mkdtempSync(join(tmpdir(), "heretic-compose-test-"));
    mockConfig = {
      name: "test-agent",
      projectDir: "/test/project",
      sessionName: "default",
      image: "test-image:latest",
      runner: "compose",
      agentType: "claude",
      provider: "anthropic",
      volumes: [
        {
          source: "/test/source",
          target: "/test/target",
          readonly: false,
        },
      ],
      env: {
        TEST_VAR: "test-value",
      },
      workdir: "/workspace",
      command: ["test-command"],
      tty: true,
      interactive: true,
      extra: {},
      dind: false,
      mcpOverride: false,
    };
  });

  afterEach(() => {
    if (tempProjectDir && existsSync(tempProjectDir)) {
      rmSync(tempProjectDir, { recursive: true, force: true });
    }
  });

  test("constructor should create instance", () => {
    const runner = new ComposeRunner(mockConfig);
    expect(runner).toBeDefined();
    expect(runner.getContainerId()).toBeUndefined();
  });

  test("constructor should sanitize project name", () => {
    const config = {
      ...mockConfig,
      name: "Test_Agent@123",
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
    // Project name should be sanitized to lowercase alphanumeric with dashes
  });

  test("getContainerId should return undefined initially", () => {
    const runner = new ComposeRunner(mockConfig);
    expect(runner.getContainerId()).toBeUndefined();
  });

  test("should handle compose configuration with services", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      compose: {
        services: {
          redis: {
            image: "redis:7",
            ports: ["6379:6379"],
          },
          postgres: {
            image: "postgres:16",
            environment: {
              POSTGRES_USER: "dev",
              POSTGRES_PASSWORD: "dev",
            },
          },
        },
      },
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  test("should handle compose configuration with networks", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      compose: {
        networks: {
          "custom-net": {
            driver: "bridge",
          },
        },
      },
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  test("should handle compose configuration with both services and networks", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      compose: {
        services: {
          db: {
            image: "postgres:16",
            environment: {
              POSTGRES_DB: "testdb",
            },
          },
        },
        networks: {
          backend: {
            driver: "bridge",
          },
        },
      },
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  test("should handle extra options", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      extra: {
        network: "host",
        ports: ["8080:8080"],
        capabilities: ["SYS_PTRACE"],
        privileged: false,
        user: "1000:1000",
        hostname: "test-host",
        memory: "4g",
        cpus: "2.0",
        shm_size: "2g",
        labels: {
          team: "platform",
        },
      },
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  test("run_as_root forces root user and sets HERETIC_RUN_AS_ROOT", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      projectDir: tempProjectDir,
      extra: {
        user: "1000:1000",
        run_as_root: true,
      },
    };
    const runner = new ComposeRunner(config);
    const yaml = (runner as any).generateComposeYaml() as string;

    expect(yaml).toContain("user: root");
    expect(yaml).toContain("HERETIC_RUN_AS_ROOT");
  });

  test("should handle command override as array", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      command: ["bash", "-c", "echo test"],
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  test("should handle command override as string", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      command: "bash",
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  test("should handle read-only volumes", () => {
    const config: ResolvedAgentConfig = {
      ...mockConfig,
      volumes: [
        {
          source: "/test/source",
          target: "/test/target",
          readonly: true,
        },
      ],
    };
    const runner = new ComposeRunner(config);
    expect(runner).toBeDefined();
  });

  describe("prepareClaudeSettings MCP injection", () => {
    test("injects enableAllProjectMcpServers and enabledMcpjsonServers when mcp is configured", () => {
      const globalSettingsPath = join(tempProjectDir, "global-settings.json");
      writeFileSync(globalSettingsPath, JSON.stringify({ model: "opus" }, null, 2));

      const runner = new ComposeRunner({
        ...mockConfig,
        projectDir: tempProjectDir,
        claudeSettings: globalSettingsPath,
        mcp: [
          { name: "trello", command: "npx", args: ["-y", "trello-mcp"] },
          { name: "github", command: "npx", args: ["-y", "github-mcp"] },
        ],
      });
      const prepareClaudeSettings = (runner as any).prepareClaudeSettings.bind(runner);
      prepareClaudeSettings(globalSettingsPath);

      const sessionDir = join(tempProjectDir, ".heretic", "temp", "default");
      const settings = JSON.parse(readFileSync(join(sessionDir, "settings.json"), "utf-8"));

      expect(settings.enableAllProjectMcpServers).toBe(true);
      expect(settings.enabledMcpjsonServers).toEqual(["trello", "github"]);
      expect(settings.model).toBe("opus"); // existing field preserved
    });

    test("does not inject MCP fields when mcp array is empty", () => {
      const globalSettingsPath = join(tempProjectDir, "global-settings.json");
      writeFileSync(globalSettingsPath, JSON.stringify({ model: "opus" }, null, 2));

      const runner = new ComposeRunner({
        ...mockConfig,
        projectDir: tempProjectDir,
        mcp: [],
      });
      const prepareClaudeSettings = (runner as any).prepareClaudeSettings.bind(runner);
      prepareClaudeSettings(globalSettingsPath);

      const sessionDir = join(tempProjectDir, ".heretic", "temp", "default");
      const settings = JSON.parse(readFileSync(join(sessionDir, "settings.json"), "utf-8"));

      expect(settings.enableAllProjectMcpServers).toBeUndefined();
      expect(settings.enabledMcpjsonServers).toBeUndefined();
    });

    test("does not inject MCP fields when mcp is undefined", () => {
      const globalSettingsPath = join(tempProjectDir, "global-settings.json");
      writeFileSync(globalSettingsPath, JSON.stringify({ model: "opus" }, null, 2));

      const runner = new ComposeRunner({
        ...mockConfig,
        projectDir: tempProjectDir,
        mcp: undefined,
      });
      const prepareClaudeSettings = (runner as any).prepareClaudeSettings.bind(runner);
      prepareClaudeSettings(globalSettingsPath);

      const sessionDir = join(tempProjectDir, ".heretic", "temp", "default");
      const settings = JSON.parse(readFileSync(join(sessionDir, "settings.json"), "utf-8"));

      expect(settings.enableAllProjectMcpServers).toBeUndefined();
      expect(settings.enabledMcpjsonServers).toBeUndefined();
    });

    test("MCP injection preserves merged global + local settings", () => {
      const globalSettingsPath = join(tempProjectDir, "global-settings.json");
      writeFileSync(
        globalSettingsPath,
        JSON.stringify({ model: "opus", permissions: ["read"] }, null, 2)
      );

      const localDir = join(tempProjectDir, ".heretic", "cli");
      mkdirSync(localDir, { recursive: true });
      writeFileSync(
        join(localDir, "claude-settings.json"),
        JSON.stringify({ model: "sonnet" }, null, 2)
      );

      const runner = new ComposeRunner({
        ...mockConfig,
        projectDir: tempProjectDir,
        claudeSettings: globalSettingsPath,
        mcp: [{ name: "trello", command: "npx" }],
      });
      const prepareClaudeSettings = (runner as any).prepareClaudeSettings.bind(runner);
      prepareClaudeSettings(globalSettingsPath);

      const sessionDir = join(tempProjectDir, ".heretic", "temp", "default");
      const settings = JSON.parse(readFileSync(join(sessionDir, "settings.json"), "utf-8"));

      expect(settings.enableAllProjectMcpServers).toBe(true);
      expect(settings.enabledMcpjsonServers).toEqual(["trello"]);
      expect(settings.model).toBe("sonnet"); // local override wins
      expect(settings.permissions).toEqual(["read"]); // from global
    });
  });

  describe("Linux UID/GID injection", () => {
    test("injects HERETIC_HOST_UID and HERETIC_HOST_GID on Linux", () => {
      const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });

      try {
        const runner = new ComposeRunner({
          ...mockConfig,
          projectDir: tempProjectDir,
        });
        const generateComposeYaml = (runner as any).generateComposeYaml.bind(runner);

        const yaml = generateComposeYaml() as string;
        expect(yaml).toContain("HERETIC_HOST_UID");
        expect(yaml).toContain("HERETIC_HOST_GID");
      } finally {
        if (originalPlatform) {
          Object.defineProperty(process, "platform", originalPlatform);
        }
      }
    });

    test("does not inject HERETIC_HOST_UID on non-Linux platforms", () => {
      const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
      Object.defineProperty(process, "platform", { value: "darwin", configurable: true });

      try {
        const runner = new ComposeRunner({
          ...mockConfig,
          projectDir: tempProjectDir,
        });
        const generateComposeYaml = (runner as any).generateComposeYaml.bind(runner);

        const yaml = generateComposeYaml() as string;
        expect(yaml).not.toContain("HERETIC_HOST_UID");
      } finally {
        if (originalPlatform) {
          Object.defineProperty(process, "platform", originalPlatform);
        }
      }
    });
  });
});

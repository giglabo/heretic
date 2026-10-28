/**
 * Docker Runner Tests
 *
 * Tests for the DockerRunner implementation
 */

import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DockerRunner } from "../src/runners/docker-runner";
import { SECRETS_LOADER, SECRETS_MOUNT, getSecretsDir } from "../src/runners/secret-files";
import { getDindWiring } from "../src/utils/docker";
import {
  TestProfilePathProvider,
  resetPathProvider,
  setPathProvider,
} from "../src/utils/profile-paths";
import type { ResolvedAgentConfig } from "../src/types/agent-profile";

describe("DockerRunner", () => {
  let tempProjectDir: string;
  let mockConfig: ResolvedAgentConfig;

  beforeEach(() => {
    tempProjectDir = mkdtempSync(join(tmpdir(), "heretic-docker-test-"));
    mockConfig = {
      name: "test-agent",
      image: "ubuntu:latest",
      runner: "docker",
      agentType: "claude",
      provider: "anthropic",
      projectDir: tempProjectDir,
      sessionName: "default",
      volumes: [
        {
          source: tempProjectDir,
          target: "/workspace",
          readonly: false,
        },
      ],
      env: {
        TEST_VAR: "test-value",
      },
      workdir: "/workspace",
      command: ["/bin/bash"],
      tty: true,
      interactive: true,
      extra: {
        network: "host",
        memory: "4g",
        cpus: "2.0",
      },
      dind: false,
      mcpOverride: false,
    };
  });

  afterEach(() => {
    if (tempProjectDir && existsSync(tempProjectDir)) {
      rmSync(tempProjectDir, { recursive: true, force: true });
    }
  });

  test("constructor initializes with config", () => {
    const runner = new DockerRunner(mockConfig);
    expect(runner).toBeDefined();
    expect(runner.getContainerId()).toBeUndefined();
  });

  test("getContainerId returns undefined when no container started", () => {
    const runner = new DockerRunner(mockConfig);
    expect(runner.getContainerId()).toBeUndefined();
  });

  test("isRunning returns false when no container exists", async () => {
    const runner = new DockerRunner(mockConfig);
    const running = await runner.isRunning();
    expect(running).toBe(false);
  });

  test("parseMemory handles various formats", () => {
    const runner = new DockerRunner(mockConfig);
    // Access private method via type assertion for testing
    const parseMemory = (runner as any).parseMemory.bind(runner);

    expect(parseMemory("1024b")).toBe(1024);
    expect(parseMemory("1k")).toBe(1024);
    expect(parseMemory("1m")).toBe(1024 * 1024);
    expect(parseMemory("4g")).toBe(4 * 1024 * 1024 * 1024);
  });

  test("parseCpus converts to nanoseconds", () => {
    const runner = new DockerRunner(mockConfig);
    const parseCpus = (runner as any).parseCpus.bind(runner);

    expect(parseCpus("2.0")).toBe(2e9);
    expect(parseCpus(2)).toBe(2e9);
    expect(parseCpus("0.5")).toBe(5e8);
  });

  test("generateContainerName follows pattern with session", () => {
    const runner = new DockerRunner(mockConfig);
    const generateName = (runner as any).generateContainerName.bind(runner);

    const name = generateName();
    expect(name).toMatch(/^heretic-test-agent-default-[a-f0-9]{8}$/);
  });

  test("generateContainerName includes custom session name", () => {
    const runner = new DockerRunner({ ...mockConfig, sessionName: "feature-x" });
    const generateName = (runner as any).generateContainerName.bind(runner);

    const name = generateName();
    expect(name).toMatch(/^heretic-test-agent-feature-x-[a-f0-9]{8}$/);
  });

  test("translateConfig converts ResolvedAgentConfig correctly", () => {
    const runner = new DockerRunner(mockConfig);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();

    expect(options.Image).toBe("ubuntu:latest");
    expect(options.WorkingDir).toBe("/workspace");
    expect(options.Cmd).toEqual(["/bin/bash"]);
    expect(options.Env).toContain("TEST_VAR=test-value");
    expect(options.OpenStdin).toBe(true);
    expect(options.Tty).toBe(true);
    expect(options.Labels).toEqual({
      "heretic.managed": "true",
      "heretic.agent": "test-agent",
      "heretic.project": tempProjectDir,
      "heretic.session": "default",
    });
    expect(options.HostConfig?.Binds).toContain(`${tempProjectDir}:/workspace`);
    expect(options.HostConfig?.NetworkMode).toBe("host");
    expect(options.HostConfig?.Memory).toBe(4 * 1024 * 1024 * 1024);
    expect(options.HostConfig?.NanoCpus).toBe(2e9);
  });

  test("translateConfig handles command override", () => {
    const runner = new DockerRunner(mockConfig);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig(["echo", "hello"]);
    expect(options.Cmd).toEqual(["echo", "hello"]);
  });

  test("translateConfig handles readonly volumes", () => {
    const configWithRo: ResolvedAgentConfig = {
      ...mockConfig,
      volumes: [
        {
          source: "/test/readonly",
          target: "/readonly",
          readonly: true,
        },
      ],
    };

    const runner = new DockerRunner(configWithRo);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.HostConfig?.Binds).toContain("/test/readonly:/readonly:ro");
  });

  test("translateConfig handles ports", () => {
    const configWithPorts: ResolvedAgentConfig = {
      ...mockConfig,
      extra: {
        ports: ["8080:80", "3000"],
      },
    };

    const runner = new DockerRunner(configWithPorts);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.HostConfig?.PortBindings).toEqual({
      "80/tcp": [{ HostPort: "8080" }],
      "3000/tcp": [{ HostPort: "3000" }],
    });
    // The Engine API ignores bindings for ports the image does not EXPOSE.
    expect(options.ExposedPorts).toEqual({ "80/tcp": {}, "3000/tcp": {} });
  });

  test("translateConfig publishes ranges, bind IPs and udp", () => {
    const runner = new DockerRunner({
      ...mockConfig,
      extra: { ports: ["0.0.0.0:3000-3001:3000-3001", "5353/udp"] },
    });
    const options = (runner as any).translateConfig.bind(runner)();
    expect(options.HostConfig?.PortBindings).toEqual({
      "3000/tcp": [{ HostIp: "0.0.0.0", HostPort: "3000" }],
      "3001/tcp": [{ HostIp: "0.0.0.0", HostPort: "3001" }],
      "5353/udp": [{ HostPort: "5353" }],
    });
  });

  test("translateConfig handles capabilities and privileged", () => {
    const configWithCaps: ResolvedAgentConfig = {
      ...mockConfig,
      extra: {
        capabilities: ["SYS_ADMIN", "NET_ADMIN"],
        privileged: true,
      },
    };

    const runner = new DockerRunner(configWithCaps);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.HostConfig?.CapAdd).toEqual(["SYS_ADMIN", "NET_ADMIN"]);
    expect(options.HostConfig?.Privileged).toBe(true);
  });

  test("translateConfig forces root user and HERETIC_RUN_AS_ROOT when run_as_root is set", () => {
    const configRoot: ResolvedAgentConfig = {
      ...mockConfig,
      extra: {
        user: "agent",
        run_as_root: true,
      },
    };

    const runner = new DockerRunner(configRoot);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.User).toBe("root");
    expect(options.Env).toContain("HERETIC_RUN_AS_ROOT=1");
  });

  test("translateConfig does not set HERETIC_RUN_AS_ROOT when run_as_root is unset", () => {
    const runner = new DockerRunner(mockConfig);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.Env).not.toContain("HERETIC_RUN_AS_ROOT=1");
  });

  test("translateConfig adds SSH env vars and key bind", () => {
    const configWithSsh: ResolvedAgentConfig = {
      ...mockConfig,
      ssh: {
        host: "dev-server.example.com",
        port: 2222,
        user: "myuser",
        key_path: "/home/user/.ssh/id_ed25519",
        host_cwd: "/remote/workspace",
      },
    };

    const runner = new DockerRunner(configWithSsh);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.Env).toContain("SSH_HOST=dev-server.example.com");
    expect(options.Env).toContain("SSH_PORT=2222");
    expect(options.Env).toContain("SSH_USER=myuser");
    expect(options.Env).toContain("SSH_KEY_PATH=/etc/heretic/ssh/key");
    expect(options.Env).toContain("SSH_HOST_CWD=/remote/workspace");
    expect(options.HostConfig?.Binds).toContain(
      "/home/user/.ssh/id_ed25519:/etc/heretic/ssh/key:ro"
    );
    expect(options.HostConfig?.ExtraHosts).toBeUndefined();
  });

  test("translateConfig wires docker-host: host-gateway, project dir, known_hosts", () => {
    const configWithSsh: ResolvedAgentConfig = {
      ...mockConfig,
      volumes: [{ source: mockConfig.projectDir, target: "/workspace" }],
      ssh: {
        host: "docker-host",
        user: "me",
        known_hosts: "/home/me/.heretic/ssh/p_known_hosts",
        host_path: "/usr/local/bin:/usr/bin:/bin",
      },
    };
    const runner = new DockerRunner(configWithSsh);
    const options = (runner as any).translateConfig();
    expect(options.Env).toContain("SSH_HOST=host.docker.internal");
    expect(options.Env).toContain(`SSH_HOST_CWD=${mockConfig.projectDir}`);
    expect(options.Env).toContain("SSH_KNOWN_HOSTS=/etc/heretic/ssh/known_hosts");
    expect(options.Env).toContain("SSH_HOST_PATH=/usr/local/bin:/usr/bin:/bin");
    // host_path given → no login shell needed
    expect(options.Env.some((e: string) => e.startsWith("SSH_LOGIN_SHELL="))).toBe(false);
    expect(options.HostConfig?.ExtraHosts).toEqual(["host.docker.internal:host-gateway"]);
  });

  test("translateConfig uses SSH defaults for port and user", () => {
    const configWithSsh: ResolvedAgentConfig = {
      ...mockConfig,
      ssh: {
        host: "example.com",
      },
    };

    const runner = new DockerRunner(configWithSsh);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.Env).toContain("SSH_HOST=example.com");
    expect(options.Env).toContain("SSH_PORT=22");
    expect(options.Env).toContain("SSH_USER=agent");
  });

  test("translateConfig adds Git env vars", () => {
    const configWithGit: ResolvedAgentConfig = {
      ...mockConfig,
      git: {
        token: "ghp_test123",
        author_name: "Test Author",
        author_email: "test@example.com",
      },
    };

    const runner = new DockerRunner(configWithGit);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.Env).toContain("GH_TOKEN=ghp_test123");
    expect(options.Env).toContain("GIT_AUTHOR_NAME=Test Author");
    expect(options.Env).toContain("GIT_AUTHOR_EMAIL=test@example.com");
  });

  describe("secrets as files", () => {
    let hereticDir: string;

    beforeEach(() => {
      hereticDir = mkdtempSync(join(tmpdir(), "heretic-docker-secrets-"));
      setPathProvider(new TestProfilePathProvider(hereticDir));
    });

    afterEach(() => {
      resetPathProvider();
      rmSync(hereticDir, { recursive: true, force: true });
    });

    /** translateConfig for an image whose own start is `entrypoint` + `cmd` */
    function translate(config: ResolvedAgentConfig, entrypoint: string[], cmd: string[]) {
      const runner = new DockerRunner(config);
      (runner as any).imageStart = { entrypoint, cmd };
      return { runner, options: (runner as any).translateConfig() };
    }

    const withSecrets = (): ResolvedAgentConfig => ({
      ...mockConfig,
      env: {
        TEST_VAR: "test-value",
        CLAUDE_CODE_OAUTH_TOKEN: "oauth-value-123",
        ANTHROPIC_AUTH_TOKEN: "",
        API_URL: "https://user:resolved-secret-1@example.com",
      },
      secrets: { CLAUDE_KEY: "oauth-value-123", URL_PASS: "resolved-secret-1" },
      git: { token: "ghp_test123" },
    });

    test("keeps secrets out of Env and writes them as files", () => {
      const { runner, options } = translate(withSecrets(), ["/entrypoint.sh"], ["bash"]);
      const env: string[] = options.Env;
      expect(env).toContain("TEST_VAR=test-value");
      expect(env).toContain("ANTHROPIC_AUTH_TOKEN=");
      for (const value of ["oauth-value-123", "resolved-secret-1", "ghp_test123"]) {
        expect(env.some((e) => e.includes(value))).toBe(false);
      }
      const dir = getSecretsDir((runner as any).generateContainerName());
      expect(readdirSync(dir).sort()).toEqual([
        "API_URL",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "GH_TOKEN",
        "GITHUB_TOKEN",
      ]);
      expect(readFileSync(join(dir, "GH_TOKEN"), "utf8")).toBe("ghp_test123");
      expect(options.HostConfig.Binds).toContain(`${dir}:${SECRETS_MOUNT}`);
      expect(options.HostConfig.Binds).toContain(
        `${join(hereticDir, "entrypoints", "load-secrets.sh")}:${SECRETS_LOADER}:ro`
      );
    });

    test("puts the loader in front of the image's entrypoint, keeping the command", () => {
      const { options } = translate(withSecrets(), ["/opt/heretic/entrypoint.sh"], ["bash"]);
      expect(options.Entrypoint).toEqual([SECRETS_LOADER, "/opt/heretic/entrypoint.sh"]);
      expect(options.Cmd).toEqual(["/bin/bash"]);
    });

    test("runs the image's CMD when the profile has no command", () => {
      const { options } = translate({ ...withSecrets(), command: [] }, [], ["claude", "--x"]);
      expect(options.Entrypoint).toEqual([SECRETS_LOADER]);
      expect(options.Cmd).toEqual(["claude", "--x"]);
    });

    test("without secrets nothing changes: no loader, no files", () => {
      const { runner, options } = translate(mockConfig, ["/entrypoint.sh"], ["bash"]);
      expect(options.Entrypoint).toBeUndefined();
      expect(existsSync(getSecretsDir((runner as any).generateContainerName()))).toBe(false);
    });

    test("an image that could not be inspected gets its secrets as Env", () => {
      const runner = new DockerRunner(withSecrets());
      const options = (runner as any).translateConfig();
      expect(options.Env).toContain("GH_TOKEN=ghp_test123");
      expect(options.Entrypoint).toBeUndefined();
    });
  });

  test("translateConfig adds docker.sock bind for dind", () => {
    const configWithDind: ResolvedAgentConfig = {
      ...mockConfig,
      dind: true,
    };

    const runner = new DockerRunner(configWithDind);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    // Check that some docker socket path is bound to /var/run/docker.sock inside the container
    const dockerSockBind = options.HostConfig?.Binds?.find((b: string) =>
      b.endsWith(":/var/run/docker.sock")
    );
    expect(dockerSockBind).toBeDefined();
  });

  test("translateConfig gives the agent the socket's group and the host workspace with dind", () => {
    const runner = new DockerRunner({ ...mockConfig, dind: true });
    const options = (runner as any).translateConfig();
    const dind = getDindWiring(mockConfig);
    expect(options.HostConfig?.GroupAdd).toEqual(
      dind.groupAdd.length > 0 ? dind.groupAdd : undefined
    );
    expect(options.Env).toContain(`HERETIC_HOST_WORKSPACE=${tempProjectDir}`);
  });

  test("translateConfig does not add docker.sock when dind is false", () => {
    const runner = new DockerRunner(mockConfig);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    const dockerSockBind = options.HostConfig?.Binds?.find((b: string) =>
      b.endsWith(":/var/run/docker.sock")
    );
    expect(dockerSockBind).toBeUndefined();
  });

  test("translateConfig handles custom labels", () => {
    const configWithLabels: ResolvedAgentConfig = {
      ...mockConfig,
      extra: {
        labels: {
          "custom.label": "value",
        },
      },
    };

    const runner = new DockerRunner(configWithLabels);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    expect(options.Labels).toEqual({
      "heretic.managed": "true",
      "heretic.agent": "test-agent",
      "heretic.project": tempProjectDir,
      "heretic.session": "default",
      "custom.label": "value",
    });
  });

  test("translateConfig mounts session dir as ~/.claude for anthropic provider", () => {
    const runner = new DockerRunner(mockConfig);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    const sessionDir = join(tempProjectDir, ".heretic", "temp", "default");
    const claudeBind = options.HostConfig?.Binds?.find((b: string) =>
      b.endsWith(":/home/agent/.claude")
    );
    expect(claudeBind).toBe(`${sessionDir}:/home/agent/.claude`);

    const rootClaudeBind = options.HostConfig?.Binds?.find((b: string) =>
      b.endsWith(":/root/.claude")
    );
    expect(rootClaudeBind).toBe(`${sessionDir}:/root/.claude`);
  });

  test("translateConfig mounts session dir as ~/.copilot for copilot provider", () => {
    const copilotConfig: ResolvedAgentConfig = {
      ...mockConfig,
      provider: "copilot",
      agentType: "copilot-cli",
    };

    const runner = new DockerRunner(copilotConfig);
    const translateConfig = (runner as any).translateConfig.bind(runner);

    const options = translateConfig();
    const sessionDir = join(tempProjectDir, ".heretic", "temp", "default");
    const copilotBind = options.HostConfig?.Binds?.find((b: string) =>
      b.endsWith(":/home/agent/.copilot")
    );
    expect(copilotBind).toBe(`${sessionDir}:/home/agent/.copilot`);

    // Should NOT have .claude mount
    const claudeBind = options.HostConfig?.Binds?.find((b: string) =>
      b.endsWith(":/home/agent/.claude")
    );
    expect(claudeBind).toBeUndefined();
  });

  describe("MCP config tests", () => {
    let tempProjectDir: string;

    afterEach(() => {
      // Cleanup temp directory if it exists
      if (tempProjectDir && existsSync(tempProjectDir)) {
        rmSync(tempProjectDir, { recursive: true, force: true });
      }
    });

    test("translateConfig uses agentType for MCP mount path", () => {
      tempProjectDir = mkdtempSync(join(tmpdir(), "heretic-test-"));

      const configWithMcp: ResolvedAgentConfig = {
        ...mockConfig,
        projectDir: tempProjectDir,
        agentType: "claude",
        mcp: [
          {
            name: "test-server",
            command: "npx",
            args: ["test-server"],
          },
        ],
        mcpOverride: true,
      };

      const runner = new DockerRunner(configWithMcp);
      const translateConfig = (runner as any).translateConfig.bind(runner);

      const options = translateConfig();
      // Check that MCP mount is to /workspace/.mcp.json for claude agent type
      const mcpBind = options.HostConfig?.Binds?.find((b: string) => b.includes(".mcp.json"));
      expect(mcpBind).toBeDefined();
      expect(mcpBind).toContain(":/workspace/.mcp.json");
    });

    test("translateConfig respects mcpOverride flag", () => {
      tempProjectDir = mkdtempSync(join(tmpdir(), "heretic-test-"));

      // When mcpOverride is true, MCP should be mounted even if .mcp.json exists
      const configWithMcpOverride: ResolvedAgentConfig = {
        ...mockConfig,
        projectDir: tempProjectDir,
        mcp: [
          {
            name: "test-server",
            command: "npx",
          },
        ],
        mcpOverride: true,
      };

      const runner = new DockerRunner(configWithMcpOverride);
      const translateConfig = (runner as any).translateConfig.bind(runner);

      const options = translateConfig();
      // With mcpOverride: true, MCP should always be mounted
      const mcpBind = options.HostConfig?.Binds?.find((b: string) => b.includes(".mcp.json"));
      expect(mcpBind).toBeDefined();
    });

    test("translateConfig creates the /workspace/.mcp.json mountpoint in the project", () => {
      tempProjectDir = mkdtempSync(join(tmpdir(), "heretic-test-"));
      const runner = new DockerRunner({
        ...mockConfig,
        projectDir: tempProjectDir,
        volumes: [{ source: tempProjectDir, target: "/workspace" }],
        mcp: [{ name: "test-server", command: "npx" }],
      });
      (runner as any).translateConfig();
      // Docker Desktop fails the first run without it ("... is outside of rootfs")
      expect(readFileSync(join(tempProjectDir, ".mcp.json"), "utf-8")).toBe("");
    });
  });

  describe("build sidecar wiring", () => {
    const wiring = {
      buildSidecars: '{"node":{"internal_url":"http://builder-node:8080"}}',
      envPassthrough: "NPM_TOKEN,PIP_INDEX_URL",
      networkName: "heretic-net-test-agent-default-abcd1234",
    };

    test("injects BUILD_SIDECARS + SIDECAR_ENV_PASSTHROUGH and joins the network", () => {
      const runner = new DockerRunner({ ...mockConfig, extra: {} });
      const translateConfig = (runner as any).translateConfig.bind(runner);

      const options = translateConfig(undefined, wiring);
      expect(options.Env).toContain(`BUILD_SIDECARS=${wiring.buildSidecars}`);
      expect(options.Env).toContain("SIDECAR_ENV_PASSTHROUGH=NPM_TOKEN,PIP_INDEX_URL");
      expect(options.HostConfig?.NetworkMode).toBe(wiring.networkName);
      expect(options.Labels?.["heretic.network"]).toBe(wiring.networkName);
    });

    test("omits SIDECAR_ENV_PASSTHROUGH when the allowlist is empty", () => {
      const runner = new DockerRunner({ ...mockConfig, extra: {} });
      const translateConfig = (runner as any).translateConfig.bind(runner);

      const options = translateConfig(undefined, { ...wiring, envPassthrough: "" });
      const hasPassthrough = (options.Env as string[]).some((e: string) =>
        e.startsWith("SIDECAR_ENV_PASSTHROUGH=")
      );
      expect(hasPassthrough).toBe(false);
    });

    test("a user-pinned network_mode wins over the sidecar network", () => {
      // mockConfig pins extra.network = "host"
      const runner = new DockerRunner(mockConfig);
      const translateConfig = (runner as any).translateConfig.bind(runner);

      const options = translateConfig(undefined, wiring);
      expect(options.HostConfig?.NetworkMode).toBe("host");
    });

    test("no wiring → no BUILD_SIDECARS and default network handling", () => {
      const runner = new DockerRunner({ ...mockConfig, extra: {} });
      const translateConfig = (runner as any).translateConfig.bind(runner);

      const options = translateConfig();
      const hasBuildSidecars = (options.Env as string[]).some((e: string) =>
        e.startsWith("BUILD_SIDECARS=")
      );
      expect(hasBuildSidecars).toBe(false);
      expect(options.HostConfig?.NetworkMode).toBeUndefined();
    });
  });
});

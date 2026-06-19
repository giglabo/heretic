/**
 * Integration test helpers for Docker permission tests.
 */

import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateDockerfile,
  generateEntrypoint,
  defaultImageBuildConfig,
  SIDECAR_EXEC_STUB,
  SSH_EXEC_SCRIPT,
} from "../src/templates";
export { getDockerSocketPath } from "../src/utils/docker";

/**
 * Test entrypoint that reuses the real entrypoint's root preamble
 * (UID/GID remapping + Docker socket fix) then execs the given command
 * instead of dropping into interactive/workflow mode.
 */
const TEST_ENTRYPOINT = `#!/bin/bash
set -e

if [[ "$(id -u)" == "0" ]] && command -v gosu >/dev/null 2>&1; then
    AGENT_USER="\${AGENT_USER:-agent}"

    target_uid="\${HERETIC_HOST_UID:-}"
    target_gid="\${HERETIC_HOST_GID:-}"

    if [[ -n "$target_uid" ]] && [[ "$target_uid" != "0" ]]; then
        current_uid=$(id -u "$AGENT_USER")
        current_gid=$(id -g "$AGENT_USER")
        if [[ -n "$target_gid" ]] && [[ "$current_gid" != "$target_gid" ]]; then
            groupmod -o -g "$target_gid" "$AGENT_USER" 2>/dev/null || true
        fi
        if [[ "$current_uid" != "$target_uid" ]]; then
            usermod -o -u "$target_uid" "$AGENT_USER" 2>/dev/null || true
        fi
        chown -R "$target_uid:\${target_gid:-$current_gid}" "/home/$AGENT_USER" 2>/dev/null || true
    fi

    sock="/var/run/docker.sock"
    if [[ -S "$sock" ]]; then
        sock_gid=$(stat -c '%g' "$sock" 2>/dev/null || echo "")
        if [[ -n "$sock_gid" ]]; then
            sock_group=$(getent group "$sock_gid" 2>/dev/null | cut -d: -f1 || echo "")
            if [[ -z "$sock_group" ]]; then
                sock_group="docker-host"
                groupadd -g "$sock_gid" "$sock_group" 2>/dev/null || true
            fi
            usermod -aG "$sock_group" "$AGENT_USER" 2>/dev/null || true
        fi
    fi

    exec gosu "$AGENT_USER" bash "$@"
fi

exec bash "$@"
`;

/** Check if Docker daemon is available */
export async function isDockerReady(): Promise<boolean> {
  try {
    const proc = Bun.spawn(["docker", "info"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    return code === 0;
  } catch {
    return false;
  }
}

/** Build a test image from the template generators */
export async function buildTestImage(tag: string): Promise<void> {
  const buildDir = await mkdtemp(join(tmpdir(), "heretic-inttest-"));

  try {
    const config = defaultImageBuildConfig();
    // Minimal image: no extra languages, no gh cli to speed up build
    config.withGithubCli = false;
    config.withDocker = true; // needed for DinD integration test

    const dockerfile = generateDockerfile(config, "claude", false);
    const entrypoint = generateEntrypoint();

    await writeFile(join(buildDir, "Dockerfile"), dockerfile);
    await writeFile(join(buildDir, "entrypoint.sh"), entrypoint);
    await chmod(join(buildDir, "entrypoint.sh"), 0o755);

    // Resource scripts required by the Dockerfile COPY directives
    await writeFile(join(buildDir, "sidecar-exec"), SIDECAR_EXEC_STUB);
    await chmod(join(buildDir, "sidecar-exec"), 0o755);
    await writeFile(join(buildDir, "ssh-exec"), SSH_EXEC_SCRIPT);
    await chmod(join(buildDir, "ssh-exec"), 0o755);

    const proc = Bun.spawn(
      [
        "docker",
        "build",
        "-t",
        tag,
        "--build-arg",
        "AGENT_UID=1000",
        "--build-arg",
        "AGENT_GID=1000",
        "--build-arg",
        "AGENT_USER=agent",
        "--build-arg",
        "AGENT_TYPE=claude",
        "--build-arg",
        `BASE_IMAGE=${config.baseImage}`,
        ".",
      ],
      {
        cwd: buildDir,
        stdout: "pipe",
        stderr: "pipe",
      }
    );

    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(`Docker build failed (exit ${exitCode}):\n${stderr}`);
    }
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}

/** Remove a test image */
export async function removeTestImage(tag: string): Promise<void> {
  const proc = Bun.spawn(["docker", "rmi", "-f", tag], {
    stdout: "pipe",
    stderr: "pipe",
  });
  await proc.exited;
}

/**
 * Create a temporary test entrypoint script.
 * Returns the path; caller must clean up the parent dir.
 */
export async function createTestEntrypoint(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "heretic-ep-"));
  const path = join(dir, "test-entrypoint.sh");
  await writeFile(path, TEST_ENTRYPOINT);
  await chmod(path, 0o755);
  return path;
}

interface DockerRunOpts {
  image: string;
  env?: Record<string, string>;
  volumes?: string[];
  entrypoint?: string;
  command: string[];
}

interface DockerRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Run a Docker container and capture output */
export async function dockerRun(opts: DockerRunOpts): Promise<DockerRunResult> {
  const args = ["docker", "run", "--rm"];

  if (opts.entrypoint) {
    args.push("--entrypoint", opts.entrypoint);
  }

  if (opts.env) {
    for (const [key, val] of Object.entries(opts.env)) {
      args.push("-e", `${key}=${val}`);
    }
  }

  if (opts.volumes) {
    for (const vol of opts.volumes) {
      args.push("-v", vol);
    }
  }

  args.push(opts.image, ...opts.command);

  const proc = Bun.spawn(args, {
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { stdout, stderr, exitCode };
}

/**
 * Integration tests for Linux Docker permission handling.
 *
 * Tests the entrypoint's UID/GID remapping and Docker socket group fix
 * by building a real image from the templates and running containers
 * with a test entrypoint that mirrors the real one's root preamble.
 *
 * Skips gracefully if Docker is not available.
 *
 * Run with: RUN_INTEGRATION=1 bun test integration-tests/
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:net";
import {
  isDockerReady,
  buildTestImage,
  removeTestImage,
  dockerRun,
  createTestEntrypoint,
  getDockerSocketPath,
} from "./helpers";

const SKIP_REASON = !process.env.RUN_INTEGRATION ? "RUN_INTEGRATION not set" : undefined;

const TEST_IMAGE = "heretic-test:integration";
let dockerAvailable = false;
let testEntrypointPath = "";
let testEntrypointDir = "";

beforeAll(async () => {
  if (SKIP_REASON) return;

  dockerAvailable = await isDockerReady();
  if (!dockerAvailable) {
    console.log("Docker not available — skipping integration tests");
    return;
  }
  await buildTestImage(TEST_IMAGE);
  testEntrypointPath = await createTestEntrypoint();
  testEntrypointDir = join(testEntrypointPath, "..");
}, 300_000); // 5 min timeout for image build

afterAll(async () => {
  if (SKIP_REASON || !dockerAvailable) return;
  await removeTestImage(TEST_IMAGE);
  if (testEntrypointDir) {
    await rm(testEntrypointDir, { recursive: true, force: true });
  }
});

describe("Docker permission handling", () => {
  test("UID remapping — host UID differs from container default", async () => {
    if (SKIP_REASON || !dockerAvailable) return;

    const tempDir = await mkdtemp(join(tmpdir(), "heretic-perm-"));
    try {
      const result = await dockerRun({
        image: TEST_IMAGE,
        entrypoint: "/test-entrypoint.sh",
        env: {
          HERETIC_HOST_UID: "1234",
          HERETIC_HOST_GID: "1234",
        },
        volumes: [`${tempDir}:/workspace`, `${testEntrypointPath}:/test-entrypoint.sh:ro`],
        command: [
          "-c",
          'id -u && id -g && touch /workspace/testfile && stat -c "%u" /workspace/testfile',
        ],
      });

      expect(result.exitCode).toBe(0);
      const lines = result.stdout.trim().split("\n");
      expect(lines).toContain("1234");
      // Last 3 output lines: uid, gid, file owner
      const tail = lines.slice(-3);
      expect(tail[0]).toBe("1234"); // UID
      expect(tail[1]).toBe("1234"); // GID
      expect(tail[2]).toBe("1234"); // file owned by remapped UID
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  test("Docker socket group fix — agent gets socket GID in supplementary groups", async () => {
    if (SKIP_REASON || !dockerAvailable) return;

    const tempDir = await mkdtemp(join(tmpdir(), "heretic-sock-"));
    const socketPath = join(tempDir, "docker.sock");

    // Create a Unix socket to simulate Docker socket
    const server: Server = await new Promise((resolve) => {
      const srv = createServer();
      srv.listen(socketPath, () => resolve(srv));
    });

    try {
      const result = await dockerRun({
        image: TEST_IMAGE,
        entrypoint: "/test-entrypoint.sh",
        env: {
          HERETIC_HOST_UID: "1234",
          HERETIC_HOST_GID: "1234",
        },
        volumes: [
          `${socketPath}:/var/run/docker.sock`,
          `${testEntrypointPath}:/test-entrypoint.sh:ro`,
        ],
        command: ["-c", "id -G"],
      });

      expect(result.exitCode).toBe(0);
      // The agent should have supplementary groups including the socket's GID
      const groups = result.stdout.trim().split(/\s+/);
      // Primary group + at least the docker socket group
      expect(groups.length).toBeGreaterThan(1);
    } finally {
      server.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  test("no remapping when UID matches container default", async () => {
    if (SKIP_REASON || !dockerAvailable) return;

    const result = await dockerRun({
      image: TEST_IMAGE,
      entrypoint: "/test-entrypoint.sh",
      env: {
        HERETIC_HOST_UID: "1000",
        HERETIC_HOST_GID: "1000",
      },
      volumes: [`${testEntrypointPath}:/test-entrypoint.sh:ro`],
      command: ["-c", "id -u && id -g"],
    });

    expect(result.exitCode).toBe(0);
    const lines = result.stdout.trim().split("\n");
    expect(lines[lines.length - 2]).toBe("1000");
    expect(lines[lines.length - 1]).toBe("1000");
  }, 30_000);

  test("DinD — real host UID/GID + real Docker socket", async () => {
    if (SKIP_REASON || !dockerAvailable) return;

    const hostUid = String(process.getuid!());
    const hostGid = String(process.getgid!());
    const socketPath = getDockerSocketPath();

    const tempDir = await mkdtemp(join(tmpdir(), "heretic-dind-"));
    try {
      const result = await dockerRun({
        image: TEST_IMAGE,
        entrypoint: "/test-entrypoint.sh",
        env: {
          HERETIC_HOST_UID: hostUid,
          HERETIC_HOST_GID: hostGid,
        },
        volumes: [
          `${socketPath}:/var/run/docker.sock`,
          `${tempDir}:/workspace`,
          `${testEntrypointPath}:/test-entrypoint.sh:ro`,
        ],
        command: [
          "-c",
          [
            "id -u",
            "id -g",
            "docker ps >/dev/null 2>&1 && echo docker_ok || echo docker_fail",
            'touch /workspace/testfile && stat -c "%u" /workspace/testfile',
          ].join(" && "),
        ],
      });

      expect(result.exitCode).toBe(0);
      const lines = result.stdout.trim().split("\n");
      const tail = lines.slice(-4);
      expect(tail[0]).toBe(hostUid);
      expect(tail[1]).toBe(hostGid);
      expect(tail[2]).toBe("docker_ok");
      expect(tail[3]).toBe(hostUid); // file owned by host UID
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  test("no remapping when env vars absent (macOS/Windows behavior)", async () => {
    if (SKIP_REASON || !dockerAvailable) return;

    const result = await dockerRun({
      image: TEST_IMAGE,
      entrypoint: "/test-entrypoint.sh",
      volumes: [`${testEntrypointPath}:/test-entrypoint.sh:ro`],
      command: ["-c", "id -u && id -g"],
    });

    expect(result.exitCode).toBe(0);
    const lines = result.stdout.trim().split("\n");
    // Default agent UID/GID is 1000
    expect(lines[lines.length - 2]).toBe("1000");
    expect(lines[lines.length - 1]).toBe("1000");
  }, 30_000);
});

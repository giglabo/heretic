/**
 * Host-side mountpoints for binds nested inside other binds.
 */

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix } from "node:path";
import { getLogger } from "../logger";
import { bindTarget } from "./ssh-backend";

const logger = getLogger();

/** Host source of a "<source>:<target>[:ro|:rw]" bind (sources may contain "C:"). */
export function bindSource(bind: string): string {
  const spec = bind.replace(/:(ro|rw)$/, "");
  return spec.slice(0, spec.lastIndexOf(":"));
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Normalized container path without a trailing slash ("/workspace/sub/" → "/workspace/sub") */
function normalizeTarget(target: string): string {
  return posix.normalize(target).replace(/(.)\/$/, "$1");
}

function isNestedIn(child: string, parent: string): boolean {
  return child.startsWith(parent.replace(/\/$/, "") + "/");
}

/**
 * Create the host-side mountpoint of every bind that lands inside a directory bind —
 * e.g. the profile's MCP config at `/workspace/.mcp.json` inside `<project>:/workspace`,
 * or `~/.claude` and `~/.claude.json` inside a profile volume mounted at `/home/agent`.
 *
 * Docker Desktop (virtiofs) cannot create such a mountpoint itself: the first run fails
 * with "mountpoint ... is outside of rootfs", leaving the empty file or directory behind
 * so only the next run works. Docker on Linux creates the same mountpoints, so creating
 * them up front only removes the failure. A file bind gets an empty file, a directory
 * bind an empty directory. An empty `.mcp.json` is not a usable MCP config
 * (`hasUsableMcpConfig`), so it never suppresses the profile's mount.
 *
 * A directory bind whose source does not exist yet (a fresh `.heretic/temp/home`) is
 * created first, as Docker would create it, so the binds nested in it get their
 * mountpoints on the very first run. A missing source that holds no nested bind is
 * left to Docker.
 *
 * @param binds - Final "<source>:<target>[:ro|:rw]" binds of the container
 * @returns Host paths created (missing parent sources and mountpoints)
 */
export function ensureNestedMountpoints(binds: string[]): string[] {
  const parsed = binds
    .map((bind) => ({ source: bindSource(bind), target: normalizeTarget(bindTarget(bind)) }))
    .filter((b) => isAbsolute(b.source)); // skips named volumes

  const created: string[] = [];

  // A missing source that other binds land in: Docker would create it as a directory
  for (const b of parsed) {
    if (existsSync(b.source)) continue;
    if (!parsed.some((other) => other !== b && isNestedIn(other.target, b.target))) continue;
    try {
      mkdirSync(b.source, { recursive: true });
      created.push(b.source);
      logger.debug({ source: b.source, target: b.target }, "Created missing bind source");
    } catch (error) {
      logger.warn({ error, source: b.source }, "Could not create missing bind source");
    }
  }

  const existing = parsed.filter((b) => existsSync(b.source));
  const dirs = existing.filter((b) => isDirectory(b.source));

  for (const child of existing) {
    // Innermost directory bind that contains the child's target
    const parent = dirs
      .filter((d) => isNestedIn(child.target, d.target))
      .sort((a, b) => b.target.length - a.target.length)[0];
    if (!parent) continue;

    const hostPath = join(parent.source, posix.relative(parent.target, child.target));
    if (existsSync(hostPath)) continue;
    const kind = isDirectory(child.source) ? "directory" : "file";
    try {
      if (kind === "directory") {
        mkdirSync(hostPath, { recursive: true });
      } else {
        mkdirSync(dirname(hostPath), { recursive: true });
        writeFileSync(hostPath, "", { flag: "wx" });
      }
      created.push(hostPath);
      logger.debug({ hostPath, target: child.target, kind }, "Created mountpoint for nested bind");
    } catch (error) {
      logger.warn({ error, hostPath, kind }, "Could not create mountpoint for nested bind");
    }
  }
  return created;
}

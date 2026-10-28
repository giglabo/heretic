/**
 * Secrets as files: which env entries are secrets, the files and their modes,
 * and the loader that exports them in front of the image's entrypoint.
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  SECRETS_LOADER_SCRIPT,
  getSecretsDir,
  isSecretEnv,
  removeSecretFiles,
  secretEnvNames,
  splitSecretEnv,
  writeSecretFiles,
  writeSecretsLoader,
} from "../src/runners/secret-files";
import {
  TestProfilePathProvider,
  resetPathProvider,
  setPathProvider,
} from "../src/utils/profile-paths";

const runUnix = process.platform === "win32" ? describe.skip : describe;

describe("isSecretEnv", () => {
  test("credential-like names are secrets", () => {
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_ACCESS_KEY_ID",
      "DB_PASSWORD",
      "token",
    ]) {
      expect(isSecretEnv(name, "x", [])).toBe(true);
    }
  });

  test("counters and plain settings are not", () => {
    for (const name of [
      "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
      "MAX_THINKING_TOKENS",
      "TOKENIZER",
      "PATH",
    ]) {
      expect(isSecretEnv(name, "32000", [])).toBe(false);
    }
  });

  test("an empty value stays in env: it clears an image default", () => {
    expect(isSecretEnv("ANTHROPIC_AUTH_TOKEN", "", [])).toBe(false);
  });

  test("a value holding a resolved secret is a secret, whatever its name", () => {
    const secret = "s3cr3t-value-123";
    expect(isSecretEnv("MY_URL", `https://u:${secret}@host`, [secret])).toBe(true);
    expect(isSecretEnv("SHORT", "ab", ["ab"])).toBe(true);
    // a short secret matches only the whole value
    expect(isSecretEnv("WORD", "abc-def", ["ab"])).toBe(false);
    expect(isSecretEnv("ANY", "value", [""])).toBe(false);
  });
});

describe("splitSecretEnv / secretEnvNames", () => {
  test("splits a map by isSecretEnv", () => {
    const { plain, secret } = splitSecretEnv(
      { GH_TOKEN: "ghp_x", ANTHROPIC_AUTH_TOKEN: "", MODEL: "opus", LINK: "a-long-secret-1" },
      ["a-long-secret-1"]
    );
    expect(secret).toEqual({ GH_TOKEN: "ghp_x", LINK: "a-long-secret-1" });
    expect(plain).toEqual({ ANTHROPIC_AUTH_TOKEN: "", MODEL: "opus" });
  });

  test("names the secrets in a KEY=value list, ignoring empty ones", () => {
    expect(
      secretEnvNames(["GH_TOKEN=ghp_x", "ANTHROPIC_AUTH_TOKEN=", "PATH=/bin", "broken"], [])
    ).toEqual(["GH_TOKEN"]);
    expect(secretEnvNames(undefined, [])).toEqual([]);
  });
});

runUnix("secret files", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "heretic-secret-files-"));
    setPathProvider(new TestProfilePathProvider(root));
  });

  afterEach(() => {
    resetPathProvider();
    rmSync(root, { recursive: true, force: true });
  });

  test("one file per secret under a 0700 run dir", () => {
    const dir = writeSecretFiles("c1", { GH_TOKEN: "ghp_x", CLAUDE_CODE_OAUTH_TOKEN: "oat" });
    expect(dir).toBe(getSecretsDir("c1"));
    expect(statSync(join(root, "run")).mode & 0o777).toBe(0o700);
    expect(statSync(dir).mode & 0o777).toBe(0o777);
    expect(readFileSync(join(dir, "GH_TOKEN"), "utf8")).toBe("ghp_x");
    expect(statSync(join(dir, "GH_TOKEN")).mode & 0o777).toBe(0o644);
    expect(readdirSync(dir).sort()).toEqual(["CLAUDE_CODE_OAUTH_TOKEN", "GH_TOKEN"]);
  });

  test("a later run drops secrets the profile no longer has", () => {
    writeSecretFiles("c1", { OLD_TOKEN: "a", GH_TOKEN: "b" });
    const dir = writeSecretFiles("c1", { GH_TOKEN: "c" });
    expect(readdirSync(dir)).toEqual(["GH_TOKEN"]);
    expect(readFileSync(join(dir, "GH_TOKEN"), "utf8")).toBe("c");
  });

  test("names that are not variable names are skipped", () => {
    const dir = writeSecretFiles("c1", { "../escape": "x", "BAD-NAME": "y", OK_TOKEN: "z" });
    expect(readdirSync(dir)).toEqual(["OK_TOKEN"]);
  });

  test("removeSecretFiles removes the container's directory", () => {
    writeSecretFiles("c1", { GH_TOKEN: "x" });
    removeSecretFiles("c1");
    expect(existsSync(getSecretsDir("c1"))).toBe(false);
  });

  test("the loader is written executable", () => {
    const path = writeSecretsLoader();
    expect(readFileSync(path, "utf8")).toBe(SECRETS_LOADER_SCRIPT);
    expect(statSync(path).mode & 0o777).toBe(0o755);
  });
});

runUnix("secrets loader", () => {
  let root: string;
  let loader: string;
  let secrets: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "heretic-secrets-loader-"));
    loader = join(root, "load-secrets");
    writeFileSync(loader, SECRETS_LOADER_SCRIPT, { mode: 0o755 });
    secrets = join(root, "secrets");
    mkdirSync(secrets);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function run(...cmd: string[]): SpawnSyncReturns<string> {
    return spawnSync("sh", [loader, ...cmd], {
      env: { PATH: process.env.PATH ?? "", HERETIC_SECRETS_DIR: secrets },
      encoding: "utf8",
    });
  }

  test("exports each file, removes it, then runs the entrypoint with its arguments", () => {
    writeFileSync(join(secrets, "GH_TOKEN"), "ghp_value\n");
    writeFileSync(join(secrets, "SPACED_TOKEN"), "a b  c");
    const res = run("sh", "-c", 'printf "%s|%s|%s" "$GH_TOKEN" "$SPACED_TOKEN" "$1"', "_", "arg");
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("ghp_value|a b  c|arg");
    expect(readdirSync(secrets)).toEqual([]);
  });

  test("skips files whose names are not variable names", () => {
    writeFileSync(join(secrets, "1BAD"), "x");
    writeFileSync(join(secrets, "BAD-NAME"), "y");
    const res = run("sh", "-c", "env | grep -c BAD || true");
    expect(res.stdout.trim()).toBe("0");
    expect(readdirSync(secrets).sort()).toEqual(["1BAD", "BAD-NAME"]);
  });

  test("without a secrets dir it just runs the entrypoint", () => {
    rmSync(secrets, { recursive: true });
    const res = run("sh", "-c", "echo ran");
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("ran\n");
  });

  test("passes the entrypoint's exit code through", () => {
    expect(run("sh", "-c", "exit 7").status).toBe(7);
  });
});

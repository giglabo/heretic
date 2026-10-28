/**
 * Secrets reach the agent container as files, not as container env.
 *
 * A container's Env is shown by `docker inspect` and the Docker Desktop UI, is
 * readable by anything holding the Docker socket, is copied into every
 * snapshot made with `docker commit`, and is logged by any proxy that logs
 * request bodies. A file in a bind-mounted directory is none of those.
 *
 * The container starts through a small loader put in front of the image's own
 * entrypoint: it exports each file as a variable, removes it, and execs the
 * entrypoint. The image is not changed, so this works for images built before
 * it, whatever entrypoint they have.
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getHereticDir } from "../utils/settings";

/** Where the loader looks for the secret files. */
export const SECRETS_MOUNT = "/run/heretic/secrets";

/** Where the loader is mounted; it becomes the first word of the entrypoint. */
export const SECRETS_LOADER = "/run/heretic/load-secrets";

/**
 * POSIX sh, so it runs in any image with /bin/sh. The image's entrypoint and
 * command follow as arguments; a privilege drop (gosu) keeps the exported env.
 */
export const SECRETS_LOADER_SCRIPT = `#!/bin/sh
# heretic: export the secret files heretic mounted, remove them, run the image's entrypoint.
dir="\${HERETIC_SECRETS_DIR:-${SECRETS_MOUNT}}"
if [ -d "$dir" ]; then
    for f in "$dir"/*; do
        [ -f "$f" ] || continue
        name="\${f##*/}"
        case "$name" in
            ''|[0-9]*|*[!A-Za-z0-9_]*) continue ;;
        esac
        export "$name=$(cat "$f")"
        rm -f "$f" 2>/dev/null || true
    done
fi
exec "$@"
`;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Names that hold a credential: GH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN,
 * ANTHROPIC_API_KEY, AWS_SECRET_ACCESS_KEY, DB_PASSWORD... A counter such as
 * CLAUDE_CODE_MAX_OUTPUT_TOKENS does not match.
 */
const SECRET_NAME =
  /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|AUTH_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?)($|_)/i;

/**
 * Whether an env entry carries a secret: a credential-like name, or a value
 * that holds one of the profile's resolved `secrets:` (`${MY_KEY}` interpolated
 * into it). An empty value carries nothing: `ANTHROPIC_AUTH_TOKEN=""` is how a
 * profile clears an image default, and stays in Env.
 */
export function isSecretEnv(name: string, value: string, secretValues: string[]): boolean {
  if (value === "") return false;
  if (SECRET_NAME.test(name)) return true;
  return secretValues.some(
    (s) => s !== "" && (value === s || (s.length >= 8 && value.includes(s)))
  );
}

/** Split an env map into what may go into container Env and what may not. */
export function splitSecretEnv(
  env: Record<string, string>,
  secretValues: string[]
): { plain: Record<string, string>; secret: Record<string, string> } {
  const plain: Record<string, string> = {};
  const secret: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (ENV_NAME.test(name) && isSecretEnv(name, value, secretValues)) {
      secret[name] = value;
    } else {
      plain[name] = value;
    }
  }
  return { plain, secret };
}

/**
 * The secret names in a container's or image's Env (`KEY=value` entries), for
 * blanking them in a snapshot with `ENV KEY=`: `docker commit` copies Env.
 */
export function secretEnvNames(env: string[] | undefined, secretValues: string[]): string[] {
  const names: string[] = [];
  for (const entry of env || []) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const name = entry.slice(0, eq);
    if (ENV_NAME.test(name) && isSecretEnv(name, entry.slice(eq + 1), secretValues)) {
      names.push(name);
    }
  }
  return names;
}

/** `~/.heretic/run/<container>`: the host side of SECRETS_MOUNT. */
export function getSecretsDir(containerName: string): string {
  return join(getHereticDir(), "run", containerName);
}

/**
 * Write one file per secret (the file name is the variable name) and return
 * the directory to bind-mount at SECRETS_MOUNT. Files from an earlier run are
 * dropped first, so a secret removed from the profile is not exported again.
 *
 * `~/.heretic/run` is 0700 and is what keeps other host users out. Below it
 * the container's directory is 0777 and the files 0644: the container user may
 * have any uid (the same reason the SSH key is mounted 0644), and it removes
 * each file once read.
 */
export function writeSecretFiles(containerName: string, secrets: Record<string, string>): string {
  const runDir = join(getHereticDir(), "run");
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  chmodSync(runDir, 0o700);
  const dir = getSecretsDir(containerName);
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir)) {
      rmSync(join(dir, entry), { recursive: true, force: true });
    }
  } else {
    mkdirSync(dir, { mode: 0o777 });
  }
  chmodSync(dir, 0o777);
  for (const [name, value] of Object.entries(secrets)) {
    if (!ENV_NAME.test(name)) continue;
    const file = join(dir, name);
    writeFileSync(file, value, { mode: 0o644 });
    chmodSync(file, 0o644);
  }
  return dir;
}

/** Remove a container's secret files (a run that failed before they were read). */
export function removeSecretFiles(containerName: string): void {
  rmSync(getSecretsDir(containerName), { recursive: true, force: true });
}

/**
 * Write the loader to `~/.heretic/entrypoints/load-secrets.sh` and return its
 * path, to bind-mount read-only at SECRETS_LOADER. It lives outside the
 * session dir for the reason writeEntrypointOverride gives.
 */
export function writeSecretsLoader(): string {
  const dir = join(getHereticDir(), "entrypoints");
  mkdirSync(dir, { recursive: true });
  const loaderPath = join(dir, "load-secrets.sh");
  writeFileSync(loaderPath, SECRETS_LOADER_SCRIPT);
  chmodSync(loaderPath, 0o755);
  return loaderPath;
}

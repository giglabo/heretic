import Docker from "dockerode";
import type { ContainerCreateOptions, ImageInfo, ContainerInfo } from "dockerode";
import { existsSync, statSync } from "node:fs";
import type { ResolvedAgentConfig } from "../types/agent-profile";

/**
 * Get the Docker socket path for the current platform
 * @returns The Docker socket path appropriate for the OS
 */
export function getDockerSocketPath(): string {
  if (process.platform === "win32") {
    // Windows: Docker Desktop uses named pipe
    return "//./pipe/docker_engine";
  }

  // macOS with Docker Desktop sometimes uses a different socket location
  if (process.platform === "darwin") {
    const homeSocket = `${process.env.HOME}/.docker/run/docker.sock`;
    if (existsSync(homeSocket)) {
      return homeSocket;
    }
  }

  // Default Unix socket path
  return "/var/run/docker.sock";
}

/**
 * Host side of the docker.sock bind for `dind: true`.
 *
 * Bind sources are resolved by the daemon, not by this client. On macOS and
 * Windows the daemon runs in a VM (Docker Desktop, Colima, OrbStack) where the
 * client's socket (`~/.docker/run/docker.sock`, the named pipe) does not exist;
 * the daemon's own socket there is `/var/run/docker.sock`, which is also the
 * path Docker Desktop documents for socket mounts. On Linux the daemon is
 * local, so a rootless `DOCKER_HOST=unix://…` socket is used when set.
 */
export function getDockerSocketMountSource(
  platform: NodeJS.Platform = process.platform,
  dockerHost: string | undefined = process.env.DOCKER_HOST
): string {
  if (platform === "linux" && dockerHost?.startsWith("unix://")) {
    return dockerHost.slice("unix://".length);
  }
  return "/var/run/docker.sock";
}

/**
 * Group owning the docker.sock that `dind: true` mounts, added to the agent
 * container so its non-root user can use the socket.
 *
 * On Linux the daemon is local, so this is the socket's own gid (usually the
 * `docker` group). On macOS and Windows the socket lives in the daemon's VM,
 * which the CLI cannot stat; Docker Desktop's is root:root 0660, so gid 0.
 */
export function getDockerSocketGroup(
  source: string,
  platform: NodeJS.Platform = process.platform
): number | undefined {
  if (platform !== "linux") return 0;
  try {
    return statSync(source).gid;
  } catch {
    return undefined;
  }
}

/** What `dind: true` adds to the agent container, shared by both runners. */
export interface DindWiring {
  /** Daemon-side socket, bound to /var/run/docker.sock */
  source: string;
  /** Supplementary groups (GroupAdd / group_add) */
  groupAdd: string[];
  env: Record<string, string>;
}

export function getDindWiring(
  config: Pick<ResolvedAgentConfig, "projectDir" | "volumes">,
  platform: NodeJS.Platform = process.platform,
  dockerHost: string | undefined = process.env.DOCKER_HOST
): DindWiring {
  const source = getDockerSocketMountSource(platform, dockerHost);
  const gid = getDockerSocketGroup(source, platform);
  const env: Record<string, string> = {};
  // Containers started through the socket resolve `-v` sources on the daemon's
  // side, where /workspace does not exist: give the agent the host path.
  if (config.volumes.some((v) => v.source === config.projectDir)) {
    env.HERETIC_HOST_WORKSPACE = config.projectDir;
  }
  return { source, groupAdd: gid === undefined ? [] : [String(gid)], env };
}

/**
 * Create and configure Docker client
 */
export function createDockerClient(options?: Docker.DockerOptions): Docker {
  return new Docker(options);
}

/**
 * Get default Docker client instance
 */
export function getDockerClient(): Docker {
  return new Docker();
}

/**
 * Check if Docker daemon is available
 */
export async function isDockerAvailable(docker?: Docker): Promise<boolean> {
  const client = docker || getDockerClient();
  try {
    await client.ping();
    return true;
  } catch {
    return false;
  }
}

/**
 * Get Docker version information
 */
export async function getDockerVersion(docker?: Docker): Promise<any> {
  const client = docker || getDockerClient();
  return await client.version();
}

/**
 * Get Docker system information
 */
export async function getDockerInfo(docker?: Docker): Promise<any> {
  const client = docker || getDockerClient();
  return await client.info();
}

/**
 * List all Docker images
 */
export async function listImages(docker?: Docker): Promise<ImageInfo[]> {
  const client = docker || getDockerClient();
  return await client.listImages();
}

/**
 * List Docker containers
 */
export async function listContainers(
  docker?: Docker,
  options?: { all?: boolean; limit?: number; size?: boolean }
): Promise<ContainerInfo[]> {
  const client = docker || getDockerClient();
  return await client.listContainers(options);
}

/**
 * Pull Docker image
 */
export async function pullImage(
  imageName: string,
  onProgress?: (progress: any) => void,
  docker?: Docker
): Promise<void> {
  const client = docker || getDockerClient();

  return new Promise((resolve, reject) => {
    client.pull(imageName, (err: Error | null, stream: NodeJS.ReadableStream) => {
      if (err) {
        reject(err);
        return;
      }

      client.modem.followProgress(
        stream,
        (err: Error | null) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        },
        onProgress
      );
    });
  });
}

/**
 * Build Docker image from Dockerfile
 */
export async function buildImage(
  contextPath: string,
  options: {
    t?: string; // tag
    dockerfile?: string;
    buildargs?: Record<string, string>;
  },
  onProgress?: (progress: any) => void,
  docker?: Docker
): Promise<void> {
  const client = docker || getDockerClient();

  return new Promise((resolve, reject) => {
    client.buildImage(
      {
        context: contextPath,
        src: ["."],
      },
      options,
      (err: Error | null, stream: NodeJS.ReadableStream) => {
        if (err) {
          reject(err);
          return;
        }

        client.modem.followProgress(
          stream,
          (err: Error | null) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          },
          onProgress
        );
      }
    );
  });
}

/**
 * Create a container, sending its configuration only as the request body.
 *
 * dockerode posts to `/containers/create?` and docker-modem then appends every
 * option to the URL as a query string, besides sending it as the body: Env
 * (tokens included), binds and labels end up in any log of request lines, and
 * Docker Desktop's API proxy logs them all. The Engine API reads only `name`
 * and `platform` from the query, which is all the docker CLI sends there.
 */
export async function createContainer(
  options: ContainerCreateOptions & { platform?: string },
  docker?: Docker
): Promise<Docker.Container> {
  const client = docker || getDockerClient();
  const { name, platform, ...body } = options;
  const query: Record<string, string> = {};
  if (name) query.name = name;
  if (platform) query.platform = platform;
  return client.createContainer({ _query: query, _body: body } as ContainerCreateOptions);
}

/**
 * Create and start a container
 */
export async function runContainer(
  imageName: string,
  options?: ContainerCreateOptions,
  docker?: Docker
): Promise<Docker.Container> {
  const container = await createContainer({ Image: imageName, ...options }, docker);

  await container.start();
  return container;
}

/**
 * Find a container (running or not) by its exact name, without the leading "/".
 */
export async function findContainerByName(
  name: string,
  docker?: Docker
): Promise<ContainerInfo | undefined> {
  const containers = await listContainers(docker, { all: true });
  return containers.find((c) => c.Names.some((n) => n === `/${name}`));
}

/**
 * Whether a container is still live (running, paused or restarting) rather
 * than created-but-not-started, exited or dead.
 */
export function isContainerActive(container: ContainerInfo): boolean {
  return ["running", "paused", "restarting"].includes(container.State);
}

/**
 * Stop a container
 */
export async function stopContainer(
  containerId: string,
  options?: { t?: number },
  docker?: Docker
): Promise<void> {
  const client = docker || getDockerClient();
  const container = client.getContainer(containerId);
  await container.stop(options);
}

/**
 * Remove a container
 */
export async function removeContainer(
  containerId: string,
  options?: { force?: boolean; v?: boolean },
  docker?: Docker
): Promise<void> {
  const client = docker || getDockerClient();
  const container = client.getContainer(containerId);
  await container.remove(options);
}

/**
 * Execute command in a running container
 */
export async function execInContainer(
  containerId: string,
  cmd: string[],
  docker?: Docker
): Promise<{ output: string; exitCode: number }> {
  const client = docker || getDockerClient();
  const container = client.getContainer(containerId);

  const exec = await container.exec({
    Cmd: cmd,
    AttachStdout: true,
    AttachStderr: true,
  });

  return new Promise((resolve, reject) => {
    exec.start({}, (err: Error | null, stream: NodeJS.ReadableStream) => {
      if (err) {
        reject(err);
        return;
      }

      let output = "";
      stream.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });

      stream.on("end", async () => {
        const inspection = await exec.inspect();
        resolve({
          output,
          exitCode: inspection.ExitCode || 0,
        });
      });

      stream.on("error", reject);
    });
  });
}

/**
 * Get container logs
 */
export async function getContainerLogs(
  containerId: string,
  options?: {
    stdout?: boolean;
    stderr?: boolean;
    follow?: boolean;
    tail?: number;
    timestamps?: boolean;
  },
  docker?: Docker
): Promise<NodeJS.ReadableStream> {
  const client = docker || getDockerClient();
  const container = client.getContainer(containerId);

  return await container.logs({
    stdout: true,
    stderr: true,
    ...options,
  });
}

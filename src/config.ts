import childProcess from "node:child_process";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const USER_CONFIG_DIR = join(homedir(), ".config");
const CONFIG_DIR = join(USER_CONFIG_DIR, "pi-telegram");
const BOTS_DIR = join(CONFIG_DIR, "bots");
export const TOKEN_PATH = join(CONFIG_DIR, "token");
export const SOCKET_PATH = join(CONFIG_DIR, "observe.sock");

export function isBotProfile(value: string): boolean {
  return typeof value === "string" && value !== "status" && value !== "last"
    && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value);
}

export function tokenPath(profile?: string): string {
  if (profile === undefined) return TOKEN_PATH;
  if (!isBotProfile(profile)) throw new Error("Invalid bot profile");
  return join(BOTS_DIR, profile);
}

export function checkDarwinAcl(path: string) {
  if (process.platform !== "darwin") return;
  const { status, stdout, stderr } = childProcess.spawnSync("/bin/ls", ["-dleq", path], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C" },
  });
  // An @ can mask the ACL marker; -e still prints entries and -q keeps filenames on one line.
  if (status !== 0 || stderr || !/^[d-][rwxstST-]{9}@? +[^\n]+\n$/.test(stdout)) {
    throw new Error("Configuration path has an extended ACL or could not be verified.");
  }
}

async function checkPrivateDir(path: string, modeMask = 0o7777) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & modeMask) !== 0o700) {
    throw new Error("Configuration directory must be private (0700).");
  }
  checkDarwinAcl(path);
}

async function checkDarwinConfigParent(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) {
    throw new Error("Configuration parent must be an owned directory not writable by other users.");
  }
  checkDarwinAcl(path);
}

export async function checkPrivateConfigDir() {
  if (process.platform === "darwin") await checkDarwinConfigParent(USER_CONFIG_DIR);
  await checkPrivateDir(CONFIG_DIR, 0o777);
}

export async function readToken(profile?: string) {
  const path = tokenPath(profile);
  if (process.platform === "darwin") {
    await checkDarwinConfigParent(USER_CONFIG_DIR);
    if (profile === undefined) await checkDarwinConfigParent(CONFIG_DIR);
  }
  if (profile !== undefined) {
    await checkPrivateDir(CONFIG_DIR);
    await checkPrivateDir(BOTS_DIR);
  }

  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    const modeMask = profile === undefined ? 0o777 : 0o7777;
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & modeMask) !== 0o600) {
      throw new Error("Token file must belong to this user and have mode 0600");
    }
    if (process.platform === "darwin") {
      checkDarwinAcl(path);
      const current = await lstat(path);
      if (current.dev !== stat.dev || current.ino !== stat.ino) {
        throw new Error("Token path changed while checking permissions.");
      }
    }
    const buffer = Buffer.alloc(256);
    const { bytesRead } = await file.read(buffer);
    const token = buffer.toString("utf8", 0, bytesRead).trim();
    if (bytesRead === buffer.length || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error("Invalid token");
    return token;
  } finally {
    await file.close();
  }
}

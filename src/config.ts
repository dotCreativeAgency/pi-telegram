import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const CONFIG_DIR = join(homedir(), ".config", "pi-telegram");
export const TOKEN_PATH = join(CONFIG_DIR, "token");
export const SOCKET_PATH = join(CONFIG_DIR, "observe.sock");

export async function checkPrivateConfigDir() {
  const stat = await lstat(CONFIG_DIR);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    throw new Error("Configuration directory must be private (0700).");
  }
}

export async function readToken() {
  const file = await open(TOKEN_PATH, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) {
      throw new Error("Token file must belong to this user and have mode 0600");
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

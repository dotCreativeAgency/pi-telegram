import childProcess from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute } from "node:path";
import { checkDarwinAcl, isBotProfile } from "../src/config.ts";

function checkDir(path: string, privateDir: boolean, create: boolean) {
  let stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) {
    if (!create) return;
    mkdirSync(path, { mode: 0o700 });
    stat = lstatSync(path);
  }
  if (!stat.isDirectory()) throw new Error("Configuration path must be a real directory.");
  if (stat.uid !== process.getuid?.()) throw new Error("Configuration directory must belong to this user.");
  if (privateDir && (stat.mode & 0o7777) !== 0o700) {
    throw new Error("Bot configuration directory must have mode 0700.");
  }
  if (!privateDir && (stat.mode & 0o022) !== 0) {
    throw new Error('.config must not be writable by other users. Run: chmod go-w "$HOME/.config"');
  }
  checkDarwinAcl(path);
  return stat;
}

function setup(args: string[]) {
  const hideToken = args[0] === "--hide-token";
  const [name, ...extra] = hideToken || args[0] === "--show-token" ? args.slice(1) : args;
  if (extra.length) throw new Error("Usage: bash scripts/setup-bot.sh [--show-token|--hide-token] [name]");
  if (name !== undefined && !isBotProfile(name)) throw new Error("Invalid bot name.");
  const home = process.env.HOME;
  if (!home || !isAbsolute(home) || !statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("HOME must be an existing absolute directory.");
  }

  const config = `${home}/.config`;
  const root = `${config}/pi-telegram`;
  const dir = name === undefined ? root : `${root}/bots`;
  const file = `./${name ?? "token"}`;
  const path = `${dir}/${name ?? "token"}`;
  function checkDirs(create: boolean) {
    if (!checkDir(config, false, create)) return;
    const rootStat = checkDir(root, true, create);
    if (!rootStat || name === undefined) return rootStat;
    return checkDir(dir, true, create);
  }
  checkDirs(false);

  // Only the private stdout pipe carries the token back to Node.
  const { status, stdout: token } = childProcess.spawnSync("/bin/bash", ["-c", `
    set +ax
    unset bot_token
    ${hideToken ? "" : `
    if [[ -t 0 ]]; then
      tty_state=$(stty -g) || exit 1
      trap 'stty "$tty_state" || exit 1' EXIT
      trap 'exit 129' HUP
      trap 'exit 130' INT
      trap 'exit 143' TERM
      stty echo || exit 1
      builtin printf '%s\\n' 'Warning: The token is visible as you type or paste. Use --hide-token for privacy.' >&2
    fi`}
    IFS= read -r${hideToken ? "s" : ""}p 'Telegram bot token: ' bot_token
    result=$?
    ${hideToken ? "[[ ! -t 0 ]] || printf '\\n' >&2" : ""}
    (( result == 0 )) || exit 1
    builtin printf '%s' "$bot_token"
  `], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
  if (status !== 0) throw new Error("No token read.");
  if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token) || token.length >= 255) {
    throw new Error("Invalid token format or length.");
  }

  process.umask(0o077);
  checkDirs(true);
  process.chdir(dir);
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new Error("Token path must be a regular file, not a symlink.");
    checkDarwinAcl(file);
    process.stderr.write(`Overwrite ${path}? [y/N] `);
    const answer = childProcess.spawnSync("/bin/bash", ["-c",
      "IFS= read -r answer && [[ $answer == [yY] || $answer == [yY][eE][sS] ]]",
    ], { stdio: "inherit" });
    if (answer.status !== 0) throw new Error("Not overwritten.");
  }

  // The directory may have changed while awaiting confirmation; writes use the pinned cwd.
  const currentDir = checkDirs(false);
  const cwd = statSync(".");
  if (!currentDir || currentDir.dev !== cwd.dev || currentDir.ino !== cwd.ino) {
    throw new Error("Bot configuration directory changed; token not saved.");
  }

  // Defer termination during synchronous publication so the finally block can remove the temp file.
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));
  const tmp = `./.token.${randomBytes(12).toString("hex")}`;
  const fd = openSync(tmp, "wx", 0o600);
  let renamed = false;
  try {
    try {
      const stat = fstatSync(fd);
      if (stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o600) {
        throw new Error("Temporary token file must belong to this user and have mode 0600.");
      }
      checkDarwinAcl(tmp);
      writeFileSync(fd, `${token}\n`);
    } finally {
      closeSync(fd);
    }
    if (existing) {
      checkDarwinAcl(file);
      const current = lstatSync(file, { throwIfNoEntry: false });
      if (!current?.isFile() || current.dev !== existing.dev || current.ino !== existing.ino) {
        throw new Error("Token path changed; not overwritten.");
      }
      renameSync(tmp, file);
      renamed = true;
    } else {
      linkSync(tmp, file);
    }
  } finally {
    if (!renamed) unlinkSync(tmp);
  }
  console.log(`Saved token to ${path}\nNext: /telegram-on${name ? ` ${name}` : ""}`);
}

try {
  setup(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not save token.");
  process.exitCode = 1;
}

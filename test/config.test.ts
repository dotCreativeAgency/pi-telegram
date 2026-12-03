import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

const defaultToken = "123:fake-default";
const namedToken = "456:fake-named";
const oldHome = process.env.HOME;
let home: string;
let configDir: string;
let botsDir: string;
let config: typeof import("../src/config.ts");

before(async () => {
  home = await mkdtemp(join(tmpdir(), "pi-telegram-config-test-"));
  process.env.HOME = home;
  configDir = join(home, ".config", "pi-telegram");
  botsDir = join(configDir, "bots");
  config = await import("../src/config.ts");
});

beforeEach(async () => {
  await mkdir(botsDir, { recursive: true, mode: 0o700 });
  await writeFile(join(configDir, "token"), `${defaultToken}\n`, { mode: 0o600 });
});

afterEach(async () => {
  await rm(join(home, ".config"), { recursive: true, force: true });
});

after(async () => {
  if (oldHome === undefined) delete process.env.HOME;
  else process.env.HOME = oldHome;
  if (home) await rm(home, { recursive: true, force: true });
});

test("named profiles resolve and read distinct tokens", async () => {
  for (const [profile, token] of [["demo", namedToken], ["2nd_bot-1", "789:fake-other"]]) {
    const path = join(botsDir, profile);
    assert.equal(config.tokenPath(profile), path);
    await writeFile(path, `${token}\n`, { mode: 0o600 });
    assert.equal(await config.readToken(profile), token);
  }
  assert.equal(await config.readToken(), defaultToken);
});

test("invalid and reserved profile names are rejected without echoing them", async () => {
  for (const name of ["a", "0", "a".repeat(32), "status-other", "last_2"]) {
    assert.equal(config.isBotProfile(name), true, JSON.stringify(name));
  }
  const invalid = [
    "", "status", "last", "A", "é", "_bot", "-bot", "bot\n", "bot\r\n",
    "a".repeat(33), "..", "../token", "./bot", "/tmp/bot", "a/b", "a\\b", "a\0b",
  ];
  for (const name of invalid) {
    assert.equal(config.isBotProfile(name), false, JSON.stringify(name));
    assert.throws(() => config.tokenPath(name), { message: "Invalid bot profile" });
    await assert.rejects(config.readToken(name), { message: "Invalid bot profile" });
  }
});

test("missing or malformed named tokens never fall back to the default", async () => {
  await assert.rejects(config.readToken("demo"), { code: "ENOENT" });
  await writeFile(join(botsDir, "demo"), "not-a-token", { mode: 0o600 });
  await assert.rejects(config.readToken("demo"), { message: "Invalid token" });
  await rm(botsDir, { recursive: true });
  await assert.rejects(config.readToken("demo"), { code: "ENOENT" });
});

for (const name of ["pi-telegram", "bots"]) {
  test(`${name} must be a private directory`, async () => {
    await writeFile(join(botsDir, "demo"), namedToken, { mode: 0o600 });
    const dir = name === "bots" ? botsDir : configDir;
    for (const mode of [0o755, 0o1700]) {
      await chmod(dir, mode);
      await assert.rejects(config.readToken("demo"), /private \(0700\)/);
    }
  });

  test(`${name} must not be a symlink`, async () => {
    await writeFile(join(botsDir, "demo"), namedToken, { mode: 0o600 });
    const dir = name === "bots" ? botsDir : configDir;
    await rename(dir, `${dir}-target`);
    await symlink(`${dir}-target`, dir);
    await assert.rejects(config.readToken("demo"), /private \(0700\)/);
  });
}

test("named config directories must belong to the current user", async t => {
  await writeFile(join(botsDir, "demo"), namedToken, { mode: 0o600 });
  const uid = process.getuid!();
  t.mock.method(process, "getuid", () => uid + 1);
  await assert.rejects(config.readToken("demo"), /private \(0700\)/);
});

test("a named token must have mode 0600", async () => {
  const path = join(botsDir, "demo");
  await writeFile(path, namedToken, { mode: 0o600 });
  for (const mode of [0o644, 0o1600]) {
    await chmod(path, mode);
    await assert.rejects(config.readToken("demo"), /mode 0600/);
  }
});

test("a named token must be a regular file, not a symlink", async () => {
  await mkdir(join(botsDir, "directory"), { mode: 0o700 });
  await assert.rejects(config.readToken("directory"), /mode 0600/);
  await symlink(join(configDir, "token"), join(botsDir, "linked"));
  await assert.rejects(config.readToken("linked"), { code: "ELOOP" });
});

test("the default path and file checks are unchanged", async () => {
  const path = join(configDir, "token");
  assert.equal(config.TOKEN_PATH, path);
  assert.equal(config.tokenPath(), path);
  await config.checkPrivateConfigDir();
  await rm(botsDir, { recursive: true });
  await chmod(configDir, 0o755);
  await assert.rejects(config.checkPrivateConfigDir(), /private \(0700\)/);
  assert.equal(await config.readToken(), defaultToken);
  await chmod(path, 0o644);
  await assert.rejects(config.readToken(), /mode 0600/);
});

test("Darwin rejects ACLs and unverifiable listings on token and config paths", async t => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "darwin" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  const tokenPath = join(botsDir, "demo");
  await writeFile(tokenPath, namedToken, { mode: 0o600 });
  let badPath = "";
  let badListing = "";
  let status = 0;
  t.mock.method(childProcess, "spawnSync", (command: string, args: string[]) => {
    assert.equal(command, "/bin/ls");
    const [option, path] = args;
    assert.equal(option, "-dleq");
    return path === badPath ? { status, stdout: badListing, stderr: "" } : {
      status: 0, stdout: "-rw-------@ 1 owner staff 12 Aug 8 12:00 path\n", stderr: "",
    };
  });
  assert.equal(await config.readToken("demo"), namedToken);
  assert.equal(await config.readToken(), defaultToken);

  badListing = "drwx------+ 2 owner staff 64 Aug 8 12:00 path\n";
  for (badPath of [join(home, ".config"), configDir, botsDir]) {
    await assert.rejects(config.readToken("demo"), /extended ACL/);
    if (badPath !== botsDir) {
      await assert.rejects(config.readToken(), /extended ACL/);
      await assert.rejects(config.checkPrivateConfigDir(), /extended ACL/);
    }
  }
  badPath = config.TOKEN_PATH;
  for (badListing of ["", "-rw-------@ 1 owner staff 12 Aug 8 12:00 token\n 0: user:other allow read\n"]) {
    await assert.rejects(config.readToken(), /extended ACL/);
  }
  badPath = tokenPath;
  badListing = "-rw-------  1 owner staff 12 Aug 8 12:00 demo\n";
  status = 1;
  await assert.rejects(config.readToken("demo"), /could not be verified/);
});

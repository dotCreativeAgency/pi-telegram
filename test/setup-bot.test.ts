import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/setup-bot.sh", import.meta.url));
const token = "123456789:mock-token_not-real";

async function setup(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "pi setup test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = join(home, ".config");
  const root = join(config, "pi-telegram");
  const bots = join(root, "bots");
  function run(args: string[] = [], input = `${token}\n`, env = {}) {
    const result = spawnSync("bash", [script, ...args], {
      env: { ...process.env, ...env, HOME: home }, input, encoding: "utf8", timeout: 5000,
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.ok(!output.includes(token), "output must not contain the token");
    return { status: result.status, output };
  }
  return { home, config, root, bots, run };
}

async function privatePath(path: string, mode: number) {
  const stat = await lstat(path);
  assert.equal(stat.uid, process.getuid?.());
  assert.equal(stat.mode & 0o7777, mode);
}

test("saves default and named tokens at the advertised paths with private modes", async (t) => {
  const { config, root, bots, run } = await setup(t);
  const path = join(root, "token");
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes(path));
  assert.match(result.output, /\/telegram-on\n/);
  assert.equal(await readFile(path, "utf8"), `${token}\n`);
  assert.deepEqual(await readdir(root), ["token"]);
  await privatePath(root, 0o700);
  await privatePath(path, 0o600);

  await chmod(config, 0o755);
  const name = "a0_-".repeat(8);
  const named = join(bots, name);
  const longestToken = token.padEnd(254, "a");
  const namedResult = run([name], `${longestToken}\n`);
  assert.equal(namedResult.status, 0, namedResult.output);
  assert.ok(namedResult.output.includes(named));
  assert.ok(namedResult.output.includes(`/telegram-on ${name}\n`));
  assert.equal(await readFile(named, "utf8"), `${longestToken}\n`);
  assert.equal(await readFile(path, "utf8"), `${token}\n`);
  assert.deepEqual(await readdir(bots), [name]);
  await privatePath(config, 0o755);
  await privatePath(bots, 0o700);
  await privatePath(named, 0o600);
});

test("rejects invalid names and extra arguments without echoing them or writing", async (t) => {
  const { home, run } = await setup(t);
  const invalid = ["", "../private", "-bot", "_bot", "Test", "tèst", "a b", "a".repeat(33), "status", "last"];
  for (const args of [...invalid.map(name => [name]), ["good-name", "extra-argument"]]) {
    const { status, output } = run(args, "");
    assert.equal(status, 1);
    assert.match(output, /Invalid bot name|Usage:/);
    assert.ok(args.filter(Boolean).every(arg => !output.includes(arg)));
  }
  assert.deepEqual(await readdir(home), []);
});

test("accepts one visibility flag only before the optional name and never echoes piped input", async (t) => {
  for (const flag of ["--show-token", "--hide-token"]) {
    const { root, bots, run } = await setup(t);
    for (const [args, path] of [
      [[flag], join(root, "token")],
      [[flag, "telegram2"], join(bots, "telegram2")],
    ] as const) {
      const { status, output } = run([...args]);
      assert.equal(status, 0, output);
      assert.doesNotMatch(output, /Telegram bot token:|--hide-token/);
      assert.equal(await readFile(path, "utf8"), `${token}\n`);
      await privatePath(path, 0o600);
    }
    assert.match(run(["telegram2", flag], "").output, /Usage:/);
    assert.match(run([flag, "telegram2", "extra"], "").output, /Usage:/);
    for (const invalid of ["../private", "--show-token", "--hide-token"]) {
      assert.match(run([flag, invalid], "").output, /Invalid bot name/);
    }
  }
});

test("rejects malformed, oversized and missing tokens without echoing or writing", async (t) => {
  const { home, run } = await setup(t);
  const invalid = [`${token}!`, ` ${token}`, token.padEnd(255, "a"), "not-a-token", ""];
  for (const value of invalid) {
    const { status, output } = run([], value ? `${value}\n` : "");
    assert.equal(status, 1);
    if (value) assert.ok(!output.includes(value));
  }
  assert.deepEqual(await readdir(home), []);
});

test("overwrites only after explicit confirmation and replaces the file", async (t) => {
  const { root, run } = await setup(t);
  const path = join(root, "token");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(path, "old contents\n", { mode: 0o600 });
  const inode = (await lstat(path)).ino;
  for (const answer of ["", "\n", "n\n", "yes", " yes\n"]) {
    const { status, output } = run([], `${token}\n${answer}`);
    assert.equal(status, 1);
    assert.match(output, /Overwrite .*\[y\/N\]/);
    assert.equal(await readFile(path, "utf8"), "old contents\n");
    assert.equal((await lstat(path)).ino, inode);
  }
  const { status, output } = run([], `${token}\nyes\n`);
  assert.equal(status, 0, output);
  assert.equal(await readFile(path, "utf8"), `${token}\n`);
  assert.notEqual((await lstat(path)).ino, inode);
  await privatePath(path, 0o600);
  assert.deepEqual(await readdir(root), ["token"]);
});

test("rejects a writable .config before reading and suggests a non-recursive fix", async (t) => {
  const { config, run } = await setup(t);
  await mkdir(config);
  await chmod(config, 0o775);
  const { status, output } = run(["--show-token", "telegram2"], "");
  assert.equal(status, 1);
  assert.equal(output, '.config must not be writable by other users. Run: chmod go-w "$HOME/.config"\n');
  await privatePath(config, 0o775);
  assert.deepEqual(await readdir(config), []);
});

test("rechecks the directory chain after token entry and overwrite confirmation", async (t) => {
  const { config, root, run } = await setup(t);
  await mkdir(config, { mode: 0o700 });
  const stub = `
    import childProcess from 'node:child_process';
    import { chmodSync } from 'node:fs';
    const spawnSync = childProcess.spawnSync;
    let reads = 0;
    childProcess.spawnSync = (command, args, options) => {
      const result = spawnSync(command, args, options);
      if (command === '/bin/bash' && ++reads === Number(process.env.WIDEN_ON_READ)) {
        chmodSync(process.env.HOME + '/.config', 0o775);
      }
      return result;
    };
  `;
  const NODE_OPTIONS = `--import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`;
  const first = run([], `${token}\n`, { NODE_OPTIONS, WIDEN_ON_READ: "1" });
  assert.equal(first.status, 1);
  assert.match(first.output, /chmod go-w/);
  assert.deepEqual(await readdir(config), []);

  await chmod(config, 0o700);
  await mkdir(root, { mode: 0o700 });
  const path = join(root, "token");
  await writeFile(path, "old contents\n", { mode: 0o600 });
  const second = run([], `${token}\nyes\n`, { NODE_OPTIONS, WIDEN_ON_READ: "2" });
  assert.equal(second.status, 1);
  assert.match(second.output, /Overwrite .*chmod go-w/);
  assert.equal(await readFile(path, "utf8"), "old contents\n");
  assert.deepEqual(await readdir(root), ["token"]);
});

test("rejects symlinks, nonregular targets and unexpected directory modes", async (t) => {
  const { home, config, root, bots, run } = await setup(t);
  const other = join(home, "other");
  await mkdir(other);
  await symlink(other, config);
  assert.match(run([], "").output, /must be a real directory/);
  await rm(config);
  await mkdir(config, { mode: 0o700 });
  await symlink(other, root);
  assert.match(run([], "").output, /must be a real directory/);
  await rm(root);
  await mkdir(root, { mode: 0o755 });
  assert.match(run([], "").output, /must have mode 0700/);
  await privatePath(root, 0o755);
  assert.deepEqual(await readdir(root), []);
  await chmod(root, 0o700);
  await symlink(other, bots);
  assert.match(run(["named"], "").output, /must be a real directory/);
  await rm(bots);
  await mkdir(bots, { mode: 0o750 });
  assert.match(run(["named"], "").output, /must have mode 0700/);
  await privatePath(bots, 0o750);
  assert.deepEqual(await readdir(bots), []);

  const path = join(root, "token");
  await mkdir(path);
  assert.equal(run().status, 1);
  assert.deepEqual(await readdir(path), []);
  await rm(path, { recursive: true });
  const outside = join(other, "token");
  await symlink(outside, path);
  assert.equal(run([], `${token}\nyes\n`).status, 1);
  assert.deepEqual(await readdir(other), []);
  await writeFile(outside, "untouched");
  assert.equal(run([], `${token}\nyes\n`).status, 1);
  assert.ok((await lstat(path)).isSymbolicLink());
  assert.equal(await readFile(outside, "utf8"), "untouched");
});

test("Darwin setup rejects an ACL on the empty temporary file before writing", async t => {
  const { root, run } = await setup(t);
  const stub = `
    import childProcess from 'node:child_process';
    import { statSync } from 'node:fs';
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const spawnSync = childProcess.spawnSync;
    childProcess.spawnSync = (command, args, options) => {
      if (command !== '/bin/ls') return spawnSync(command, args, options);
      const path = args.at(-1);
      if (path.startsWith('./.token.')) {
        if (statSync(path).size !== 0) throw new Error('Temporary file was not empty');
        return { status: 0, stdout: '-rw-------@ 1 owner staff 0 Aug 8 12:00 file\\n 0: user:other allow read inherited\\n', stderr: '' };
      }
      return { status: 0, stdout: 'drwx------  2 owner staff 64 Aug 8 12:00 dir\\n', stderr: '' };
    };
  `;
  const nodeOptions = `--import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`;
  const { status, output } = run([], `${token}\n`, { NODE_OPTIONS: nodeOptions });
  assert.equal(status, 1, output);
  assert.match(output, /extended ACL/);
  assert.deepEqual(await readdir(root), []);
});

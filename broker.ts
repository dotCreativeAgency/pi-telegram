import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { runBroker } from "./src/broker.ts";
import { checkPrivateConfigDir, readToken } from "./src/config.ts";
import { readInteractiveStatus } from "./src/interactive.ts";
import { startWorker } from "./src/worker.ts";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const MODEL = "opencode-go/mimo-v2.6-flash";

async function snapshot(destination: string) {
  const noLinks = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  async function copy(parent: string, file: string, target: string) {
    const source = await open(join(parent, file), noLinks);
    try {
      if (!(await source.stat()).isFile()) throw new Error("Il progetto demo può contenere solo file regolari.");
      await writeFile(join(target, file), await source.readFile(), { mode: 0o600 });
    } finally {
      await source.close();
    }
  }
  const root = await open(ROOT, noLinks | constants.O_DIRECTORY);
  try {
    const parent = `/proc/self/fd/${root.fd}`;
    for (const file of ["README.md", "index.ts", "broker.ts", "Dockerfile"]) await copy(parent, file, destination);
    for (const dir of ["src", "test", "container"]) {
      const folder = await open(join(parent, dir), noLinks | constants.O_DIRECTORY);
      try {
        const source = `/proc/self/fd/${folder.fd}`;
        const target = join(destination, dir);
        await mkdir(target, { mode: 0o700 });
        for (const file of await readdir(source)) {
          if (!file.startsWith(".") && file.endsWith(".ts")) await copy(source, file, target);
        }
      } finally {
        await folder.close();
      }
    }
  } finally {
    await root.close();
  }
}

async function main() {
  const apiKey = process.env.OPENCODE_API_KEY?.trim();
  if (!process.stdin.isTTY || !process.stdout.isTTY || !apiKey) {
    console.error("Avvia il servizio in un terminale con OPENCODE_API_KEY impostata. Vedi README.md.");
    process.exitCode = 1;
    return;
  }
  let token: string;
  try {
    await checkPrivateConfigDir();
    token = await readToken();
  } catch {
    console.error("Config Telegram non valida: controlla ~/.config/pi-telegram (0700) e il file token (0600).");
    process.exitCode = 1;
    return;
  }

  const workspace = await mkdtemp(join(tmpdir(), "pi-telegram-demo-"));
  try {
    await snapshot(workspace);
    const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 0 });
    const controller = new AbortController();
    const stop = () => controller.abort();
    terminal.once("close", stop);
    terminal.on("SIGINT", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.once("SIGHUP", stop);
    try {
      await runBroker({
        token, signal: controller.signal, terminal, notice: message => console.log(message),
        interactiveStatus: readInteractiveStatus,
        start: signal => startWorker({ workspace, apiKey, signal, model: MODEL }),
      });
    } catch (error) {
      // The broker exposes only controlled errors; never print request URLs or Docker stderr.
      console.error(`Servizio Telegram arrestato: ${(error as Error).message}`);
      process.exitCode = 1;
    } finally {
      terminal.close();
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      process.off("SIGHUP", stop);
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

await main().catch(() => {
  console.error("Impossibile preparare la copia del progetto demo.");
  process.exitCode = 1;
});

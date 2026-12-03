import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

const tools = new Set(["read", "grep", "find", "ls"]);
const blocked = { block: true, reason: "Only files and directories inside the read-only workspace are available." };
const inWorkspace = (root: string, path: string) => path === root || path.startsWith(root + "/");

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode === "rpc" && ctx.cwd === "/workspace" && await realpath(ctx.cwd) === ctx.cwd) {
      ctx.ui.notify("pi-telegram: read-only guard ready", "info");
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!tools.has(event.toolName)) return blocked;
    const path = event.input.path ?? ".";
    if (typeof path !== "string" || path === "~" || path.startsWith("~/")) return blocked;
    try {
      const root = ctx.cwd;
      const candidate = resolve(root, path);
      if (!inWorkspace(root, candidate)) return blocked;
      const canonical = await realpath(candidate);
      // Pi normalizes Unicode spaces before opening paths. Do not let it open an unchecked alias.
      if (!inWorkspace(root, canonical) || /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(canonical)) return blocked;
      const info = await stat(canonical);
      const allowed = event.toolName === "read" ? info.isFile()
        : info.isDirectory() || (event.toolName === "grep" && info.isFile());
      if (!allowed) return blocked;
      event.input.path = canonical;
    } catch {
      return blocked;
    }
  });
}

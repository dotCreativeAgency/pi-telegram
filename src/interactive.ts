import { createConnection, createServer } from "node:net";
import { checkPrivateConfigDir, SOCKET_PATH } from "./config.ts";

export async function exposeStatus(status: () => string) {
  await checkPrivateConfigDir();
  const clients = new Set<ReturnType<typeof createConnection>>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => clients.delete(socket));
    socket.setTimeout(1000, () => socket.destroy());
    try {
      socket.end(status());
    } catch {
      socket.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(SOCKET_PATH, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return async () => {
    for (const socket of clients) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
}

export async function readInteractiveStatus(): Promise<string> {
  const unavailable = "Non collegato (usa /telegram-observe in Pi).";
  try {
    await checkPrivateConfigDir();
  } catch {
    return unavailable;
  }
  return new Promise(resolve => {
    const socket = createConnection(SOCKET_PATH).setEncoding("utf8");
    let status = "";
    socket.setTimeout(1000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", chunk => {
      status += chunk;
      if (status.length > 4096) socket.destroy();
    });
    socket.once("end", () => resolve(status.trim() || unavailable));
    socket.once("close", () => resolve(unavailable));
  });
}

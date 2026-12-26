import { Browsers } from "./browser";
import { configPath, loadConfig } from "./config";
import { createServer } from "./http";
import { Library } from "./library";

const USAGE = `OpenMedia - a couch-friendly media center

Usage: openmedia [options]

  --windowed    Open in normal windows instead of fullscreen kiosk mode
  --no-open     Start the server without opening a browser
  --port <n>    Listen on another port (default: the "port" in the config)
  --help        Show this help

Config: ${configPath}`;

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const cfg = loadConfig();
  const portArg = args.indexOf("--port");
  const port = portArg >= 0 ? Number(args[portArg + 1]) : cfg.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  const windowed = args.includes("--windowed");

  const library = new Library();
  const browsers = new Browsers(cfg);

  let quitting = false;
  const quit = () => {
    if (quitting) return;
    quitting = true;
    void browsers.shutdown().finally(() => process.exit(0));
  };

  const server = createServer({ cfg, port, windowed, library, browsers, quit });
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(
      e.code === "EADDRINUSE"
        ? `Port ${port} is in use - OpenMedia may already be running (or pass --port).`
        : e.message,
    );
    process.exit(1);
  });
  // Loopback only: the server can read the media folders, so it is not
  // exposed to the network.
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`OpenMedia is running at ${url} (browser: ${browsers.name})`);
    console.log(`Config: ${configPath}`);
    void library.scan(cfg);
    if (!args.includes("--no-open")) browsers.openUi(url, windowed, quit);
  });
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}

try {
  main();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

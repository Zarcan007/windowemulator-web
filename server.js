"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const Docker = require("dockerode");
const express = require("express");
const httpProxy = require("http-proxy");
const multer = require("multer");

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const SESSION_TOKEN_RE = /^[a-f0-9]{64}$/;

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function removeSession(session, dockerClient) {
  clearTimeout(session.timer);
  await dockerClient.getContainer(session.containerId ?? session.containerName)
    .remove({ force: true }).catch((error) => {
    if (error.statusCode !== 404) {
      console.error(`Could not remove container ${session.containerName}: ${error.message}`);
    }
  });
  if (session.appContainerName && session.networkId) {
    await dockerClient.getNetwork(session.networkId).disconnect({
      Container: session.appContainerName,
      Force: true,
    }).catch((error) => {
      if (error.statusCode !== 404) {
        console.error(`Could not disconnect web service from ${session.networkName}: ${error.message}`);
      }
    });
  }
  await dockerClient.getNetwork(session.networkId ?? session.networkName)
    .remove().catch((error) => {
    console.error(`Could not remove network ${session.networkName}: ${error.message}`);
  });
  await fs.rm(session.dataDir, { recursive: true, force: true });
}

async function cleanupManagedDocker(dockerClient) {
  const containers = await dockerClient.listContainers({
    all: true,
    filters: { label: ["com.windowemulator.managed=true"] },
  });
  for (const item of containers) {
    await dockerClient.getContainer(item.Id).remove({ force: true });
  }
  const networks = await dockerClient.listNetworks({
    filters: { label: ["com.windowemulator.managed=true"] },
  });
  for (const item of networks) {
    const network = dockerClient.getNetwork(item.Id);
    const details = await network.inspect();
    for (const containerId of Object.keys(details.Containers ?? {})) {
      await network.disconnect({ Container: containerId, Force: true });
    }
    await dockerClient.getNetwork(item.Id).remove().catch((error) => {
      console.error(`Could not remove network ${item.Name}: ${error.message}`);
    });
  }
}

function createApp(config = {}) {
  const password = config.password ?? process.env.APP_PASSWORD;
  if (!password || password.length < 16) {
    throw new Error("APP_PASSWORD must be set to at least 16 characters.");
  }

  const dataDir = path.resolve(config.dataDir ?? process.env.DATA_DIR ?? "./sessions");
  const hostDataDir = path.resolve(config.hostDataDir ?? process.env.HOST_DATA_DIR ?? dataDir);
  const runnerImage = config.runnerImage ?? process.env.RUNNER_IMAGE ?? "windowemulator-runner:0.1.0";
  const appContainerName = config.appContainerName ?? process.env.APP_CONTAINER_NAME;
  const ttlMs = Number(config.ttlMs ?? process.env.SESSION_TTL_MS ?? 7_200_000);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("SESSION_TTL_MS must be a positive number.");
  }
  const dockerClient = config.dockerClient ?? new Docker({
    socketPath: process.env.DOCKER_SOCKET_PATH ?? "/var/run/docker.sock",
  });
  const cleanupSession = (session) => removeSession(session, dockerClient);
  const cleanupDocker = () => cleanupManagedDocker(dockerClient);
  const active = { session: undefined, starting: false };
  const app = express();
  const proxy = httpProxy.createProxyServer({ ws: true, changeOrigin: true });

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
    });
    next();
  });

  const upload = multer({
    dest: path.join(dataDir, "uploads"),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      if (path.extname(file.originalname).toLowerCase() !== ".exe") {
        callback(new Error("Only .exe files are accepted."));
        return;
      }
      callback(null, true);
    },
  });

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const header = req.get("authorization") ?? "";
    if (!header.startsWith("Basic ")) {
      res.set("WWW-Authenticate", 'Basic realm="WindowEmulator", charset="UTF-8"');
      res.status(401).json({ error: "Access password required." });
      return;
    }

    let decoded;
    try {
      decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    } catch {
      res.status(401).json({ error: "Invalid access password." });
      return;
    }
    const separator = decoded.indexOf(":");
    const username = separator < 0 ? "" : decoded.slice(0, separator);
    const suppliedPassword = separator < 0 ? "" : decoded.slice(separator + 1);
    if (!safeEqual(username, "operator") || !safeEqual(suppliedPassword, password)) {
      res.status(401).json({ error: "Invalid access password." });
      return;
    }
    next();
  });

  app.get("/api/session", (_req, res) => {
    const session = active.session;
    res.json({
      session: session
        ? { id: session.token, consoleUrl: `/console/${session.token}/vnc.html?autoconnect=true&resize=scale&path=console/${session.token}/websockify` }
        : null,
    });
  });

  app.post("/api/sessions", (req, res, next) => {
    upload.single("executable")(req, res, (error) => {
      if (error) return next(error);
      void startSession(req, res).catch(next);
    });
  });

  async function startSession(req, res) {
    if (!req.file) {
      res.status(400).json({ error: "Choose an .exe file to run." });
      return;
    }
    if (active.session || active.starting) {
      await fs.rm(req.file.path, { force: true });
      res.status(409).json({ error: "A session is already running or starting. Stop it before starting another." });
      return;
    }
    active.starting = true;

    const token = crypto.randomBytes(32).toString("hex");
    const suffix = token.slice(0, 12);
    const containerName = `windowemulator-${suffix}`;
    const networkName = `windowemulator-net-${suffix}`;
    const sessionDir = path.join(dataDir, suffix);
    const hostSessionDir = path.join(hostDataDir, suffix);
    const session = {
      token,
      containerName,
      networkName,
      dataDir: sessionDir,
      appContainerName,
    };

    try {
      await fs.mkdir(sessionDir, { recursive: true });
      await fs.rename(req.file.path, path.join(sessionDir, "program.exe"));
      await fs.mkdir(hostSessionDir, { recursive: true });
      const network = await dockerClient.createNetwork({
        Name: networkName,
        Internal: true,
        Labels: { "com.windowemulator.managed": "true" },
      });
      session.networkId = network.id;
      if (appContainerName) {
        await dockerClient.getNetwork(network.id).connect({
          Container: appContainerName,
          EndpointConfig: { Aliases: ["windowemulator-web"] },
        });
      }
      const container = await dockerClient.createContainer({
        Image: runnerImage,
        name: containerName,
        User: "10001:10001",
        Cmd: ["/uploads/program.exe"],
        Env: ["HOME=/home/runner", "DISPLAY=:0", "WINEDEBUG=-all"],
        Labels: { "com.windowemulator.managed": "true" },
        ExposedPorts: { "6080/tcp": {} },
        HostConfig: {
          NetworkMode: networkName,
          Binds: [`${hostSessionDir}:/uploads:ro`],
          NanoCpus: 1_000_000_000,
          Memory: 2_147_483_648,
          PidsLimit: 128,
          SecurityOpt: ["no-new-privileges"],
          CapDrop: ["ALL"],
          ReadonlyRootfs: true,
          Tmpfs: {
            "/tmp": "rw,nosuid,size=256m",
            "/home/runner": "rw,nosuid,size=1g,uid=10001,gid=10001",
          },
          Init: true,
        },
      });
      session.containerId = container.id;
      await container.start();
      const details = await container.inspect();
      const runnerNetwork = details.NetworkSettings.Networks[networkName];
      if (!runnerNetwork?.IPAddress) throw new Error("Could not determine the runner's container address.");
      session.target = appContainerName
        ? `http://${containerName}:6080`
        : `http://${runnerNetwork.IPAddress}:6080`;

      let ready = false;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        try {
          const response = await fetch(`${session.target}/vnc.html`, {
            signal: AbortSignal.timeout(1_000),
          });
          if (response.ok) {
            ready = true;
            break;
          }
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      if (!ready) throw new Error("The remote desktop did not become ready.");

      session.timer = setTimeout(() => {
        if (active.session?.token === token) {
          active.session = undefined;
          void removeSession(session);
        }
      }, ttlMs);
      session.timer.unref();
      active.session = session;
      active.starting = false;
      res.status(201).json({
        id: token,
        consoleUrl: `/console/${token}/vnc.html?autoconnect=true&resize=scale&path=console/${token}/websockify`,
      });
    } catch (error) {
      active.starting = false;
      await cleanupSession(session);
      throw error;
    }
  }

  app.delete("/api/sessions/:id", async (req, res, next) => {
    const session = active.session;
    if (!session || req.params.id !== session.token) {
      res.status(404).json({ error: "Session not found." });
      return;
    }
    active.session = undefined;
    try {
      await cleanupSession(session);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  app.use("/console", (req, res) => {
    const url = new URL(req.originalUrl, "http://localhost");
    const [, , token, ...pathParts] = url.pathname.split("/");
    const session = active.session;
    if (!session || token !== session.token || !SESSION_TOKEN_RE.test(token)) {
      res.status(404).end("Session not found.");
      return;
    }
    req.url = `/${pathParts.join("/")}${url.search}`;
    proxy.web(req, res, { target: session.target });
  });

  proxy.on("error", (_error, _req, res) => {
    if (res && typeof res.writeHead === "function") {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("Remote desktop is unavailable.");
      return;
    }
    res?.destroy();
  });

  app.use(express.static(path.join(__dirname, "public"), { index: "index.html", etag: false }));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error instanceof multer.MulterError) {
      const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      res.status(status).json({ error: error.message || "Invalid upload." });
      return;
    }
    if (error.message === "Only .exe files are accepted.") {
      res.status(400).json({ error: error.message });
      return;
    }
    console.error("Request failed:", error);
    res.status(500).json({ error: "Could not start the session. Check the server logs." });
  });

  const server = app.listen;
  app.listen = function listen(...args) {
    const httpServer = server.apply(this, args);
    httpServer.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url, "http://localhost");
      const [, , token, ...pathParts] = url.pathname.split("/");
      const session = active.session;
      if (!session || token !== session.token || !SESSION_TOKEN_RE.test(token)) {
        socket.destroy();
        return;
      }
      req.url = `/${pathParts.join("/")}${url.search}`;
      proxy.ws(req, socket, head, { target: session.target });
    });
    return httpServer;
  };

  return { app, active, cleanupManagedDocker: cleanupDocker, cleanupSession };
}

if (require.main === module) {
  (async () => {
    try {
      const { app, active, cleanupManagedDocker, cleanupSession } = createApp();
      const dataDir = path.resolve(process.env.DATA_DIR ?? "./sessions");
      await fs.mkdir(dataDir, { recursive: true });
      for (const entry of await fs.readdir(dataDir)) {
        await fs.rm(path.join(dataDir, entry), { recursive: true, force: true });
      }
      await fs.mkdir(path.join(dataDir, "uploads"), { recursive: true });
      await cleanupManagedDocker();
      const port = Number(process.env.PORT ?? 8080);
      const server = app.listen(port, "0.0.0.0", () => {
        console.log(`WindowEmulator listening on port ${port}`);
      });
      const shutdown = async () => {
        server.close();
        if (active.session) await cleanupSession(active.session);
        process.exit(0);
      };
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  })();
}

module.exports = { createApp };

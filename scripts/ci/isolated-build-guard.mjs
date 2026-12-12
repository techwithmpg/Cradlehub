// CI-only preload. Never loaded by the application or deployment build.
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import { syncBuiltinESMExports } from "node:module";

const TABLES = new Set([
  "branches",
  "services",
  "branch_services",
  "public_site_sections",
  "public_site_assets",
  "boutique_products",
]);
const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
export function allowsFetch(url, method, origin) {
  if (!["GET", "HEAD"].includes(method) || url.username || url.password) return false;
  if (url.origin === origin)
    return (
      TABLES.has(url.pathname.replace(/^\/rest\/v1\//, "")) && url.pathname.startsWith("/rest/v1/")
    );
  return url.protocol === "https:" && !url.port && FONT_HOSTS.has(url.hostname);
}

function installGuard() {
  const origin = process.env.CRADLE_BUILD_FIXTURE_ORIGIN;
  if (
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin || "") ||
    process.env.NEXT_PUBLIC_SUPABASE_URL !== origin ||
    !process.env.CRADLE_BUILD_AUDIT
  )
    throw new Error("Invalid LOCAL build-fixture configuration");
  const audit = (kind, detail) => {
    fs.appendFileSync(process.env.CRADLE_BUILD_AUDIT, JSON.stringify({ kind, detail }) + "\n");
  };
  const isEnv = (file) => /(?:^|[/\\])\.env(?:\.|$)/i.test(String(file));
  const missingEnv = () =>
    Object.assign(new Error("CI fixture excludes private env files"), { code: "ENOENT" });
  const exists = fs.existsSync;
  fs.existsSync = function (file) {
    return !isEnv(file) && exists.call(this, file);
  };
  for (const key of ["readFile", "readFileSync"]) {
    const read = fs[key];
    fs[key] = function (file, ...args) {
      if (isEnv(file)) throw missingEnv();
      return read.call(this, file, ...args);
    };
  }
  const read = fs.promises.readFile;
  fs.promises.readFile = function (file, ...args) {
    if (isEnv(file)) return Promise.reject(missingEnv());
    return read.call(this, file, ...args);
  };
  const fetch = globalThis.fetch;
  globalThis.fetch = function (input, init) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = (init?.method || input?.method || "GET").toUpperCase();
    if (!allowsFetch(url, method, origin)) {
      audit("fetch", { host: url.hostname, path: url.pathname, method });
      return Promise.reject(new Error("CI_BUILD_NETWORK_POLICY"));
    }
    return fetch.call(this, input, init);
  };
  for (const [target, key] of [
    [net.Socket.prototype, "connect"],
    [tls, "connect"],
  ]) {
    const connect = target[key];
    target[key] = function (...args) {
      let opts = args[0];
      if (Array.isArray(opts)) opts = opts[0];
      const host =
        (typeof opts === "object" && opts !== null ? opts.hostname || opts.host : args[1]) ||
        "localhost";
      const port = Number(typeof opts === "object" && opts !== null ? opts.port : opts);
      // Turbopack compiler IPC uses ephemeral loopback sockets.
      const loopback = ["127.0.0.1", "localhost", "::1"].includes(host);
      if ((loopback && port >= 32768) || (FONT_HOSTS.has(host) && port === 443)) {
        return connect.apply(this, args);
      }
      audit("socket", { host, port: Number.isFinite(port) ? port : null });
      throw new Error("CI_BUILD_NETWORK_POLICY");
    };
  }
  dgram.Socket.prototype.send = function () {
    audit("udp", {});
    throw new Error("CI_BUILD_NETWORK_POLICY");
  };
  syncBuiltinESMExports();
}

if (process.env.CRADLE_BUILD_GUARD === "1") installGuard();

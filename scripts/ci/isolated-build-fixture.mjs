// Full Next build against an empty, read-only LOCAL catalog fixture.
// This is compilation/prerender evidence, not a Supabase/database compatibility test.
import { createServer } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tables = new Set([
  "branches",
  "services",
  "branch_services",
  "public_site_sections",
  "public_site_assets",
  "boutique_products",
]);
export const fixtureRef = "rc05-local-build-fixture";

export async function createFixture() {
  const signingKey = randomBytes(32);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const makeKey = (role) => {
    const body =
      encode({ alg: "HS256", typ: "JWT" }) +
      "." +
      encode({
        iss: "supabase-demo",
        ref: fixtureRef,
        role,
        iat: 1577836800,
        exp: 4102444800,
      });
    return body + "." + createHmac("sha256", signingKey).update(body).digest("base64url");
  };
  const anonKey = makeKey("anon");
  const serviceKey = makeKey("service_role");
  const keys = new Set([anonKey, serviceKey]);
  const reads = {};
  const violations = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    const table = path.startsWith("/rest/v1/") ? path.slice(9) : null;
    let status = 200;
    if (!["GET", "HEAD"].includes(req.method)) status = 405;
    else if (!table || !tables.has(table)) status = 404;
    else if (
      !keys.has(req.headers.apikey) ||
      req.headers.authorization !== "Bearer " + req.headers.apikey
    )
      status = 401;
    if (status !== 200) violations.push({ method: req.method, path, status });
    else reads[table] = (reads[table] || 0) + 1;
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(
      status === 200
        ? "[]"
        : JSON.stringify({ message: "Read-only LOCAL build fixture rejected request" })
    );
  });
  await new Promise((yes, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", yes);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    origin,
    anonKey,
    serviceKey,
    reads,
    violations,
    close: () => new Promise((yes, no) => server.close((error) => (error ? no(error) : yes()))),
  };
}

export function fixtureEnvironment(fixture, auditPath, source = process.env) {
  // No operational credentials, tokens, database URLs or bypass flags are inherited.
  const names = [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "COMSPEC",
    "PATHEXT",
  ];
  const env = Object.fromEntries(
    names.filter((name) => source[name]).map((name) => [name, source[name]])
  );
  return Object.assign(env, {
    NODE_ENV: "production",
    CI: "true",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: fixture.origin,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: fixture.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: fixture.serviceKey,
    CRADLE_BUILD_FIXTURE_ORIGIN: fixture.origin,
    CRADLE_BUILD_AUDIT: auditPath,
    CRADLE_BUILD_GUARD: "1",
    NODE_OPTIONS:
      '--import="' + pathToFileURL(join(root, "scripts/ci/isolated-build-guard.mjs")).href + '"',
  });
}

export async function runBuild() {
  if (Number(process.versions.node.split(".")[0]) !== 24)
    throw new Error("Use the repository-supported Node 24");
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.build !== "next build") {
    throw new Error("Build script changed: review fixture coverage before continuing");
  }
  const evidence = mkdtempSync(join(tmpdir(), "cradlehub-build-fixture-"));
  const auditPath = join(evidence, "network-policy.jsonl");
  writeFileSync(auditPath, "");
  const fixture = await createFixture();
  const start = Date.now();
  try {
    console.log("Full Next.js build: LOCAL read-only empty catalog fixture; NOT FOR DEPLOYMENT.");
    const buildExit = await new Promise((yes, no) => {
      const child = spawn(
        process.execPath,
        [join(root, "node_modules/next/dist/bin/next"), "build"],
        {
          cwd: root,
          env: fixtureEnvironment(fixture, auditPath),
          stdio: "inherit",
        }
      );
      child.once("error", no);
      child.once("exit", (code, signal) => yes(signal ? 1 : (code ?? 1)));
    });
    const blocked = readFileSync(auditPath, "utf8").split("\n").filter(Boolean).map(JSON.parse);
    const result = {
      mode: "LOCAL_READ_ONLY_BUILD_FIXTURE",
      ref: fixtureRef,
      buildExit,
      publicReads: fixture.reads,
      rejectedRequests: fixture.violations,
      networkViolations: blocked.length,
      durationSeconds: (Date.now() - start) / 1000,
    };
    console.log(JSON.stringify(result));
    writeFileSync(join(evidence, "result.json"), JSON.stringify(result, null, 2));
    // A caught network error must not turn into a misleading successful gate.
    return buildExit || (blocked.length || fixture.violations.length ? 1 : 0);
  } finally {
    await fixture.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runBuild();
}

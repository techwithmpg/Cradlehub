import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFixture, fixtureEnvironment, fixtureRef } from "./isolated-build-fixture.mjs";
import { allowsFetch } from "./isolated-build-guard.mjs";
let fixture;
before(async () => {
  fixture = await createFixture();
});
after(async () => {
  await fixture.close();
});
const headers = (key) => ({ apikey: key, Authorization: "Bearer " + key });

test("both ephemeral credentials match the LOCAL fixture and read an empty catalog", async () => {
  for (const [key, role] of [
    [fixture.anonKey, "anon"],
    [fixture.serviceKey, "service_role"],
  ]) {
    const claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url"));
    assert.equal(claims.ref, fixtureRef);
    assert.equal(claims.role, role);
    const response = await fetch(fixture.origin + "/rest/v1/branches?select=*", {
      headers: headers(key),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  }
});
test("the fixture rejects writes, RPCs, unknown tables and mismatched credentials", async () => {
  for (const [path, method, key, status] of [
    ["/rest/v1/branches", "POST", fixture.anonKey, 405],
    ["/rest/v1/rpc/complete_due_service_sessions", "POST", fixture.serviceKey, 405],
    ["/rest/v1/bookings", "GET", fixture.serviceKey, 404],
    ["/rest/v1/branches", "GET", "wrong", 401],
  ]) {
    const response = await fetch(fixture.origin + path, { method, headers: headers(key) });
    assert.equal(response.status, status);
  }
});
test("environment construction excludes production credentials, proxies and bypass flags", () => {
  const env = fixtureEnvironment(fixture, "unused", {
    PATH: process.env.PATH,
    DATABASE_URL: "forbidden",
    RESEND_API_KEY: "forbidden",
    SUPABASE_ACCESS_TOKEN: "forbidden",
    HTTPS_PROXY: "forbidden",
    NEXT_PUBLIC_SUPABASE_URL: "https://production.invalid",
    CRADLEHUB_DEV_AUTH_BYPASS: "true",
  });
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, fixture.origin);
  for (const name of [
    "DATABASE_URL",
    "RESEND_API_KEY",
    "SUPABASE_ACCESS_TOKEN",
    "HTTPS_PROXY",
    "CRADLEHUB_DEV_AUTH_BYPASS",
  ]) {
    assert.equal(env[name], undefined);
  }
});
test("fetch policy permits only fixture catalog reads and HTTPS Google font reads", () => {
  assert.equal(
    allowsFetch(new URL(fixture.origin + "/rest/v1/services"), "GET", fixture.origin),
    true
  );
  assert.equal(
    allowsFetch(new URL("https://fonts.gstatic.com/font.woff2"), "GET", fixture.origin),
    true
  );
  for (const [url, method] of [
    [fixture.origin + "/rest/v1/services", "POST"],
    [fixture.origin + "/rest/v1/bookings", "GET"],
    ["https://lsrbwqhvzjfpiabeolkv.supabase.co/rest/v1/branches", "GET"],
    ["https://fonts.gstatic.com.evil.invalid/font", "GET"],
    ["https://fonts.gstatic.com/font", "POST"],
  ])
    assert.equal(allowsFetch(new URL(url), method, fixture.origin), false);
});
test("the actual child preload hides private env files and audits denied egress", () => {
  const dir = mkdtempSync(join(tmpdir(), "cradlehub-fixture-test-"));
  const audit = join(dir, "audit.jsonl");
  const secretFile = join(dir, ".env.local");
  writeFileSync(audit, "");
  writeFileSync(secretFile, "SYNTHETIC_PRIVATE_VALUE=must-not-load");
  const code = `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    assert.equal(fs.existsSync(process.argv[1]), false);
    assert.throws(() => fs.readFileSync(process.argv[1]), {code: "ENOENT"});
    fetch("https://example.invalid/notifications", {method:"POST"}).then(
      () => {process.exitCode=1;},
      error => assert.equal(error.message, "CI_BUILD_NETWORK_POLICY")
    );
  `;
  const result = spawnSync(process.execPath, ["-e", code, secretFile], {
    env: fixtureEnvironment(fixture, audit),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const events = readFileSync(audit, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "fetch");
  assert.equal(events[0].detail.method, "POST");
});

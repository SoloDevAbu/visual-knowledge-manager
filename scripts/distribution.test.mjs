import process from "node:process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mock } from "./store-mock.mjs";
import {
  review,
  production,
  platform,
  unsigned,
  config,
  signature,
} from "./package.mjs";

test("installer identity, icons, version, updater policy and platform gates", () => {
  review();
  for (const patch of [
    { identifier: "another.app" },
    { version: "9.9.9" },
    { bundle: { ...config.bundle, createUpdaterArtifacts: true } },
  ]) {
    assert.throws(() => review({ ...config, ...patch }));
  }
  for (const host of [
    ["win32", "arm64"],
    ["darwin", "x64"],
    ["linux", "x64"],
  ])
    assert.throws(() => platform(...host));
  for (const target of [
    platform("win32", "x64"),
    platform("darwin", "arm64"),
  ]) {
    assert.throws(() => production({}, target), /missing VKM_STORE_ORIGIN/);
    assert.throws(
      () => production({ GITHUB_ACTIONS: "true" }, target),
      /private/,
    );
    assert.throws(
      () => production({ VKM_STORE_MOCK: "fixture" }, target),
      /private/,
    );
  }
  assert.deepEqual(
    unsigned({
      PATH: "tools",
      TAURI_SIGNING_PRIVATE_KEY: "fixture",
      APPLE_API_KEY: "fixture",
      VKM_STORE_MOCK: "fixture",
      TAURI_CONFIG: "fixture",
    }),
    { PATH: "tools" },
  );
});

test("private downloads need an authenticated purchase and a single-use scoped ticket", async (t) => {
  const { config, code, buyer, close } = await mock();
  t.after(close);
  const request = (op, token, body) =>
    globalThis.fetch(config.origin + "/v1/" + op, {
      headers: { authorization: "Bearer " + token },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
    });
  const spec = {
    target: "windows-x86_64",
    version: "9.0.0",
    kind: "installer",
  };
  for (const invalid of [code, "unpaid", undefined])
    assert.equal((await request("authorize", invalid, spec)).status, 403);
  assert.equal((await request("download", buyer)).status, 403);
  const grant = await (await request("authorize", buyer, spec)).json();
  assert.ok(
    grant.expires * 1000 > Date.now() &&
      grant.expires * 1000 <= Date.now() + 60000,
  );
  const bytes = Buffer.from(
    await (await request("download", grant.ticket)).arrayBuffer(),
  );
  assert.equal(createHash("sha256").update(bytes).digest("hex"), grant.sha256);
  assert.equal((await request("download", grant.ticket)).status, 403);
  const active = await (
    await request("activate", code, {
      installation: "a".repeat(64),
      product: "com.solodevabu.visualknowledgemanager",
    })
  ).json();
  assert.equal((await request("authorize", active.token, spec)).status, 403);
  const offer = JSON.parse(
    (
      await (
        await request("check", active.token, { target: spec.target })
      ).json()
    ).payload,
  );
  const update = { ...spec, kind: "update", sha256: offer.sha256 };
  assert.equal((await request("authorize", buyer, update)).status, 403);
  assert.equal(
    (
      await request("authorize", active.token, {
        ...update,
        target: "darwin-aarch64",
      })
    ).status,
    403,
  );
  const ticket = await (
    await request("authorize", active.token, update)
  ).json();
  const payload = Buffer.from(
    await (await request("download", ticket.ticket)).arrayBuffer(),
  );
  signature(payload, offer.signature, config.updater, offer.version);
  assert.throws(() =>
    signature(payload, offer.signature, config.updater, "10.0.0"),
  );
  assert.throws(() =>
    signature(payload, offer.signature, config.license, offer.version),
  );
  payload[0] ^= 1;
  assert.throws(() =>
    signature(payload, offer.signature, config.updater, offer.version),
  );
});

test("commercial configuration needs every platform credential and keeps secrets out of config", async (t) => {
  const { config, close } = await mock();
  t.after(close);
  const common = {
    VKM_STORE_ORIGIN: "https://store.fixture.dev",
    VKM_LICENSE_PUBLIC_KEY: config.license,
    VKM_UPDATE_PUBLIC_KEY: config.updater,
    // Only exercise preflight on an existing external path. No signing process runs.
    TAURI_SIGNING_PRIVATE_KEY: process.execPath,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "test-only-secret",
  };
  for (const win of [true, false]) {
    const target = win ? platform("win32", "x64") : platform("darwin", "arm64");
    const env = {
      ...common,
      ...(win
        ? {
            VKM_WINDOWS_THUMBPRINT: "f".repeat(40),
            VKM_TIMESTAMP_URL: "https://tsa.fixture.dev",
          }
        : {
            APPLE_SIGNING_IDENTITY:
              "Developer ID Application: Test (1234567890)",
            APPLE_API_ISSUER: "fixture",
            APPLE_API_KEY: "test-only-id",
            APPLE_API_KEY_PATH: process.execPath,
          }),
    };
    for (const field of Object.keys(env)) {
      assert.throws(
        () => production({ ...env, [field]: "" }, target),
        new RegExp("missing " + field),
      );
    }
    assert.throws(
      () => production({ ...env, VKM_STORE_ORIGIN: config.origin }, target),
      /HTTPS/,
    );
    assert.throws(
      () =>
        production({ ...env, VKM_UPDATE_PUBLIC_KEY: config.license }, target),
      /independent/,
    );
    assert.throws(
      () =>
        production(
          { ...env, TAURI_SIGNING_PRIVATE_KEY: "package.json" },
          target,
        ),
      /outside/,
    );
    const result = production(env, target);
    assert.equal(result.bundle.createUpdaterArtifacts, true);
    assert.equal(result.plugins.updater.requireSignedVersion, true);
    assert.equal(result.plugins.updater.allowDowngrades, false);
    assert.doesNotMatch(JSON.stringify(result), /test-only/);
    if (win)
      assert.equal(
        result.bundle.windows.webviewInstallMode.type,
        "embedBootstrapper",
      );
    else assert.equal(result.bundle.macOS.hardenedRuntime, true);
  }
});

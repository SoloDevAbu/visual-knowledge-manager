// Local packaging only. No upload, deployment or release API.
import process from "node:process";
import { Buffer } from "node:buffer";
import { join, resolve, basename, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL, URL } from "node:url";
import {
  readFileSync,
  writeFileSync,
  realpathSync,
  lstatSync,
  readdirSync,
  existsSync,
  copyFileSync,
} from "node:fs";
import { createHash, createPublicKey, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { checksum, inventory } from "./inventory.mjs";

const read = (path) => readFileSync(path, "utf8");
export const config = JSON.parse(read("src-tauri/tauri.conf.json"));
const pkg = JSON.parse(read("package.json"));
const product = "com.solodevabu.visualknowledgemanager";
function requireValue(ok, description) {
  if (!ok) throw Error("Distribution check failed — " + description);
}
export function review(app = config) {
  const lock = JSON.parse(read("package-lock.json"));
  const cargo = read("src-tauri/Cargo.toml").match(
    /^version = "([^"]+)"$/m,
  )?.[1];
  requireValue(
    /^\d+\.\d+\.\d+$/.test(pkg.version) &&
      [
        cargo,
        lock.version,
        lock.packages[""].version,
        app.version ?? cargo,
      ].every((v) => v === pkg.version) &&
      read("src-tauri/Cargo.lock").includes(
        'name = "' + pkg.name + '"\nversion = "' + pkg.version + '"',
      ),
    "version mismatch",
  );
  const b = app.bundle,
    u = app.plugins.updater;
  requireValue(
    app.identifier === product &&
      app.productName === "Visual Knowledge Manager" &&
      b.active,
    "identity",
  );
  requireValue(
    b.windows.nsis.installMode === "currentUser" &&
      b.windows.webviewInstallMode.type === "skip" &&
      b.windows.allowDowngrades === false &&
      b.macOS.hardenedRuntime === true,
    "installer policies",
  );
  requireValue(
    !b.createUpdaterArtifacts &&
      !b.macOS.signingIdentity &&
      !b.windows.signCommand &&
      !b.windows.certificateThumbprint &&
      u.requireSignedVersion &&
      !u.allowDowngrades &&
      !u.pubkey,
    "unsigned defaults",
  );
  requireValue(
    b.fileAssociations.length === 1 &&
      b.fileAssociations[0].ext.join() === "vkm" &&
      b.fileAssociations[0].role === "Viewer",
    "file association",
  );
  requireValue(
    app.app.security.capabilities.every((c) => c.permissions.length === 0) &&
      !app.app.security.csp.includes("https:"),
    "webview authority",
  );
  for (const [ext, magic] of [
    ["ico", "00000100"],
    ["icns", "69636e73"],
    ["png", "89504e47"],
  ]) {
    const file = "icons/icon." + ext;
    requireValue(
      b.icon.includes(file) &&
        readFileSync("src-tauri/" + file)
          .subarray(0, 4)
          .toString("hex") === magic,
      "brand icon " + ext,
    );
  }
}
export function platform(os = process.platform, arch = process.arch) {
  if (os === "win32" && arch === "x64") return "x86_64-pc-windows-msvc";
  if (os === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  throw Error("Use a Windows x64 or Apple Silicon packaging host.");
}
export function unsigned(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !/^(APPLE_|TAURI_SIGNING_|VKM_|TAURI_CONFIG$|WINDOWS_CERTIFICATE)/i.test(
          name,
        ),
    ),
  );
}
function publicKey(value) {
  const lines = Buffer.from(value, "base64").toString().trim().split(/\r?\n/);
  const key = Buffer.from(lines[1] ?? "", "base64");
  requireValue(
    lines.length === 2 &&
      lines[0].startsWith("untrusted comment:") &&
      key.length === 42 &&
      key.subarray(0, 2).toString() === "Ed",
    "Minisign public key",
  );
  return key;
}
function externalFile(file) {
  const path = relative(realpathSync("."), realpathSync(file));
  requireValue(
    isAbsolute(file) &&
      !lstatSync(file).isSymbolicLink() &&
      lstatSync(file).isFile() &&
      (isAbsolute(path) || path.startsWith(".." + sep)),
    "use a private key file outside the checkout",
  );
}
export function production(env, target) {
  const win = target === platform("win32", "x64");
  requireValue(
    win || target === platform("darwin", "arm64"),
    "unsupported platform",
  );
  requireValue(
    !env.GITHUB_ACTIONS && !env.VKM_STORE_MOCK && !env.TAURI_CONFIG,
    "production builds require a private clean host",
  );
  for (const name of [
    "VKM_STORE_ORIGIN",
    "VKM_LICENSE_PUBLIC_KEY",
    "VKM_UPDATE_PUBLIC_KEY",
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
    ...(win
      ? ["VKM_WINDOWS_THUMBPRINT", "VKM_TIMESTAMP_URL"]
      : [
          "APPLE_SIGNING_IDENTITY",
          "APPLE_API_KEY",
          "APPLE_API_ISSUER",
          "APPLE_API_KEY_PATH",
        ]),
  ]) {
    requireValue(env[name]?.trim(), "missing " + name);
  }
  const host = new URL(env.VKM_STORE_ORIGIN);
  requireValue(
    host.protocol === "https:" &&
      host.origin === env.VKM_STORE_ORIGIN &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host.hostname) &&
      !/(^|\.)(example\.(com|org|net)|local|invalid|test)$/.test(host.hostname),
    "store HTTPS origin",
  );
  requireValue(
    !publicKey(env.VKM_LICENSE_PUBLIC_KEY)
      .subarray(10)
      .equals(publicKey(env.VKM_UPDATE_PUBLIC_KEY).subarray(10)),
    "independent public keys",
  );
  externalFile(env.TAURI_SIGNING_PRIVATE_KEY);
  const bundle = { createUpdaterArtifacts: true };
  if (win) {
    requireValue(
      /^[a-f\d]{40}$/i.test(env.VKM_WINDOWS_THUMBPRINT) &&
        new URL(env.VKM_TIMESTAMP_URL).protocol === "https:",
      "Authenticode and timestamp service",
    );
    bundle.windows = {
      certificateThumbprint: env.VKM_WINDOWS_THUMBPRINT,
      digestAlgorithm: "sha256",
      timestampUrl: env.VKM_TIMESTAMP_URL,
      tsp: true,
      webviewInstallMode: { type: "embedBootstrapper", silent: true },
    };
  } else {
    requireValue(
      /^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(
        env.APPLE_SIGNING_IDENTITY,
      ),
      "Developer ID Application",
    );
    externalFile(env.APPLE_API_KEY_PATH);
    bundle.macOS = {
      signingIdentity: env.APPLE_SIGNING_IDENTITY,
      hardenedRuntime: true,
    };
  }
  return {
    bundle,
    plugins: {
      updater: {
        pubkey: env.VKM_UPDATE_PUBLIC_KEY,
        requireSignedVersion: true,
        allowDowngrades: false,
      },
    },
  };
}
export function signature(bytes, encoded, pub, version) {
  const key = publicKey(pub);
  const lines = Buffer.from(encoded, "base64")
    .toString()
    .trimEnd()
    .split(/\r?\n/);
  const raw = Buffer.from(lines[1] ?? "", "base64");
  const tag = raw.subarray(0, 2).toString();
  const trusted = lines[2]?.slice(17);
  requireValue(
    lines.length === 4 &&
      raw.length === 74 &&
      raw.subarray(2, 10).equals(key.subarray(2, 10)) &&
      ["Ed", "ED"].includes(tag) &&
      lines[2].startsWith("trusted comment: ") &&
      trusted.split("\t").find((s) => s.startsWith("version:")) ===
        "version:" + version,
    "signed version",
  );
  const publicKeyObject = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      key.subarray(10),
    ]),
  });
  const sig = raw.subarray(10);
  requireValue(
    verify(
      null,
      tag === "Ed" ? bytes : createHash("blake2b512").update(bytes).digest(),
      publicKeyObject,
      sig,
    ) &&
      verify(
        null,
        Buffer.concat([sig, Buffer.from(trusted)]),
        publicKeyObject,
        Buffer.from(lines[3], "base64"),
      ),
    "updater signature",
  );
}
function command(cmd, args, env = process.env) {
  execFileSync(cmd, args, { stdio: "inherit", env });
}
function build(mode) {
  review();
  requireValue(
    ["commercial", "unsigned"].includes(mode),
    "select an explicit build mode",
  );
  const target = platform(),
    win = process.platform === "win32",
    paid = mode === "commercial";
  const env = paid
    ? { ...process.env, VKM_RELEASE_TARGET: target }
    : unsigned(process.env);
  const custom = paid ? production(env, target) : {};
  const root = resolve("src-tauri/target/release/bundle");
  const out = resolve("src-tauri/target/private", mode, target, pkg.version);
  if (paid) {
    requireValue(
      !existsSync(root) && !existsSync(out),
      "use a clean build directory",
    );
    // Build the renderer before handing the signing environment to Tauri.
    command(
      process.execPath,
      [process.env.npm_execpath, "run", "build"],
      unsigned(env),
    );
    custom.build = { beforeBuildCommand: null };
    inventory(target, out);
    custom.bundle.resources = {
      [join(out, "THIRD-PARTY-NOTICES.txt")]: "THIRD-PARTY-NOTICES.txt",
    };
  }
  const args = [
    "node_modules/@tauri-apps/cli/tauri.js",
    "build",
    "--bundles",
    win ? "nsis" : paid ? "app,dmg" : "dmg",
  ];
  if (paid)
    args.push("--config", JSON.stringify(custom), "--features", "commercial");
  command(process.execPath, [...args, "--", "--locked"], env);
  const folder = join(root, win ? "nsis" : "dmg");
  function single(dir, ext) {
    const hits = readdirSync(dir).filter((n) => n.endsWith(ext));
    requireValue(hits.length === 1, "expected one " + ext);
    return join(dir, hits[0]);
  }
  const installer = single(folder, win ? "-setup.exe" : ".dmg");
  if (win) {
    const exe = readFileSync(resolve(root, "..", pkg.name + ".exe"));
    const header = exe.readUInt32LE(60);
    requireValue(
      exe.readUInt32LE(header) === 0x4550 &&
        exe.readUInt16LE(header + 4) === 0x8664,
      "expected Windows x64 executable",
    );
  } else {
    command("lipo", [resolve(root, "..", pkg.name), "-verify_arch", "arm64"]);
  }
  if (!paid) {
    inventory(target, out);
    writeFileSync(
      join(out, "SHA256SUMS"),
      checksum(installer) + "  " + basename(installer) + "\n",
    );
    return;
  }
  const update = win ? installer : single(join(root, "macos"), ".app.tar.gz");
  requireValue(lstatSync(update).size <= 128 * 1024 * 1024, "update size");
  signature(
    readFileSync(update),
    read(update + ".sig"),
    env.VKM_UPDATE_PUBLIC_KEY,
    pkg.version,
  );
  if (win) {
    for (const path of [installer, resolve(root, "..", pkg.name + ".exe")]) {
      command(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$s=Get-AuthenticodeSignature -LiteralPath $env:VKM_FILE; if($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate -or $s.SignerCertificate.Thumbprint -ne $env:VKM_WINDOWS_THUMBPRINT){exit 1}",
        ],
        { ...env, VKM_FILE: path },
      );
    }
  } else {
    const app = single(join(root, "macos"), ".app");
    command("codesign", ["--verify", "--strict", "--deep", app]);
    command("spctl", ["--assess", "--type", "execute", app]);
    command("xcrun", ["stapler", "validate", app]);
    command("hdiutil", ["verify", installer]);
  }
  for (const f of new Set([installer, update, update + ".sig"]))
    copyFileSync(f, join(out, basename(f)));
  writeFileSync(
    join(out, "SHA256SUMS"),
    readdirSync(out)
      .sort()
      .map((f) => checksum(join(out, f)) + "  " + f + "\n")
      .join(""),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    build(process.argv[2]);
  } catch (e) {
    process.stderr.write(
      (e.message.startsWith("Distribution check failed")
        ? e.message
        : "Packaging stopped. Check host, credentials, configuration and signing tools.") +
        "\n",
    );
    process.exitCode = 1;
  }
}

import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

const read = (path) => readFileSync(path, "utf8");
export function inventory(target, dir) {
  const components = [],
    texts = new Map();
  const add = (type, name, version, license, root) => {
    const purl = "pkg:" + type + "/" + name.replace("@", "%40") + "@" + version;
    const files = readdirSync(root, { withFileTypes: true })
      .filter(
        (f) =>
          f.isFile() &&
          /^(license|notice|copying|copyright)([._-]|$)/i.test(f.name),
      )
      .map((f) => read(join(root, f.name)));
    components.push({
      type: "library",
      name,
      version,
      purl,
      licenses: [{ license: { name: license || "Review required" } }],
    });
    for (const file of files) {
      const key = file.trim();
      if (!texts.has(key)) texts.set(key, new Set());
      texts.get(key).add(name + "@" + version);
    }
  };
  const meta = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "--locked",
        "--offline",
        "--format-version",
        "1",
        "--filter-platform",
        target,
      ],
      { encoding: "utf8", maxBuffer: 128 << 20 },
    ),
  );
  const reachable = new Set(meta.resolve.nodes.map((n) => n.id));
  for (const p of meta.packages) {
    if (!p.source || !reachable.has(p.id)) continue;
    add("cargo", p.name, p.version, p.license, dirname(p.manifest_path));
  }
  const seen = new Set();
  for (const [path, p] of Object.entries(
    JSON.parse(read("package-lock.json")).packages,
  )) {
    if (!path || p.dev || (p.optional && !existsSync(path))) continue;
    const name = path.split("node_modules/").at(-1);
    if (seen.has(name + "@" + p.version)) continue;
    seen.add(name + "@" + p.version);
    add("npm", name, p.version, p.license, path);
  }
  mkdirSync(dir, { recursive: true });
  const notices =
    components
      .map((c) => c.purl + " · " + c.licenses[0].license.name)
      .join("\n") +
    "\n\n" +
    [...texts]
      .map(([body, names]) => [...names].join(", ") + "\n" + body)
      .join("\n\n") +
    "\n\n" +
    read("docs/licenses/phase14.txt");
  writeFileSync(join(dir, "THIRD-PARTY-NOTICES.txt"), notices);
  writeFileSync(
    join(dir, "sbom.cdx.json"),
    JSON.stringify(
      { bomFormat: "CycloneDX", specVersion: "1.5", version: 1, components },
      null,
      2,
    ),
  );
  return components.length;
}
export function checksum(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

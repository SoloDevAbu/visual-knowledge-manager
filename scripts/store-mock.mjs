// Development only. Ephemeral, independent keys. No payment processing or executable payloads.
import { Buffer } from "node:buffer";
import {
  generateKeyPairSync,
  randomBytes,
  createHash,
  sign,
} from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import process from "node:process";
import { pathToFileURL } from "node:url";

const product = "com.solodevabu.visualknowledgemanager";
const now = () => Math.floor(Date.now() / 1000);
const nonce = () => randomBytes(32).toString("base64url");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const b64 = (b) => Buffer.from(b).toString("base64");
const pack = (...a) => Buffer.concat(a.map((x) => Buffer.from(x)));
function signer() {
  const keys = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = keys.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  return {
    public: b64(
      "untrusted comment: local fixture\n" + b64(pack("Ed", id, raw)),
    ),
    signature(data, comment) {
      const signature = sign(
        null,
        createHash("blake2b512").update(data).digest(),
        keys.privateKey,
      );
      const global = sign(null, pack(signature, comment), keys.privateKey);
      return b64(
        [
          "untrusted comment: fixture",
          b64(pack("ED", id, signature)),
          "trusted comment: " + comment,
          b64(global),
          "",
        ].join("\n"),
      );
    },
  };
}
export async function mock(scenario = "normal") {
  const license = signer(),
    updater = signer();
  const code = nonce(),
    buyer = nonce(),
    sessions = new Map(),
    tickets = new Map();
  const signed = (value) => {
    const payload = JSON.stringify(value);
    return {
      payload,
      signature: license.signature(payload, "Abu Store fixture"),
    };
  };
  const version = "9.0.0";
  const binary = (kind, target) =>
    Buffer.from(`Inert mock ${kind} for ${target} ${version}\n`.repeat(256));
  const server = createServer(async (req, res) => {
    const send = (status, data = null) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    try {
      const auth = req.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1];
      if (!auth) return send(401);
      if (req.method === "GET" && req.url === "/v1/download") {
        const grant = tickets.get(auth);
        tickets.delete(auth);
        if (
          !grant ||
          grant.expires <= now() ||
          (!sessions.has(grant.account) && grant.account !== buyer)
        )
          return send(403);
        const body = binary(grant.kind, grant.target);
        res.writeHead(200, {
          "content-length": body.length,
          "cache-control": "private, no-store",
        });
        if (scenario === "interrupted") {
          res.write(body.subarray(0, 15));
          res.socket.end();
          return;
        }
        if (scenario === "corrupt") body[0] ^= 1;
        res.end(body);
        return;
      }
      if (req.method !== "POST") return send(405);
      let text = "";
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 4096) return send(413);
      }
      const r = JSON.parse(text);
      const session = sessions.get(auth);
      if (req.url === "/v1/activate" || req.url === "/v1/refresh") {
        const activate = req.url === "/v1/activate";
        if (
          activate
            ? auth !== code || r.product !== product || sessions.size > 0
            : !session || session !== r.installation
        )
          return send(403);
        if (!/^[a-f0-9]{64}$/.test(r.installation)) return send(400);
        if (scenario === "malformed") return send(200, { token: "bad" });
        const token = activate ? nonce() : auth;
        sessions.set(token, r.installation);
        const receipt = signed({
          purpose: "entitlement-v1",
          product,
          installation: r.installation,
          credential: hash(token),
          issued: now() - 30,
          expires: now() + (scenario === "expired" ? -1 : 2592000),
        });
        if (scenario === "invalid") receipt.payload += " ";
        return send(200, { installation: r.installation, token, receipt });
      }
      if (
        req.url === "/v1/deactivate" &&
        session &&
        session === r.installation
      ) {
        sessions.delete(auth);
        return send(200, { deactivated: true });
      }
      const target = r.target;
      if (!["windows-x86_64", "darwin-aarch64"].includes(target))
        return send(400);
      const payload = binary("update", target);
      if (req.url === "/v1/check" && session) {
        if (r.current === version) return send(200);
        const signature = updater.signature(
          payload,
          "timestamp:" +
            now() +
            "\tversion:" +
            (scenario === "rollback" ? "0.0.1" : version),
        );
        return send(
          200,
          signed({
            purpose: "release-v1",
            product,
            version,
            target,
            size: payload.length,
            sha256: hash(payload),
            schema: 14,
            signature,
            notes:
              "Fixture release for local verification. No installer will run.",
            expires: now() + 3600,
          }),
        );
      }
      if (req.url === "/v1/authorize") {
        if (
          r.version !== version ||
          !(
            (r.kind === "installer" && auth === buyer) ||
            (r.kind === "update" && session && r.sha256 === hash(payload))
          )
        )
          return send(403);
        const ticket = nonce(),
          expires = now() + (scenario === "stale-ticket" ? -1 : 60);
        tickets.set(ticket, { account: auth, kind: r.kind, target, expires });
        return send(200, {
          ticket,
          expires,
          sha256:
            scenario === "wrong-file"
              ? "0".repeat(64)
              : hash(binary(r.kind, target)),
        });
      }
      return send(403);
    } catch {
      return send(400);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const config = {
    origin: "http://127.0.0.1:" + server.address().port,
    license: license.public,
    updater: updater.public,
  };
  return {
    config,
    code,
    buyer,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const fixture = await mock(process.argv[2]);
  const { config, code, buyer } = fixture;
  process.stdout.write(JSON.stringify({ config, code, buyer }) + "\n");
  if (process.argv.includes("--desktop")) {
    const child = spawn(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["run", "desktop"],
      {
        stdio: "inherit",
        shell: process.platform === "win32",
        env: { ...process.env, VKM_STORE_MOCK: JSON.stringify(config) },
      },
    );
    child.once("exit", () => fixture.close());
  }
}

/* global window, TextEncoder, console */
// Capability hints are not playback results. Only the generated silent PCM
// fixture exercises decode. The application never calls this test probe.
export async function probe() {
  const types = [
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "audio/mpeg",
    "audio/wav",
    "audio/flac",
    "audio/aac",
    "audio/ogg",
  ];
  const player = window.document.createElement("video");
  return Object.fromEntries(
    types.map((t) => [t, player.canPlayType(t) || "unsupported"]),
  );
}

// Attach a synthetic linked asset only to the clean workspace created by the
// Windows full smoke job. Exercise the production media scheme and seeking.
export async function seedWave(env, fresh) {
  if (env.MODE !== "full" || env.GITHUB_ACTIONS !== "true") return;
  const { DatabaseSync } = await import("node:sqlite");
  const { join } = await import("node:path");
  const { writeFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const wave = new Uint8Array(44 + 8000 * 90);
  const d = new DataView(wave.buffer);
  wave.set(new TextEncoder().encode("RIFF    WAVEfmt "));
  d.setUint32(4, wave.length - 8, true);
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 1, true);
  d.setUint32(24, 8000, true);
  d.setUint32(28, 8000, true);
  d.setUint16(32, 1, true);
  d.setUint16(34, 8, true);
  wave.set(new TextEncoder().encode("data"), 36);
  d.setUint32(40, wave.length - 44, true);
  wave.fill(128, 44);
  const path = join(env.RUNNER_TEMP, "check.wav");
  writeFileSync(path, wave, { flag: "wx" });
  const db = new DatabaseSync(
    join(
      env.LOCALAPPDATA,
      "com.solodevabu.visualknowledgemanager",
      "workspace.sqlite3",
    ),
  );
  try {
    db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
    if (fresh) {
      if (db.prepare("SELECT id FROM workspaces LIMIT 1").get())
        throw Error("Expected empty disposable profile");
      const key = "a".repeat(32);
      db.prepare(
        "INSERT INTO workspaces(id,title,created_at,updated_at,revision) VALUES(?,'Studio',1,1,1)",
      ).run(key);
      db.prepare(
        "INSERT INTO preferences(key,value,workspace) VALUES('theme','dark',?) ON CONFLICT(key) DO UPDATE SET workspace=excluded.workspace,revision=revision+1",
      ).run(key);
    }
    const { id: w } = db
      .prepare("SELECT id FROM workspaces WHERE title='Studio'")
      .get();
    const id = "f".repeat(32);
    db.prepare("INSERT INTO assets VALUES (?,?,?,?,'audio/wav',1,1,1)").run(
      id,
      w,
      "link:" + id,
      wave.length,
    );
    db.prepare(
      "INSERT INTO file_assets VALUES (?,?,'check.wav',?,?,'available')",
    ).run(id, w, createHash("sha256").update(wave).digest("hex"), path);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
export async function windowsPlayback(page, env) {
  if (env.MODE !== "full" || env.GITHUB_ACTIONS !== "true") return;
  await seedWave(env, false);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Assets", exact: true }).click();
  await page.getByText("check.wav").click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForFunction(
    () => window.document.querySelector("video")?.currentTime > 0,
  );
  await page.getByLabel("Seek").fill("80");
  await page.waitForFunction(
    () => window.document.querySelector("video")?.currentTime > 80,
  );
  console.log("::notice::WebView2 PCM WAV played and sought beyond 80 seconds");
}

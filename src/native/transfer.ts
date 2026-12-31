import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Asset } from "./files";
import { newId } from "../data/storage";

export function transfer<T>(op: string, args: object = {}): Promise<T> {
  if (!isTauri())
    return Promise.reject(
      Error("Open the desktop application for local file access."),
    );
  return invoke("exchange", { request: JSON.stringify({ op, ...args }) });
}
export const pickSources = (folder: boolean) =>
  transfer<{ token: string; count: number; skipped: number } | null>(
    "sources",
    { folder },
  );
export const listSources = (token: string, offset: number) =>
  transfer<{ index: number; path: string; size: number }[]>("list", {
    token,
    offset,
  });
export async function readSource(token: string, index: number) {
  const buffer = await invoke<ArrayBuffer>("source_bytes", { token, index });
  return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
}
export const importAsset = (token: string, index: number, workspace: string) =>
  transfer<Asset>("asset", { token, index, workspace });
export async function startFolder() {
  const token = await transfer<string | null>("folder");
  if (!token) throw "cancelled";
  return token;
}
export async function writeDocument(token: string, name: string, body: string) {
  const bytes = new TextEncoder().encode(body);
  await transfer("document", { token, name, size: bytes.length });
  await writeOutput(token, bytes);
}
type Format = "png" | "jpeg" | "pdf";
type Download = {
  token: string;
  name: string;
  format: Format;
  width: number;
  height: number;
  quality: number;
  parts: BlobPart[];
  bytes: number;
};
let download: Download | undefined;
export async function startOutput(
  name: string,
  format: Format,
  width: number,
  height: number,
  quality: number,
) {
  if (isTauri()) {
    const token = await transfer<string | null>("output", {
      name,
      format,
      width,
      height,
      quality,
    });
    if (!token) throw "cancelled";
    return token;
  }
  if (
    format !== "pdf" &&
    (width * height > 16e6 || Math.max(width, height) > 8192)
  )
    throw Error("Use the desktop app above 16 MP or 8,192 pixels per side.");
  if (download) throw "busy";
  const token = newId();
  download = {
    token,
    name,
    format,
    width,
    height,
    quality,
    parts: [],
    bytes: 0,
  };
  return token;
}
export async function writeOutput(token: string, bytes: Uint8Array) {
  if (!isTauri()) {
    if (!download || download.token !== token) throw "cancelled";
    if (download.bytes + bytes.length > 128 * 1024 * 1024)
      throw Error("Reduce the output to 128 MiB.");
    download.parts.push(bytes.slice().buffer);
    download.bytes += bytes.length;
    return;
  }
  const chunk = 240 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    await invoke("exchange_bytes", bytes.slice(offset, offset + chunk), {
      headers: { "x-vkm-transfer": token },
    });
  }
}
export async function finishOutput(token: string) {
  if (isTauri()) return transfer<void>("finish", { token });
  const d = download;
  if (!d || d.token !== token) throw "cancelled";
  try {
    const mime = d.format === "pdf" ? "application/pdf" : "image/" + d.format;
    let blob = new Blob(d.parts, { type: mime });
    if (d.format !== "pdf") {
      const canvas = document.createElement("canvas");
      canvas.width = d.width;
      canvas.height = d.height;
      try {
        const data = new Uint8ClampedArray(await blob.arrayBuffer());
        canvas
          .getContext("2d")!
          .putImageData(new ImageData(data, d.width, d.height), 0, 0);
        blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(Error("Could not encode image."))),
            mime,
            d.quality / 100,
          ),
        );
      } finally {
        canvas.width = canvas.height = 1;
      }
    }
    if (download !== d) throw "cancelled";
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = d.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } finally {
    if (download === d) download = undefined;
  }
}
export async function cancelOutput(token: string) {
  if (!isTauri()) {
    if (download?.token === token) download = undefined;
    return;
  }
  await transfer("cancel", { token });
}
export { isTauri };

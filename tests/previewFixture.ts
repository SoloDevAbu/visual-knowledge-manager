// Installs after filesFixture. No native paths or user files.
export function previews({
  large = false,
  pages = 320,
  broken = false,
  media = "",
} = {}) {
  const native = (
    window as unknown as {
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, args: Record<string, string>) => Promise<unknown>;
        convertFileSrc: (token: string) => string;
      };
    }
  ).__TAURI_INTERNALS__;
  const invoke = native.invoke;
  const encoder = new TextEncoder();
  let count = 0,
    token = "",
    index = 0;
  const metrics = { released: 0, requested: 0, max: 0 };
  Object.assign(window, { metrics });
  const names = [
    "Survey notes.pdf",
    "North inlet.jpg",
    "Tide recording.wav",
    "Contact sheets.zip",
    "Walking route.webm",
    "Stations.csv",
    "Checklist.md",
    "Field journal.txt",
    "survey.json",
    "Invalid.pdf",
  ];
  function documentData() {
    let result = "%PDF-1.4\n";
    const offsets: number[] = [];
    const obj = (s: string) => {
      offsets.push(result.length);
      result += offsets.length + " 0 obj\n" + s + "\nendobj\n";
    };
    obj("<< /Type /Catalog /Pages 2 0 R >>");
    obj(
      "<< /Type /Pages /Count " +
        pages +
        " /Kids [" +
        Array.from({ length: pages }, (_, i) => 4 + i * 2 + " 0 R").join(" ") +
        "] >>",
    );
    obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    for (let i = 0; i < pages; i++) {
      obj(
        "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /MediaBox [0 0 440 600] /Contents " +
          (5 + i * 2) +
          " 0 R >>",
      );
      const body =
        "0.09 0.31 0.29 rg 0 440 440 160 re f 0.84 0.97 0.9 rg BT /F1 10 Tf 34 550 Td (NORTH INLET   /   FIELD STUDIES) Tj 0 -55 Td /F1 28 Tf (Shoreline survey) Tj ET 0.08 0.22 0.2 rg BT /F1 17 Tf 34 398 Td (Station " +
        (i + 1) +
        "   /   " +
        (i === 19 ? "Lighthouse" : "Tidal basin") +
        ") Tj 0 -36 Td /F1 11 Tf (Observations and measurements from the morning transect.) Tj 0 -26 Td (Low water exposed a broad band of sand and shell fragments.) Tj ET 0.81 0.91 0.88 rg 34 136 372 160 re f 0.44 0.69 0.64 rg 34 136 m 34 206 l 116 166 l 219 247 l 300 194 l 406 210 l 406 136 l f 0.13 0.38 0.36 rg BT /F1 10 Tf 34 48 Td (Survey notes   /   " +
        (i + 1) +
        ") Tj ET\n";
      obj("<< /Length " + body.length + " >>\nstream\n" + body + "endstream");
    }
    const xref = result.length;
    return encoder.encode(
      result +
        "xref\n0 " +
        (offsets.length + 1) +
        "\n0000000000 65535 f \n" +
        offsets
          .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
          .join("") +
        "trailer << /Root 1 0 R /Size " +
        (offsets.length + 1) +
        " >>\nstartxref\n" +
        xref +
        "\n%%EOF\n",
    );
  }
  const pdf = documentData();
  const data = [
    pdf,
    null,
    null,
    null,
    null,
    encoder.encode(
      'Name,Station,Depth\n"North, inlet",03,2.5\n'.repeat(large ? 200000 : 2),
    ),
    encoder.encode("# Coast\n\n**North** <script>alert(1)</script>"),
    encoder.encode("Field notes · 水 🌊\n".repeat(large ? 300000 : 3000)),
    encoder.encode('{"quality": true}'),
    encoder.encode("%PDF-x"),
  ];
  const width = large ? 3840 : 640,
    height = large ? 2160 : 360;
  data[2] = wave();
  const items = names.map((name, i) => ({
    id: String(i + 3)
      .repeat(32)
      .slice(0, 32),
    revision: 1,
    name,
    hash: "a".repeat(64),
    created: i,
    placed: true,
    linked: false,
    status: "available",
    bytes: data[i]?.length ?? 1048576,
    media: [
      "application/pdf",
      "image/jpeg",
      "audio/wav",
      "application/zip",
      "video/webm",
      "text/plain",
      "text/plain",
      "text/plain",
      "text/plain",
      "application/pdf",
    ][i],
  }));
  function wave() {
    const bytes = new Uint8Array(44 + 8000 * 30);
    const d = new DataView(bytes.buffer);
    bytes.set(encoder.encode("RIFF    WAVEfmt "));
    d.setUint32(4, bytes.length - 8, true);
    d.setUint32(16, 16, true);
    d.setUint16(20, 1, true);
    d.setUint16(22, 1, true);
    d.setUint32(24, 8000, true);
    d.setUint32(28, 8000, true);
    d.setUint16(32, 1, true);
    d.setUint16(34, 8, true);
    bytes.set(encoder.encode("data"), 36);
    d.setUint32(40, bytes.length - 44, true);
    bytes.fill(128, 44);
    return bytes;
  }
  native.convertFileSrc = () =>
    media
      ? media + (index === 2 ? "wav" : "webm")
      : index === 2
        ? URL.createObjectURL(new Blob([data[2]!], { type: "audio/wav" }))
        : "/clip.webm";
  native.invoke = async (cmd, args) => {
    if (cmd === "files" && JSON.parse(args.request!).op === "list")
      return { rows: items, usage: 1024 };
    // Dedicated annotation scenarios override this empty read-only layer.
    if (cmd === "annotations" && JSON.parse(args.request!).action.op === "read")
      return { revision: 0, rows: [], more: false };
    if (cmd === "preview_begin") {
      token = String(++count);
      index = items.findIndex((a) => a.id === args.id);
      return {
        token,
        asset: items[index],
        adjacent: [items[index - 1], items[index + 1]],
      };
    }
    if (cmd === "preview_close") {
      metrics.released++;
      if (args.token === token) token = "";
      return;
    }
    if (cmd === "preview_open") {
      if (broken) throw "damaged";
      return {
        mime: items[index]!.media,
        image:
          index === 1 ? { width, height, original: [width, height] } : null,
      };
    }
    if (cmd === "preview_read") {
      if (token !== args.token) throw "cancelled";
      const start = Number(args.offset),
        n = Number(args.length);
      metrics.max = Math.max(n, metrics.max);
      metrics.requested += n;
      if (args.pixels) {
        const result = new Uint8Array(n);
        for (let j = 0; j < n; j += 4) {
          const x = (((start + j) / 4) % width) / width,
            y = Math.floor((start + j) / 4 / width) / height;
          const rgb =
            y < 0.45
              ? [204, 228, 228]
              : y < 0.58 + Math.sin(x * 13) / 10
                ? [74, 112, 117]
                : y < 0.75 + Math.cos(x * 7) / 13
                  ? [41, 131, 140]
                  : [245, 220, 171];
          result[j] = rgb[0]!;
          result[j + 1] = rgb[1]!;
          result[j + 2] = rgb[2]!;
          result[j + 3] = 255;
        }
        return result.buffer;
      }
      return data[index]!.slice(start, start + n).buffer;
    }
    return invoke(cmd, args);
  };
}

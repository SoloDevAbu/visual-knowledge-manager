// Bind after filesFixture. Every hostname is synthetic and no browser requests are made.
export function bookmarkFixture(size = 0, mixed = false) {
  const native = (
    window as unknown as {
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, args: Record<string, string>) => Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__;
  const invoke = native.invoke;
  const state = { requests: 0, automatic: false, stopped: false };
  Object.assign(window, { bookmarkState: state });
  const card = (i: number) => ({
    id: (i + 30).toString(16).padStart(32, "0"),
    url: "https://coast.example/" + i,
    revision: 1,
    domain: ["atlas.example", "fieldwork.example", "ocean.example"][i % 3],
    title:
      ["Coastal atlas", "Survey handbook", "Tide predictions"][i % 3] +
      (i >= 3 ? " " + i : ""),
    description: [
      "Charts of the northern coastline",
      "A guide to field recording",
      "Station data and daily forecasts",
    ][i % 3],
    image: String((i % 3) + 1).repeat(64),
    icon: null,
    placed: false,
    status: "cached",
    favorite: i === 0,
  });
  const rows = Array.from({ length: 6 }, (_, i) => card(i));
  native.invoke = async (cmd, args) => {
    if (cmd === "bookmark_pixels") {
      const values = new Uint8Array(224 * 128 * 4);
      const colors = [
        [29, 103, 95],
        [43, 89, 122],
        [158, 91, 61],
      ][Number(args.key![0]) - 1]!;
      for (let i = 0; i < 224 * 128; i++) {
        const x = i % 224,
          y = Math.floor(i / 224);
        const scale =
          y < 62 + 21 * Math.sin(x / 55)
            ? 1.9
            : y < 85 + 13 * Math.cos(x / 27)
              ? 1.3
              : 1;
        values.set(
          [
            ...colors.map((n) =>
              Math.min(255, Math.round(n * scale + (scale - 1) * 90)),
            ),
            255,
          ],
          4 * i,
        );
      }
      return values.buffer;
    }
    if (cmd === "storage" && size) {
      const r = JSON.parse(args.request!);
      if (r.op === "viewport") {
        const result = [];
        const { bounds, after } = r.query ?? r.viewport;
        for (
          let i = (after?.[0] ?? -1) + 1;
          i < size && result.length < 100;
          i++
        ) {
          const x = ((i % 100) - 50) * 350,
            y = (Math.floor(i / 100) - 50) * 185;
          if (
            x > bounds.right ||
            x + 332 < bounds.left ||
            y > bounds.bottom ||
            y + 166 < bounds.top
          )
            continue;
          const b = card(i);
          result.push({
            id: (i + 20000).toString(16).padStart(32, "0"),
            item: b.id,
            x,
            y,
            width: 332,
            height: 166,
            z: i,
            style: mixed && i % 4 === 1 ? 2 : 1,
            revision: 1,
            color: 0,
            card: {
              bookmark: !mixed || i % 4 === 0 ? b : undefined,
              file:
                mixed && i % 4 >= 2
                  ? {
                      id: "3".repeat(32),
                      media: i % 4 === 2 ? "image/jpeg" : "application/pdf",
                      bytes: 64000,
                      status: "available",
                      linked: false,
                      revision: 1,
                    }
                  : undefined,
              revision: 1,
              text: b.description,
              title: b.title,
            },
          });
        }
        return result;
      }
    }
    if (cmd !== "bookmarks") return invoke(cmd, args);
    const a = JSON.parse(args.request!);
    const b = rows.find((b) => b.id === a.id);
    switch (a.op) {
      case "privacy":
        return state.automatic;
      case "consent":
        state.automatic = a.automatic;
        return;
      case "list":
        return rows.filter((b) => b.title?.includes(a.query.search));
      case "get":
        return b;
      case "save": {
        const duplicate = rows.find(
          (b) => b.url === a.form.url && b.id !== a.id,
        );
        if (duplicate && !a.form.independent) return { duplicate };
        const entry = {
          ...(b ?? card(0)),
          ...a.form,
          domain: new URL(a.form.url).hostname,
          title: a.form.title || "Saved link",
          id: a.id,
          status: "offline",
          image: null,
          revision: a.revision + 1,
        };
        if (b) Object.assign(b, entry);
        else rows.unshift(entry);
        return { entry, changed: true, automatic: state.automatic };
      }
      case "refresh":
        state.requests++;
        state.stopped = false;
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (state.stopped) throw "cancelled";
        return Object.assign(b!, {
          revision: a.revision + 1,
          status: "cached",
        });
      case "cancel":
        state.stopped = true;
        return;
    }
    throw Error("unexpected operation");
  };
}

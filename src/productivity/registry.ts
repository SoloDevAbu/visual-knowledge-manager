export type Action = {
  id: string;
  label: string;
  run?: () => unknown;
  shortcut?: string;
  group?: string;
};
export const globalDefault = "Mod+Shift+Space";
export function binding(action: Action, keys: Record<string, string>) {
  return keys[action.id] ?? action.shortcut ?? "";
}
export function format(combo: string) {
  const mac = /Mac/.test(navigator.platform);
  return combo
    .replace("Mod", mac ? "⌘" : "Ctrl")
    .replace("Alt", mac ? "Option" : "Alt");
}
export function combination(e: KeyboardEvent) {
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    e.getModifierState?.("AltGraph") ||
    (e.ctrlKey && e.metaKey)
  )
    return "";
  const key =
    e.code?.startsWith("Key") && e.altKey
      ? e.code.slice(3)
      : e.key === " "
        ? "Space"
        : e.key.length === 1
          ? e.key.toUpperCase()
          : e.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) return "";
  return [
    e.ctrlKey || e.metaKey ? "Mod" : "",
    e.altKey ? "Alt" : "",
    e.shiftKey ? "Shift" : "",
    key,
  ]
    .filter(Boolean)
    .join("+");
}
export function ignored(e: KeyboardEvent) {
  return (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.keyCode === 229 ||
    (e.target instanceof HTMLElement &&
      (e.target.isContentEditable ||
        !!e.target.closest(
          "input,textarea,select,[role=textbox],[contenteditable=true]",
        ))) ||
    !!document.querySelector("dialog[open]")
  );
}
export function conflict(
  combo: string,
  id: string,
  actions: Action[],
  keys: Record<string, string>,
  global: string,
) {
  if (!combo) return "";
  if (id !== "global" && combo === global)
    return "Already assigned to global quick capture.";
  const match = actions.find((a) => a.id !== id && binding(a, keys) === combo);
  if (match) return "Already assigned to " + match.label + ".";
  if (actions.some((a) => a.id === id && a.shortcut === combo)) return "";
  if (id === "global" && !/^Mod\+(Shift|Alt)\+([A-Z]|Space)$/.test(combo))
    return "Use Ctrl/Cmd with Shift or Alt and a letter or Space.";
  if (
    !/^(Mod\+(Alt\+)?(Shift\+)?([A-Z0-9]|Space)|F[2-9])$/.test(combo) ||
    /^Mod\+((Alt|Shift)\+)*[ACDGQVWXYZ]$/.test(combo) ||
    /^(Mod\+(R|H|M|S|O|P|T|L|F|Space)|Mod\+Shift\+[TRI]|Mod\+Alt\+[HI])$/.test(
      combo,
    )
  )
    return "Reserved or unsupported. Try Ctrl/Cmd + Shift and another letter.";
  return "";
}

export function score(text: string, query: string) {
  const target = text.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  if (target.startsWith(q)) return 1000;
  if (target.includes(q)) return 900;
  let start = 0,
    total = 0;
  for (const letter of q) {
    const index = target.indexOf(letter, start);
    if (index < 0) return -1;
    if (index === start || target[index - 1] === " ") total += 5;
    start = index + 1;
  }
  return total;
}
export function matches(
  actions: Action[],
  query: string,
  pinned: string[],
  recent: string[],
) {
  const priority = [...pinned, ...recent];
  return actions
    .filter((a) => a.run)
    .map((a) => ({
      a,
      score: score(a.label, query),
      rank: priority.indexOf(a.id),
    }))
    .filter((r) => r.score >= 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.rank < 0 ? 100 : a.rank) - (b.rank < 0 ? 100 : b.rank),
    )
    .map((r) => r.a);
}

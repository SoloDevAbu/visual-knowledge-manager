import { createLowlight } from "lowlight";
import type { RootContent } from "hast";
const low = createLowlight();
const loaders = {
  javascript: () => import("highlight.js/lib/languages/javascript"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  python: () => import("highlight.js/lib/languages/python"),
  rust: () => import("highlight.js/lib/languages/rust"),
  html: () => import("highlight.js/lib/languages/xml"),
  css: () => import("highlight.js/lib/languages/css"),
  json: () => import("highlight.js/lib/languages/json"),
  sql: () => import("highlight.js/lib/languages/sql"),
  bash: () => import("highlight.js/lib/languages/bash"),
  java: () => import("highlight.js/lib/languages/java"),
  go: () => import("highlight.js/lib/languages/go"),
};
export type Range = [number, number, string];
export async function tokens(language: string, text: string) {
  const ranges: Range[] = [];
  if (!Object.hasOwn(loaders, language) || text.length > 24000) return ranges;
  if (!low.registered(language))
    low.register(
      language,
      (await loaders[language as keyof typeof loaders]()).default,
    );
  let pos = 0;
  function walk(n: RootContent) {
    if (n.type === "text") pos += n.value.length;
    if (n.type === "element") {
      const start = pos;
      n.children.forEach(walk);
      if (pos > start && Array.isArray(n.properties.className))
        ranges.push([start, pos, n.properties.className.join(" ")]);
    }
  }
  low.highlight(language, text).children.forEach(walk);
  return ranges;
}

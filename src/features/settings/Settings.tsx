import { library } from "../../bookmarks/bridge";
import { useTheme } from "../../state/theme";
import type { Appearance } from "../../data/contracts";
import "./settings.css";

const defaults: Appearance = {
  accent: 0,
  system: false,
  large: false,
  reduced: false,
  compact: false,
  grid: true,
  right: false,
  paper: 0,
  card: 4,
  wire: 0,
  route: 0,
};
export default function Settings({ guide }: { guide: () => void }) {
  const layout = useTheme((s) => s.prefs.layout);
  const dark = useTheme((s) => s.prefs.theme === "dark");
  const toggle = useTheme((s) => s.toggle);
  const patch = useTheme((s) => s.patch);
  const ready = useTheme(
    (s) => s.status === "Browser preview" || s.status.startsWith("Local"),
  );
  const a = layout.appearance ?? defaults;
  function update(change: Partial<Appearance>) {
    patch({ layout: { ...layout, appearance: { ...a, ...change } } });
  }
  function check(
    label: string,
    key: "compact" | "large" | "reduced" | "grid" | "right" | "system",
  ) {
    return (
      <label>
        {label}
        <input
          type="checkbox"
          checked={a[key]}
          onChange={() => update({ [key]: !a[key] })}
        />
      </label>
    );
  }
  function select(
    label: string,
    key: "paper" | "card" | "wire" | "route",
    options: string[],
  ) {
    return (
      <label>
        {label}
        <select
          value={a[key]}
          onChange={(e) => update({ [key]: Number(e.target.value) })}
        >
          {options.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <section className="settings">
      <fieldset disabled={!ready}>
        <legend>
          <h2>Appearance</h2>
        </legend>
        <label>
          Follow system theme
          <input
            type="checkbox"
            checked={a.system}
            onChange={() => update({ system: !a.system })}
          />
        </label>
        <label>
          Dark theme
          <input type="checkbox" checked={dark} onChange={toggle} />
        </label>
        <div className="accents" role="group" aria-label="Accent color">
          Accent color
          {["Jade", "Blue", "Plum", "Clay"].map((name, i) => (
            <button
              key={name}
              data-accent={i}
              title={name}
              aria-label={name}
              aria-pressed={a.accent === i}
              onClick={() => update({ accent: i })}
            >
              {a.accent === i ? "✓" : ""}
            </button>
          ))}
        </div>
        {check("Larger interface text", "large")}
        {check("Compact navigation", "compact")}
        {check("Reduce motion", "reduced")}
      </fieldset>
      <fieldset disabled={!ready}>
        <legend>
          <h2>Canvas</h2>
        </legend>
        {select("Background", "paper", ["Neutral", "Warm", "Cool"])}
        {check("Grid on new boards", "grid")}
        {check("Drawing tools on right", "right")}
        {select("New note color", "card", [
          "Paper",
          "Mint",
          "Sky",
          "Lavender",
          "Honey",
          "Rose",
        ])}
        {select("Connector color", "wire", [
          "Jade",
          "Blue",
          "Violet",
          "Amber",
          "Rose",
          "Slate",
        ])}
        {select("Connector path", "route", [
          "Straight",
          "Curved",
          "Orthogonal",
        ])}
      </fieldset>
      <div className="settings-links">
        <button onClick={guide}>Quick tour</button>
        <button
          disabled={!ready}
          onClick={() => window.dispatchEvent(new Event("vkm-shortcuts"))}
        >
          Keyboard shortcuts
        </button>
        <button onClick={() => library({ privacy: true })}>
          Bookmark metadata settings
        </button>
        <button
          disabled={!ready}
          title="Reset appearance, canvas defaults and sidebar"
          onClick={() =>
            patch({
              theme: "light",
              layout: {
                ...layout,
                width: 244,
                collapsed: false,
                appearance: defaults,
              },
            })
          }
        >
          Restore defaults
        </button>
      </div>
    </section>
  );
}

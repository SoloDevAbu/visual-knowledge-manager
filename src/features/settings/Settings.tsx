import { useTheme } from "../../state/theme";
export function Settings() {
  const dark = useTheme((s) => s.prefs.theme === "dark");
  const toggle = useTheme((s) => s.toggle);
  const starting = useTheme((s) => s.status === "Starting…");
  return (
    <section className="settings">
      <h2>Appearance</h2>
      <label className="flex justify-between items-center">
        Dark theme
        <input
          type="checkbox"
          checked={dark}
          disabled={starting}
          onChange={toggle}
        />
      </label>
    </section>
  );
}

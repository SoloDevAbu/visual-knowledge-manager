import { useTheme } from "../../state/theme";
export function Settings() {
  const { dark, toggle } = useTheme();
  return (
    <section className="settings">
      <h2>Appearance</h2>
      <label className="flex justify-between items-center">
        Dark theme
        <input type="checkbox" checked={dark} onChange={toggle} />
      </label>
    </section>
  );
}

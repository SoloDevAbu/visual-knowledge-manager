import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { Place, Type } from "../../data/organization";
import { useTheme } from "../../state/theme";
import { newId } from "../../data/storage";
import { colors, icons } from "./Items";
import { message, useLibrary } from "./model";
export function DetailsForm({
  kind,
  parent,
  node,
}: {
  kind: Type;
  parent?: string | null;
  node?: Place;
}) {
  const { w, go, show, change } = useLibrary();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const busy = useTheme((s) => s.busy);
  const mutate = useTheme((s) => s.mutate);
  const [error, setError] = useState("");
  const [title, setTitle] = useState(node?.title ?? "");
  const [color, setColor] = useState(node?.color ?? 0);
  const [icon, setIcon] = useState(node?.icon ?? 0);
  const pretty = kind === "workspace" || kind === "board";
  const tooLong = new TextEncoder().encode(title.trim()).length > 256;
  async function submit() {
    const values = { title: title.trim(), color, icon };
    if (node) {
      await change(node, { type: "edit", ...values });
      return;
    }
    const id = newId();
    const workspace = kind === "workspace" ? id : w;
    try {
      await mutate({
        workspace,
        id,
        kind,
        expected: 0,
        action: { type: "create", parent: parent ?? null, ...values },
      });
      if (mounted.current) {
        show();
        go({ workspace, id, kind });
      }
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <form
      className="details"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        {kind} name
        <input
          required
          value={title}
          maxLength={256}
          aria-invalid={tooLong}
          placeholder={
            kind === "workspace" ? "e.g. Design studio" : "Untitled " + kind
          }
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {tooLong && (
        <p role="alert">Shorten the name to 256 UTF-8 bytes or less.</p>
      )}
      {pretty && (
        <fieldset>
          <legend>Icon</legend>
          {icons.map((Icon, i) => {
            const name = [
              "Board",
              "Compass",
              "Feather",
              "Box",
              "Orbit",
              "Shapes",
            ][i];
            return (
              <button
                key={i}
                type="button"
                title={name}
                aria-label={name}
                aria-pressed={i === icon}
                onClick={() => setIcon(i)}
              >
                <Icon />
              </button>
            );
          })}
        </fieldset>
      )}
      <fieldset>
        <legend>Color</legend>
        {colors.map((name, i) => (
          <button
            key={i}
            type="button"
            title={name}
            aria-label={name}
            data-color={i}
            aria-pressed={i === color}
            onClick={() => setColor(i)}
          >
            {i === color && <Check />}
          </button>
        ))}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy || !title.trim() || tooLong}>
        {node ? "Save changes" : "Create " + kind}
      </button>
    </form>
  );
}

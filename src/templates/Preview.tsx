import type { Card } from "../native/templates";

export type Layout = {
  id?: string;
  builtin?: number;
  name: string;
  category?: string;
  description?: string;
  cards: Card[];
  links?: number[][];
};

function center([x, y, w, h]: Card) {
  return [x + w / 2, y + h / 2];
}

export function Preview({ layout: { cards, links } }: { layout: Layout }) {
  if (!cards.length) return <svg aria-hidden="true" />;
  const left = Math.min(...cards.map((c) => c[0]));
  const top = Math.min(...cards.map((c) => c[1]));
  const width = Math.max(...cards.map((c) => c[0] + c[2])) - left;
  const height = Math.max(...cards.map((c) => c[1] + c[3])) - top;
  return (
    <svg aria-hidden="true" viewBox={[left, top, width, height].join(" ")}>
      {links?.map(([a, b], i) => {
        const [x1, y1] = center(cards[a!]!);
        const [x2, y2] = center(cards[b!]!);
        return (
          <line
            key={i}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke="var(--muted)"
            strokeWidth="7"
          />
        );
      })}
      {cards.map(([x, y, w, h, color, kind, body], i) =>
        kind && body === undefined ? (
          <g
            key={i}
            data-color={color}
            transform={`translate(${x} ${y})`}
            stroke="var(--color)"
            strokeWidth="4"
            fill="var(--color)"
            fillOpacity=".12"
          >
            {kind === "circle" || kind === "ellipse" ? (
              <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} />
            ) : kind === "diamond" || kind === "triangle" ? (
              <polygon
                points={
                  kind === "diamond"
                    ? `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`
                    : `${w / 2},0 ${w},${h} 0,${h}`
                }
              />
            ) : ["pen", "pencil", "highlighter", "line", "arrow"].includes(
                kind,
              ) ? (
              <line x1="0" y1={h} x2={w} y2="0" strokeWidth="7" />
            ) : (
              <rect
                width={w}
                height={h}
                rx={kind === "round" ? 20 : 3}
                strokeDasharray={kind === "group" ? "12 8" : undefined}
              />
            )}
          </g>
        ) : (
          <g key={i} data-color={color} transform={`translate(${x} ${y})`}>
            <rect width={w} height={h} rx="15" fill="var(--paper)" />
            <rect
              width={w}
              height={h}
              rx="15"
              fill="var(--color)"
              fillOpacity=".23"
              stroke="var(--color)"
              strokeWidth="3"
            />
            {w > 70 && h > 60 && (
              <>
                <rect
                  x="20"
                  y="19"
                  width={Math.min(w * 0.56, 155)}
                  height="13"
                  rx="6"
                  fill="var(--color)"
                />
                <rect
                  x="20"
                  y="47"
                  width={w - 40}
                  height="8"
                  rx="4"
                  fill="var(--color)"
                  opacity=".46"
                />
                {h > 90 && (
                  <rect
                    x="20"
                    y="68"
                    width={w * 0.62}
                    height="8"
                    rx="4"
                    fill="var(--color)"
                    opacity=".46"
                  />
                )}
              </>
            )}
          </g>
        ),
      )}
    </svg>
  );
}

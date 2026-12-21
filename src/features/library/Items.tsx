import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Ellipsis,
  Folder,
  Star,
  Layers,
  Briefcase,
  PanelsTopLeft,
  Compass,
  Feather,
  Box,
  Orbit,
  Shapes,
} from "lucide-react";
import type { Place } from "../../data/organization";
import { useLibrary, type usePage } from "./model";

export const colors = ["Pine", "Iris", "Ocean", "Amber", "Rose", "Slate"];
export const icons = [PanelsTopLeft, Compass, Feather, Box, Orbit, Shapes];
export function SymbolIcon({ n }: { n: Place }) {
  const Icon =
    n.kind === "collection"
      ? Layers
      : n.kind === "folder"
        ? Folder
        : n.kind === "project"
          ? Briefcase
          : icons[n.icon]!;
  return (
    <span className="symbol" data-color={n.color}>
      <Icon />
    </span>
  );
}
export function Pages({
  page,
  children,
  empty,
}: {
  page: ReturnType<typeof usePage>;
  children: ReactNode;
  empty?: ReactNode;
}) {
  if (page.error)
    return (
      <button className="warn" onClick={page.retry}>
        {page.error} Retry
      </button>
    );
  if (!page.rows) return <span className="muted">Loading…</span>;
  return (
    <>
      {page.rows.length ? children : empty}
      {(page.prev || page.next) && (
        <div className="pager">
          <button
            aria-label="Previous page"
            disabled={!page.prev}
            onClick={page.prev ?? undefined}
          >
            <ArrowLeft /> Back
          </button>
          <button
            aria-label="Next page"
            disabled={!page.next}
            onClick={page.next ?? undefined}
          >
            Next <ArrowRight />
          </button>
        </div>
      )}
    </>
  );
}
export function Rename({ n }: { n: Place }) {
  const { change, show } = useLibrary();
  const [title, set] = useState(n.title);
  return (
    <form
      className="inline-edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim())
          void change(n, {
            type: "edit",
            title: title.trim(),
            icon: n.icon,
            color: n.color,
          });
      }}
    >
      <input
        autoFocus
        aria-label="Rename"
        required
        maxLength={256}
        value={title}
        onChange={(e) => set(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => show()}
        onKeyDown={(e) => {
          if (e.key === "Escape") show();
        }}
      />
    </form>
  );
}
export function More({ n }: { n: Place }) {
  const { show } = useLibrary();
  return (
    <button
      className="more"
      aria-label={"Actions for " + n.title}
      aria-haspopup="dialog"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        show({
          mode: "menu",
          node: n,
          x: rect.right - 206,
          y: rect.bottom + 4,
        });
      }}
    >
      <Ellipsis />
    </button>
  );
}
export function StarButton({ n }: { n: Place }) {
  const { change } = useLibrary();
  return (
    <button
      aria-label={n.favorite ? "Remove from favorites" : "Add to favorites"}
      className={n.favorite ? "starred" : "star"}
      onClick={() => void change(n, { type: "favorite", value: !n.favorite })}
    >
      <Star fill={n.favorite ? "currentColor" : "none"} />
    </button>
  );
}
// Vector covers identify the board's chosen color without loading placements.
function Cover({ n }: { n: Place }) {
  return (
    <svg
      className="cover"
      viewBox="0 0 320 106"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect width="320" height="106" fill="currentColor" opacity=".16" />
      <g transform={n.color % 2 ? "translate(320) scale(-1 1)" : undefined}>
        <circle cx="242" cy="39" r="19" fill="var(--paper)" opacity=".88" />
        {n.color % 3 === 0 ? (
          <>
            <path
              d="M0 54L55 21 102 52 134 37 252 106H0"
              fill="currentColor"
              opacity=".25"
            />
            <path
              d="M0 95L110 68 160 83 267 48 320 62V106H0"
              fill="currentColor"
              opacity=".42"
            />
            <path
              d="M0 72Q146 129 320 67V106H0"
              fill="currentColor"
              opacity=".78"
            />
          </>
        ) : n.color % 3 === 1 ? (
          <>
            <circle cx="75" cy="117" r="91" fill="currentColor" opacity=".28" />
            <circle
              cx="203"
              cy="130"
              r="73"
              fill="currentColor"
              opacity=".45"
            />
            <path
              d="M0 85Q64 44 160 86T320 61V106H0"
              fill="currentColor"
              opacity=".66"
            />
          </>
        ) : (
          <>
            {[0, 1, 2, 3, 4].map((i) => (
              <path
                key={i}
                d="M-5 16 Q58 90 142 45T330 64 V160H-5"
                fill="currentColor"
                opacity=".23"
                transform={"translate(0 " + i * 16 + ")"}
              />
            ))}
          </>
        )}
      </g>
    </svg>
  );
}
export function Item({
  n,
  tree = false,
  toggle,
  expanded,
  children,
}: {
  n: Place;
  tree?: boolean;
  toggle?: () => void;
  expanded?: boolean;
  children?: ReactNode;
}) {
  const { go, show, panel, route, drag, drop } = useLibrary();
  const board = n.kind === "board";
  const active = typeof route !== "string" && route.id === n.id;
  const renaming = panel?.mode === "rename" && panel.node === n;
  return (
    <>
      <div
        className={tree ? "row" : board ? "tile" : "branch"}
        data-color={n.color}
        data-active={active}
        draggable={board || n.kind === "folder"}
        onDragStart={(e) => drag(e, n)}
        onDragOver={(e) => {
          if (!board) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!board) drop(e, n);
        }}
        onContextMenu={(e) => {
          if (renaming) return;
          e.preventDefault();
          show({ mode: "menu", node: n, x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (renaming) return;
          if (e.key === "F2") {
            e.stopPropagation();
            show({ mode: "rename", node: n });
          }
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            show({ mode: "menu", node: n, x: 32, y: 80 });
          }
          if (
            toggle &&
            ((e.key === "ArrowRight" && !expanded) ||
              (e.key === "ArrowLeft" && expanded))
          )
            toggle();
        }}
      >
        {toggle && (
          <button
            aria-label={(expanded ? "Collapse " : "Expand ") + n.title}
            aria-expanded={expanded}
            className="chevron"
            onClick={toggle}
          >
            <ChevronRight />
          </button>
        )}
        {renaming ? (
          <Rename n={n} />
        ) : (
          <button
            className="open"
            data-nav=""
            aria-current={active ? "page" : undefined}
            title={n.title}
            aria-label={n.title}
            onClick={() => go(n)}
          >
            {board && !tree && <Cover n={n} />}
            <SymbolIcon n={n} />
            <span className="label">{n.title}</span>
            {board && !tree && (
              <small>
                Edited{" "}
                {new Date(n.modified).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </small>
            )}
          </button>
        )}
        {board && !tree && <StarButton n={n} />}
        <More n={n} />
      </div>
      {children}
    </>
  );
}

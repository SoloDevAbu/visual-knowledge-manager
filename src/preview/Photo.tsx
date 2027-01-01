import type { Overlay } from "../annotations/AnnotationLayer";
import { useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCw } from "lucide-react";
import { read, open, type Source } from "../native/preview";

export function Pixels({
  source: s,
  painted,
}: {
  source: Source;
  painted?: (ready: true) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, fail] = useState(false);
  const { width, height } = s.image!;
  useEffect(() => {
    const el = canvas.current!;
    delete el.dataset.ready;
    el.width = width;
    el.height = height;
    const ctx = el.getContext("2d")!;
    let disposed = false;
    async function paint() {
      const rows = Math.floor(524288 / (4 * width));
      for (let y = 0; y < height; y += rows) {
        const n = Math.min(rows, height - y);
        const bytes = await read(s, y * width * 4, width * n * 4, true);
        if (disposed) return;
        ctx.putImageData(
          new ImageData(new Uint8ClampedArray(bytes.buffer), width, n),
          0,
          y,
        );
      }
      el.dataset.ready = "true";
      painted?.(true);
    }
    void paint().catch(() => {
      if (!disposed) {
        el.width = el.height = 0;
        fail(true);
      }
    });
    return () => {
      disposed = true;
      el.width = el.height = 0;
    };
  }, [s, height, width, painted]);
  return error ? (
    <p role="alert">Image changed or unavailable</p>
  ) : (
    <canvas
      aria-label="Image preview"
      ref={canvas}
      width={width}
      height={height}
    />
  );
}

export function Photo({
  source,
  overlay,
}: {
  source: Source;
  overlay?: Overlay;
}) {
  const frame = useRef<HTMLDivElement>(null),
    drag = useRef<{ x: number; y: number } | null>(null);
  const [rotation, rotate] = useState(0),
    [box, resize] = useState([0, 0]),
    [view, move] = useState<{ x: number; y: number; z: number }>();
  const [raster, setRaster] = useState(source),
    [error, fail] = useState(false);
  const [w, h] = source.image!.original;
  const fit = Math.max(
    0.001,
    Math.min(
      (box[0]! - 40) / (rotation % 180 ? h : w),
      (box[1]! - 40) / (rotation % 180 ? w : h),
      1,
    ),
  );
  const { x, y, z } = view ?? { x: 0, y: 0, z: fit };
  useEffect(() => {
    const observer = new ResizeObserver(([e]) =>
      resize([e!.contentRect.width, e!.contentRect.height]),
    );
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);
  const needsSource =
    !!view &&
    z * devicePixelRatio > source.image!.width / w &&
    source.image!.width < w;
  const [painted, finish] = useState(false);
  const upgrading = useRef(false);
  useEffect(() => {
    if (!painted || !needsSource || upgrading.current) return;
    upgrading.current = true;
    void open(source, source.signal, true)
      .then(setRaster)
      .catch(() => {
        if (!source.signal.aborted) fail(true);
      });
  }, [source, needsSource, painted]);
  function zoom(r: number, a = 0, b = 0) {
    const next = Math.max(Math.min(fit, 0.05), Math.min(z * r, 16));
    move({ x: a - ((a - x) * next) / z, y: b - ((b - y) * next) / z, z: next });
  }
  return (
    <>
      <div
        className="photo-stage"
        ref={frame}
        onWheel={(e) => {
          const bounds = e.currentTarget.getBoundingClientRect();
          zoom(
            Math.exp(-e.deltaY * 0.002),
            e.clientX - bounds.left - bounds.width / 2,
            e.clientY - bounds.top - bounds.height / 2,
          );
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX - x, y: e.clientY - y };
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          if (drag.current)
            move({
              x: e.clientX - drag.current.x,
              y: e.clientY - drag.current.y,
              z,
            });
        }}
      >
        <div
          style={{
            width: w * z,
            height: h * z,
            transform: `translate(${x}px,${y}px) rotate(${rotation}deg)`,
          }}
        >
          <Pixels key={raster.image!.width} source={raster} painted={finish} />
          {painted && overlay?.(0, rotation)}
        </div>
      </div>
      <div className="viewer-tools">
        <span>
          {w} × {h}
        </span>
        {error && <span role="alert">Original resolution unavailable</span>}
        <button onClick={() => move(undefined)}>Fit</button>
        <button onClick={() => move({ x: 0, y: 0, z: 1 })}>Actual size</button>
        <button aria-label="Zoom out" onClick={() => zoom(0.8)}>
          <Minus />
        </button>
        <output>{Math.round(z * 100)}%</output>
        <button aria-label="Zoom in" onClick={() => zoom(1.25)}>
          <Plus />
        </button>
        <button
          aria-label="Rotate clockwise"
          onClick={() => {
            rotate((rotation + 90) % 360);
            if (view) move({ x: 0, y: 0, z });
          }}
        >
          <RotateCw />
        </button>
      </div>
    </>
  );
}

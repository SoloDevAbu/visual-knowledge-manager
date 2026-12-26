/* global document,requestAnimationFrame,performance,WheelEvent */
// Separate profiling pass. DevTools tracing perturbs timing, so do not mix
// these samples into the uninstrumented frame distributions.
export async function profile(page, cdp) {
  const buckets = new Map();
  const receive = ({ value }) => {
    for (const { name, ph, dur } of value) {
      if (
        ph !== "X" ||
        dur === undefined ||
        ![
          "RasterTask",
          "Display::DrawAndSwap",
          "LayerTreeHostImpl::DrawLayers",
          "Paint",
          "SubmitCompositorFrame",
          "DrawFrame",
        ].includes(name)
      )
        continue;
      if (!buckets.has(name)) buckets.set(name, []);
      buckets.get(name).push(dur / 1000);
    }
  };
  cdp.on("Tracing.dataCollected", receive);
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,cc,viz",
    transferMode: "ReportEvents",
  });
  const { waiting, work } = await page.evaluate(async () => {
    const el = document.querySelector(".surface");
    const frame = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => resolve(performance.now())),
      );
    const waiting = [],
      work = [];
    await frame();
    for (let i = 0; i < 40; i++) {
      // Register immediately before the application schedules its paint.
      const start = performance.now(),
        due = frame();
      el.dispatchEvent(
        new WheelEvent("wheel", { deltaX: i % 10 < 5 ? 3 : -3, deltaY: 1 }),
      );
      const t = await due;
      await frame();
      waiting.push(t - start);
      work.push(Number(el.dataset.cost));
    }
    return { waiting, work };
  });
  const complete = new Promise((resolve) =>
    cdp.once("Tracing.tracingComplete", resolve),
  );
  await cdp.send("Tracing.end");
  await complete;
  cdp.off("Tracing.dataCollected", receive);
  buckets.set("dispatchToAnimationCallback", waiting);
  buckets.set("applicationAndSubmission", work);
  return Object.fromEntries(
    [...buckets].map(([name, a]) => {
      a.sort((a, b) => a - b);
      return [
        name,
        {
          events: a.length,
          ms: [0.5, 0.95].map(
            (p) => +a[Math.ceil(a.length * p) - 1].toFixed(3),
          ),
        },
      ];
    }),
  );
}

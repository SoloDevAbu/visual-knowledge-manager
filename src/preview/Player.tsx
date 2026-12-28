import { useEffect, useRef, useState } from "react";
import { Music, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { mediaUrl, read, type Source } from "../native/preview";
import { Pixels } from "./Photo";

function time(t: number) {
  return Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
}
export function Player({ source: s }: { source: Source }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, play] = useState(false),
    [duration, length] = useState(0),
    [position, seek] = useState(0),
    [volume, adjust] = useState(1),
    [muted, mute] = useState(false),
    [failed, fail] = useState(false);
  const audio = s.mime.startsWith("audio/");
  useEffect(() => {
    if (failed) return;
    const el = ref.current!;
    let disposed = false,
      retrying = false,
      url = "";
    async function retry() {
      if (disposed || !el.error) return;
      if (retrying || s.asset.bytes > 8 * 1024 * 1024 || el.currentTime > 0) {
        fail(true);
        return;
      }
      retrying = true;
      try {
        const parts: BlobPart[] = [];
        for (let i = 0; i < s.asset.bytes; i += 524288) {
          const chunk = await read(s, i, Math.min(524288, s.asset.bytes - i));
          if (disposed) return;
          parts.push(chunk);
        }
        url = URL.createObjectURL(new Blob(parts, { type: s.mime }));
        el.src = url;
      } catch {
        if (!disposed) fail(true);
      }
    }
    el.addEventListener("error", retry);
    if (!el.canPlayType(s.mime)) fail(true);
    else el.src = mediaUrl(s);
    return () => {
      disposed = true;
      el.removeEventListener("error", retry);
      if (url) URL.revokeObjectURL(url);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [s, failed]);
  function toggle() {
    const el = ref.current!;
    if (el.paused)
      void el.play().catch((e) => {
        if (e.name !== "AbortError" && !el.error) fail(true);
      });
    else el.pause();
  }
  if (failed)
    return (
      <p role="alert">
        Playback unavailable. Check the file or try a codec supported by this
        device.
      </p>
    );
  return (
    <>
      <div className="player">
        <video
          hidden={audio}
          playsInline
          preload="metadata"
          ref={ref}

          onClick={toggle}
          onPlay={() => play(true)}
          onPause={() => play(false)}
          onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
          onDurationChange={(e) => {
            const t = e.currentTarget.duration;
            if (Number.isFinite(t)) length(t);
          }}
        />
        {audio && (
          <div>
            {s.image ? <Pixels source={s} /> : <Music />}
            <strong>{s.asset.name}</strong>
            <small>
              {s.mime} · {time(duration)}
            </small>
          </div>
        )}
      </div>
      <div className="viewer-tools playback">
        <button
          data-play=""
          disabled={!duration}
          aria-label={playing ? "Pause" : "Play"}
          onClick={toggle}
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <span>{time(position)}</span>
        <input
          type="range"
          aria-label="Seek"
          min={0}
          max={duration}
          disabled={!duration}
          value={position}
          step={0.1}
          onChange={(e) => {
            ref.current!.currentTime = +e.target.value;
            seek(+e.target.value);
          }}
        />
        <span>{time(duration)}</span>
        <button
          aria-label={muted ? "Unmute" : "Mute"}
          onClick={() => {
            ref.current!.muted = !muted;
            mute(!muted);
          }}
        >
          {muted ? <VolumeX /> : <Volume2 />}
        </button>
        <input
          type="range"
          aria-label="Volume"
          min={0}
          max={1}
          step={0.05}
          value={volume}
          onChange={(e) => {
            ref.current!.volume = +e.target.value;
            adjust(+e.target.value);
          }}
        />
        <select
          aria-label="Playback speed"
          defaultValue="1"
          onChange={(e) => {
            ref.current!.playbackRate = +e.target.value;
          }}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
            <option value={n} key={n}>
              {n}×
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { Music, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { mediaUrl, type Source } from "../native/preview";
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
    if (!el.canPlayType(s.mime)) fail(true);
    else el.src = mediaUrl(s);
    return () => {
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [s, failed]);
  function toggle() {
    const el = ref.current!;
    if (el.paused)
      void el.play().catch((e) => {
        if (e.name !== "AbortError") fail(true);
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
          onError={() => fail(true)}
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

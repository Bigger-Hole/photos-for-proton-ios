import { MobileSheet } from "./MobileSheet";
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import type { TimelineItem } from "./contracts";
import type { MobileNodeDetails } from "./proton/organisation";
import type { MobileRuntime } from "./runtime";

import { ArrowBackIcon, CheckIcon, ContentCutIcon, CropRotateIcon, AutoFixIcon, TuneIcon, VolumeUpIcon, PlayArrowIcon, PauseIcon, UndoIcon } from "../components/icons";

const videoTools = { Trim: ContentCutIcon, Crop: CropRotateIcon, Filter: AutoFixIcon, Adjust: TuneIcon, Audio: VolumeUpIcon };
const filters = { Original: "none", "B&W": "grayscale(1)", Sepia: "sepia(1)", Vintage: "sepia(.45)", Vivid: "saturate(1.5)" };
const PhotoEditor = lazy(() => import("../components/PhotoEditor").then(module => ({ default: module.PhotoEditor })));

export type EditableOriginal = { name: string; handle: string; revision?: string };
type SaveResult = { uid: string; albumFailed?: boolean };

export function MobilePhotoEditor({ runtime, item, original, onClose, onSaved }: {
  runtime: MobileRuntime; item: TimelineItem; original: EditableOriginal;
  onClose: () => void; onSaved: (albumFailed: boolean) => void;
}) {
  const handles = useRef(new Set<string>());
  const controller = useRef(new AbortController());
  useEffect(() => () => {
    controller.current.abort();
    for (const handle of handles.current) void runtime.call("releaseImageHandle", { handle }).catch(() => {});
    handles.current.clear();
  }, [runtime]);
  return <Suspense fallback={<MobileSheet dismiss={() => onClose()}><section className="mobile-dialog" role="status">
    <p>Opening editor…</p><button onClick={onClose}>Close</button>
  </section></MobileSheet>}>
    <PhotoEditor sourceKey={item.uid} choices={["copy"]} saveFormats={["jpeg", "png"]}
      loadSource={async () => {
        if (controller.current.signal.aborted) controller.current = new AbortController();
        const signal = controller.current.signal;
        const source = await runtime.call("imageEditorSource", { handle: original.handle }) as {
          handle: string; url: string; width: number; height: number;
          captureTime?: number; camera?: string; latitude?: number; longitude?: number;
        };
        if (signal.aborted) {
          await runtime.call("releaseImageHandle", { handle: source.handle }).catch(() => {});
          signal.throwIfAborted();
        }
        handles.current.add(source.handle);
        return { dataUrl: source.url, width: source.width, height: source.height,
          captureTime: source.captureTime ?? item.captureTime, camera: source.camera ?? null,
          latitude: source.latitude ?? null, longitude: source.longitude ?? null, replaceable: false };
      }}
      saveEdit={async (imageBase64, source, options) => {
        const result = await runtime.call("savePhotoEdit", {
          uid: item.uid, name: original.name, originalHandle: original.handle, baseRevision: original.revision,
          imageBase64, format: options.format, captureTime: source.captureTime, camera: source.camera,
          latitude: source.latitude, longitude: source.longitude, mode: "copy",
        }, controller.current.signal) as SaveResult;
        return { result: result.uid, outcome: { mode: "copy", albumFailed: result.albumFailed } };
      }}
      onClose={onClose} onSaved={(_, outcome) => onSaved(outcome.albumFailed === true)} />
  </Suspense>;
}

export function MobileEditDetails({ video: originalVideo, kind, runtime, item, original, duration: originalDuration, source, onClose, onSaved }: {
  video?: HTMLVideoElement | null;
  kind: "location" | "trim"; runtime: MobileRuntime; item: TimelineItem; original: EditableOriginal;
  duration: number; source?: "drive"; onClose: () => void; onSaved: (albumFailed: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  type Clip = { start: number; end: number; file?: File };
  const [clips, setClips] = useState<Clip[]>([]);
  const [index, setIndex] = useState(0);
  const players = useRef(new Map<File, HTMLVideoElement>());
  const [importError, setImportError] = useState(false);
  const file = clips[index]?.file;
  const video = file ? players.current.get(file) : originalVideo;
  const duration = file ? video?.duration ?? 0 : originalDuration;
  const resume = useRef(false);
  useEffect(() => {
    const pool = players.current;
    return () => {
      for (const player of pool.values()) {
        player.pause();
        URL.revokeObjectURL(player.src);
        player.removeAttribute("src");
      }
      pool.clear();
    };
  }, []);
  useEffect(() => {
    for (const [key, player] of players.current) {
      if (!busy && !clips.some(c => c.file === key)) {
        URL.revokeObjectURL(player.src);
        players.current.delete(key);
      }
    }
  }, [clips, busy]);
  useEffect(() => {
    if (!video || !originalVideo || video === originalVideo) return;
    originalVideo.style.display = "none";
    originalVideo.after(video);
    return () => {
      video.remove();
      originalVideo.style.display = "";
    };
  }, [originalVideo, video]);
  const [first, setFirst] = useState(kind === "trim" ? "0" : "");
  const [second, setSecond] = useState(kind === "trim" ? String(originalDuration) : "");
  const [remove, setRemove] = useState(false);
  const [error, setError] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [loadingLocation, setLoadingLocation] = useState(kind === "location");
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    if (kind !== "location") return;
    const controller = new AbortController();
    void runtime.call("getPhotoDetails", { uid: item.uid }, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      const geo = (value as MobileNodeDetails).geo;
      if (geo) { setFirst(String(geo[0])); setSecond(String(geo[1])); }
    }).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) setLoadingLocation(false);
    });
    return () => controller.abort();
  }, [kind, runtime, item.uid]);
  useEffect(() => () => request.current?.abort(), []);
  const a = first === "" ? NaN : Number(first);
  const b = second === "" ? NaN : Number(second);
  const valid = kind === "trim"
    ? a >= 0 && b <= duration && a < b
    : remove || (Math.abs(a) <= 90 && Math.abs(b) <= 180);
  const [tool, setTool] = useState<keyof typeof videoTools>("Trim");
  const [filter, setFilter] = useState<keyof typeof filters>("Original");
  const [contrast, setContrast] = useState(1);
  const [saturation, setSaturation] = useState(1);
  const [ratio, setRatio] = useState(0);
  const [mute, setMute] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [music, setMusic] = useState<File | null>(null);
  const [gain, setGain] = useState(0.5);
  const soundtrack = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (!music) return;
    const url = URL.createObjectURL(music);
    const audio = new Audio(url);
    soundtrack.current = audio;
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
      soundtrack.current = null;
    };
  }, [music]);
  useEffect(() => {
    if (soundtrack.current) soundtrack.current.volume = gain;
  }, [gain, music]);
  const [speed, setSpeed] = useState(1);
  const timeline = clips.slice();
  timeline[index] = { ...clips[index], start: a, end: b };
  function selectClip(next: Clip[], i: number, autoplay = false) {
    video?.pause();
    const clip = next[i];
    const target = clip.file ? players.current.get(clip.file) : originalVideo;
    if (target) target.currentTime = clip.start;
    resume.current = autoplay;
    setPosition(clip.start);
    setFirst(String(clip.start));
    setSecond(String(clip.end));
    setClips(next);
    setIndex(i);
  }
  async function appendVideos(files: File[]) {
    if (!files.length) return;
    video?.pause();
    setImportError(false);
    setBusy(true);
    try {
      if (timeline.length + files.length > 32) throw Error();
      const next = [...timeline];
      for (const file of files) {
        if (!file.type.startsWith("video/")) throw Error();
        const player = document.createElement("video");
        player.className = "mobile-video";
        player.playsInline = true;
        player.preload = "metadata";
        players.current.set(file, player);
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => reject(Error()), 30000);
          player.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
          player.onerror = () => { clearTimeout(timer); reject(Error()); };
          player.src = URL.createObjectURL(file);
        });
        if (!players.current.has(file)) return;
        if (!Number.isFinite(player.duration) || player.duration <= 0) throw Error();
        next.push({ file, start: 0, end: player.duration });
      }
      selectClip(next, timeline.length);
    } catch { setImportError(true); }
    finally { setBusy(false); }
  }
  function move(offset: number) {
    const i = index + offset;
    [timeline[index], timeline[i]] = [timeline[i], timeline[index]];
    selectClip(timeline, i);
  }
  useEffect(() => {
    if (!video || kind !== "trim") return;
    const previous = video.muted, rate = video.playbackRate;
    video.pause();
    const stop = () => { soundtrack.current?.pause(); setPlaying(false); };
    video.addEventListener("pause", stop);
    return () => {
      video.pause();
      video.muted = previous;
      video.playbackRate = rate;
      video.removeEventListener("pause", stop);
    };
  }, [video, kind]);
  useEffect(() => {
    if (!video || kind !== "trim") return;
    let advanced = false;
    const check = () => {
      setPosition(video.currentTime);
      if (advanced || (video.paused && !video.ended) || (!video.ended && video.currentTime < b)) return;
      advanced = true;
      if (!timeline[index + 1]) { advanced = false; video.pause(); return; }
      selectClip(timeline, index + 1, true);
    };
    video.addEventListener("timeupdate", check);
    video.addEventListener("ended", check);
    return () => {
      video.removeEventListener("timeupdate", check);
      video.removeEventListener("ended", check);
    };
  }, [video, kind, a, b, clips, index]);
  useEffect(() => {
    if (resume.current && video) {
      resume.current = false;
      preview(video);
    }
  }, [video, index, clips]);
  useEffect(() => {
    if (!video || kind !== "trim") return;
    video.muted = mute;
    video.playbackRate = speed;
    video.style.filter = (filter === "Original" ? "" : filters[filter]) + ` contrast(${contrast}) saturate(${saturation})`;
    const crop = () => {
      const w = video.clientWidth, h = video.clientHeight;
      const scale = Math.min(w / video.videoWidth, h / video.videoHeight);
      const width = scale * video.videoWidth, height = scale * video.videoHeight;
      video.style.clipPath = ratio && width && height
        ? `inset(${(h - Math.min(height, width / ratio)) / 2}px ${(w - Math.min(width, height * ratio)) / 2}px)` : "";
    };
    const observer = new ResizeObserver(crop);
    observer.observe(video);
    video.addEventListener("loadedmetadata", crop);
    return () => {
      observer.disconnect();
      video.removeEventListener("loadedmetadata", crop);
      video.style.filter = video.style.clipPath = "";
    };
  }, [video, kind, mute, speed, filter, contrast, saturation, ratio]);
  function preview(video: HTMLVideoElement) {
        if (video.currentTime < a || video.currentTime >= b) video.currentTime = a;
        const audio = soundtrack.current;
        if (audio) {
          const elapsed = timeline.slice(0, index).reduce((total, clip) => total + clip.end - clip.start, 0);
          audio.currentTime = (elapsed + video.currentTime - a) / speed;
          void audio.play().catch(() => {});
        }
        setPlaying(true);
        void video.play().catch(() => { audio?.pause(); setPlaying(false); });
  }
  function seek(value: string, update: (value: string) => void) {
    update(value);
    if (!video || kind !== "trim") return;
    video.pause();
    setPlaying(false);
    if (value && Number(value) >= 0 && Number(value) <= duration) video.currentTime = Number(value);
  }
  const title = kind === "trim" ? "Trim video" : "Edit location";
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(false);
    try {
      if (kind === "trim") video?.pause();
      const result = await runtime.call(kind === "trim" ? "saveVideoTrim" : "saveMetadataCopy", {
        uid: item.uid, source, handle: original.handle || undefined, name: original.name, baseRevision: original.revision,
        originalCaptureTime: item.captureTime,
        ...(kind === "trim" ? { start: a, end: b, mute, ...(music ? { music, gain } : {}), videoEffects: { filter, contrast, saturation, ratio, speed, clips: timeline } } : { latitude: a, longitude: b, clearLocation: remove }),
      }, controller.signal) as SaveResult;
      if (!controller.signal.aborted) onSaved(result.albumFailed === true);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  if (kind === "trim") return <form noValidate className="mobile-trim" aria-label={title} onSubmit={event => void save(event)}>
    <header>
      <button type="button" aria-label="Cancel" disabled={busy} onClick={onClose}><ArrowBackIcon/></button>
      <button type="button" aria-label="Reset edits" disabled={busy} onClick={() => {
        setMusic(null); setGain(0.5); selectClip([{start:0,end:originalDuration}], 0); setImportError(false); setMute(false); setRatio(0);
        setContrast(1); setSaturation(1); setFilter("Original"); setSpeed(1);
      }}><UndoIcon/></button>
      <button disabled={!valid || busy} aria-label="Save a copy">{busy ? "…" : <CheckIcon/>}</button>
    </header>
    {importError && <p role="alert">Choose playable videos, up to 32 clips in total.</p>}
    {error && <p role="alert">Could not save the edited copy. Check your connection and retry.</p>}
    <div className="trim-play">
      <button type="button" aria-label={playing ? "Pause" : "Preview selection"} disabled={!video || !valid || busy} onClick={() => {
        if (!video) return;
        if (playing) { video.pause(); return; }
        preview(video);
      }}>{playing ? <PauseIcon/> : <PlayArrowIcon/>}</button>
      {position.toFixed(1)} / {duration.toFixed(1)} s
      <button type="button" disabled={busy} aria-label="Video speed" onClick={() => setSpeed(speed === 2 ? .5 : speed + .5)}>{speed}×</button>
    </div>
    <fieldset disabled={busy}>
      {tool === "Trim" && <>
        <div className="clip-strip">
          <button type="button" disabled={!valid || timeline.length >= 32} onClick={event =>
            event.currentTarget.parentElement?.querySelector("input")?.click()}>Add video</button>
          <input hidden type="file" accept="video/*" multiple aria-label="Choose videos" onChange={event => {
            void appendVideos(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}/>
          <button type="button" disabled={!valid || timeline.length >= 32 || position <= a+.05 || position >= b-.05} onClick={() => {
            timeline.splice(index,1,{...timeline[index],end:position},{...timeline[index],start:position});
            selectClip(timeline,index+1);
          }}>Split</button>
          {timeline.map((clip,i) => <button type="button" key={i} disabled={!valid} aria-pressed={i===index}
            onClick={() => selectClip(timeline,i)}>Clip {i+1} · {((clip.end-clip.start)/speed).toFixed(1)}s</button>)}
        </div>
        <label>Seek<input aria-label="Playhead" type="range" min={0} max={duration} step="any" value={position}
          onChange={event => seek(event.target.value, v => setPosition(+v))}/></label>
        <label>Start <input aria-label="Trim start" type="range" min={0} max={duration} step="any" value={first}
          onChange={event => seek(event.target.value, setFirst)}/>
          <input aria-label="Start (seconds)" type="number" step="any" value={first} onChange={event => seek(event.target.value, setFirst)}/></label>
        <label>End <input aria-label="Trim end" type="range" min={0} max={duration} step="any" value={second}
          onChange={event => seek(event.target.value, setSecond)}/>
          <input aria-label="End (seconds)" type="number" step="any" value={second} onChange={event => seek(event.target.value, setSecond)}/></label>
        {timeline.length > 1 && <div className="clip-strip">
          <button type="button" disabled={!valid || !index} onClick={() => move(-1)}>Earlier</button>
          <button type="button" disabled={!valid || index === timeline.length-1} onClick={() => move(1)}>Later</button>
          <button type="button" onClick={() => { timeline.splice(index,1); selectClip(timeline,Math.min(index,timeline.length-1)); }}>Remove</button>
        </div>}
      </>}
      {tool === "Crop" && Object.entries({"Original":0,"1:1":1,"4:3":4/3,"16:9":16/9,"9:16":9/16}).map(([name,value]) =>
        <button key={name} type="button" aria-pressed={ratio === value} onClick={() => setRatio(value)}>{name}</button>)}
      {tool === "Filter" && (Object.keys(filters) as (keyof typeof filters)[]).map(name =>
        <button key={name} type="button" aria-pressed={filter === name} onClick={() => setFilter(name)}>{name}</button>)}
      {tool === "Adjust" && <>
        <label>Contrast<input type="range" min="0" max="2" step=".01" value={contrast} onChange={event => setContrast(+event.target.value)}/>{Math.round(contrast*100)-100}</label>
        <label>Saturation<input type="range" min="0" max="2" step=".01" value={saturation} onChange={event => setSaturation(+event.target.value)}/>{Math.round(saturation*100)-100}</label>
      </>}
      {tool === "Audio" && <>
        <label><input type="checkbox" checked={mute} onChange={event => setMute(event.target.checked)}/> Mute audio</label>
        <label>Add audio<input type="file" accept="audio/*" onChange={event => {
          video?.pause();
          setMusic(event.target.files?.[0] ?? null);
          event.target.value = "";
        }}/></label>
        {music && <>
          <div className="clip-strip"><span>{music.name}</span>
            <button type="button" onClick={() => setMusic(null)}>Remove audio</button>
          </div>
          <label>Music volume<input type="range" min="0" max="1" step=".01" value={gain} onChange={event => setGain(+event.target.value)}/>{Math.round(gain*100)}%</label>
        </>}
      </>}
    </fieldset>
    <nav aria-label="Video tools">{(Object.keys(videoTools) as (keyof typeof videoTools)[]).map(name => {
      const Icon = videoTools[name];
      return <button type="button" key={name} aria-label={name} aria-pressed={tool === name} onClick={() => setTool(name)}><Icon/></button>;
    })}</nav>
  </form>;
  return <MobileSheet dismiss={() => !busy && onClose()}><form className="mobile-dialog mobile-edit-form" role="dialog" aria-modal="true" aria-label={title} onSubmit={event => void save(event)}>
    <h2>{title}</h2>
    <p>Choose a pin in Apple Maps, enter coordinates or remove the location.</p>
    <button type="button" disabled={busy || remove || loadingLocation} onClick={async () => {
      setMapError(false);
      try {
        const point = await runtime.call("pickLocation", valid ? { latitude: Number(first), longitude: Number(second) } : {}) as {latitude?: number; longitude?: number};
        if (point.latitude != null && point.longitude != null) {
          setFirst(point.latitude.toFixed(6));
          setSecond(point.longitude.toFixed(6));
        }
      } catch { setMapError(true); }
    }}>Choose on map</button>
    {mapError && <p role="alert">Map unavailable. You can still enter coordinates.</p>}
    {loadingLocation && <p role="status">Reading location…</p>}
    <label>Latitude <input type="number" step="any" value={first} disabled={busy || remove || loadingLocation} onChange={event => seek(event.target.value, setFirst)}/></label>
    <label>Longitude <input type="number" step="any" value={second} disabled={busy || remove || loadingLocation} onChange={event => seek(event.target.value, setSecond)}/></label>
    {kind === "location" && <label><input type="checkbox" checked={remove} disabled={busy} onChange={event => setRemove(event.target.checked)}/> Remove location</label>}
    {importError && <p role="alert">Choose playable videos, up to 32 clips in total.</p>}
    {error && <p role="alert">Could not save the edited copy. Check your connection and retry.</p>}
    <button disabled={!valid || busy || loadingLocation}>{busy ? "Saving…" : "Save a copy"}</button>
    <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
  </form></MobileSheet>;
}

export function MobileBulkDates({ runtime, photos, nameDates, onClose, onSaved }: {
  nameDates?: ReadonlyMap<string, number>;
  runtime: MobileRuntime; photos: TimelineItem[]; onClose: () => void; onSaved: () => void;
}) {
  const [date, setDate] = useState("");
  const [useName, setUseName] = useState(!!nameDates);
  const [shift, setShift] = useState(false);
  const [days, setDays] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, failed: 0, albumFailed: 0 });
  const [finished, setFinished] = useState(false);
  const stop = useRef(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const time = new Date(date).getTime();
  const dayCount = Number(days);
  const valid = useName || (shift ? Boolean(days) && Number.isInteger(dayCount) && Math.abs(dayCount) <= 36500 && dayCount !== 0 : Number.isFinite(time));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || request.current || finished) return;
    const controller = new AbortController();
    request.current = controller;
    setRunning(true);
    let done = 0, failed = 0, albumFailed = 0;
    for (const photo of photos) {
      if (stop.current || controller.signal.aborted) break;
      try {
        const adjusted = new Date(photo.captureTime);
        adjusted.setDate(adjusted.getDate() + dayCount);
        const result = await runtime.call("saveMetadataCopy", {
          uid: photo.uid, captureTime: useName ? nameDates!.get(photo.uid)! : shift ? adjusted.getTime() : time,
        }, controller.signal) as SaveResult;
        if (result.albumFailed) albumFailed++;
      } catch {
        failed++;
      }
      if (controller.signal.aborted) return;
      setProgress({ done: ++done, failed, albumFailed });
    }
    request.current = null;
    setRunning(false);
    setFinished(true);
    if (done > failed) onSaved();
  }
  return <MobileSheet dismiss={() => !running && onClose()}><form className="mobile-dialog mobile-edit-form" role="dialog" aria-modal="true" aria-label="Fix dates" onSubmit={event => void save(event)}>
    <h2>Fix dates</h2>
    <p>Save corrected copies of {photos.length} selected still photos. The originals stay in your library.</p>
    {nameDates && <label><input type="checkbox" checked={useName} disabled={running || finished} onChange={event => setUseName(event.target.checked)}/> Use each filename’s date</label>}
    {!useName && <>
    <label><input type="checkbox" checked={shift} disabled={running || finished} onChange={event => setShift(event.target.checked)}/> Shift dates by days</label>
    {shift ? <label>Days to add or subtract <input type="number" step="1" value={days} disabled={running || finished} onChange={event => setDays(event.target.value)}/></label>
      : <label>New date and time <input type="datetime-local" value={date} disabled={running || finished} onChange={event => setDate(event.target.value)}/></label>}
    </>}
    {(running || finished) && <p role="status">{progress.done - progress.failed} saved · {progress.failed} failed · {photos.length - progress.done} remaining{progress.albumFailed > 0 ? ` · ${progress.albumFailed} could not be added to their albums` : ""}</p>}
    {!finished && <button disabled={!valid || running}>{running ? "Saving…" : "Save corrected copies"}</button>}
    {running ? <button type="button" onClick={() => { stop.current = true; }}>Stop after current photo</button>
      : <button type="button" onClick={onClose}>{finished ? "Close" : "Cancel"}</button>}
  </form></MobileSheet>;
}

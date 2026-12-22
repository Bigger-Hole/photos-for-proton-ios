import { useEffect, useState } from "react";

type AudioTrack = { label: string; language: string; enabled: boolean };
type AudioTracks = EventTarget & ArrayLike<AudioTrack>;

export function MobileVideoTracks({ video }: { video: HTMLVideoElement | null }) {
  const [revision, setRevision] = useState(0);
  const audio = (video as (HTMLVideoElement & { audioTracks?: AudioTracks }) | null)?.audioTracks;
  const text = video?.textTracks;
  useEffect(() => {
    const update = () => setRevision(value => value + 1);
    video?.addEventListener("loadedmetadata", update);
    for (const list of [audio, text]) {
      for (const event of ["addtrack", "removetrack", "change"]) list?.addEventListener(event, update);
    }
    return () => {
      video?.removeEventListener("loadedmetadata", update);
      for (const list of [audio, text]) {
        for (const event of ["addtrack", "removetrack", "change"]) list?.removeEventListener(event, update);
      }
    };
  }, [video, audio, text]);
  const audioItems = Array.from(audio ?? []);
  const subtitles = Array.from(text ?? []).filter(track => track.kind === "subtitles" || track.kind === "captions");
  if (audioItems.length < 2 && !subtitles.length) return null;
  return <div className="mobile-track-options" data-revision={revision}>
    {audioItems.length > 1 && <label>Audio <select value={audioItems.findIndex(track => track.enabled)}
      onChange={event => {
        const selected = Number(event.target.value);
        audioItems.forEach((track, index) => { track.enabled = index === selected; });
        setRevision(value => value + 1);
      }}>
      <option value={-1} disabled>Select audio</option>
      {audioItems.map((track, index) => <option value={index} key={index}>{track.label || track.language || `Track ${index + 1}`}</option>)}
    </select></label>}
    {!!subtitles.length && <label>Subtitles <select value={subtitles.findIndex(track => track.mode === "showing")}
      onChange={event => {
        const selected = Number(event.target.value);
        subtitles.forEach((track, index) => { track.mode = index === selected ? "showing" : "disabled"; });
        setRevision(value => value + 1);
      }}>
      <option value={-1}>Off</option>
      {subtitles.map((track, index) => <option value={index} key={index}>{track.label || track.language || `Track ${index + 1}`}</option>)}
    </select></label>}
  </div>;
}

import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

type Word = { start: number; end: number; box: number[] };
type Line = { text: string; box: number[]; words?: Word[] };
type Point = { x: number; y: number };

export function photoBounds(image: HTMLImageElement) {
  const rect = image.getBoundingClientRect();
  const fit = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  const width = fit * image.naturalWidth, height = fit * image.naturalHeight;
  return { width, height, left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2 };
}

export function photoText(lines: Line[]) {
  let offset = 0;
  const words = lines.flatMap(line => {
    // Fall back to the full line when Vision cannot locate every word.
    const parts = line.words?.length === line.text.match(/\S+/gu)?.length && line.words?.length
      ? line.words : [{ start: 0, end: line.text.length, box: line.box }];
    const result = parts.map(word => ({ ...word, start: offset + word.start, end: offset + word.end }));
    offset += line.text.length + 1;
    return result;
  });
  return { text: lines.map(line => line.text).join("\n"), words };
}

export function closestWord(words: Word[], point: Point, width: number, height: number) {
  let best = -1, distance = Infinity;
  words.forEach(({box: [x,y,w,h]}, index) => {
    const d = Math.hypot(Math.max(x - point.x, 0, point.x - x - w) * width,
      Math.max(y - point.y, 0, point.y - y - h) * height);
    if (d < distance) { best = index; distance = d; }
  });
  return best;
}

export type PhotoSelection = ReturnType<typeof photoText> & { first: number; last: number };

export function MobilePhotoText({ selection, change, copy, copied, dismiss }: {
  selection: PhotoSelection;
  change: (next: PhotoSelection) => void;
  copy: (value: string) => void;
  copied: boolean;
  dismiss: () => void;
}) {
  const { words, first, last, text } = selection;
  const layer = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({width: 0, height: 0, left: 0, top: 0});
  useLayoutEffect(() => {
    const frame = layer.current!.closest(".mobile-image-frame")!;
    const image = frame.querySelector("img")!;
    const measure = () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      const rect = frame.getBoundingClientRect(), photo = photoBounds(image);
      setBounds({...photo, left: photo.left - rect.left, top: photo.top - rect.top});
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    image.addEventListener("load", measure);
    return () => { observer.disconnect(); image.removeEventListener("load", measure); };
  }, []);
  const drag = useRef<{id: number; dx: number; dy: number} | null>(null);
  const selected = text.slice(words[first].start, words[last].end);
  function handle(start: boolean) {
    const [x,y,w,h] = words[start ? first : last].box;
    const left = (start ? x : x+w) * bounds.width;
    const top = y * bounds.height;
    const height = h * bounds.height;
    function move(event: PointerEvent) {
      if (drag.current?.id !== event.pointerId) return;
      const rect = layer.current!.getBoundingClientRect();
      const index = closestWord(words, {
        x: (event.clientX - rect.left - drag.current.dx) / rect.width,
        y: (event.clientY - rect.top - drag.current.dy) / rect.height,
      }, rect.width, rect.height);
      change(start ? {...selection, first: Math.min(last,index)} : {...selection, last: Math.max(first,index)});
    }
    return <div className="mobile-text-handle" data-start={start} style={{ left, top, height }}>
      <div onPointerDown={event => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const rect = layer.current!.getBoundingClientRect();
        drag.current = {id: event.pointerId, dx: event.clientX - rect.left - left,
          dy: event.clientY - rect.top - top - height/2};
      }} onPointerMove={move} onLostPointerCapture={() => {drag.current = null;}} />
    </div>;
  }
  const low = bounds.top + words[first].box[1] * bounds.height > window.innerHeight / 2;
  return <div className="mobile-photo-text" onPointerDown={e => e.stopPropagation()}>
    <div ref={layer} style={{position: "absolute", ...bounds}}>
      {words.slice(first,last+1).map(({box: [x,y,w,h],start}) =>
        <i key={start} style={{left: x*100+"%", top: y*100+"%", width: w*100+"%", height: h*100+"%"}} />)}
      {handle(true)}{handle(false)}
    </div>
    <div className="mobile-text-menu" data-top={low} role="group" aria-label="Text in photo">
      <button onClick={() => copy(selected)}>{copied ? "Copied" : "Copy"}</button>
      <button onClick={() => change({...selection, first: 0, last: words.length-1})}>Select All</button>
      <button onClick={dismiss}>Done</button>
    </div>
  </div>;
}

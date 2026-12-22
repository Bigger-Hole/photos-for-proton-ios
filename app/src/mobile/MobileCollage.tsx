import { useCallback, useEffect, useRef } from "react";
import { Collage } from "../components/Collage";
import type { CollagePhoto } from "../lib/collageRender";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";
export function MobileCollage({
  uids,
  items,
  runtime,
  onClose,
  onSaved,
}: {
  uids: string[];
  items: TimelineItem[];
  runtime: MobileRuntime;
  onClose: () => void;
  onSaved: () => void;
}) {
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const load = useCallback(
    async (uid: string, edge: number): Promise<CollagePhoto> => {
      if (closed.current) throw new Error("Collage closed");
      const source = (await runtime.call("getCollagePhoto", {
        uid,
        maxEdge: edge,
      })) as { handle: string; url: string; width: number; height: number };
      let url: string | null = null;
      try {
        if (closed.current) throw new Error("Collage closed");
        const response = await fetch(source.url, { cache: "no-store" });
        if (!response.ok) throw new Error("Photo unavailable");
        const blob = await response.blob();
        if (closed.current) throw new Error("Collage closed");
        url = URL.createObjectURL(blob);
        const image = new Image();
        image.src = url;
        await image.decode();
        return { image, w: source.width, h: source.height };
      } finally {
        if (url) URL.revokeObjectURL(url);
        await runtime
          .call("releaseImageHandle", { handle: source.handle })
          .catch(() => {});
      }
    },
    [runtime],
  );
  const save = useCallback(
    async (imageBase64: string, name: string, kind: "drive" | "computer") => {
      const result = (await runtime.call("savePhotoEdit", {
        imageBase64,
        name,
        format: "jpeg",
        mode: "copy",
        captureTime: Date.now(),
        exportOnly: kind === "computer",
        latitude: null,
        longitude: null,
        camera: null,
      })) as { completed?: boolean };
      return kind === "drive" || result.completed === true;
    },
    [runtime],
  );
  return (
    <Collage
      uids={uids}
      candidates={items.filter((item) => !item.tags.includes(2))}
      cellSize={110}
      loadPhoto={load}
      saveResult={save}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

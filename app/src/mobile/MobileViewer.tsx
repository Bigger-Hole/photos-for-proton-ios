import {MobileDownloadProgress,formatDownloadSize,type DownloadProgress} from "./MobileDownloadProgress";
import {ArrowBackIcon,MoreHorizIcon,TuneIcon,DownloadIcon,LabelIcon,LockIcon,ShareIcon,HeartIcon,InfoIcon,TrashIcon,OfflinePinIcon,FileIcon} from "../components/icons";
import { useEffect, useRef, useState, type PointerEvent, type TouchEvent } from "react";
import { useT } from "../lib/i18n";
import { readMobilePreferences } from "./preferences";
import { MobileEditDetails, MobilePhotoEditor } from "./MobileEditTools";
import { MobileVideoTracks } from "./MobileVideoTracks";
import { MobileSharing } from "./MobileSharing";
import type { MobileNodeDetails } from "./proton/organisation";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";

type Original = {
  url: string;
  size: number;
  mime: string;
  name: string;
  handle: string;
  revision?: string;
  streaming?: boolean;
  ranged?: boolean;
};
export function MobileViewer({
  item,
  source,
  displayName,
  labels = [],
  runtime,
  onClose,
  onPrevious,
  onNext,
  onFavorite,
  onTrash,
  onRenamed,
  offline = false,
  onKeepOffline,
  onRemoveOffline,
  onLabels,
  onHide,
  onSavedEdit,
  hidden,
}: {
  item: TimelineItem;
  source?: "drive";
  displayName?: string;
  labels?: string[];
  runtime: MobileRuntime;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onFavorite?: (favorite: boolean) => Promise<void>;
  onTrash?: () => void;
  onRenamed?: (result:{uid:string;name:string}) => void;
  offline?: boolean;
  onKeepOffline?: (signal: AbortSignal) => void | Promise<void>;
  onRemoveOffline?: (signal: AbortSignal) => void | Promise<void>;
  onLabels?: () => void;
  onHide?: () => void;
  onSavedEdit?: () => void;
  hidden?: boolean;
}) {
  const [recognizedText, setRecognizedText] = useState<string | null>(null),
    [readingText, setReadingText] = useState(false),
    [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState(false),
    [exporting, setExporting] = useState(false);
  const [sharing, setSharing] = useState(false),
    [details, setDetails] = useState<MobileNodeDetails | null>(null);
  const t = useT();
  const [progress,setProgress] = useState<DownloadProgress | null>(null);
  const [original, setOriginal] = useState<Original | null>(null);
  const [videoVerified, setVideoVerified] = useState(false);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [duration, setDuration] = useState(0);
  const [edit, setEdit] = useState<"menu" | "photo" | "location" | "trim" | null>(null);
  const [saveNotice, setSaveNotice] = useState("");
  const [motionOpen, setMotionOpen] = useState(false);
  const [motion, setMotion] = useState<Original | null>(null);
  const [motionError, setMotionError] = useState(false);
  useEffect(() => {
    if (!motionOpen) return;
    const controller = new AbortController();
    let handle: string | undefined;
    const discard = () => {
      if (handle) void runtime.call("releaseImageHandle", { handle }).catch(() => {});
      handle = undefined;
    };
    void runtime.call("getLiveMotion", { uid: item.uid }, controller.signal).then(value => {
      const clip = value as Original;
      handle = clip.handle;
      if (controller.signal.aborted) discard();
      else setMotion(clip);
    }).catch(() => {
      if (!controller.signal.aborted) setMotionError(true);
    });
    return () => { controller.abort(); discard(); };
  }, [motionOpen, item.uid, runtime]);
  function stopMotion() {
    setMotionOpen(false);
    setMotionError(false);
    setMotion(null);
  }
  function savedEdit(albumFailed: boolean) {
    setEdit(null);
    setSaveNotice(albumFailed ? "Saved a copy. It could not be added to all original albums." : "Saved a copy to your library.");
    onSavedEdit?.();
  }
  const [videoNeedsFallback, setVideoNeedsFallback] = useState(false);
  const [error, setError] = useState(false);
  const [renaming,setRenaming]=useState(false),[newName,setNewName]=useState(""),[savingName,setSavingName]=useState(false),[renameError,setRenameError]=useState(false),[renameWarning,setRenameWarning]=useState(false);
  const actions=useRef<AbortController | null>(null);
  const [pendingFavorite, setPendingFavorite] = useState<boolean | null>(null);
  const [savingOffline, setSavingOffline] = useState(false);
  const [landscapeVideo, setLandscapeVideo] = useState(false);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  useEffect(() => {
    if (!landscapeVideo) return;
    const orientation = window.matchMedia?.("(orientation: landscape)");
    if (!orientation) return;
    const update = () => setVideoFullscreen(orientation.matches);
    update();
    orientation.addEventListener("change", update);
    return () => orientation.removeEventListener("change", update);
  }, [landscapeVideo]);
  const videoTouch = useRef<{ x: number; y: number } | null>(null);
  const favoriteRequest = useRef<AbortController | null>(null);
  const favorite = pendingFavorite ?? item.tags.includes(0);
  useEffect(() => {
    setPendingFavorite(null);
    return () => {
      favoriteRequest.current?.abort();
      favoriteRequest.current = null;
    };
  }, [item.uid]);

  async function toggleFavorite() {
    if (!onFavorite || favoriteRequest.current) return;
    const request = new AbortController();
    favoriteRequest.current = request;
    const next = !favorite;
    setPendingFavorite(next);
    setActionError(false);
    try {
      await onFavorite(next);
    } catch {
      if (!request.signal.aborted) setActionError(true);
    } finally {
      if (favoriteRequest.current === request) {
        favoriteRequest.current = null;
        setPendingFavorite(null);
      }
    }
  }
  const offlineAction = offline ? onRemoveOffline : onKeepOffline;
  async function toggleOffline() {
    const signal = actions.current?.signal;
    if (!offlineAction || !signal || signal.aborted || savingOffline) return;
    setSavingOffline(true);
    setActionError(false);
    try {
      await offlineAction(signal);
    } catch {
      if (!signal.aborted) setActionError(true);
    } finally {
      if (!signal.aborted) setSavingOffline(false);
    }
  }

  const showDetails=async()=>{
    const signal=actions.current?.signal;if(!signal || signal.aborted)return;
    try{const value=await runtime.call(source === "drive" ? "driveDetails" : "getPhotoDetails",{uid:item.uid},signal);if(!signal.aborted)setDetails(value as MobileNodeDetails);}
    catch{if(!signal.aborted)setActionError(true);}
  };
  const saveName=async()=>{
    if(savingName || !newName.trim())return;
    const signal=actions.current?.signal;if(!signal || signal.aborted)return;
    setSavingName(true);setRenameError(false);
    try{
      const value=await runtime.call("renamePhoto",{uid:item.uid,name:newName.trim(),hiddenAccess:hidden === true},signal) as {uid:string;name:string;offlineNamePending?:boolean};
      if(signal.aborted)return;
      if(value.uid!==item.uid || typeof value.name!=="string" || !value.name)throw new Error("Invalid rename result");
      setOriginal(old=>old?{...old,name:value.name}:old);setDetails(old=>old?{...old,name:value.name}:old);setRenaming(false);setRenameWarning(value.offlineNamePending === true);onRenamed?.(value);
    }catch{if(!signal.aborted)setRenameError(true);}
    finally{if(!signal.aborted)setSavingName(false);}
  };
  const [immersive, setImmersive] = useState(false);
  const [more, setMore] = useState(false);
  const lastTap = useRef<{ x: number; y: number; time: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [retry, setRetry] = useState<{ uid: string; sequential?: boolean }>();
  const points = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef({ distance: 1, scale: 1 });
  const swipe = useRef({ x: 0, y: 0, pinched: false });
  useEffect(() => {
    const abort = new AbortController();
    lastTap.current = null;
    points.current.clear();
    setMore(false);
    setImmersive(false);
    actions.current=abort;setRenaming(false);setRenameError(false);setSavingName(false);
    setOriginal(null);
    setVideoVerified(false);
    setVideoNeedsFallback(false);
    setLandscapeVideo(false);
    setVideoFullscreen(false);
    setSavingOffline(false);
    setProgress(null);
    let polling = false;
    const poll = async () => {
      if (polling || abort.signal.aborted) return;
      polling = true;
      try {
        const next = await runtime.call("getDownloadProgress", { uid: item.uid }, abort.signal) as DownloadProgress | null;
        if (!abort.signal.aborted) setProgress(previous =>
          previous?.downloaded === next?.downloaded &&
          previous?.total === next?.total &&
          previous?.verified === next?.verified ? previous : next);
      }
      catch { /* The original request owns error reporting. */ }
      finally {polling=false;}
    };
    const timer = setInterval(()=>void poll(),250);
    setError(false);
    setScale(1);
    setPan({ x: 0, y: 0 });
    points.current.clear();
    void runtime
      .call("getOriginal", {
        uid: item.uid,
        ...(source && { source }),
        ...(retry?.uid === item.uid && retry.sequential && { sequential: true }),
      }, abort.signal)
      .then(async (value) => {
        if (abort.signal.aborted) return;
        const next = value as Original;
        setOriginal(next);
        if (next.ranged) clearInterval(timer);
        if (next.ranged || next.streaming) {
          try {
            await runtime.call("waitForOriginal", { handle: next.handle }, abort.signal);
          } catch (error) {
            if (!next.ranged) throw error;
            if (!abort.signal.aborted) retrySequentially();
            return;
          }
          if (!next.ranged && !abort.signal.aborted) setVideoVerified(true);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(true);
      })
      .finally(() => clearInterval(timer));
    return () => {
      abort.abort();
      clearInterval(timer);
      void runtime.call("releaseOriginal").catch(() => {});
    };
  }, [item.uid, retry, runtime, source]);
  function retrySequentially() {
    setRetry(current => current?.uid === item.uid && current.sequential
      ? current
      : { uid: item.uid, sequential: true });
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    points.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.current.size === 1)
      swipe.current = { x: event.clientX, y: event.clientY, pinched: false };
    if (points.current.size === 2) {
      const [a, b] = [...points.current.values()];
      pinch.current = {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        scale,
      };
      swipe.current.pinched = true;
    }
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const before = points.current.get(event.pointerId);
    if (!before) return;
    points.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.current.size === 2) {
      const [a, b] = [...points.current.values()];
      const zoom = Math.max(
          1,
          Math.min(
            8,
            (pinch.current.scale * Math.hypot(a.x - b.x, a.y - b.y)) /
              pinch.current.distance,
          ),
        );
      setScale(zoom);
      if (zoom === 1) setPan({x: 0, y: 0});
    } else if (scale > 1)
      setPan((old) => ({
        x: old.x + event.clientX - before.x,
        y: old.y + event.clientY - before.y,
      }));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (!points.current.delete(event.pointerId)) return;
    const prior = lastTap.current;
    lastTap.current = null;
    if (points.current.size || swipe.current.pinched) return;
    const x = event.clientX - swipe.current.x;
    const y = event.clientY - swipe.current.y;
    if (Math.hypot(x, y) > 10) {
      if (scale === 1) navigateSwipe(x, y);
      return;
    }
    if (renaming) return;
    const time = performance.now();
    setImmersive(hidden => !hidden);
    if (prior && time - prior.time < 300 &&
        Math.hypot(event.clientX - prior.x, event.clientY - prior.y) < 36) {
      const rect = event.currentTarget.getBoundingClientRect();
      const zoom = scale > 1 ? 1 : 3;
      setScale(zoom);
      setPan({
        x: (rect.left + rect.width / 2 - event.clientX) * (zoom - 1),
        y: (rect.top + rect.height / 2 - event.clientY) * (zoom - 1),
      });
    } else {
      lastTap.current = { x: event.clientX, y: event.clientY, time };
    }
  };
  function navigateSwipe(x: number, y: number) {
    if (-y > 70 && -y > Math.abs(x) * 1.5) {
      void showDetails();
      return;
    }
    if (y > 70 && y > Math.abs(x) * 1.5) {
      onClose();
      return;
    }
    if (Math.abs(x) <= 70 || Math.abs(x) <= Math.abs(y) * 1.5) return;
    if (x < 0) onNext?.();
    else onPrevious?.();
  }

  function startVideoSwipe(event: TouchEvent<HTMLDivElement>) {
    const touch = event.touches[0];
    const controlsStart = event.currentTarget.getBoundingClientRect().bottom - 56;
    videoTouch.current = event.touches.length === 1 && touch.clientY < controlsStart
      ? { x: touch.clientX, y: touch.clientY }
      : null;
  }

  function endVideoSwipe(event: TouchEvent<HTMLDivElement>) {
    const start = videoTouch.current;
    videoTouch.current = null;
    const touch = event.changedTouches[0];
    if (start && touch) navigateSwipe(touch.clientX - start.x, touch.clientY - start.y);
  }

  const name = original?.name ?? displayName;
  const strip = original?.mime.startsWith("image/") && readMobilePreferences().strip;
  return (
    <section
      className="mobile-viewer" data-trimming={edit === "trim"}
      data-immersive={immersive && !error}
      onKeyDown={event => {
        if (event.key === "Escape" && more) setMore(false);
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t("mobile.viewer")}
    >
      <header className="mobile-viewer-bar">
        <button onClick={onClose} aria-label={t("common.close")}>
          <ArrowBackIcon size={20}/>
        </button>
        {renaming ? (
          <form className="mobile-inline-rename" aria-label="Rename picture" onSubmit={event => {
            event.preventDefault();
            void saveName();
          }}>
            <input aria-label="File name" autoFocus value={newName} maxLength={255} disabled={savingName} onInput={event => setNewName(event.currentTarget.value)}/>
            <button type="submit" aria-label="Save" title="Save" disabled={savingName || !newName.trim()}>✓</button>
            <button type="button" aria-label="Cancel" title="Cancel" disabled={savingName} onClick={() => setRenaming(false)}>×</button>
          </form>
        ) : source === "drive" ? (
          <span className="mobile-photo-name">{name ?? t("mobile.viewer")}</span>
        ) : (
          <button className="mobile-photo-name" disabled={!original} aria-label={original ? `Rename picture: ${original.name}` : "Picture name"} title="Rename picture" onClick={() => {
            if (!original) return;
            setNewName(original.name);
            setRenameError(false);
            setRenaming(true);
          }}>{name ?? t("mobile.viewer")}</button>
        )}
        {offline && <span className="mobile-viewer-offline" role="img" aria-label="Available offline" title="Available offline"><OfflinePinIcon size={22}/></span>}
        {scale > 1 && (
          <button
            onClick={() => {
              setScale(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            {t("mobile.resetZoom")}
          </button>
        )}
        <button aria-label="More" aria-expanded={more} onClick={() => setMore(open => !open)}>
          <MoreHorizIcon size={20}/>
        </button>
      </header>
      {renaming && renameError && <p className="mobile-error" role="alert">Could not rename this picture. Check the name and your connection, then retry.</p>}
      {!!labels.length && <ul className="mobile-viewer-labels" aria-label={t("selection.labels")}>
        {labels.map(label => <li key={label}>{label}</li>)}
      </ul>}
      {error ? (
        <div className="mobile-empty" role="alert">
          <p>{t("mobile.originalError")}</p>
          <button onClick={() => setRetry({ uid: item.uid })}>
            {t("login.retry")}
          </button>
        </div>
      ) : !original || (videoNeedsFallback && !videoVerified) ? (
        <div className="mobile-empty" role="status">
          <p>{t("mobile.downloading")}</p>
          <MobileDownloadProgress progress={progress}/>
          <button onClick={onClose}>{t("common.cancel")}</button>
        </div>
      ) : motionOpen ? (
        <div className="mobile-video-stage">
          <button className="mobile-video-toggle" onClick={stopMotion} aria-label="Close Live Photo">×</button>
          {motionError ? <p role="alert">Could not load this Live Photo’s motion clip.</p> : motion
            ? <video className="mobile-video" src={motion.url} controls autoPlay playsInline onError={() => setMotionError(true)} />
            : <p role="status">Loading Live Photo…</p>}
        </div>
      ) : original.mime.startsWith("video/") ? (
        <div className="mobile-video-stage" data-fullscreen={videoFullscreen}
          onTouchStart={startVideoSwipe} onTouchEnd={endVideoSwipe}
          onTouchCancel={() => { videoTouch.current = null; }}>
          <video
            ref={setVideo}
            key={videoNeedsFallback ? "verified" : "initial"}
            className="mobile-video"
            src={original.url}
            controls={edit !== "trim"}
            playsInline
            preload={original.ranged ? "auto" : "metadata"}
            onLoadedMetadata={event => {
              const { videoWidth, videoHeight } = event.currentTarget;
              setDuration(event.currentTarget.duration);
              const landscape = videoWidth > videoHeight;
              setLandscapeVideo(landscape);
            }}
            onError={() => {
              if (original.ranged) retrySequentially();
              else if (original.streaming && !videoNeedsFallback) setVideoNeedsFallback(true);
              else setError(true);
            }}
          />
          <MobileVideoTracks video={video} />
          {landscapeVideo && (
            <button className="mobile-video-toggle" onClick={() => setVideoFullscreen(current => !current)}
              aria-label={videoFullscreen ? "Exit full screen" : "Enter full screen"}>
              {videoFullscreen ? "×" : "⛶"}
            </button>
          )}
        </div>
      ) : (
        <div
          className="mobile-image-frame"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={(event) => points.current.delete(event.pointerId)}
        >
          <img
            draggable={false}
            src={original.url}
            alt={original.name}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            }}
            onError={() => setError(true)}
          />
        </div>
      )}
      {renameWarning && <p className="mobile-error" role="status">Renamed in Proton Drive. The saved offline name could not be updated.</p>}
      {actionError && (
        <p className="mobile-error" role="alert">
          {t("mobile.operationError")}
        </p>
      )}
      {saveNotice && <p className="mobile-feature-notice" role="status">{saveNotice}</p>}
      <div className="mobile-viewer-actions">
        {!source && <button className="mobile-viewer-share" onClick={() => setSharing(true)}><ShareIcon size={20}/><span className="mobile-sr-only">{t("mobile.share")}</span></button>}
        <div className="mobile-viewer-pill">
        {onFavorite && (
          <button
            aria-label={t(favorite ? "selection.unfavorite" : "selection.favorite")}
            aria-pressed={favorite}
            disabled={pendingFavorite !== null}
            onClick={() => void toggleFavorite()}
          >
            <HeartIcon size={20} filled={favorite} />
          </button>
        )}
        <button className="mobile-photo-info" onClick={()=>void showDetails()} aria-label={t("mobile.details")} title={t("mobile.details")}><InfoIcon size={22}/></button>
        {original && !error && onSavedEdit && !motionOpen && (original.mime.startsWith("image/") ||
          (original.mime.startsWith("video/") && Number.isFinite(duration) && duration > 0)) &&
          <button aria-label={original.mime.startsWith("video/") ? "Trim" : "Edit"} onClick={() => {
            if (original.mime.startsWith("video/")) {
              video?.pause();
              setVideoFullscreen(false);
              setEdit("trim");
            } else setEdit("menu");
          }}><TuneIcon size={20}/></button>}
        </div>
        {onTrash && <button className="mobile-viewer-trash" onClick={onTrash}><TrashIcon size={20}/><span className="mobile-sr-only">{t("selection.trash")}</span></button>}
      </div>
      {more && <>
        <button className="mobile-more-dismiss" aria-label="Dismiss menu" onClick={() => setMore(false)}/>
        <div className="mobile-viewer-more" onClick={event => {
          if ((event.target as Element).closest("button")) setMore(false);
        }}>
        <strong>{name}</strong>
        <time>{new Date(item.captureTime).toLocaleString()}</time>
        {original && !error && onSavedEdit && item.tags.includes(3) && !motionOpen &&
          <button className="mobile-text-action" onClick={() => setMotionOpen(true)}>Play Live Photo</button>}
        {original && (
          <button
            disabled={exporting}
            onClick={() => {
              setExporting(true);
              setActionError(false);
              void runtime
                .call("shareOriginal", { strip,
                  handle: original.handle,
                  name: original.name,
                  ...(original.ranged && { uid: item.uid, source }),
                }, actions.current?.signal)
                .catch(() => setActionError(true))
                .finally(() => setExporting(false));
            }}
          >
            <DownloadIcon size={20}/><span >{strip ? "Export without metadata" : t("mobile.exportOriginal")}</span>
          </button>
        )}
        {original && !original.mime.startsWith("video/") && (
          <button
            disabled={readingText}
            onClick={() => {
              setReadingText(true);
              setActionError(false);
              setCopied(false);
              void runtime
                .call("recognizeText", { handle: original.handle })
                .then((value) =>
                  setRecognizedText((value as { text: string }).text),
                )
                .catch(() => setActionError(true))
                .finally(() => setReadingText(false));
            }}
          >
            <FileIcon size={20}/><span >{t(readingText ? "mobile.readingText" : "mobile.readText")}</span>
          </button>
        )}
        {offlineAction && (
          <button onClick={() => void toggleOffline()} disabled={savingOffline} aria-busy={savingOffline}
            aria-pressed={offline} aria-label={t(offline ? "selection.offlineRemove" : "selection.offlineAdd")}>
            <OfflinePinIcon size={20} />{t(offline ? "selection.offlineRemove" : "selection.offlineAdd")}
          </button>
        )}
        {onLabels && (
          <button onClick={onLabels}><LabelIcon size={20}/><span >{t("selection.labels")}</span></button>
        )}
        {onHide && (
          <button onClick={onHide}>
            <LockIcon size={20}/><span >{t(hidden ? "mobile.unhide" : "mobile.hide")}</span>
          </button>
        )}
        </div>
      </>}
      {original && edit === "menu" && <div className="mobile-dialog-backdrop">
        <section className="mobile-dialog" role="dialog" aria-modal="true" aria-label="Edit photo">
          <button onClick={() => setEdit("photo")}>Edit photo</button>
          {/^(image\/(jpeg|png|heic|heif))$/.test(original.mime) && <button onClick={() => setEdit("location")}>Edit location</button>}
          <button onClick={() => setEdit(null)}>Cancel</button>
        </section>
      </div>}
      {original && edit === "photo" && <MobilePhotoEditor runtime={runtime} item={item} original={original}
        onClose={() => setEdit(null)} onSaved={savedEdit} />}
      {original && (edit === "location" || edit === "trim") && <MobileEditDetails kind={edit} video={video} runtime={runtime} item={item}
        original={original.ranged || (original.streaming && !videoVerified) ? { ...original, handle: "" } : original} duration={duration} source={source}
        onClose={() => setEdit(null)} onSaved={savedEdit} />}
      {details && (
        <div className="mobile-dialog-backdrop">
          <section
            className="mobile-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("mobile.details")}
          >
            <h2>{details.name}</h2>
            <p>{details.mediaType}</p>
            <p>{formatDownloadSize(details.size)}</p>
            <p>{new Date(details.captureTime).toLocaleString()}</p>
            <button onClick={() => setDetails(null)}>
              {t("common.close")}
            </button>
          </section>
        </div>
      )}
      {recognizedText !== null && (
        <div className="mobile-dialog-backdrop">
          <section
            className="mobile-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("mobile.readText")}
          >
            <h2>{t("mobile.readText")}</h2>
            <textarea
              className="mobile-recognized-text"
              readOnly
              value={recognizedText || t("mobile.noText")}
            />
            <button
              disabled={!recognizedText}
              onClick={() =>
                void runtime
                  .call("copyText", { value: recognizedText })
                  .then(() => setCopied(true))
                  .catch(() => setActionError(true))
              }
            >
              {t(copied ? "mobile.copied" : "mobile.copyText")}
            </button>
            <button onClick={() => setRecognizedText(null)}>
              {t("common.close")}
            </button>
          </section>
        </div>
      )}
      {sharing && (
        <MobileSharing
          uid={item.uid}
          runtime={runtime}
          onClose={() => setSharing(false)}
        />
      )}
    </section>
  );
}

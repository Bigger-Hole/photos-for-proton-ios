import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { MobileRuntime } from "./runtime";
import { readMobilePreferences } from "./preferences";

type Mode = "enable" | "disable" | "scan";
type Status = { enabled: boolean; pending?: number };
const Backup = createContext({
  email: "",
  enabled: false,
  busy: true,
  message: "",
  run: (_mode: Mode) => {},
});
export function CameraBackupProvider({
  runtime,
  email,
  refresh,
  children,
}: {
  runtime: MobileRuntime;
  email: string;
  refresh: () => void;
  children: ReactNode;
}) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);
  const reload = useRef(refresh);
  reload.current = refresh;
  async function run(mode: Mode) {
    if (active.current && mode === "scan") return;
    active.current?.abort();
    const job = new AbortController();
    active.current = job;
    const { signal } = job;
    setBusy(true);
    let changed = false;
    try {
      const request = async (mode: Mode | "status") =>
        (await runtime.call("cameraBackup", { mode }, signal)) as Status;
      const status = await request(mode === "scan" ? "status" : mode);
      if (signal.aborted) return;
      setEnabled(status.enabled === true);
      setMessage("");
      if (!status.enabled) return;
      setBusy(false);
      const { pending = 0 } = await request("scan");
      let remaining = pending;
      for (let i = 0; i < pending; i++) {
        if (signal.aborted) return;
        if (
          readMobilePreferences().wifi &&
          !(await runtime.call("wifiConnected", {}, signal))
        ) {
          setMessage("Waiting for Wi-Fi · " + remaining + " remaining");
          return;
        }
        setMessage("Backing up · " + remaining + " remaining");
        const result = (await runtime.call("cameraUpload", {}, signal)) as {
          status: string;
        } | null;
        if (!result) break;
        remaining--;
        changed ||= result.status === "uploaded";
      }
      if (!signal.aborted)
        setMessage(remaining ? remaining + " remaining" : "Up to date");
    } catch {
      if (!signal.aborted)
        setMessage(
          "Backup unavailable. Check Photos access, local originals and connection. Enabled backups retry automatically.",
        );
    } finally {
      if (!signal.aborted) {
        active.current = null;
        setBusy(false);
        if (changed) reload.current();
      }
    }
  }
  useEffect(() => {
    void run("scan");
    const timer = setInterval(() => void run("scan"), 60000);
    return () => {
      clearInterval(timer);
      active.current?.abort();
      active.current = null;
    };
  }, [runtime, email]);
  return (
    <Backup.Provider value={{ email, enabled, busy, message, run }}>
      {children}
    </Backup.Provider>
  );
}

export function CameraBackupSettings() {
  const { email, enabled, busy, message, run } = useContext(Backup);
  return (
    <section>
      <label className="mobile-check">
        <span>
          Automatic backup
          <small>
            Back up new photos and videos to {email || "this account"},
            including saved media. Originals retain location data. Screenshots
            and Apple Hidden items are excluded.
          </small>
        </span>
        <input
          role="switch"
          type="checkbox"
          disabled={busy}
          checked={enabled}
          onChange={(event) =>
            run(event.currentTarget.checked ? "enable" : "disable")
          }
        />
      </label>
      <small>
        iOS can queue items in the background. Open and unlock this account to
        upload. Only accessible, locally available originals created after
        enabling are included. Turning off clears the queue.
      </small>
      {message && <small role="status">{message}</small>}
    </section>
  );
}

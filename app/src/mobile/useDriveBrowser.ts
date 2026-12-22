import { useEffect, useState } from "react";
import type { DriveImportNode } from "./proton/driveImport";
import type { MobileRuntime } from "./runtime";

type Page = { items: DriveImportNode[]; token: string; done: boolean };
const empty: DriveImportNode[] = [];

export function useDriveBrowser(runtime: MobileRuntime, enabled: boolean, uid: string | undefined, revision: number) {
  const [folder, setFolder] = useState<{
    uid: string | undefined;
    revision: number;
    items: DriveImportNode[];
    failed: boolean;
  }>();

  useEffect(() => {
    setFolder(undefined);
    if (!enabled) return;
    const abort = new AbortController();
    void (async () => {
      const items: DriveImportNode[] = [];
      let token: string | undefined;
      try {
        for (;;) {
          const page = await runtime.call("driveFolder", { uid, token, scope: "browse" }, abort.signal) as Page;
          abort.signal.throwIfAborted();
          items.push(...page.items);
          if (page.done) break;
          if (page.items.length) setFolder({ uid, revision, items: [...items], failed: false });
          token = page.token;
        }
        setFolder({ uid, revision, items, failed: false });
      } catch {
        if (!abort.signal.aborted) setFolder({ uid, revision, items, failed: true });
      }
    })();
    return () => {
      abort.abort();
      void runtime.call("cancelDriveListing", { scope: "browse" }).catch(() => {});
    };
  }, [runtime, enabled, uid, revision]);

  const current = enabled && folder?.uid === uid && folder?.revision === revision ? folder : undefined;
  return { items: current?.items ?? empty, loading: enabled && !current, failed: current?.failed ?? false };
}

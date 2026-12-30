// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LangProvider } from "../lib/i18n";
import { matchesVisual } from "./MobileDiscovery";
import { MobileLibrary } from "./MobileLibrary";
import type { MobileRuntime } from "./runtime";
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emit: async () => {},
}));
vi.mock("./MobileGrid", () => ({
  MobileGrid: ({
    header, items,
    onOpen,
  }: {
    header?: React.ReactNode;
    items: { uid: string }[];
    onOpen: (index: number) => void;
  }) => (
    <div className="mobile-scroller">
      {header}
      {items.map((item, index) => (
        <button key={item.uid} onClick={() => onOpen(index)}>
          {item.uid}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("./MobileSettings", () => ({ MobileSettings: () => null }));
vi.mock("../components/TopStrip", () => ({ TopStrip: () => null }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
it("opens the avatar menu and filters favourites using actual timeline tags", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const runtime = { call: vi.fn(async () => []) } as unknown as MobileRuntime;
  try {
    await act(async () =>
      root.render(
        <LangProvider>
          <MobileLibrary
            items={[
              { uid: "favourite-photo", tags: [0], captureTime: 1 },
              { uid: "other-photo", tags: [], captureTime: 2 },
            ]}
            loading={false}
            runtime={runtime}
            email="fixture@example.test"
            onRefresh={() => {}}
            onLock={() => {}}
            onSignOut={() => {}}
            onProtectionChanged={() => {}}
          />
        </LangProvider>,
      ),
    );
    expect(host.querySelector(".mobile-photo-toolbar")).not.toBeNull();
    expect([...host.querySelectorAll("button")].some(button => button.textContent === "Slideshow")).toBe(true);
    expect(host.querySelector('input[type="search"]')).toBeNull();
    const fixtureOrder = () => Array.from(host.querySelectorAll("button"), button => button.textContent)
      .filter(label => label === "favourite-photo" || label === "other-photo");
    expect(fixtureOrder()).toEqual(["other-photo", "favourite-photo"]);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Sort"]')!.click());
    const sort = host.querySelector<HTMLSelectElement>('select[aria-label="Sort photos"]')!;
    await act(async () => {
      sort.value = "oldest";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(fixtureOrder()).toEqual(["favourite-photo", "other-photo"]);
    const menu = host.querySelector<HTMLButtonElement>('button[aria-label="Menu"]');
    if (menu) await act(async () => menu.click());
    await act(async () =>
      [...host.querySelectorAll("nav button")]
        .find((b) => b.textContent?.includes("Favorites"))!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(host.textContent).toContain("favourite-photo");
    expect(host.textContent).not.toContain("other-photo");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
it("shows only protected Hidden results after the authenticated app opens that destination", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const runtime = {
    call: vi.fn(async (method: string) =>
      method === "getHiddenPhotos"
        ? [{ uid: "hidden-photo", tags: [], captureTime: 1 }]
        : method === "collectionSyncStatus"
          ? { pending: [] }
          : [],
    ),
  } as unknown as MobileRuntime;
  try {
    await act(async () =>
      root.render(
        <LangProvider>
          <MobileLibrary
            initialRoute="hidden"
            items={[{ uid: "public-photo", tags: [], captureTime: 2 }]}
            loading={false}
            runtime={runtime}
            email="fixture@example.test"
            onRefresh={() => {}}
            onLock={() => {}}
            onSignOut={() => {}}
            onProtectionChanged={() => {}}
          />
        </LangProvider>,
      ),
    );
    expect(host.textContent).toContain("hidden-photo");
    expect(host.textContent).not.toContain("public-photo");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});


it("checks the selected photo's result and keeps its viewer open until the user closes it", async () => {
  const onRefresh = vi.fn();
  let accepted = false;
  const call = vi.fn(async (method: string) => {
    if (method === "setFavorite") return [{ uid: "fixture-photo", ok: accepted }];
    if (method === "getOriginal") return { url: "data:image/png;base64,AA==", name: "Fixture.jpg", size: 1, mime: "image/jpeg", handle: "fixture" };
    if (method === "collectionSyncStatus") return { pending: [] };
    return [];
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find(node => node.getAttribute("aria-label") === label || node.textContent?.trim() === label)!;
  try {
    await act(async () => root.render(<LangProvider><MobileLibrary
      initialRoute="favorites" items={[{ uid: "fixture-photo", tags: [0], captureTime: 1 }]}
      loading={false} runtime={{ call } as unknown as MobileRuntime} email="fixture@example.test"
      onRefresh={onRefresh} onLock={() => {}} onSignOut={() => {}} onProtectionChanged={() => {}}
    /></LangProvider>));
    await act(async () => button("fixture-photo").click());
    await act(async () => button("Remove from favorites").click());
    expect(button("Remove from favorites").getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".mobile-viewer [role=alert]")).not.toBeNull();
    accepted = true;
    await act(async () => button("Remove from favorites").click());
    expect(button("Add to favorites").getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector(".mobile-viewer")).not.toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>(".mobile-viewer-bar button")!.click());
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(call.mock.calls.filter(([method]) => method === "getOriginal")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("clears media filters and closes the toolbar when navigating to another destination", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const runtime = { call: vi.fn(async () => []) } as unknown as MobileRuntime;
  try {
    await act(async () => root.render(
      <LangProvider>
        <MobileLibrary
          items={[
            { uid: "filter-fixture-image", tags: [0], captureTime: 1 },
            { uid: "filter-fixture-video", tags: [0, 2], captureTime: 2 },
          ]}
          loading={false}
          runtime={runtime}
          email="fixture@example.test"
          onRefresh={() => {}}
          onLock={() => {}}
          onSignOut={() => {}}
          onProtectionChanged={() => {}}
        />
      </LangProvider>,
    ));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Filter"]')!.click(),
    );
    const type = host.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')!;
    await act(async () => {
      type.value = "video";
      type.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).not.toContain("filter-fixture-image");
    expect(host.textContent).toContain("filter-fixture-video");
    const menu = host.querySelector<HTMLButtonElement>('button[aria-label="Menu"]');
    if (menu) await act(async () => menu.click());
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>("nav button")]
        .find(button => button.textContent?.includes("Favorites"))!.click(),
    );
    expect(host.textContent).toContain("filter-fixture-image");
    expect(host.textContent).toContain("filter-fixture-video");
    expect(host.querySelector('.mobile-photo-toolbar [aria-expanded="true"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("opens Drive from the sidebar, browses folders and filters its media before opening the shared viewer", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const call = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "driveFolder") return {
      done: true,
      token: "page",
      items: params.uid === "folder"
        ? [
            { uid: "nested", name: "Trips", folder: true, mime: "", captureTime: 2 },
            { uid: "old", name: "Archive", folder: true, mime: "", captureTime: 1 },
            { uid: "drive-image", name: "Beach.jpg", folder: false, mime: "image/jpeg", captureTime: 1 },
            { uid: "drive-video", name: "Beach.mov", folder: false, mime: "video/quicktime", captureTime: 2 },
          ]
        : params.uid === "nested" ? [] : [{ uid: "folder", name: "Camera", folder: true, mime: "" }],
    };
    if (method === "getOriginal") return {
      handle: "drive-original", name: "Beach.mov", size: 10, mime: "video/quicktime", url: "blob:drive",
    };
    return [];
  });
  const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find(node => node.getAttribute("aria-label") === name || node.textContent?.trim() === name)!;

  try {
    await act(async () => root.render(
      <LangProvider><MobileLibrary items={[]} loading={false} runtime={{ call } as unknown as MobileRuntime}
        email="fixture@example.test" onRefresh={() => {}} onLock={() => {}}
        onSignOut={() => {}} onProtectionChanged={() => {}} /></LangProvider>,
    ));
    if (button("Menu")) await act(async () => button("Menu").click());
    await act(async () => button("Proton Drive").click());
    await act(async () => host.querySelector<HTMLButtonElement>(".mobile-drive-folders button")!.click());
    expect(host.querySelector(".mobile-drive-breadcrumbs [aria-current='location']")?.textContent?.trim()).toBe("Camera");
    const folders = () => [...host.querySelectorAll(".mobile-drive-folders button")].map(node => node.textContent?.trim());
    const media = () => [...host.querySelectorAll("button")].map(node => node.textContent).filter(name => name?.startsWith("drive-"));
    expect(folders()).toEqual(["Trips","Archive"]);
    expect(media()).toEqual(["drive-video","drive-image"]);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Sort"]')!.click());
    const sort = host.querySelector<HTMLSelectElement>('select[aria-label="Sort photos"]')!;
    await act(async () => {
      sort.value = "oldest";
      sort.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(folders()).toEqual(["Archive","Trips"]);
    expect(media()).toEqual(["drive-image","drive-video"]);
    await act(async () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(host.querySelector('select[aria-label="Sort photos"]')).toBeNull();
    await act(async () => button("Trips").click());
    const breadcrumbs = host.querySelector(".mobile-drive-breadcrumbs")!;
    expect(breadcrumbs.querySelector("[aria-current='location']")?.textContent).toBe("Trips");
    const crumb = (name: string) => [...breadcrumbs.querySelectorAll("button")]
      .find(node => node.textContent === name)!;
    await act(async () => crumb("Camera").click());
    expect(button("drive-image")).toBeDefined();
    await act(async () => crumb("Proton Drive").click());
    expect(host.querySelector(".mobile-drive-breadcrumbs")).toBeNull();
    await act(async () => button("Camera").click());
    await act(async () => button("Filter").click());
    const filter = host.querySelector<HTMLSelectElement>('select[aria-label="Media type"]')!;
    await act(async () => {
      filter.value = "video";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(button("drive-image")).toBeUndefined();
    await act(async () => button("drive-video").click());
    expect(call).toHaveBeenCalledWith("getOriginal", { uid: "drive-video", source: "drive" }, expect.any(AbortSignal));
    expect(host.querySelector(".mobile-viewer .mobile-photo-name")?.textContent).toBe("Beach.mov");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["fixdates","duplicates","library"] as const)("reviews %s against a mixed library", async initialRoute => {
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const items = ["one","two","three"].map((uid,i)=>({uid,tags:[],captureTime:i===2?0:Date.UTC(2023,5,1)}));
  let saved = "[]";
  const digests: string[] = [];
  const call = vi.fn(async (method:string, params:any) => {
    if (method==="getMetadata") return items.map(({uid},i)=>({uid,name:i===0?"IMG_20200102_120000.jpg":uid+".jpg",originalSize:i===2?200:100}));
    if (method==="getOriginalDigest") { digests.push(params.uid); return {digest:"same"}; }
    if (method==="loadVisualIndex") return saved;
    if (method==="saveVisualIndex") { saved=params.value; return; }
    if (method==="analysePreview") return {terms:params.encoded==="AA=="?["dog"]:["snow_mountain"]};
    if (method==="getThumbnails") return params.uids.map((uid:string)=>({uid,dataUrl:"data:image/jpeg;base64,"+(uid==="three"?"AQ==":"AA==")}));
    if (method==="saveMetadataCopy") return {};
    return [];
  });
  const click = async (label:string)=>act(async()=>host.querySelectorAll("button").forEach(b=>{if(b.textContent===label)b.click();}));
  const render = async()=>act(async()=>root.render(<LangProvider><MobileLibrary initialRoute={initialRoute} items={items}
      loading={false} runtime={{call,releaseThumbnails() {}} as unknown as MobileRuntime} email="fixture@example.test"
      onRefresh={vi.fn()} onLock={()=>{}} onSignOut={()=>{}} onProtectionChanged={()=>{}} /></LangProvider>));
  try {
    await render();
    if(initialRoute==="fixdates"){
      expect(host.textContent).toContain("No capture date");
      expect(host.textContent).not.toContain("two.jpg");
      await act(async()=>host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
      await click("Change date (1)");
      await click("Save corrected copies");
      expect(call).toHaveBeenCalledWith("saveMetadataCopy",{uid:"one",captureTime:new Date(2020,0,2,12).getTime()},expect.anything());
    } else if(initialRoute==="duplicates"){
      await click("Find exact duplicates");
      expect(digests.sort()).toEqual(["one","two"]);
      expect(host.textContent).toContain("Duplicate group 1");
    } else {
      if (initialRoute==="library") await act(async()=>host.querySelector<HTMLButtonElement>(".mobile-dock button:last-child")!.click());
      expect(host.textContent).toContain("Objects and scenes (Beta)");
      await click("Analyse photos");
      await act(async()=>{await vi.waitFor(()=>expect(call.mock.calls.filter(([m])=>m==="analysePreview")).toHaveLength(3));});
      if (initialRoute==="library") {
        await click("snow mountain");
        expect(host.querySelector<HTMLInputElement>("input[type=search]")?.value).toBe("snow mountain");
        const matches = () => Array.from(host.querySelectorAll(".mobile-scroller > button"), b => b.textContent).sort();
        expect(matches()).toEqual(["three"]);
        await act(async()=>root.render(null));
        await render();
        await act(async()=>host.querySelector<HTMLButtonElement>(".mobile-dock button:last-child")!.click());
        await click("Analyse photos");
        await click("dog");
        expect(matches()).toEqual(["one","two"]);
        expect(call.mock.calls.filter(([m])=>m==="analysePreview")).toHaveLength(3);
        return;
      }
    }
  } finally {await act(async()=>root.unmount());host.remove();}
});

it("matches common object and scene searches against on-device labels", () => {
  expect(matchesVisual("photos of puppies on beaches", ["dog", "beach"])).toBe(true);
  expect(matchesVisual("snow mountain", ["snow_mountain"])).toBe(true);
  expect(matchesVisual("dogs on beaches", ["beach"])).toBe(false);
});

it("opens Drive and account switching alongside the Android gallery tabs", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const runtime = { call: vi.fn(async () => []) } as unknown as MobileRuntime;
  const add = vi.fn();
  try {
    await act(async () => root.render(<LangProvider><MobileLibrary items={[]} loading={false}
      runtime={runtime} email="fixture@example.test" onRefresh={() => {}} onLock={() => {}}
      onSignOut={() => {}} onProtectionChanged={() => {}} onAddAccount={add}
      otherAccounts={<button>Second account</button>} /></LangProvider>));
    const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
    expect(host.querySelector(".mobile-header > :first-child")?.classList.contains("mobile-avatar")).toBe(true);
    expect([...host.querySelectorAll(".mobile-dock button")].map(b => b.textContent)).toEqual(["Photos", "Albums", "Search"]);
    await click('.mobile-dock button:nth-child(2)');
    const albums = host.querySelector<HTMLElement>(".mobile-page")!;
    const toolbar = ".mobile-album-toolbar";
    expect(albums.querySelector(toolbar + " input")).toBeNull();
    await click(toolbar + " button");
    expect(albums.querySelector(toolbar + " input[type=search]")).not.toBeNull();
    await click(toolbar + " button");
    expect(albums.querySelectorAll(toolbar + " button")).toHaveLength(2);
    albums.scrollTop = 240;
    await click('.mobile-dock button:nth-child(2)');
    expect(albums.scrollTop).toBe(0);
    async function swipe(dx: number, dy: number) {
      const target = host.querySelector(".mobile-page, .mobile-scroller, .mobile-empty")!;
      await act(async () => {
        target.dispatchEvent(Object.assign(new Event("touchstart", { bubbles: true }),
          { touches: [{ clientX: 160, clientY: 120 }] }));
        target.dispatchEvent(Object.assign(new Event("touchend", { bubbles: true }),
          { touches: [], changedTouches: [{ clientX: 160 + dx, clientY: 120 + dy }] }));
      });
    }
    const current = () => host.querySelector(".mobile-dock [aria-current]")?.textContent;
    await swipe(80, 160);
    expect(current()).toBe("Albums");
    await swipe(105, 10);
    expect(current()).toBe("Photos");
    await swipe(-115, 10);
    expect(current()).toBe("Albums");
    await click('.mobile-dock button:last-child');
    expect(host.querySelector('input[type="search"]')?.getAttribute('placeholder')).toContain('Search photos');
    await click('.mobile-header button:first-child');
    await click('.mobile-album-links button[data-route="drive"]');
    expect(host.querySelector("h1")?.textContent).toContain("Drive");
    await click('.mobile-avatar');
    expect(host.querySelector(".mobile-active-account p")?.textContent).toBe("fixture@example.test");
    expect(host.querySelector(".mobile-account-options")?.textContent).toContain("Second account");
    await click('footer button[title]');
    expect(add).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("adds only selected new photos from an album's actions sheet", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const items = ["existing", "new"].map(uid => ({uid, tags: [], captureTime: 1}));
  const call = vi.fn(async (method: string) => {
    if (method === "getAlbums") return [{uid:"album", name:"Dogs", photoCount:1}];
    if (method === "getAlbumOrder") return {mode:"newest", order:[]};
    if (method === "getAlbumPhotos") return items.slice(0,1);
    return [];
  });
  const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => root.render(<LangProvider><MobileLibrary items={items} loading={false}
      runtime={{call} as unknown as MobileRuntime} email="fixture@example.test" onRefresh={() => {}}
      onLock={() => {}} onSignOut={() => {}} onProtectionChanged={() => {}} /></LangProvider>));
    await click(".mobile-dock button:nth-child(2)");
    await click(".mobile-albums button");
    await click('[aria-label="More actions"]');
    await click(".mobile-album-buttons button:first-child");
    expect(host.querySelector(".mobile-add-photos .mobile-scroller")?.textContent).toBe("new");
    await click(".mobile-add-photos .mobile-scroller button");
    await click(".mobile-add-photos .mobile-primary");
    expect(call).toHaveBeenCalledWith("addPhotosToAlbum", {albumUid:"album", uids:["new"]});
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("deletes a selected trash item without refreshing the library or reloading trash", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const refresh = vi.fn();
  const call = vi.fn(async (method: string, params: any) => {
    if (method === "loadVisualIndex") return "[]";
    if (method === "listTrashed") return ["one", "two"].map(uid => ({ uid, tags: [], captureTime: 1 }));
    if (method === "deletePhotosForever") return params.uids.map((uid: string) => ({ uid, ok: true }));
    return [];
  });
  const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => root.render(<LangProvider><MobileLibrary initialRoute="trash" items={[]}
      loading={false} runtime={{call} as unknown as MobileRuntime} email="fixture@example.test"
      onRefresh={refresh} onLock={()=>{}} onSignOut={()=>{}} onProtectionChanged={()=>{}} /></LangProvider>));
    await click(".mobile-trash-grid button");
    await click(".mobile-tools button:nth-child(2)");
    await click(".mobile-confirm");
    expect(call.mock.calls.some(([name]) => name === "deletePhotosForever")).toBe(false);
    await click(".mobile-tools button:nth-child(2)");
    await click(".mobile-confirm button[type=submit]");
    expect(host.querySelector(".mobile-trash-grid")?.textContent).toBe("two");
    expect(host.querySelector(".mobile-confirm")).toBeNull();
    expect(call.mock.calls.filter(([name]) => name === "listTrashed")).toHaveLength(1);
    expect(refresh).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

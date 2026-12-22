import { expect, it } from "vitest";
import { openMobileCollections } from "./collections";
function records(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  let fail = false;
  return {
    values,
    setFail(value: boolean) {
      fail = value;
    },
    async read(name: string) {
      return values.get(name) ?? null;
    },
    async write(name: string, value: string) {
      if (fail) throw new Error("locked keychain");
      values.set(name, value);
    },
  };
}
it("commits hidden state only after encrypted native persistence succeeds", async () => {
  const store = records();
  const state = await openMobileCollections(store);
  store.setFail(true);
  await expect(state.hide("photos", ["volume~photo"], true)).rejects.toThrow();
  expect(state.isHiddenPhoto("volume~photo")).toBe(false);
  store.setFail(false);
  await state.hide("photos", ["volume~photo"], true);
  expect(state.isHiddenPhoto("volume~photo")).toBe(true);
  expect(state.pending()).toContain("hidden");
  state.close();
  expect(() => state.isHiddenPhoto("volume~photo")).toThrow();
  const reopened = await openMobileCollections(store);
  expect(reopened.isHiddenPhoto("volume~photo")).toBe(true);
  expect(reopened.pending()).toContain("hidden");
});
it("refuses unknown local schemas without replacing them with empty metadata", async () => {
  const raw = JSON.stringify({ v: 2, state: {} }),
    store = records({ labels: raw });
  await expect(openMobileCollections(store)).rejects.toThrow();
  expect(store.values.get("labels")).toBe(raw);
});
it("does not clear newer pending label edits when an older upload completes", async () => {
  const state = await openMobileCollections(records());
  await state.setPhotoLabels(["volume~photo"], ["First"]);
  const saved = state.forUpload("labels");
  await state.setPhotoLabels(["volume~photo"], ["Second"]);
  await state.markSynced("labels", saved.revision);
  expect(state.pending()).toContain("labels");
  expect(state.labels()[0].name).toBe("Second");
});

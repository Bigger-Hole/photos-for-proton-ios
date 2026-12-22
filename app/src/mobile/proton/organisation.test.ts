import { expect, it, vi } from "vitest";
import { createMobileOrganisation } from "./organisation";
async function* results() {
  yield { uid: "a", ok: true };
  yield { uid: "b", ok: false, error: new Error("denied") };
}
it("preserves partial favourite results and uses the same Proton tag as the desktop", async () => {
  const client = { updatePhotos: vi.fn((_updates: unknown) => results()) };
  const operations = createMobileOrganisation(() => ({
    client,
    signal: new AbortController().signal,
  }));
  expect(
    await operations.call("setFavorite", { uids: ["a", "b"], favorite: true }),
  ).toEqual([
    { uid: "a", ok: true },
    { uid: "b", ok: false, error: "denied" },
  ]);
  expect(client.updatePhotos.mock.calls[0][0]).toEqual([
    { nodeUid: "a", tagsToAdd: [0], tagsToRemove: [] },
    { nodeUid: "b", tagsToAdd: [0], tagsToRemove: [] },
  ]);
});
it("uses the desktop album-only deletion refusal instead of forcing deletion", async () => {
  const client = {
    deleteAlbum: vi.fn(async () => {
      throw { photosOnlyInAlbumNodeUids: ["a"] };
    }),
  };
  const operations = createMobileOrganisation(() => ({
    client,
    signal: new AbortController().signal,
  }));
  expect(await operations.call("deleteAlbum", { uid: "album" })).toEqual({
    status: "photosNotInTimeline",
    count: 1,
  });
  expect(client.deleteAlbum).toHaveBeenCalledWith("album", {});
});
it("does not perform mutations when locked or when ids are invalid", async () => {
  const mutation = vi.fn();
  const operations = createMobileOrganisation(() => {
    throw new Error("locked");
  });
  await expect(operations.call("trashPhotos", { uids: ["a"] })).rejects.toThrow(
    "locked",
  );
  expect(mutation).not.toHaveBeenCalled();
  const active = createMobileOrganisation(() => ({
    client: { trashNodes: mutation },
    signal: new AbortController().signal,
  }));
  await expect(active.call("trashPhotos", { uids: [""] })).rejects.toThrow();
  expect(mutation).not.toHaveBeenCalled();
});
it("refuses to permanently delete a selected item that has left the trash", async () => {
  const client = {
    iterateTrashedNodeUids: async function* () {
      yield "still-trashed";
    },
    deleteNodes: vi.fn(async function* () {
      yield { uid: "still-trashed", ok: true };
    }),
  };
  const operations = createMobileOrganisation(() => ({
    client,
    signal: new AbortController().signal,
  }));
  const result = await operations.call("deletePhotosForever", {
    uids: ["still-trashed", "restored"],
  });
  expect(client.deleteNodes).toHaveBeenCalledWith(
    ["still-trashed"],
    expect.any(AbortSignal),
  );
  expect(result).toContainEqual({
    uid: "restored",
    ok: false,
    error: "Item is no longer in trash",
  });
});

it("renames a photo through the SDK and rejects invalid names without a mutation",async()=>{
 const renameNode=vi.fn(async(uid:string,name:string)=>({uid,name:{ok:true,value:name}}));
 const operations=createMobileOrganisation(()=>({client:{renameNode},signal:new AbortController().signal}));
 await expect(operations.call("renamePhoto",{uid:"photo",name:" Summer.jpg "})).resolves.toEqual({uid:"photo",name:"Summer.jpg"});
 expect(renameNode).toHaveBeenCalledWith("photo","Summer.jpg");
 for(const name of ["", " ","../photo.jpg","bad\\name.jpg","bad\nname.jpg",".","..","x".repeat(256)]) await expect(operations.call("renamePhoto",{uid:"photo",name})).rejects.toThrow();
 expect(renameNode).toHaveBeenCalledTimes(1);
 renameNode.mockRejectedValueOnce(new Error("Already exists"));
 await expect(operations.call("renamePhoto",{uid:"photo",name:"Existing.jpg"})).rejects.toThrow("Already exists");
});

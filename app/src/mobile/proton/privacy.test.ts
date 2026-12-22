import { expect, it } from "vitest";
import { visibleAlbums } from "../../../../shared/proton/galleryPrivacy";
it("removes hidden albums and hidden covers while preserving the desktop album counts", () => {
  const albums = [
    { uid: "visible", coverUid: "hidden-photo", photoCount: 4 },
    { uid: "hidden-album", coverUid: null, photoCount: 3 },
  ];
  expect(
    visibleAlbums(
      albums,
      (uid) => uid === "hidden-album",
      (uid) => uid === "hidden-photo",
    ),
  ).toEqual([{ uid: "visible", coverUid: null, photoCount: 4 }]);
  expect(albums[0].coverUid).toBe("hidden-photo");
});

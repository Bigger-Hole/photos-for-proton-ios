/** Desktop album visibility policy, shared by gallery clients. Counts remain the
 * server's album counts; a hidden photo can never become an ordinary cover. */
export function visibleAlbums<
  T extends { uid: string; coverUid: string | null },
>(
  albums: T[],
  hiddenAlbum: (uid: string) => boolean,
  hiddenPhoto: (uid: string) => boolean,
): T[] {
  return albums
    .filter((album) => !hiddenAlbum(album.uid))
    .map((album) =>
      album.coverUid && hiddenPhoto(album.coverUid)
        ? { ...album, coverUid: null }
        : album,
    );
}

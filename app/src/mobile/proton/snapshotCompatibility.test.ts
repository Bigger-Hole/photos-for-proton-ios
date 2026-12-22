import { expect, it } from "vitest";
import {
  readHiddenCopy,
  writeHiddenCopy,
  readLabelCopy,
  writeLabelCopy,
  readAlbumOrderCopy,
} from "../../../../shared/proton/jsonSnapshots";
it("reads the Android/Desktop hidden and labels schemas as standard browser bytes", () => {
  const encoded = new TextEncoder().encode(
    '{"v":1,"d":"fixture","n":"Desktop","c":9,"p":[{"k":"photo","h":true,"t":8}],"a":[]}',
  );
  const hidden = readHiddenCopy(encoded);
  expect(hidden.photos).toEqual([{ key: "photo", hidden: true, changedAt: 8 }]);
  expect(writeHiddenCopy(hidden)).toEqual(encoded);
  const labels = readLabelCopy(
    new TextEncoder().encode(
      '{"v":1,"d":"fixture","n":"Desktop","c":9,"p":[{"k":"photo","l":["Café"],"t":8}],"m":[],"x":[]}',
    ),
  );
  expect(readLabelCopy(writeLabelCopy(labels))).toEqual(labels);
});
it("refuses unfamiliar hidden/label schemas and preserves the album-order newer-version signal", () => {
  expect(() =>
    readHiddenCopy(new TextEncoder().encode('{"v":2,"p":[],"a":[]}')),
  ).toThrow();
  expect(() =>
    readLabelCopy(new TextEncoder().encode('{"v":2,"p":[]}')),
  ).toThrow();
  expect(readAlbumOrderCopy(new TextEncoder().encode('{"v":2}'))).toBeNull();
});

import "@protontech/crypto/polyfill";
import { Api } from "@protontech/crypto/proxy/endpoint/api.ts";
import { CryptoProxy } from "@protontech/crypto";
import { expect, it } from "vitest";
import { createMobilePhotosService } from "./photos";

it("clears real PGP keys even if native media cleanup fails", async () => {
  Api.init({});
  const api = new Api();
  CryptoProxy.setEndpoint(api, (endpoint) => endpoint.clearKeyStore());
  const key = await api.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ name: "Fixture", email: "fixture@example.test" }],
  });
  const service = createMobilePhotosService({
    http: {
      fetch: async () => {
        throw new Error("No network in this fixture");
      },
    },
    store: {
      read: async () => null,
      write: async () => {},
      clear: async () => {},
    },
    media: {
      begin: async () => "unused",
      write: async () => {},
      finish: async () => ({ url: "unused", size: 0 }),
      discard: async () => {},
      clear: async () => {
        throw new Error("filesystem unavailable");
      },
    },
  });
  await expect(service.lock()).rejects.toThrow("filesystem unavailable");
  await expect(api.exportPublicKey({ key })).rejects.toThrow();
});

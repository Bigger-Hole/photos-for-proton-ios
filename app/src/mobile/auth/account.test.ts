import "@protontech/crypto/polyfill";
import { Api } from "@protontech/crypto/proxy/endpoint/api.ts";
import { beforeAll, describe, expect, it } from "vitest";
import { createMobileAccount, type MobileAccountApi } from "./account";

// Real PGP fixtures; only the remote account endpoints are replaced.
Api.init({});
const cryptoApi = new Api();
let userKey: string,
  addressKey: string,
  secondKey: string,
  token: string,
  publicKey: string;
beforeAll(async () => {
  const user = await cryptoApi.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ name: "Fixture", email: "fixture@example.test" }],
  });
  const address = await cryptoApi.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ name: "Primary", email: "primary@example.test" }],
  });
  const second = await cryptoApi.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ name: "Secondary", email: "secondary@example.test" }],
  });
  userKey = await cryptoApi.exportPrivateKey({
    privateKey: user,
    passphrase: "mail-key-password",
  });
  addressKey = await cryptoApi.exportPrivateKey({
    privateKey: address,
    passphrase: "address-password",
  });
  secondKey = await cryptoApi.exportPrivateKey({
    privateKey: second,
    passphrase: "mail-key-password",
  });
  token = (
    await cryptoApi.encryptMessage({
      textData: "address-password",
      encryptionKeys: user,
    })
  ).message;
  publicKey = await cryptoApi.exportPublicKey({ key: address });
});

function remote(): MobileAccountApi {
  return {
    user: async () => ({
      User: {
        ID: "fixture-account",
        Keys: [
          { ID: "bad", PrivateKey: "broken" },
          { ID: "user-key", PrivateKey: userKey },
        ],
      },
    }),
    addresses: async () => ({
      Addresses: [
        {
          ID: "secondary",
          Email: "secondary@example.test",
          Status: 1,
          Order: 2,
          Keys: [{ ID: "second-key", PrivateKey: secondKey, Primary: 1 }],
        },
        {
          ID: "inactive",
          Email: "inactive@example.test",
          Status: 0,
          Order: 0,
          Keys: [],
        },
        {
          ID: "primary",
          Email: "primary@example.test",
          Status: 1,
          Order: 1,
          Keys: [
            { ID: "broken", PrivateKey: "broken", Primary: 0 },
            {
              ID: "address-key",
              PrivateKey: addressKey,
              Token: token,
              Primary: 1,
            },
          ],
        },
      ],
    }),
    publicKeys: async () => ({ Address: { Keys: [{ PublicKey: publicKey }] } }),
  };
}

describe("mobile SDK account adapter", () => {
  it("unlocks real encrypted address tokens, orders active addresses and skips unusable keys", async () => {
    const account = await createMobileAccount(
      remote(),
      "mail-key-password",
      cryptoApi,
    );
    expect(account.accountId).toBe("fixture-account");
    const primary = await account.getOwnPrimaryAddress();
    expect(primary.email).toBe("primary@example.test");
    expect(primary.primaryKeyIndex).toBe(0);
    expect(primary.keys.map((k) => k.id)).toEqual(["address-key"]);
    expect((await account.getOwnAddresses()).map((a) => a.addressId)).toEqual([
      "primary",
      "secondary",
    ]);
    expect((await account.getOwnAddress("secondary")).email).toBe(
      "secondary@example.test",
    );
    await expect(account.getOwnAddress("absent")).rejects.toThrow();
  });
  it("fails instead of showing an empty library when user keys cannot be unlocked", async () => {
    await expect(
      createMobileAccount(remote(), "wrong-password", cryptoApi),
    ).rejects.toThrow(/account keys/i);
  });
  it("fails when no usable active address keys remain", async () => {
    await expect(
      createMobileAccount(
        { ...remote(), addresses: async () => ({ Addresses: [] }) },
        "mail-key-password",
        cryptoApi,
      ),
    ).rejects.toThrow(/address keys/i);
  });
  it("caches verification keys per address and supports explicit refresh", async () => {
    let requests = 0;
    const account = await createMobileAccount(
      {
        ...remote(),
        publicKeys: async () => {
          requests++;
          return { Address: { Keys: [{ PublicKey: publicKey }] } };
        },
      },
      "mail-key-password",
      cryptoApi,
    );
    expect(await account.hasProtonAccount("primary@example.test")).toBe(true);
    expect((await account.getPublicKeys("PRIMARY@example.test")).length).toBe(
      1,
    );
    expect(requests).toBe(1);
    await account.getPublicKeys("primary@example.test", true);
    expect(requests).toBe(2);
  });
  it("does not turn a failed key lookup into a cached no-account result", async () => {
    let requests = 0;
    const account = await createMobileAccount(
      {
        ...remote(),
        publicKeys: async () => {
          if (++requests === 1) throw new Error("network");
          return { Address: { Keys: [{ PublicKey: publicKey }] } };
        },
      },
      "mail-key-password",
      cryptoApi,
    );
    await expect(
      account.hasProtonAccount("primary@example.test"),
    ).rejects.toThrow();
    expect(await account.hasProtonAccount("primary@example.test")).toBe(true);
  });
});

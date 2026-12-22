import type { CryptoApiInterface } from "@protontech/crypto";
import type {
  ProtonDriveAccount,
  ProtonDriveAccountAddress,
} from "@protontech/drive-sdk";

export interface MobileAccountApi {
  user(): Promise<Record<string, unknown>>;
  addresses(): Promise<Record<string, unknown>>;
  publicKeys(email: string): Promise<Record<string, unknown>>;
}
type AccountCrypto = Pick<
  CryptoApiInterface,
  "importPrivateKey" | "decryptMessage" | "importPublicKey"
>;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const rows = (value: unknown) =>
  Array.isArray(value) ? value.map(object) : [];

/** Browser-fork accounts already have the key password; never collect the account password. */
export async function createMobileAccount(
  api: MobileAccountApi,
  keyPassword: string,
  crypto: AccountCrypto,
): Promise<ProtonDriveAccount & { accountId: string }> {
  const [userData, addressData] = await Promise.all([
    api.user(),
    api.addresses(),
  ]);
  const userKeys: ProtonDriveAccountAddress["keys"][number]["key"][] = [];
  for (const key of rows(object(userData.User).Keys)) {
    if (typeof key.PrivateKey !== "string") continue;
    try {
      userKeys.push(
        await crypto.importPrivateKey({
          armoredKey: key.PrivateKey,
          passphrase: keyPassword,
        }),
      );
    } catch {
      /* a rotated/obsolete key may not unlock */
    }
  }
  if (!userKeys.length) throw new Error("Could not unlock account keys");

  const addresses: ProtonDriveAccountAddress[] = [];
  const sorted = rows(addressData.Addresses)
    .filter((a) => a.Status === 1)
    .sort((a, b) => Number(a.Order ?? 0) - Number(b.Order ?? 0));
  for (const address of sorted) {
    if (typeof address.ID !== "string" || typeof address.Email !== "string")
      continue;
    const keys: ProtonDriveAccountAddress["keys"] = [];
    let primaryKeyIndex = 0;
    for (const key of rows(address.Keys)) {
      if (typeof key.ID !== "string" || typeof key.PrivateKey !== "string")
        continue;
      try {
        const passphrase =
          typeof key.Token === "string" && key.Token
            ? (
                await crypto.decryptMessage({
                  armoredMessage: key.Token,
                  decryptionKeys: userKeys,
                  format: "utf8",
                })
              ).data
            : keyPassword;
        keys.push({
          id: key.ID,
          key: await crypto.importPrivateKey({
            armoredKey: key.PrivateKey,
            passphrase,
          }),
        });
        if (key.Primary === 1) primaryKeyIndex = keys.length - 1;
      } catch {
        /* skip an individual unusable address key */
      }
    }
    if (keys.length)
      addresses.push({
        email: address.Email,
        addressId: address.ID,
        keys,
        primaryKeyIndex,
      });
  }
  if (!addresses.length) throw new Error("Could not unlock address keys");

  const publicKeys = new Map<
    string,
    Awaited<ReturnType<ProtonDriveAccount["getPublicKeys"]>>
  >();
  const getPublicKeys: ProtonDriveAccount["getPublicKeys"] = async (
    email,
    forceRefresh = false,
  ) => {
    const cacheKey = email.toLowerCase();
    if (!forceRefresh && publicKeys.has(cacheKey))
      return publicKeys.get(cacheKey)!;
    let data: Record<string, unknown>;
    try {
      data = await api.publicKeys(email);
    } catch (error) {
      if (object(error).code !== 33102) throw error;
      data = {};
    }
    const serialized = [
      ...rows(object(data.Address).Keys),
      ...rows(object(data.CatchAll).Keys),
    ]
      .map((key) => key.PublicKey)
      .filter((key): key is string => typeof key === "string" && !!key);
    const keys = await Promise.all(
      serialized.map((armoredKey) => crypto.importPublicKey({ armoredKey })),
    );
    publicKeys.set(cacheKey, keys);
    return keys;
  };
  const accountId = object(userData.User).ID;
  if (typeof accountId !== "string" || !accountId)
    throw new Error("Account identity unavailable");
  return {
    accountId,
    getOwnPrimaryAddress: async () => addresses[0],
    getOwnAddresses: async () => addresses,
    getOwnAddress: async (emailOrId) => {
      const address = addresses.find(
        (a) => a.addressId === emailOrId || a.email === emailOrId,
      );
      if (!address) throw new Error("Address unavailable");
      return address;
    },
    getPublicKeys,
    hasProtonAccount: async (email) => (await getPublicKeys(email)).length > 0,
  };
}

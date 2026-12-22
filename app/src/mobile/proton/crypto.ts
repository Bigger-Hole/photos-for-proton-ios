import "@protontech/crypto/polyfill";
import { CryptoProxy } from "@protontech/crypto";
import { CryptoWorkerPool } from "@protontech/crypto/proxy/endpoint/workerPool/genericProvider.ts";
import {
  getSrp,
  getRandomSrpVerifier,
  computeKeyPassword,
  generateKeySalt,
} from "@protontech/crypto/srp";
import { OpenPGPCryptoWithCryptoProxy } from "@protontech/drive-sdk";

let ready: Promise<void> | null = null;
export function initMobileCrypto(): Promise<void> {
  if (!ready)
    ready = (async () => {
      // A single worker keeps mobile memory bounded; Sentry and SDK telemetry stay off.
      await CryptoWorkerPool.init({ poolSize: 1, sentryLogger: null });
      CryptoProxy.setSentryLogger(null);
      CryptoProxy.setEndpoint(CryptoWorkerPool, (pool) => pool.destroy());
    })().catch((error) => {
      ready = null;
      throw error;
    });
  return ready;
}
export async function closeMobileCrypto(): Promise<void> {
  try {
    await ready;
    await CryptoProxy.releaseEndpoint();
  } finally {
    ready = null;
  }
}
export { CryptoProxy };
export const mobileOpenPGP = () =>
  new OpenPGPCryptoWithCryptoProxy(CryptoProxy);

export function mobileSrp(
  loadModulus: () => Promise<{ modulus: string; modulusId: string }>,
) {
  return {
    getSrp: async (
      version: number,
      modulus: string,
      serverEphemeral: string,
      salt: string,
      password: string,
    ) => {
      const result = await getSrp(
        {
          Version: version,
          Modulus: modulus,
          ServerEphemeral: serverEphemeral,
          Salt: salt,
          Username: "",
        },
        { username: "", password },
        version,
      );
      return {
        clientEphemeral: result.clientEphemeral,
        clientProof: result.clientProof,
        expectedServerProof: result.expectedServerProof,
      };
    },
    getSrpVerifier: async (password: string) => {
      const { modulus, modulusId } = await loadModulus();
      return {
        modulusId,
        ...(await getRandomSrpVerifier(
          { Modulus: modulus },
          { username: "", password },
        )),
      };
    },
    computeKeyPassword,
    generateKeySalt,
  };
}

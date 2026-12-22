import "@protontech/crypto/polyfill";
import {beforeAll,expect,it} from "vitest";
import {CryptoProxy,initCrypto} from "./crypto";
import {sealEnvelope,openEnvelope} from "./driveData";
import {createSnapshotEnvelope} from "../../shared/proton/envelope";
beforeAll(()=>initCrypto());
it("opens each platform's real signed multi-chunk envelope in the other codec",async()=>{
 const privateKey=await CryptoProxy.generateKey({userIDs:[{name:"Fixture",email:"fixture@example.test"}]});
 const publicKey=privateKey;
 const bytes=new TextEncoder().encode("compatible fixture snapshot ".repeat(20));
 const mobile=createSnapshotEnvelope(CryptoProxy);
 const desktop=await sealEnvelope(Buffer.from(bytes),publicKey,privateKey,64);
 const opened=await mobile.open(desktop,[privateKey],[publicKey]);expect(opened.ok).toBe(true);if(opened.ok)expect(opened.plain).toEqual(bytes);
 const portable=await mobile.seal(bytes,publicKey,privateKey,64);
 const reverse=await openEnvelope(Buffer.from(portable),[privateKey],[publicKey]);expect(reverse.ok).toBe(true);if(reverse.ok)expect(new Uint8Array(reverse.plain)).toEqual(bytes);
 const wrappedLength=new DataView(portable.buffer).getInt32(16,false);portable[20+wrappedLength+15]^=1;expect((await mobile.open(portable,[privateKey],[publicKey])).ok).toBe(false);
});

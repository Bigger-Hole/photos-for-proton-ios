import { expect, it, vi } from "vitest";
import type { MobileMedia } from "../contracts";
import { startRangePlayback } from "./rangePlayback";

it("buffers verified bytes during a blocked player write and handles a seek to EOF", async()=>{
  const chunk=256*1024, size=chunk*40+3;
  const read=vi.fn(async(offset:number,length:number)=>new Uint8Array(length).fill(offset/chunk));
  const requests=[{id:1,offset:0,length:chunk},{id:2,offset:chunk*40,length:3}];
  const abort=new AbortController();
  let resume!:()=>void;
  const paused=new Promise<void>(resolve=>{resume=resolve;});
  const written:number[]=[];
  const sink={
    beginRangedPlayback:async()=>({handle:"fixture"}),
    nextPlaybackRange:async()=>requests.shift(),
    writePlaybackRange:async(_:string,id:number,bytes:Uint8Array)=>{
      written.push(bytes[0]);
      if(id===1) await paused; else abort.abort();
    },
    discard:async()=>{},
  } as unknown as MobileMedia;
  const {completion}=await startRangePlayback(sink,"video/mp4",size,read,abort.signal);
  await new Promise(resolve=>setTimeout(resolve,10));
  const buffered=read.mock.calls.length;
  resume();
  await completion;
  expect(written).toEqual([0,40]);
  expect(buffered).toBeGreaterThan(1);
  expect(buffered).toBeLessThan(40);
  expect(read.mock.calls.every(([offset,length])=>offset+length<=size)).toBe(true);
});

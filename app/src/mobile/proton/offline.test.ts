import {expect,it} from "vitest";
import {createOfflineManager} from "./offline";
it("persists renamed offline filenames across reopening and removes their overrides with the copy",async()=>{
 const values=new Map<string,string>(),records={read:async(key:string)=>values.get(key)??null,write:async(key:string,value:string)=>{values.set(key,value);}};
 const old={uid:"photo",revision:"v1",name:"Before.jpg",mime:"image/jpeg",size:20,captureTime:1,tags:[]};let stored=[old];
 const deps={records:async()=>records,lifetime:()=>new AbortController().signal,list:async()=>stored,download:async()=>{},remove:async(uid:string)=>{stored=stored.filter(item=>item.uid!==uid);},cancelWrites:async()=>{}};
 const first=createOfflineManager(deps);await first.rename("photo","After.jpg");
 expect(old.name).toBe("Before.jpg");expect((await first.list())[0].name).toBe("After.jpg");
 await first.close();const reopened=createOfflineManager(deps);expect((await reopened.list())[0].name).toBe("After.jpg");
 await reopened.remove(["photo"]);expect(await reopened.list()).toEqual([]);expect(JSON.parse(values.get("offline-index")!).names).toEqual({});await reopened.close();
});

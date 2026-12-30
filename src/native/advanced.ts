import {isTauri,invoke} from "@tauri-apps/api/core"
import type {Shape} from "../canvas/geometry"
import type {BoardRef} from "../data/contracts"
import {previewCards} from "../data/preview"
// The native rollout waits for the ordered migration following PR #13.
export const advancedEnabled=typeof window!=="undefined"&&(!isTauri() || (window as Window & {__VKM_ADVANCED_TEST__?:boolean}).__VKM_ADVANCED_TEST__===true)
export async function overview(target:BoardRef,frames:boolean){
 if(!isTauri()){
 const results:Shape[]=[]
 for(const p of previewCards.get(target.board)?.values()??[]){
 if(frames?!p.org?.kind:p.org?.hidden)continue
 results.push(p)
 if(frames&&results.length>100)throw Error("Show at most 100 containers per board.");if(results.length===5000)break
 }
 return results
 }
 const results:Shape[]=[]
 let after=""
 do{
 const page=await invoke<Shape[]>("overview",{target,frames,after})
 results.push(...page)
 if(frames&&results.length>100)throw Error("Show at most 100 containers per board.");if(page.length<100)break
 after=page[99]!.id
 }while(results.length<5000)
 return results
}

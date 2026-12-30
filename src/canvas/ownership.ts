import type {Shape} from "./geometry"
import {newId} from "../data/storage"

// Remap placement keys and legacy cluster tokens independently from item identity.
export function copyKeys(rows: Shape[]){
 const ids=new Map(rows.map(p=>[p.id,newId()]))
 function key(id:string){
 if(!ids.has(id))ids.set(id,newId())
 return ids.get(id)!
 }
 return (p:Shape)=>{
 const org=p.org&&{...p.org,inner:p.org.inner&&key(p.org.inner),path:p.org.path?.map(id=>{
 if(!ids.has(id))throw Error("Copy the whole container.")
 return key(id)
 })}
 return {id:key(p.id),cluster:p.cluster?key(p.cluster):null,org}
 }
}

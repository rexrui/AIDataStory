import {topicLayout} from '/discovery-atlas.mjs';

// Only used by cached pre-migration clients. No records are generated here.
export function buildCatalog(){
 return {themes:['knowledge','content','office','marketing','finance'].map((id,slot)=>({id,slot,...topicLayout(slot)}))};
}
export const links=[];

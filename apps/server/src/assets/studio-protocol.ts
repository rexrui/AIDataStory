import {documentKeys} from '../../../web/studio-document.mjs';
import type {Redactions} from './extract-review.js';
import type {AssetType,Content,fields} from './model.js';
export type Values=Partial<Record<keyof typeof fields,string>>;
export type Evidence={source:string;page:number;quote:string;field:keyof typeof fields};
export type Source={id:string;name:string;pages:{page:number;text:string}[];warnings:string[];withheld?:boolean;kind:'file'|'text'|'image'|'asset';assetId?:string;version?:number};
export type Input={withheldImage:true}|{filename:string;data:string}|{text:string}|{assetId:string;version:number};
export type Target={summary?:string;updated?:string;id:string;title:string;type:AssetType;version:number};
export type Snapshot=Target&{content:Content;bodyLocked?:boolean;files?:number;status?:'draft'|'private'};
export type Draft={manual?:string[];type:AssetType;values:Values;evidence:Evidence[]};
export type Plan={action:'create'|'update'|'edit'|'answer'|'search'|'clarify';type?:AssetType;query?:string;message?:string};
type PageRef={source:string;page:number};
export type AnswerCheck={text:string;refs:PageRef[];calculated:boolean};
export type Result={
 plan:Plan;draft?:Draft;message:string;suggestions:string[];local:boolean;
 answerPages?:PageRef[];partial?:boolean;check?:AnswerCheck;
};
type ModelStage='plan'|'draft'|'answer'|'vision';
type ModelCall={stage:ModelStage;standard:boolean;parsed?:boolean;used?:boolean};
export type Activity={request?:string;calls:ModelCall[];lookup?:string};
export type Remote={calls?:ModelCall[];phase?:(stage:'plan'|'draft'|'answer')=>void;imageAllowed?:boolean;signal:AbortSignal;send?:(body:unknown,stage:ModelStage)=>Promise<Response>;delta:(text:string)=>Promise<void>};
// Computed by the session, never taken from the browser or forwarded as opaque IDs.
export type Planning={purposeOnly?:boolean;addedSourceIds?:string[];text:string;sources:Source[];previous?:Draft;target?:Draft;type?:AssetType;action?:Plan['action'];history:{user:string;assistant:string}[]};
export class StudioError extends Error{
 constructor(readonly status:number,message:string,readonly confirmation?:string){super(message);}
}

export function learnDraft(mask:Redactions,type:AssetType,values:Values){
 const ordered=Object.fromEntries(documentKeys(type,values).map(k=>[k,values[k as keyof Values]??'']));
 mask.learnFields(ordered);
}

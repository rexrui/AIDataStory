export function dialogIntent(raw:string):'model'|'usage'|'ack'|'topic'|'pause'|'source'|'hello'|'identity'|'resume'|'filter'|'more'|'search'|'follow'|undefined;
export function inlineCommand(text:string):{kind:string;body:string}|undefined;
export function summaryOperation(text:string):string|undefined;
export function summaryEdit(text:string):boolean;
export function freshAttachment(text:string):boolean;
export function explicitCreation(text:string):boolean;
export function topicCommand(text:string):{name:string;kind?:string;purpose?:string}|undefined;

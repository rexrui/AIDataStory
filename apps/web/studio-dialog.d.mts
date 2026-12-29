export function dialogIntent(raw:string):'pause'|'source'|'hello'|'identity'|'resume'|'filter'|'more'|'search'|'follow'|undefined;
export function inlineCommand(text:string):{kind:string;body:string}|undefined;

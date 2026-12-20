export const MiB=1024*1024;
export const maxFileBytes=100*MiB;
export const smallFileBytes=5*MiB;

// Keep one large buffer in flight across the editor, fallback form and Office preview.
let occupied=false;
export function reserveTransfer(size:number){
 if(size>=0&&size<=smallFileBytes)return ()=>{};
 if(occupied)throw Object.assign(new Error('Transfer busy'),{statusCode:429});
 occupied=true;
 return ()=>{occupied=false;};
}

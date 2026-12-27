// A turn may narrow the account grant, never broaden it. Check the whole
// instruction so a late veto wins even across sentences and pasted newlines.
export function refusesRemote(text){
 const value=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 // Treat location words independently of verbs and word order. A mixed
 // local/remote request needs clarification before any remote processing.
 if(/本地|本机|站内|离线|当前设备|此设备|设备端|内网|不出端|端侧|local(?:ly)?only|onlylocal|offline|ondevice/i.test(value))return true;
 if(/(?:don['’]?t|donot|never)(?:send|share|upload|transmit|disclose)|noexternal/i.test(value))return true;
 const negative=/不|禁止|严禁|拒绝|取消|别|勿|切忌|无权|未授权|不得|避免|无需/.test(value);
 return negative&&/发|传|联网|调用|共享|分享|泄露|提供给|交给|交由|出站|出网|远程|云端|第三方|外部|模型|方舟|火山|AI/i.test(value);
}

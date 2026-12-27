// A turn may narrow the account grant, never broaden it. Check the whole
// instruction so a late veto wins even across sentences and pasted newlines.
export function refusesRemote(text){
 const value=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 if(/(?:只|仅)(?:能|限|允许|需)?(?:在|用|使用)?(?:本地|本机|站内|离线)|离线处理|localonly|don['’]?t(?:send|share|upload)|donot(?:send|share|upload)|noexternal/i.test(value))return true;
 const negative=/不|禁止|严禁|拒绝|取消|别|勿|切忌|无权|未授权|不得|避免|无需/.test(value);
 return negative&&/发|传|联网|调用|共享|分享|泄露|提供给|交给|交由|出站|出网|远程|云端|第三方|外部|模型|方舟|火山|AI/i.test(value);
}

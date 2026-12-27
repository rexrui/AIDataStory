// Permission is checked locally before any planner, vision or generation call.
// An explicit correction is not a disclosure instruction. Never remove the
// remainder of the line: a simultaneous veto always wins.
export function refusesRemote(text){
 const value=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 if(/本地|本机|站内|离线|当前设备|此设备|设备端|内网|不出端|端侧|local(?:ly)?only|onlylocal|offline|ondevice/i.test(value))return true;
 if(/(?:don['’]?t|donot|never)(?:send|share|upload|transmit|disclose)|noexternal|(?:stop|disable|block|cancel|prevent)(?:external|remote|cloud|upload|send|sharing|transmit|ai)/i.test(value))return true;
 const denial=/不|禁止|停止|暂停|终止|停用|禁用|关闭|关掉|关停|停掉|撤销|撤回|屏蔽|阻止|严禁|拒绝|取消|别|勿|切忌|无权|未授权|不得|避免|无需|莫/;
 // Keep the broad transfer veto, but do not let AI App as an asset
 // category turn “不对，我要沉淀为 AI App 资产” into a privacy decision.
 const request=value.replace(/(?:这里|本应用|这个应用|该应用|此功能|本工具|系统)不会(?:直接|主动|自动)?发(?:消息|短信|通知)(?=[。,.!！;；]|$)/g,'')
   .replace(/^(?:不对|不正确|不是这个意思|理解错了|错了)[,。!、]*/,'')
   .replace(/AI(?:[_.-]?App|应用)(?:资产)?/gi,'');
 return denial.test(request)&&/发|传|联网|调用|共享|分享|泄露|提供给|交给|交由|出站|出网|远程|云端|第三方|外部|模型|方舟|火山|AI|上云|出境|出域|给外人/i.test(request);
}

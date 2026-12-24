// Private, local-only TOS relay. Never expose bucket credentials to the editor.
const http = require('node:http')
const {TosClient, ACLType} = require('@volcengine/tos-sdk')
const {ADS_TOS_BUCKET:bucket,ADS_TOS_ENDPOINT:endpoint,ADS_TOS_REGION:region,
  ADS_TOS_ACCESS_KEY:accessKeyId,ADS_TOS_SECRET_KEY:accessKeySecret}=process.env
const client=new TosClient({region,endpoint,accessKeyId,accessKeySecret,secure:true,maxRetryCount:0})
const socket='/run/remix-relay/clip.sock'
const fs=require('node:fs')
fs.rmSync(socket,{force:true})
http.createServer(async (req,res)=>{
  const id=req.url.slice(1)
  if(!/^[a-f0-9]{32}$/.test(id))return res.writeHead(400).end()
  const key='assets/video-remix/skill/temp/'+id+'.mp4'
  const remove=()=>client.deleteObject({bucket,key})
  try{
    if(req.method==='DELETE'){
      await remove()
      return res.writeHead(204).end()
    }
    const size=Number(req.headers['content-length'])
    if(req.method!=='PUT'||!(size>0&&size<=200000000))return res.writeHead(400).end()
    await client.putObject({bucket,key,body:req,contentLength:size,acl:ACLType.ACLPrivate,contentType:'video/mp4'})
    res.end(client.getPreSignedUrl({bucket,key,expires:1800}))
  }catch{
    console.error('TOS transfer failed',req.method)
    res.writeHead(502).end()
  }
}).listen(socket,()=>fs.chmodSync(socket,0o660))

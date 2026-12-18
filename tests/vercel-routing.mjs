import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const work=mkdtempSync(join(tmpdir(),'skillbridge-vercel-routing-'));
process.env.DATABASE_PATH=join(work,'routing.sqlite');
process.env.SESSION_SECRET='vercel-routing-test-secret-at-least-32-bytes';
process.env.PUBLIC_ORIGIN='https://skillbridge.example';
const { default: handler }=await import('../api/index.js');
const { db }=await import('../server.js');

function invoke(url,{method='GET',origin}={}){
  const req=Readable.from([]);req.url=url;req.method=method;req.headers={host:'skillbridge.example',...(origin?{origin}:{})};
  const headers={};let statusCode,body;
  const res={headersSent:false,setHeader(k,v){headers[k]=v;},writeHead(code,values={}){statusCode=code;Object.assign(headers,values);this.headersSent=true;},end(data){body=data;}};
  return handler(req,res).then(()=>({statusCode,headers,body:String(body||'')}));
}
try{
  const health=await invoke('/api/index?__path=%2Fapi%2Fhealth');
  assert.equal(health.statusCode,200);assert.equal(JSON.parse(health.body).status,'ok');
  console.log('PASS Vercel rewrite restores the original API route');
  const preflight=await invoke('/api/index?__path=%2Fapi%2Fhealth',{method:'OPTIONS',origin:'https://skillbridge.example'});
  assert.equal(preflight.statusCode,204);assert.equal(preflight.headers['access-control-allow-origin'],'https://skillbridge.example');
  console.log('PASS Vercel API preflight and configured-origin CORS');
}finally{await db.close();rmSync(work,{recursive:true,force:true});}

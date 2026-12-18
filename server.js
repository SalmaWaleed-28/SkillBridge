import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { lookup } from 'node:dns/promises';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname, resolve, extname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { createDatabase, configuredDatabaseUrl } from './src/db/index.js';
import bcrypt from 'bcryptjs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { migratePostgres } from './src/db/migrations.js';
import { del as deleteBlob, get as getBlob, head as headBlob } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { Readable } from 'node:stream';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = resolve(process.env.DATABASE_PATH || './data/skillbridge.sqlite');
const UPLOAD_DIR = resolve(process.env.UPLOAD_DIR || './private_uploads');
const SESSION_MS = 30 * 60 * 1000;
const COOKIE = 'sb_session';
const MAX_CV_BYTES=5*1024*1024;
function validateEnvironment(){
 if(process.env.VERCEL){const missing=[];if(!configuredDatabaseUrl())missing.push('DATABASE_URL or a configured SkillBridge Neon connection');if(!process.env.SESSION_SECRET||Buffer.byteLength(process.env.SESSION_SECRET)<32)missing.push('SESSION_SECRET (at least 32 bytes)');if(!process.env.BLOB_READ_WRITE_TOKEN)missing.push('BLOB_READ_WRITE_TOKEN');if(process.env.VERCEL_ENV==='production'&&(!process.env.PUBLIC_ORIGIN||!/^https:\/\//.test(process.env.PUBLIC_ORIGIN)))missing.push('PUBLIC_ORIGIN (HTTPS origin)');if(process.env.PUBLIC_ORIGIN&&!/^https:\/\//.test(process.env.PUBLIC_ORIGIN))missing.push('PUBLIC_ORIGIN must use HTTPS');if(missing.length)throw new Error(`Missing required Vercel environment variables: ${missing.join(', ')}`);}
 for(const [email,password,label]of [[process.env.BOOTSTRAP_ADMIN_EMAIL,process.env.BOOTSTRAP_ADMIN_PASSWORD,'administrator'],[process.env.BOOTSTRAP_ADVISOR_EMAIL,process.env.BOOTSTRAP_ADVISOR_PASSWORD,'advisor']])if(Boolean(email)!==Boolean(password))throw new Error(`Set both bootstrap ${label} email and password, or leave both empty.`);
}
validateEnvironment();
const sessionSecret=process.env.SESSION_SECRET||(process.env.NODE_ENV==='production'?'':'local-only-session-secret-not-for-deployment');
const db = await createDatabase();
if (db.dialect === 'sqlite') {
 let schemaVersion=(await (await db.prepare('PRAGMA user_version').get())).user_version;
 for(const [version,file] of [[1,'001_initial.sql'],[2,'002_password_reset_tokens.sql'],[3,'003_cv_documents.sql']])if(schemaVersion<version){
  await db.transaction(async()=>{await db.exec(await readFile(resolve(ROOT,'migrations',file),'utf8'));await db.exec(`PRAGMA user_version=${version}`);});
  schemaVersion=version;
 }
}

const seedRoles = [
 {name:'Frontend Developer', description:'Build accessible, responsive web experiences.', skills:[['JavaScript',4,5],['HTML',4,4],['CSS',4,4],['React',3,4],['Git',3,2]]},
 {name:'Backend Developer', description:'Design reliable services, APIs and data layers.', skills:[['JavaScript',3,3],['Node.js',4,5],['SQL',4,5],['API Design',4,4],['Git',3,2]]},
 {name:'Data Analyst', description:'Turn structured data into useful decisions.', skills:[['SQL',4,5],['Python',3,4],['Data Visualization',4,4],['Statistics',3,4],['Excel',4,3]]},
 {name:'UX/UI Designer', description:'Research, design and validate clear digital products.', skills:[['Figma',4,5],['User Research',4,4],['Prototyping',4,4],['Accessibility',3,3],['Visual Design',4,3]]}
];
const skillCatalog = {
 'JavaScript':['JS','ECMAScript'], 'HTML':['HTML5'], 'CSS':['CSS3','Cascading Style Sheets'],
 'React':['React.js','ReactJS'], 'Git':['GitHub'], 'Node.js':['Node','NodeJS'], 'SQL':['Structured Query Language'],
 'API Design':['REST','REST API','RESTful APIs'], 'Python':['Python3','Py'], 'Data Visualization':['Data Viz','Data Visualisation'],
 'Statistics':['Statistical Analysis'], 'Excel':['Microsoft Excel','Spreadsheets'], 'Figma':['FigJam'],
 'User Research':['UX Research'], 'Prototyping':['Wireframing'], 'Accessibility':['a11y','WCAG'], 'Visual Design':['UI Design']
};
async function seed() {
 const skills = new Map();
 for (const [name, syns] of Object.entries(skillCatalog)) {
  await db.prepare('INSERT INTO skills(name) VALUES(?) ON CONFLICT DO NOTHING').run(name);
  const id = (await db.prepare('SELECT id FROM skills WHERE name=?').get(name)).id; skills.set(name,id);
  for (const s of syns) await db.prepare('INSERT INTO synonyms(skill_id,value) VALUES(?,?) ON CONFLICT DO NOTHING').run(id,s);
 }
 for (const r of seedRoles) {
  await db.prepare('INSERT INTO roles(name,description) VALUES(?,?) ON CONFLICT DO NOTHING').run(r.name,r.description);
  const roleId = (await db.prepare('SELECT id FROM roles WHERE name=?').get(r.name)).id;
  for (const [n,l,w] of r.skills) await db.prepare('INSERT INTO role_skills(role_id,skill_id,required_level,weight) VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(roleId,skills.get(n),l,w);
 }
 const resources = {
 'JavaScript':[['JavaScript Guide','https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide','Course'],['JavaScript Algorithms','https://www.freecodecamp.org/learn/javascript-algorithms-and-data-structures-v8/','Course'],['JavaScript.info','https://javascript.info/','Guide']],
 'HTML':[['HTML basics','https://developer.mozilla.org/en-US/docs/Learn/Getting_started_with_the_web/HTML_basics','Guide'],['HTML tutorial','https://www.w3schools.com/html/','Course'],['Build a portfolio page','https://www.freecodecamp.org/learn/2022/responsive-web-design/','Project']],
 'CSS':[['CSS basics','https://developer.mozilla.org/en-US/docs/Learn/Getting_started_with_the_web/CSS_basics','Guide'],['CSS layout','https://web.dev/learn/css/','Course'],['Responsive design','https://www.freecodecamp.org/learn/2022/responsive-web-design/','Project']],
 'React':[['React Learn','https://react.dev/learn','Course'],['React tutorial','https://www.freecodecamp.org/learn/front-end-development-libraries/','Course'],['Build a task tracker','https://react.dev/learn/tutorial-tic-tac-toe','Project']],
 'Git':[['Git book','https://git-scm.com/book/en/v2','Guide'],['GitHub Skills','https://skills.github.com/','Course'],['Version a project','https://docs.github.com/en/get-started/quickstart','Project']],
 'Node.js':[['Node.js Learn','https://nodejs.org/en/learn','Guide'],['Node.js intro','https://www.freecodecamp.org/learn/back-end-development-and-apis/','Course'],['Build a REST API','https://developer.mozilla.org/en-US/docs/Learn/Server-side/Express_Nodejs','Project']],
 'SQL':[['SQLBolt lessons','https://sqlbolt.com/','Course'],['PostgreSQL tutorial','https://www.postgresql.org/docs/current/tutorial.html','Guide'],['Query a sample dataset','https://www.kaggle.com/learn/intro-to-sql','Project']],
 'API Design':[['REST API tutorial','https://restfulapi.net/','Guide'],['MDN HTTP overview','https://developer.mozilla.org/en-US/docs/Web/HTTP/Overview','Guide'],['OpenAPI learning','https://learn.openapis.org/','Course']],
 'Python':[['Python tutorial','https://docs.python.org/3/tutorial/','Guide'],['Python course','https://www.freecodecamp.org/learn/scientific-computing-with-python/','Course'],['Automate a task','https://automatetheboringstuff.com/','Project']],
 'Data Visualization':[['Tableau free training','https://www.tableau.com/learn/training','Course'],['Data visualization guide','https://www.data-to-viz.com/','Guide'],['Build a chart story','https://observablehq.com/@observablehq/plot-gallery','Project']],
 'Statistics':[['Khan Academy statistics','https://www.khanacademy.org/math/statistics-probability','Course'],['OpenIntro statistics','https://www.openintro.org/book/os/','Guide'],['Analyze a dataset','https://www.kaggle.com/learn/intro-to-machine-learning','Project']],
 'Excel':[['Microsoft Excel help','https://support.microsoft.com/excel','Guide'],['Excel training','https://learn.microsoft.com/en-us/training/browse/?products=excel','Course'],['Create a pivot report','https://support.microsoft.com/office/create-a-pivottable-to-analyze-worksheet-data-a9a84538-bfe9-40a9-a8e9-f99134456576','Project']],
 'Figma':[['Figma Learn','https://help.figma.com/hc/en-us/categories/360002051613-Learn-design','Course'],['Figma prototyping','https://www.figma.com/prototyping/','Guide'],['Prototype an app flow','https://help.figma.com/hc/en-us/articles/360040314193-Guide-to-prototyping-in-Figma','Project']],
 'User Research':[['Nielsen Norman Group research','https://www.nngroup.com/articles/which-ux-research-methods/','Guide'],['Usability testing','https://www.nngroup.com/articles/usability-testing-101/','Course'],['Run five user interviews','https://www.nngroup.com/articles/user-interviews/','Project']],
 'Prototyping':[['Figma prototyping','https://help.figma.com/hc/en-us/articles/360040314193-Guide-to-prototyping-in-Figma','Course'],['Wireflows for app flows','https://www.nngroup.com/articles/wireflows/','Guide'],['Prototype and wireframe','https://www.figma.com/resource-library/prototype-and-wireframe/','Project']],
 'Accessibility':[['W3C accessibility fundamentals','https://www.w3.org/WAI/fundamentals/','Guide'],['WebAIM tutorials','https://webaim.org/intro/','Course'],['Audit a web page','https://developer.chrome.com/docs/lighthouse/accessibility/','Project']],
 'Visual Design':[['Material Design foundations','https://m3.material.io/foundations','Guide'],['Design systems course','https://www.figma.com/resource-library/design-systems/','Course'],['Create a visual style tile','https://www.nngroup.com/articles/design-systems-101/','Project']]
 };
 const ins = db.prepare('INSERT INTO resources(skill_id,title,url,type) VALUES(?,?,?,?)');
 for (const [n,rs] of Object.entries(resources)) {
  const id=skills.get(n); if ((await db.prepare('SELECT COUNT(*) c FROM resources WHERE skill_id=?').get(id)).c===0) for (const x of rs) await ins.run(id,...x);
 }
 (await db.prepare('UPDATE resources SET title=?,url=? WHERE title=?').run('Figma prototyping','https://www.figma.com/prototyping/','Figma community'));
 (await db.prepare('UPDATE resources SET title=?,url=? WHERE title=?').run('Wireflows for app flows','https://www.nngroup.com/articles/wireflows/','Wireframing basics'));
 (await db.prepare('UPDATE resources SET title=?,url=? WHERE title=?').run('Prototype and wireframe','https://www.figma.com/resource-library/prototype-and-wireframe/','Build a clickable flow'));
 const activity = db.prepare('INSERT INTO activities(skill_id,title,body,sort_order) VALUES(?,?,?,?) ON CONFLICT DO NOTHING');
 for (const [n,id] of skills) for(let i=1;i<=3;i++) await activity.run(id,`${n}: learning step ${i}`,['Study the core concepts and vocabulary.','Practice with a focused exercise and review your result.','Apply the skill in a small portfolio project.'][i-1],i);
 const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
 const pass = process.env.BOOTSTRAP_ADMIN_PASSWORD;
 if (email && pass && !(await db.prepare('SELECT 1 FROM users WHERE email=?').get(email))) {
  const hash = await bcryptHash(pass); const admin = await db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES('SkillBridge Administrator',?,?, 'administrator') RETURNING id").get(email,hash);
  await db.prepare('INSERT INTO profiles(user_id) VALUES(?) ON CONFLICT DO NOTHING').run(admin.id);
 }
 const advisorEmail=process.env.BOOTSTRAP_ADVISOR_EMAIL, advisorPass=process.env.BOOTSTRAP_ADVISOR_PASSWORD;
 if(advisorEmail&&advisorPass&&!(await db.prepare('SELECT 1 FROM users WHERE email=?').get(advisorEmail))){
  const hash=await bcryptHash(advisorPass);const advisor=await db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES('SkillBridge Advisor',?,?, 'advisor') RETURNING id").get(advisorEmail,hash);
  await db.prepare('INSERT INTO profiles(user_id) VALUES(?) ON CONFLICT DO NOTHING').run(advisor.id);
 }
}
if (db.dialect === 'sqlite') await seed();
export { db };
export async function seedProductionCatalog(){
 if(db.dialect!=='postgres')throw new Error('Production catalog seeding requires DATABASE_URL.');
 await db.transaction(seed);
}

async function bcryptHash(password) {
 if(Buffer.byteLength(password)>72||/[\r\n\0]/.test(password))throw new Error('bcrypt passwords must be no more than 72 bytes and cannot contain line breaks.');
 return bcrypt.hash(password,12);
}
async function bcryptCheck(password,hash) { return bcrypt.compare(password,hash); }
function smtpConfigured(){return !!(process.env.SMTP_HOST&&process.env.SMTP_FROM&&process.env.SMTP_USER&&process.env.SMTP_PASSWORD&&(process.env.PUBLIC_ORIGIN||process.env.VERCEL_URL));}
function smtpSender(){
 const raw=String(process.env.SMTP_FROM||'').trim();
 if(/[\r\n\0]/.test(raw))throw new Error('SMTP sender settings are invalid.');
 const named=raw.match(/^([^<>\r\n]{1,80})\s+<([^<>\s]+)>$/);
 const address=named?named[2]:raw;
 if(!/^\S+@\S+\.\S+$/.test(address))throw new Error('SMTP sender settings are invalid.');
 return {address,header:named?`${named[1].trim()} <${address}>`:address};
}
function smtpReplyReader(socket){
 let pending='',queue=[],waiters=[],failure=null;
 const drain=()=>{while(waiters.length&&queue.length)waiters.shift().resolve(queue.shift());};
 const onData=chunk=>{pending+=chunk.toString('utf8');let n;while((n=pending.indexOf('\n'))>=0){queue.push(pending.slice(0,n).replace(/\r$/,''));pending=pending.slice(n+1);}drain();};
 const onError=err=>{failure=err;while(waiters.length)waiters.shift().reject(err);};
 const onClose=()=>{if(!failure)onError(new Error('SMTP connection closed.'));};
 socket.on('data',onData);socket.on('error',onError);socket.on('close',onClose);
 const next=()=>{if(queue.length)return Promise.resolve(queue.shift());if(failure)return Promise.reject(failure);return new Promise((resolve,reject)=>waiters.push({resolve,reject}));};
 return {detach(){socket.off('data',onData);socket.off('error',onError);socket.off('close',onClose);},async reply(){let lines=[],line;do{line=await next();lines.push(line);}while(/^\d{3}-/.test(line));const m=lines.at(-1).match(/^(\d{3}) /);if(!m)throw new Error(`Invalid SMTP reply: ${lines.at(-1)}`);return {code:+m[1],lines};}};
}
async function openSmtpSocket(host,port,secure){
 const socket=secure?tls.connect({host,port,servername:host,rejectUnauthorized:true}):net.connect({host,port});
 await new Promise((resolve,reject)=>{const event=secure?'secureConnect':'connect';socket.once(event,resolve);socket.once('error',reject);});
 socket.setTimeout(7000,()=>socket.destroy(new Error('SMTP operation timed out.')));return socket;
}
async function verifySmtpConnection(){
 if(!smtpConfigured())throw new Error('SMTP is not configured.');
 const host=process.env.SMTP_HOST.trim(),port=Number(process.env.SMTP_PORT||465),user=process.env.SMTP_USER||'',pass=process.env.SMTP_PASSWORD||'',secure=process.env.SMTP_SECURE!=='false',starttls=process.env.SMTP_STARTTLS==='true';
 smtpSender();
 if(!host||/[\r\n\0]/.test(host)||!/^\S+@\S+\.\S+$/.test(user)||Boolean(user)!==Boolean(pass)||!Number.isInteger(port)||port<1||port>65535)throw new Error('SMTP settings are incomplete or invalid.');
 if(process.env.NODE_ENV==='production'&&!secure&&!starttls)throw new Error('Production SMTP requires TLS.');
 let socket=await openSmtpSocket(host,port,secure),reader=smtpReplyReader(socket);
 const expect=async(codes)=>{const r=await reader.reply();if(!codes.includes(r.code))throw new Error(`SMTP command failed (${r.code}).`);return r;};
 const command=async(line,codes)=>{socket.write(`${line}\r\n`);return expect(codes);};
 try{
  await expect([220]);await command('EHLO skillbridge.local',[250]);
  if(!secure&&starttls){await command('STARTTLS',[220]);reader.detach();socket=tls.connect({socket,servername:host,rejectUnauthorized:true});await new Promise((resolve,reject)=>{socket.once('secureConnect',resolve);socket.once('error',reject);});socket.setTimeout(7000,()=>socket.destroy(new Error('SMTP operation timed out.')));reader=smtpReplyReader(socket);await command('EHLO skillbridge.local',[250]);}
  await command('AUTH LOGIN',[334]);await command(Buffer.from(user).toString('base64'),[334]);await command(Buffer.from(pass).toString('base64'),[235]);await command('QUIT',[221]);
 }finally{reader.detach();socket.end();}
}
async function sendSmtpMail(to,subject,text){
 if(!smtpConfigured())throw new Error('SMTP is not configured.');
 const host=process.env.SMTP_HOST.trim(),sender=smtpSender(),port=Number(process.env.SMTP_PORT||465),user=process.env.SMTP_USER||'',pass=process.env.SMTP_PASSWORD||'';
 const secure=process.env.SMTP_SECURE!=='false',starttls=process.env.SMTP_STARTTLS==='true';
 if(!host||/[\r\n\0]/.test(host)||!/^\S+@\S+\.\S+$/.test(to)||!Number.isInteger(port)||port<1||port>65535||Boolean(user)!==Boolean(pass))throw new Error('SMTP settings are incomplete or invalid.');
 if(process.env.NODE_ENV==='production'&&!secure&&!starttls)throw new Error('Production SMTP requires TLS.');
 let socket=await openSmtpSocket(host,port,secure),reader=smtpReplyReader(socket);
 const expect=async(codes)=>{const r=await reader.reply();if(!codes.includes(r.code))throw new Error(`SMTP command failed (${r.code}).`);return r;};
 const command=async(line,codes)=>{socket.write(`${line}\r\n`);return expect(codes);};
 try{
  await expect([220]);await command(`EHLO skillbridge.local`,[250]);
  if(!secure&&starttls){await command('STARTTLS',[220]);reader.detach();socket=tls.connect({socket,servername:host,rejectUnauthorized:true});await new Promise((resolve,reject)=>{socket.once('secureConnect',resolve);socket.once('error',reject);});socket.setTimeout(7000,()=>socket.destroy(new Error('SMTP operation timed out.')));reader=smtpReplyReader(socket);await command('EHLO skillbridge.local',[250]);}
  if(user){await command('AUTH LOGIN',[334]);await command(Buffer.from(user).toString('base64'),[334]);await command(Buffer.from(pass).toString('base64'),[235]);}
  await command(`MAIL FROM:<${sender.address}>`,[250]);await command(`RCPT TO:<${to}>`,[250,251]);await command('DATA',[354]);
  const body=text.replace(/\r?\n/g,'\r\n').split('\r\n').map(line=>line.startsWith('.')?`.${line}`:line).join('\r\n');
  const message=`From: ${sender.header}\r\nTo: ${to}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body}\r\n.\r\n`;
  socket.write(message);await expect([250]);await command('QUIT',[221]);
 }finally{reader.detach();socket.end();}
}
function resetPublicOrigin(){const source=process.env.PUBLIC_ORIGIN||(process.env.VERCEL_URL?`https://${process.env.VERCEL_URL}`:'');const origin=new URL(source);if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||(process.env.NODE_ENV==='production'&&origin.protocol!=='https:'))throw new Error('PUBLIC_ORIGIN must be an HTTPS origin in production.');return origin.origin;}
const resetNotice='If this address belongs to an active SkillBridge account, a reset link may be sent. This response does not confirm account existence or email delivery.';
function invalidResetToken(res){return json(res,400,{error:'This reset link is invalid or expired. Request a new link.'});}
function normalizedResourceUrl(raw){
 try{const u=new URL(String(raw||''));if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash||!u.hostname||(u.port&&Number(u.port)!==(u.protocol==='https:'?443:80)))return null;const host=u.hostname.toLowerCase().replace(/^\[|\]$/g,'');if(net.isIP(host)&&!isPublicAddress(host))return null;u.hash='';return u;}catch{return null;}
}
function isPublicAddress(ip){
 const family=net.isIP(ip);if(family===4){const a=ip.split('.').map(Number);return !(a[0]===0||a[0]===10||a[0]===127||a[0]>=224||a[0]===169&&a[1]===254||a[0]===172&&a[1]>=16&&a[1]<=31||a[0]===192&&(a[1]===0||a[1]===168)||a[0]===100&&a[1]>=64&&a[1]<=127||a[0]===198&&(a[1]===18||a[1]===19||a[1]===51)||a[0]===203&&a[1]===0&&a[2]===113);}
 if(family===6){const s=ip.toLowerCase();if(s==='::'||s==='::1'||s.startsWith('fc')||s.startsWith('fd')||s.startsWith('fe8')||s.startsWith('fe9')||s.startsWith('fea')||s.startsWith('feb')||s.startsWith('ff'))return false;if(s.startsWith('::ffff:'))return isPublicAddress(s.slice(7));const first=parseInt(s.split(':')[0]||'0',16);return first>=0x2000&&first<=0x3fff&&!s.startsWith('2001:db8:')&&!s.startsWith('2001:10:');}return false;
}
async function verifyResource(raw,depth=0){
 const u=normalizedResourceUrl(raw);if(!u)return {verified:false,blocked:true,reason:'Unsafe or invalid URL'};if(depth>5)return {verified:false,reason:'Too many redirects'};
 let addresses;try{addresses=net.isIP(u.hostname)?[{address:u.hostname,family:net.isIP(u.hostname)}]:await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('DNS timeout')),2000);lookup(u.hostname,{all:true,verbatim:true}).then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)});});}catch{return {verified:false,reason:'Host could not be checked'};}
 if(!addresses.length||addresses.some(x=>!isPublicAddress(x.address)))return {verified:false,blocked:true,reason:'Host resolves to a non-public address'};
 const transport=u.protocol==='https:'?https:http;const chosen=addresses[0];
 return new Promise(resolve=>{const req=transport.request(u,{method:'HEAD',timeout:3500,lookup:(hostname,opts,cb)=>{if(typeof opts==='function')cb=opts;cb(null,chosen.address,chosen.family);},headers:{'user-agent':'SkillBridge-Resource-Check/1.0','accept':'*/*'}},res=>{res.resume();if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){if(depth>=5)return resolve({verified:false,reason:'Too many redirects'});let next;try{next=new URL(res.headers.location,u).href;}catch{return resolve({verified:false,reason:'Invalid redirect'});}verifyResource(next,depth+1).then(resolve);return;}resolve(res.statusCode>=200&&res.statusCode<400?{verified:true,status:res.statusCode}:{verified:false,status:res.statusCode,reason:'Site did not allow verification'});});req.on('timeout',()=>{req.destroy();resolve({verified:false,reason:'Check timed out'});});req.on('error',()=>resolve({verified:false,reason:'Site could not be checked'}));req.end();});
}
const sha = s=>createHash('sha256').update(s).digest('hex');
const hashSessionToken = token=>createHmac('sha256',sessionSecret).update(token).digest('hex');
const json=(res,status,obj,headers={})=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers});res.end(JSON.stringify(obj));};
function cookie(req){const v=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(`${COOKIE}=`));return v?.slice(COOKIE.length+1);}
async function requireUser(req,res,roles=null){
 const token=cookie(req); if(!token){json(res,401,{error:'Sign in to continue.'});return null;}
 const h=hashSessionToken(token), now=Date.now();
 const row=(await db.prepare('SELECT u.*,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').get(h));
 if(!row||now-row.last_seen>SESSION_MS){(await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(h));json(res,401,{error:'Your session expired. Please sign in again.'});return null;}
 if(!row.active){json(res,403,{error:'This account is inactive.'});return null;}
 if(roles&&!roles.includes(row.role)){json(res,403,{error:'You do not have permission to do that.'});return null;}
 (await db.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=?').run(now,h)); return row;
}
async function readBody(req,limit=1024*1024){let chunks=[],n=0;for await(const c of req){n+=c.length;if(n>limit)throw Object.assign(new Error('Request is too large.'),{status:413});chunks.push(c);}return Buffer.concat(chunks);}
async function bodyJson(req){const b=await readBody(req);try{return JSON.parse(b.toString('utf8')||'{}');}catch{throw Object.assign(new Error('Invalid JSON body.'),{status:400});}}
const profile=async (uid)=>(await db.prepare('SELECT * FROM profiles WHERE user_id=?').get(uid));
async function roleDetails(roleId,userId){
 const role=(await db.prepare('SELECT * FROM roles WHERE id=? AND active=1').get(roleId)); if(!role)return null;
 const synonymAggregate=db.dialect==='postgres'?"string_agg(value,'|')":"GROUP_CONCAT(value,'|')";
 const rows=(await db.prepare(`SELECT s.id skill_id,s.name,syn.required_level,syn.weight,COALESCE(us.level,0) current_level,
 (SELECT ${synonymAggregate} FROM synonyms y WHERE y.skill_id=s.id) synonyms
 FROM role_skills syn JOIN skills s ON s.id=syn.skill_id LEFT JOIN user_skills us ON us.skill_id=s.id AND us.user_id=? WHERE syn.role_id=? ORDER BY syn.weight DESC,s.name`).all(userId,roleId));
 const sum=rows.reduce((a,x)=>a+x.weight,0); const items=rows.map(x=>{
 const coverage=x.required_level?Math.min(x.current_level,x.required_level)/x.required_level:0;
 const gap=Math.max(x.required_level-x.current_level,0); const priority=x.weight*gap;
 return {...x,status:coverage>=1?'Met':coverage>0?'Partial':'Missing',coverage:Number(coverage.toFixed(4)),gap,priority:Number(priority.toFixed(2))};
 });
 const readiness=sum?Number((items.reduce((a,x)=>a+x.weight*x.coverage,0)/sum*100).toFixed(1)):0;
 return {role,items,readiness,counts:{met:items.filter(x=>x.status==='Met').length,partial:items.filter(x=>x.status==='Partial').length,missing:items.filter(x=>x.status==='Missing').length}};
}
async function saveAnalysis(uid,roleId){
 const result=roleId?(await roleDetails(roleId,uid)):null;
 if(!result)return null;
 (await db.prepare('INSERT INTO analyses(user_id,role_id,readiness,result_json) VALUES(?,?,?,?)').run(uid,roleId,result.readiness,JSON.stringify(result)));
 return result;
}
async function recordCurrentAnalysis(uid){const roleId=(await ownTarget(uid));return roleId?(await saveAnalysis(uid,roleId)):null;}
async function latestAnalysis(uid){const row=(await db.prepare('SELECT result_json FROM analyses WHERE user_id=? ORDER BY id DESC LIMIT 1').get(uid));return row?JSON.parse(row.result_json):null;}
async function ownTarget(uid){return (await db.prepare('SELECT role_id FROM targets WHERE user_id=?').get(uid))?.role_id||null;}
async function skillRows(uid){return (await db.prepare(`SELECT s.id,s.name,us.level,us.updated_at FROM user_skills us JOIN skills s ON s.id=us.skill_id WHERE us.user_id=? ORDER BY s.name`).all(uid));}
function xmlText(buf){let s=buf.toString('utf8').replace(/<w:tab[^>]*\/>/g,' ').replace(/<\/w:p>/g,'\n').replace(/<[^>]+>/g,' ');return s.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/\s+/g,' ').trim();}
function escapeRegex(value){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
function docxText(buf){
 let end=buf.length-22; while(end>=0&&buf.readUInt32LE(end)!==0x06054b50)end--; if(end<0)throw new Error('Invalid DOCX archive.');
 const count=buf.readUInt16LE(end+10), cdSize=buf.readUInt32LE(end+12), cdOff=buf.readUInt32LE(end+16);let p=cdOff;
 for(let i=0;i<count;i++){if(buf.readUInt32LE(p)!==0x02014b50)break;const method=buf.readUInt16LE(p+10),csize=buf.readUInt32LE(p+20),usize=buf.readUInt32LE(p+24),nl=buf.readUInt16LE(p+28),el=buf.readUInt16LE(p+30),cl=buf.readUInt16LE(p+32),off=buf.readUInt32LE(p+42),name=buf.toString('utf8',p+46,p+46+nl);if(name==='word/document.xml'){if(usize>12*1024*1024)throw new Error('DOCX text expands beyond the processing limit.');const nlen=buf.readUInt16LE(off+26),elen=buf.readUInt16LE(off+28),data=buf.subarray(off+30+nlen+elen,off+30+nlen+elen+csize);return xmlText(method===8?inflateRawSync(data,{maxOutputLength:12*1024*1024}):data);}p+=46+nl+el+cl;}
 throw new Error('Could not read DOCX document text.');
}
async function extractPdf(file){
 const task=getDocument({data:new Uint8Array(file),isEvalSupported:false,useSystemFonts:true,standardFontDataUrl:`${pathToFileURL(resolve(ROOT,'node_modules/pdfjs-dist/standard_fonts')).href}/`});
 let pdf;try{pdf=await task.promise;if(pdf.numPages>100)throw new Error('PDF exceeds the 100 page processing limit.');const pages=[];for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){const page=await pdf.getPage(pageNo);const content=await page.getTextContent();pages.push(content.items.map(item=>item.str||'').join(' '));}return pages.join('\n');}finally{await task.destroy().catch(()=>{});}
}
function pdfEscape(s){return String(s).replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)').replace(/[^\x20-\x7e]/g,'?');}
function makePdf(lines){
 const pages=[];for(let i=0;i<lines.length;i+=48)pages.push(lines.slice(i,i+48));if(!pages.length)pages.push(['SkillBridge report']);
 let objs=[],add=x=>(objs.push(x),objs.length),font=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),pageIds=[];
 for(const linesPage of pages){let stream='BT\n/F1 10 Tf\n50 790 Td\n14 TL\n';for(const line of linesPage)stream+=`(${pdfEscape(line).slice(0,150)}) Tj T*\n`;stream+='ET';let content=add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);pageIds.push(add(`<< /Type /Page /Parent PAGES /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));}
 const pagesId=add(`<< /Type /Pages /Kids [${pageIds.map(x=>`${x} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);for(const id of pageIds)objs[id-1]=objs[id-1].replace('PAGES',`${pagesId} 0 R`);const root=add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
 let out='%PDF-1.4\n',offset=[0];objs.forEach((o,i)=>{offset.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${o}\nendobj\n`;});let xref=Buffer.byteLength(out);out+=`xref\n0 ${objs.length+1}\n0000000000 65535 f \n`;for(let i=1;i<offset.length;i++)out+=`${String(offset[i]).padStart(10,'0')} 00000 n \n`;out+=`trailer\n<< /Size ${objs.length+1} /Root ${root} 0 R >>\nstartxref\n${xref}\n%%EOF`;return Buffer.from(out);
}

async function findCvSkills(text){
 const found=[];
 for(const s of await db.prepare('SELECT id,name FROM skills').all()){
  const synonyms=(await db.prepare('SELECT value FROM synonyms WHERE skill_id=?').all(s.id)).map(x=>x.value);
  if([s.name,...synonyms].some(n=>new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(n)}([^\\p{L}\\p{N}]|$)`,'iu').test(text)))found.push(s.id);
 }
 return found;
}
async function finalizePrivateCv(blob,payload){
 try{
 if(!Number.isInteger(payload.userId)||blob.pathname!==payload.pathname||!blob.pathname.startsWith(`users/${payload.userId}/cvs/`))throw new Error('Private upload ownership could not be verified.');
 const ext=extname(blob.pathname).toLowerCase();if(!['.pdf','.docx'].includes(ext))throw new Error('Unsupported CV file type.');
 const stored=await getBlob(blob.pathname,{access:'private',useCache:false});if(!stored||stored.statusCode!==200)throw new Error('Stored private CV could not be read.');if(stored.blob.size>MAX_CV_BYTES)throw new Error('CV exceeds the 5 MB limit.');
 const chunks=[];let length=0;for await(const chunk of Readable.fromWeb(stored.stream)){length+=chunk.length;if(length>MAX_CV_BYTES)throw new Error('CV exceeds the 5 MB limit.');chunks.push(chunk);}if(length<1)throw new Error('CV file is empty.');if(stored.blob.size>0&&stored.blob.size!==length)throw new Error('Stored CV size did not match its metadata.');const file=Buffer.concat(chunks);const valid=ext==='.pdf'?file.subarray(0,5).toString()==='%PDF-':file.subarray(0,2).toString('hex')==='504b';if(!valid)throw new Error('File contents do not match the extension.');
 const text=ext==='.pdf'?await extractPdf(file):docxText(file);const found=await findCvSkills(text);const old=await db.transaction(async()=>{
  const lock=db.dialect==='postgres'?' FOR UPDATE':'';const prof=await db.prepare(`SELECT cv_path FROM profiles WHERE user_id=?${lock}`).get(payload.userId);if(!prof)throw new Error('CV owner profile no longer exists.');
  const previous=await db.prepare('SELECT blob_path FROM cv_documents WHERE user_id=?').get(payload.userId);
  await db.prepare('INSERT INTO cv_documents(user_id,blob_path,original_name,content_type,size_bytes,sha256) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET blob_path=excluded.blob_path,original_name=excluded.original_name,content_type=excluded.content_type,size_bytes=excluded.size_bytes,sha256=excluded.sha256,created_at=CAST(CURRENT_TIMESTAMP AS TEXT)').run(payload.userId,blob.pathname,payload.originalName,ext==='.pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',file.length,sha(file));
  await db.prepare("UPDATE profiles SET cv_path=? WHERE user_id=?").run(`blob:${blob.pathname}`,payload.userId);await db.prepare('DELETE FROM cv_candidates WHERE user_id=?').run(payload.userId);
  for(const id of found)await db.prepare('INSERT INTO cv_candidates(user_id,skill_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(payload.userId,id);
  return previous?.blob_path;
 });
 if(old&&old!==blob.pathname)await deleteBlob(old,{access:'private'}).catch(error=>console.error('Old private CV cleanup failed:',error.message));
 }catch(error){await deleteBlob(blob.pathname,{access:'private'}).catch(cleanup=>console.error('Rejected private CV cleanup failed:',cleanup.message));throw error;}
}

async function route(req,res){
 const url=new URL(req.url,'http://localhost');const p=url.pathname;const method=req.method;
 if(method==='GET'&&p==='/api/health')return json(res,200,{status:'ok',database:'connected',time:new Date().toISOString()});
 if(method==='GET'&&p==='/api/config')return json(res,200,{blobUploads:db.dialect==='postgres'});
 if(method==='POST'&&p==='/api/cv/upload-token'){
  if(db.dialect!=='postgres')return json(res,400,{error:'Private uploads are enabled only in production.'});
  const sdkBody=await bodyJson(req);const completion=sdkBody.type==='blob.upload-completed';const user=completion?null:await requireUser(req,res);if(!completion&&!user)return;
  const sdkHeaders=new Headers();for(const [key,value]of Object.entries(req.headers)){if(['host','connection','content-length','transfer-encoding'].includes(key.toLowerCase())||value==null)continue;sdkHeaders.set(key,Array.isArray(value)?value.join(', '):String(value));}
  const sdkRequest=new Request(new URL(req.url,`https://${req.headers.host||'localhost'}`),{method:req.method,headers:sdkHeaders,body:JSON.stringify(sdkBody),duplex:'half'});
  const sdkResponse=await handleUpload({request:sdkRequest,body:sdkBody,onBeforeGenerateToken:async(pathname,clientPayload)=>{
   let payload;try{payload=JSON.parse(clientPayload||'{}');}catch{throw new Error('Invalid upload metadata.');}
   const ext=extname(pathname).toLowerCase();if(!pathname.startsWith(`users/${user.id}/cvs/`)||!/^users\/\d+\/cvs\/[a-f0-9-]{36}\.(pdf|docx)$/i.test(pathname)||!['.pdf','.docx'].includes(ext))throw new Error('Invalid private CV path.');
   if(!Number.isInteger(payload.size)||payload.size<1||payload.size>MAX_CV_BYTES)throw new Error('CV must be 5 MB or smaller.');
   const expected=ext==='.pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document';if(payload.contentType!==expected)throw new Error('File type does not match its extension.');
   return {allowedContentTypes:[expected],maximumSizeInBytes:MAX_CV_BYTES,addRandomSuffix:false,tokenPayload:JSON.stringify({userId:user.id,pathname,originalName:basename(String(payload.originalName||'CV').slice(0,180)),contentType:expected,size:payload.size})};
  },onUploadCompleted:async({blob,tokenPayload})=>finalizePrivateCv(blob,JSON.parse(tokenPayload))});
  return json(res,200,sdkResponse);
 }
 if(method==='POST'&&p==='/api/cv/process'){
  const user=await requireUser(req,res);if(!user)return;
  const doc=await db.prepare('SELECT blob_path FROM cv_documents WHERE user_id=?').get(user.id);if(!doc)return json(res,409,{error:'CV upload has not finished processing.'});
  return json(res,200,{status:'complete',found:(await db.prepare('SELECT COUNT(*) count FROM cv_candidates WHERE user_id=?').get(user.id)).count,candidates:await db.prepare('SELECT c.id,s.name FROM cv_candidates c JOIN skills s ON s.id=c.skill_id WHERE c.user_id=?').all(user.id)});
 }
 if(method==='GET'&&p==='/api/cv/download'){
  const user=await requireUser(req,res);if(!user)return;const doc=await db.prepare('SELECT * FROM cv_documents WHERE user_id=?').get(user.id);if(!doc)return json(res,404,{error:'No CV is stored.'});
  const result=await getBlob(doc.blob_path,{access:'private'});if(!result||result.statusCode!==200)return json(res,404,{error:'Stored CV could not be found.'});const safeFilename=doc.original_name.replace(/[\r\n"\\]/g,'_').replace(/[^\x20-\x7e]/g,'_');res.writeHead(200,{'content-type':doc.content_type,'content-disposition':`attachment; filename="${safeFilename}"`,'cache-control':'private, no-store'});return Readable.fromWeb(result.stream).pipe(res);
 }
 if(method==='POST'&&p==='/api/auth/register'){
  const b=await bodyJson(req),name=typeof b.name==='string'?b.name.trim():'',email=typeof b.email==='string'?b.email.trim().toLowerCase():'',password=typeof b.password==='string'?b.password:'';const passBytes=Buffer.byteLength(password);if(!name||!/^\S+@\S+\.\S+$/.test(email)||password.length<10||passBytes>72||/[\r\n\0]/.test(password))return json(res,400,{error:'Enter your name, a valid email and a password with 10–72 bytes and no line breaks.'});
  if((await db.prepare('SELECT 1 FROM users WHERE email=?').get(email)))return json(res,409,{error:'An account with that email already exists.'});
  const passwordHash=await bcryptHash(password);let created;try{created=await db.transaction(async()=>{const user=await db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'student') RETURNING id").get(name,email,passwordHash);await db.prepare('INSERT INTO profiles(user_id) VALUES(?)').run(user.id);await db.prepare('INSERT INTO consents(user_id) VALUES(?)').run(user.id);return user;});}catch(error){if(error.code==='23505'||error.code==='SQLITE_CONSTRAINT_UNIQUE')return json(res,409,{error:'An account with that email already exists.'});throw error;}return startSession(res,created.id);
 }
 if(method==='POST'&&p==='/api/auth/login'){
  const b=await bodyJson(req),email=typeof b.email==='string'?b.email.toLowerCase():'',password=typeof b.password==='string'?b.password:'';const u=(await db.prepare('SELECT * FROM users WHERE email=?').get(email));
  if(!u||!u.active)return json(res,401,{error:'Email or password is incorrect.'});if(u.locked_until&&u.locked_until>Date.now())return json(res,423,{error:`Account locked until ${new Date(u.locked_until).toLocaleTimeString()}.`});
  if(password.length>72||/[\r\n\0]/.test(password)||!await bcryptCheck(password,u.password_hash)){const lockedUntil=Date.now()+15*60*1000;const attempt=await db.prepare('UPDATE users SET failed_attempts=CASE WHEN failed_attempts+1>=5 THEN 0 ELSE failed_attempts+1 END,locked_until=CASE WHEN failed_attempts+1>=5 THEN ? ELSE NULL END WHERE id=? RETURNING locked_until').get(lockedUntil,u.id);const locked=attempt.locked_until!==null;return json(res,locked?423:401,{error:locked?'Too many failed attempts. Account locked for 15 minutes.':'Email or password is incorrect.'});}
  (await db.prepare('UPDATE users SET failed_attempts=0,locked_until=NULL WHERE id=?').run(u.id));return (await startSession(res,u.id));
 }
 if(method==='POST'&&p==='/api/auth/logout'){const token=cookie(req);if(token)(await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashSessionToken(token)));return json(res,200,{ok:true},{'set-cookie':`${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${process.env.NODE_ENV==='production'?'; Secure':''}`});}
 if(method==='POST'&&p==='/api/auth/reset'){
  if(!smtpConfigured())return json(res,503,{error:'Password reset email is not configured. Set the SMTP settings to enable account recovery.'});
  let origin;try{origin=resetPublicOrigin();}catch{return json(res,503,{error:'Password reset email is not configured correctly.'});}
  const b=await bodyJson(req),email=typeof b.email==='string'?b.email.trim().toLowerCase():'';if(!/^\S+@\S+\.\S+$/.test(email))return json(res,400,{error:'Enter a valid email address.'});
  try{await verifySmtpConnection();}catch{return json(res,503,{error:'Password reset email is temporarily unavailable.'});}
  const u=(await db.prepare('SELECT id,email,active FROM users WHERE email=?').get(email));if(u?.active){const now=Date.now(),old=(await db.prepare('SELECT last_sent_at FROM password_reset_tokens WHERE user_id=?').get(u.id));if(!old||now-old.last_sent_at>60000){const token=randomBytes(32).toString('base64url'),hash=sha(token),expires=now+30*60*1000;(await db.prepare('INSERT INTO password_reset_tokens(user_id,token_hash,expires_at,last_sent_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,last_sent_at=excluded.last_sent_at').run(u.id,hash,expires,now));const message=`Use this one-time link within 30 minutes to reset your password:\n\n${origin}/#reset?token=${encodeURIComponent(token)}\n\nIf you did not request this, you can ignore this message.`;try{await sendSmtpMail(u.email,'SkillBridge password reset',message);}catch{console.error('Password reset delivery failed.');(await db.prepare('UPDATE password_reset_tokens SET expires_at=0 WHERE user_id=? AND token_hash=?').run(u.id,hash));}}
  }
  return json(res,202,{message:resetNotice});
 }
 if(method==='POST'&&p==='/api/auth/reset/consume'){
  const b=await bodyJson(req),token=typeof b.token==='string'?b.token:'',password=typeof b.password==='string'?b.password:'';if(!/^[A-Za-z0-9_-]{43}$/.test(token)||password.length<10||Buffer.byteLength(password)>72||/[\r\n\0]/.test(password))return json(res,400,{error:'Use a valid reset link and a password with 10–72 bytes.'});
  const hash=sha(token),row=(await db.prepare('SELECT user_id,expires_at FROM password_reset_tokens WHERE token_hash=?').get(hash));if(!row||row.expires_at<=Date.now())return invalidResetToken(res);
  const passwordHash=await bcryptHash(password);const consumed=await db.transaction(async()=>{const fresh=await db.prepare('DELETE FROM password_reset_tokens WHERE token_hash=? AND expires_at>? RETURNING user_id').get(hash,Date.now());if(!fresh)return false;await db.prepare('UPDATE users SET password_hash=?,failed_attempts=0,locked_until=NULL WHERE id=?').run(passwordHash,fresh.user_id);await db.prepare('DELETE FROM sessions WHERE user_id=?').run(fresh.user_id);return true;});if(!consumed)return invalidResetToken(res);return json(res,200,{message:'Password updated. Sign in with your new password.'});
 }
 if(p.startsWith('/api/')){
  const user=(await requireUser(req,res));if(!user)return;
  if(method==='GET'&&p==='/api/auth/me')return json(res,200,{user:{id:user.id,name:user.name,email:user.email,role:user.role},profile:(await profile(user.id)),skills:(await skillRows(user.id)),targetRole:(await ownTarget(user.id))});
  if(p==='/api/profile'&&method==='GET')return json(res,200,{profile:(await profile(user.id)),user:{name:user.name,email:user.email}});
  if(p==='/api/profile'&&method==='PATCH'){
   const b=await bodyJson(req);(await db.prepare('UPDATE profiles SET education=?,university=?,interests=? WHERE user_id=?').run(String(b.education||'').slice(0,120),String(b.university||'').slice(0,160),JSON.stringify(Array.isArray(b.interests)?b.interests.slice(0,12):[]),user.id));
   if(b.name?.trim())(await db.prepare('UPDATE users SET name=? WHERE id=?').run(b.name.trim().slice(0,120),user.id));return json(res,200,{profile:(await profile(user.id))});
  }
  if(p==='/api/account'&&method==='DELETE'){
   const f=await profile(user.id);const doc=await db.prepare('SELECT blob_path FROM cv_documents WHERE user_id=?').get(user.id);if(f?.cv_path&&!f.cv_path.startsWith('blob:'))try{await unlink(f.cv_path);}catch{}await db.prepare('DELETE FROM users WHERE id=?').run(user.id);if(doc)await deleteBlob(doc.blob_path,{access:'private'}).catch(error=>console.error('Private CV cleanup failed:',error.message));return json(res,200,{ok:true},{'set-cookie':`${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`});
  }
  if(p==='/api/skills'&&method==='GET')return json(res,200,{skills:(await skillRows(user.id)),catalog:(await db.prepare('SELECT id,name FROM skills ORDER BY name').all())});
  if(p==='/api/skills'&&method==='POST'){
   const b=await bodyJson(req);const s=(await db.prepare('SELECT id FROM skills WHERE id=? OR name=?').get(Number(b.skillId)||-1,b.name||''));if(!s)return json(res,404,{error:'Choose a skill from the catalogue.'});if(!Number.isInteger(Number(b.level))||b.level<1||b.level>5)return json(res,400,{error:'Choose a proficiency level from 1 to 5.'});(await db.prepare('INSERT INTO user_skills(user_id,skill_id,level) VALUES(?,?,?) ON CONFLICT(user_id,skill_id) DO UPDATE SET level=excluded.level,updated_at=CAST(CURRENT_TIMESTAMP AS TEXT)').run(user.id,s.id,Number(b.level)));(await recordCurrentAnalysis(user.id));return json(res,200,{skills:(await skillRows(user.id))});
  }
  const sm=p.match(/^\/api\/skills\/(\d+)$/);if(sm&&method==='PATCH'){const b=await bodyJson(req);if(!Number.isInteger(+b.level)||b.level<1||b.level>5)return json(res,400,{error:'Level must be from 1 to 5.'});(await db.prepare('UPDATE user_skills SET level=?,updated_at=CAST(CURRENT_TIMESTAMP AS TEXT) WHERE user_id=? AND skill_id=?').run(+b.level,user.id,+sm[1]));(await recordCurrentAnalysis(user.id));return json(res,200,{skills:(await skillRows(user.id))});}
  if(sm&&method==='DELETE'){(await db.prepare('DELETE FROM user_skills WHERE user_id=? AND skill_id=?').run(user.id,+sm[1]));(await recordCurrentAnalysis(user.id));return json(res,200,{skills:(await skillRows(user.id))});}
  if(method==='GET'&&p==='/api/skills/suggest')return json(res,200,{skills:(await db.prepare('SELECT id,name FROM skills WHERE lower(name) LIKE lower(?) ORDER BY name LIMIT 10').all(`${url.searchParams.get('q')||''}%`))});
  if(p==='/api/cv'&&method==='DELETE'){const f=await profile(user.id);const doc=await db.prepare('SELECT blob_path FROM cv_documents WHERE user_id=?').get(user.id);if(f?.cv_path&&!f.cv_path.startsWith('blob:'))try{await unlink(f.cv_path);}catch{}await db.transaction(async()=>{await db.prepare('UPDATE profiles SET cv_path=NULL WHERE user_id=?').run(user.id);await db.prepare('DELETE FROM cv_candidates WHERE user_id=?').run(user.id);await db.prepare('DELETE FROM cv_documents WHERE user_id=?').run(user.id);});if(doc)await deleteBlob(doc.blob_path,{access:'private'}).catch(error=>console.error('Private CV cleanup failed:',error.message));return json(res,200,{ok:true});}
  if(p==='/api/cv'&&method==='POST'){if(db.dialect==='postgres')return json(res,400,{error:'Use the private direct upload flow.'});return uploadCv(req,res,user);}
  if(p==='/api/cv/candidates'&&method==='GET')return json(res,200,{candidates:(await db.prepare('SELECT c.*,s.name FROM cv_candidates c JOIN skills s ON s.id=c.skill_id WHERE c.user_id=?').all(user.id))});
  const cm=p.match(/^\/api\/cv\/candidates\/(\d+)$/);if(cm&&method==='PATCH'){const b=await bodyJson(req);if(b.remove){(await db.prepare('DELETE FROM cv_candidates WHERE id=? AND user_id=?').run(+cm[1],user.id));return json(res,200,{ok:true});}if(b.name){const sk=(await db.prepare('SELECT id FROM skills WHERE lower(name)=lower(?)').get(b.name));if(!sk)return json(res,404,{error:'Skill is not in the catalogue.'});(await db.prepare('UPDATE cv_candidates SET skill_id=? WHERE id=? AND user_id=?').run(sk.id,+cm[1],user.id));}const row=(await db.prepare('SELECT * FROM cv_candidates WHERE id=? AND user_id=?').get(+cm[1],user.id));if(b.confirm){if(!row)return json(res,404,{error:'Candidate not found.'});if(!Number.isInteger(+b.level)||b.level<1||b.level>5)return json(res,400,{error:'Set a proficiency level before confirming.'});(await db.prepare('UPDATE cv_candidates SET confirmed=1,level=? WHERE id=? AND user_id=?').run(+b.level,+cm[1],user.id));(await db.prepare('INSERT INTO user_skills(user_id,skill_id,level) VALUES(?,?,?) ON CONFLICT(user_id,skill_id) DO UPDATE SET level=excluded.level,updated_at=CAST(CURRENT_TIMESTAMP AS TEXT)').run(user.id,row.skill_id,+b.level));(await recordCurrentAnalysis(user.id));}return json(res,200,{ok:true});}
  if(method==='GET'&&p==='/api/roles')return json(res,200,{roles:(await db.prepare('SELECT * FROM roles WHERE active=1 ORDER BY name').all())});
  const rm=p.match(/^\/api\/roles\/(\d+)$/);if(rm&&method==='GET'){const r=(await db.prepare('SELECT * FROM roles WHERE id=? AND active=1').get(+rm[1]));if(!r)return json(res,404,{error:'Role not found.'});return json(res,200,{role:r,skills:(await db.prepare('SELECT s.name,rs.required_level,rs.weight FROM role_skills rs JOIN skills s ON s.id=rs.skill_id WHERE rs.role_id=? ORDER BY rs.weight DESC').all(r.id))});}
  if(p==='/api/target'&&method==='PUT'){const b=await bodyJson(req);const r=(await db.prepare('SELECT id FROM roles WHERE id=? AND active=1').get(+b.roleId));if(!r)return json(res,400,{error:'Choose an available career role.'});(await db.prepare('INSERT INTO targets(user_id,role_id) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET role_id=excluded.role_id').run(user.id,r.id));const a=(await saveAnalysis(user.id,r.id));return json(res,200,{analysis:a});}
  if(p==='/api/analysis'&&method==='GET'){const roleId=(await ownTarget(user.id));if(!roleId)return json(res,200,{analysis:null});let a=(await roleDetails(roleId,user.id));return json(res,200,{analysis:a});}
  if(p==='/api/analysis'&&method==='POST'){const roleId=(await ownTarget(user.id));if(!roleId)return json(res,400,{error:'Select a target career role first.'});const a=(await saveAnalysis(user.id,roleId));return json(res,200,{analysis:a});}
  if(p==='/api/roadmap'&&method==='GET'){
   const roleId=(await ownTarget(user.id));if(!roleId)return json(res,200,{roadmap:null,reason:'no-role'});const a=(await roleDetails(roleId,user.id));const gaps=a.items.filter(x=>x.status!=='Met').sort((x,y)=>y.priority-x.priority||y.weight-x.weight||x.name.localeCompare(y.name));const roadmap=await Promise.all(gaps.map(async g=>({...g,activities:await db.prepare('SELECT id,title,body FROM activities WHERE skill_id=? ORDER BY sort_order').all(g.skill_id),resources:await db.prepare('SELECT id,title,url,type FROM resources WHERE skill_id=?').all(g.skill_id)})));return json(res,200,{roadmap,readiness:a.readiness});
  }
  if(p==='/api/progress'&&method==='GET')return json(res,200,{history:(await db.prepare('SELECT readiness,created_at FROM analyses WHERE user_id=? ORDER BY id DESC LIMIT 30').all(user.id)).reverse(),completions:(await db.prepare('SELECT c.id,c.completed_at,c.resulting_level,a.title,s.name skill FROM completions c JOIN activities a ON a.id=c.activity_id JOIN skills s ON s.id=a.skill_id WHERE c.user_id=? ORDER BY c.id DESC').all(user.id))});
  const ac=p.match(/^\/api\/activities\/(\d+)\/complete$/);if(ac&&method==='POST'){
   const id=+ac[1], a=(await db.prepare('SELECT * FROM activities WHERE id=?').get(id));if(!a)return json(res,404,{error:'Activity not found.'});const tx=(await db.prepare('SELECT level,updated_at FROM user_skills WHERE user_id=? AND skill_id=?').get(user.id,a.skill_id));const prior=tx?.level||0;const resulting=Math.min(prior+1,5);const now=new Date().toISOString();
   const outcome=await db.transaction(async()=>{const priorRow=await db.prepare('SELECT level,updated_at FROM user_skills WHERE user_id=? AND skill_id=?').get(user.id,a.skill_id);const priorLevel=priorRow?.level||0;const next=Math.min(priorLevel+1,5);const claim=await db.prepare('INSERT INTO completions(user_id,activity_id,prior_level,resulting_level,skill_updated_at,completed_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,activity_id) DO NOTHING RETURNING id').get(user.id,id,priorLevel,next,now,now);if(!claim)return {conflict:true};await db.prepare('INSERT INTO user_skills(user_id,skill_id,level,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,skill_id) DO UPDATE SET level=excluded.level,updated_at=excluded.updated_at').run(user.id,a.skill_id,next,now);const roleId=await ownTarget(user.id);if(roleId)await saveAnalysis(user.id,roleId);return {level:next};});if(outcome.conflict)return json(res,409,{error:'This activity is already complete.'});return json(res,200,{ok:true,level:outcome.level});
  }
  const un=p.match(/^\/api\/completions\/(\d+)\/undo$/);if(un&&method==='POST'){
   const outcome=await db.transaction(async()=>{const lock=db.dialect==='postgres'?' FOR UPDATE':'';const c=await db.prepare(`SELECT c.*,a.skill_id FROM completions c JOIN activities a ON a.id=c.activity_id WHERE c.id=? AND c.user_id=?${lock}`).get(+un[1],user.id);if(!c)return {missing:true};const cur=await db.prepare(`SELECT level,updated_at FROM user_skills WHERE user_id=? AND skill_id=?${lock}`).get(user.id,c.skill_id);if(cur?.updated_at!==c.skill_updated_at)return {stale:true};if(c.prior_level===0)await db.prepare('DELETE FROM user_skills WHERE user_id=? AND skill_id=?').run(user.id,c.skill_id);else await db.prepare('UPDATE user_skills SET level=?,updated_at=? WHERE user_id=? AND skill_id=?').run(c.prior_level,new Date().toISOString(),user.id,c.skill_id);await db.prepare('DELETE FROM completions WHERE id=?').run(c.id);const roleId=await ownTarget(user.id);if(roleId)await saveAnalysis(user.id,roleId);return {};});if(outcome.missing)return json(res,404,{error:'Completion not found.'});if(outcome.stale)return json(res,409,{error:'This skill changed after the activity. Edit the level manually to keep the newer value.'});return json(res,200,{ok:true});
  }
  if(p==='/api/consent'&&method==='GET')return json(res,200,{granted:!!(await db.prepare('SELECT granted FROM consents WHERE user_id=?').get(user.id))?.granted});
  if(p==='/api/consent'&&method==='PUT'){const b=await bodyJson(req);(await db.prepare('INSERT INTO consents(user_id,granted) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET granted=excluded.granted,updated_at=CAST(CURRENT_TIMESTAMP AS TEXT)').run(user.id,b.granted?1:0));return json(res,200,{granted:!!b.granted});}
  if(p==='/api/advisor/students'&&method==='GET'){
   if(user.role!=='advisor')return json(res,403,{error:'Advisor access required.'});const q=`%${url.searchParams.get('q')||''}%`;const students=(await db.prepare(`SELECT u.id,u.name,u.email,a.readiness,r.name role_name,a.created_at FROM users u JOIN consents c ON c.user_id=u.id AND c.granted=1 LEFT JOIN analyses a ON a.id=(SELECT id FROM analyses WHERE user_id=u.id ORDER BY id DESC LIMIT 1) LEFT JOIN roles r ON r.id=a.role_id WHERE u.role='student' AND (lower(u.name) LIKE lower(?) OR lower(u.email) LIKE lower(?)) ORDER BY u.name`).all(q,q));return json(res,200,{students});
  }
  const ar=p.match(/^\/api\/advisor\/students\/(\d+)$/);if(ar&&method==='GET'){if(user.role!=='advisor')return json(res,403,{error:'Advisor access required.'});const id=+ar[1];if(!(await db.prepare('SELECT 1 FROM consents WHERE user_id=? AND granted=1').get(id)))return json(res,404,{error:'This student has not shared access.'});return json(res,200,{analysis:(await latestAnalysis(id)),history:(await db.prepare('SELECT readiness,created_at FROM analyses WHERE user_id=? ORDER BY id DESC').all(id))});}
  if(p==='/api/report'&&method==='GET'){
   const a=await roleDetails(await ownTarget(user.id),user.id);if(!a)return json(res,400,{error:'Select a target role before exporting a report.'});const lines=['SKILLBRIDGE - CAREER READINESS REPORT','',`Career role: ${a.role.name}`,`Readiness: ${a.readiness}%`,'', 'SKILL STATUS'];for(const x of a.items)lines.push(`${x.name}: ${x.status} | current ${x.current_level}/5 | required ${x.required_level}/5 | priority ${x.priority}`);lines.push('','LEARNING ROADMAP');for(const x of a.items.filter(x=>x.status!=='Met').sort((a,b)=>b.priority-a.priority||b.weight-a.weight)){lines.push('',`${x.name} (priority ${x.priority})`);for(const act of (await db.prepare('SELECT title,body FROM activities WHERE skill_id=? ORDER BY sort_order').all(x.skill_id)))lines.push(`- ${act.title}: ${act.body}`);for(const resu of (await db.prepare('SELECT title,url FROM resources WHERE skill_id=?').all(x.skill_id)))lines.push(`- ${resu.title}: ${resu.url}`);}const pdf=makePdf(lines);res.writeHead(200,{'content-type':'application/pdf','content-disposition':'attachment; filename="skillbridge-report.pdf"','content-length':pdf.length});return res.end(pdf);
  }
  if(p.startsWith('/api/admin/')){
   if(user.role!=='administrator')return json(res,403,{error:'Administrator access required.'});
   if(p==='/api/admin/users'&&method==='GET'){const q=`%${url.searchParams.get('q')||''}%`;return json(res,200,{users:(await db.prepare('SELECT id,name,email,role,active,created_at FROM users WHERE lower(name) LIKE lower(?) OR lower(email) LIKE lower(?) ORDER BY created_at DESC').all(q,q))});}
   const ur=p.match(/^\/api\/admin\/users\/(\d+)\/active$/);if(ur&&method==='PATCH'){const b=await bodyJson(req);(await db.prepare('UPDATE users SET active=? WHERE id=? AND id!=?').run(b.active?1:0,+ur[1],user.id));return json(res,200,{ok:true});}
   if(p==='/api/admin/stats'&&method==='GET'){const weekly=db.dialect==='postgres'?"SELECT to_char(date_trunc('week',created_at::timestamp),'IYYY-IW') week,COUNT(*) count FROM users GROUP BY week ORDER BY week DESC LIMIT 8":"SELECT strftime('%Y-%W',created_at) week,COUNT(*) count FROM users GROUP BY week ORDER BY week DESC LIMIT 8";return json(res,200,{totalUsers:(await db.prepare('SELECT COUNT(*) count FROM users').get()).count,weekly:(await db.prepare(weekly).all()).reverse(),analyses:(await db.prepare('SELECT COUNT(*) count FROM analyses').get()).count,roles:(await db.prepare('SELECT r.name,COUNT(t.user_id) count FROM roles r LEFT JOIN targets t ON t.role_id=r.id GROUP BY r.id ORDER BY count DESC LIMIT 6').all())});}
   if(p==='/api/admin/catalog'&&method==='GET'){const agg=db.dialect==='postgres'?"string_agg(y.value,', ')":"GROUP_CONCAT(y.value,', ')";return json(res,200,{roles:(await db.prepare('SELECT * FROM roles ORDER BY name').all()),skills:(await db.prepare(`SELECT s.*,${agg} synonyms FROM skills s LEFT JOIN synonyms y ON y.skill_id=s.id GROUP BY s.id ORDER BY s.name`).all()),resources:(await db.prepare('SELECT r.*,s.name skill FROM resources r JOIN skills s ON s.id=r.skill_id ORDER BY s.name,r.title').all()),roleSkills:(await db.prepare('SELECT rs.role_id,rs.skill_id,r.name role,s.name skill,rs.required_level,rs.weight FROM role_skills rs JOIN roles r ON r.id=rs.role_id JOIN skills s ON s.id=rs.skill_id ORDER BY r.name,s.name').all())});}
   if(p==='/api/admin/roles'&&method==='POST'){const b=await bodyJson(req);if(!b.name?.trim())return json(res,400,{error:'Role name is required.'});try{const r=await db.prepare('INSERT INTO roles(name,description) VALUES(?,?) RETURNING id').get(b.name.trim(),b.description||'');return json(res,201,{id:Number(r.id)});}catch{return json(res,409,{error:'That role already exists.'});}}
   const roleAdmin=p.match(/^\/api\/admin\/roles\/(\d+)$/);if(roleAdmin&&method==='PATCH'){const b=await bodyJson(req);(await db.prepare('UPDATE roles SET name=?,description=? WHERE id=?').run(b.name,b.description,+roleAdmin[1]));return json(res,200,{ok:true});}if(roleAdmin&&method==='DELETE'){(await db.prepare('DELETE FROM roles WHERE id=?').run(+roleAdmin[1]));return json(res,200,{ok:true});}
   if(p==='/api/admin/skills'&&method==='POST'){const b=await bodyJson(req);if(!b.name?.trim())return json(res,400,{error:'Skill name is required.'});try{const s=await db.prepare('INSERT INTO skills(name) VALUES(?) RETURNING id').get(b.name.trim());const id=Number(s.id);for(const v of String(b.synonyms||'').split(',').map(x=>x.trim()).filter(Boolean))await db.prepare('INSERT INTO synonyms(skill_id,value) VALUES(?,?) ON CONFLICT DO NOTHING').run(id,v);return json(res,201,{id});}catch{return json(res,409,{error:'That skill already exists.'});}}
   const skillAdmin=p.match(/^\/api\/admin\/skills\/(\d+)$/);if(skillAdmin&&method==='PATCH'){const b=await bodyJson(req);(await db.prepare('UPDATE skills SET name=? WHERE id=?').run(b.name,+skillAdmin[1]));(await db.prepare('DELETE FROM synonyms WHERE skill_id=?').run(+skillAdmin[1]));for(const v of String(b.synonyms||'').split(',').map(x=>x.trim()).filter(Boolean))await db.prepare('INSERT INTO synonyms(skill_id,value) VALUES(?,?) ON CONFLICT DO NOTHING').run(+skillAdmin[1],v);return json(res,200,{ok:true});}if(skillAdmin&&method==='DELETE'){(await db.prepare('DELETE FROM skills WHERE id=?').run(+skillAdmin[1]));return json(res,200,{ok:true});}
   if(p==='/api/admin/role-skills'&&method==='PUT'){const b=await bodyJson(req);const reqLevel=+b.requiredLevel,weight=+b.weight;if(!Number.isInteger(reqLevel)||reqLevel<1||reqLevel>5||!Number.isFinite(weight)||weight<=0||weight>10)return json(res,400,{error:'Level must be 1–5 and weight must be greater than 0 and at most 10.'});(await db.prepare('INSERT INTO role_skills(role_id,skill_id,required_level,weight) VALUES(?,?,?,?) ON CONFLICT(role_id,skill_id) DO UPDATE SET required_level=excluded.required_level,weight=excluded.weight').run(+b.roleId,+b.skillId,reqLevel,weight));return json(res,200,{ok:true});}
   const rs=p.match(/^\/api\/admin\/role-skills\/(\d+)\/(\d+)$/);if(rs&&method==='DELETE'){(await db.prepare('DELETE FROM role_skills WHERE role_id=? AND skill_id=?').run(+rs[1],+rs[2]));return json(res,200,{ok:true});}
   if(p==='/api/admin/resources'&&method==='POST'){const b=await bodyJson(req),u=normalizedResourceUrl(b.url);if(!u||!String(b.title||'').trim()||String(b.title).length>180||!(await db.prepare('SELECT 1 FROM skills WHERE id=?').get(+b.skillId)))return json(res,400,{error:'Enter a title, a valid public HTTP or HTTPS URL, and a catalogue skill.'});const verification=await verifyResource(u.href);if(verification.blocked)return json(res,400,{error:'This link points to a non-public or unsafe destination.'});(await db.prepare('INSERT INTO resources(skill_id,title,url,type) VALUES(?,?,?,?)').run(+b.skillId,b.title.trim(),u.href,String(b.type||'Course').slice(0,40)));return json(res,201,{ok:true,verification});}
   const resAdmin=p.match(/^\/api\/admin\/resources\/(\d+)$/);if(resAdmin&&method==='PATCH'){const b=await bodyJson(req),u=normalizedResourceUrl(b.url);if(!u||!String(b.title||'').trim()||String(b.title).length>180||!(await db.prepare('SELECT 1 FROM skills WHERE id=?').get(+b.skillId)))return json(res,400,{error:'Enter a title, a valid public HTTP or HTTPS URL, and a catalogue skill.'});const verification=await verifyResource(u.href);if(verification.blocked)return json(res,400,{error:'This link points to a non-public or unsafe destination.'});(await db.prepare('UPDATE resources SET skill_id=?,title=?,url=?,type=? WHERE id=?').run(+b.skillId,b.title.trim(),u.href,String(b.type||'Course').slice(0,40),+resAdmin[1]));return json(res,200,{ok:true,verification});}if(resAdmin&&method==='DELETE'){const row=(await db.prepare('SELECT skill_id FROM resources WHERE id=?').get(+resAdmin[1]));if(!row)return json(res,404,{error:'Resource not found.'});if((await db.prepare('SELECT COUNT(*) count FROM resources WHERE skill_id=?').get(row.skill_id)).count<=3)return json(res,409,{error:'Keep at least three learning resources for every skill.'});(await db.prepare('DELETE FROM resources WHERE id=?').run(+resAdmin[1]));return json(res,200,{ok:true});}
  }
  return json(res,404,{error:'API route not found.'});
 }
 if(method==='GET'||method==='HEAD'){
  const path=p==='/'?'/index.html':p;const file=resolve(ROOT,'public',`.${path}`);if(!file.startsWith(resolve(ROOT,'public')))return json(res,403,{error:'Forbidden'});
  try{const data=await readFile(file);const type=file.endsWith('.css')?'text/css; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.svg')?'image/svg+xml':'text/html; charset=utf-8';res.writeHead(200,{'content-type':type,'cache-control':'no-cache'});return res.end(method==='HEAD'?undefined:data);}catch{return json(res,404,{error:'Not found.'});}
 }
 json(res,405,{error:'Method not allowed.'});
}
async function startSession(res,userId){const token=randomBytes(32).toString('base64url');const u=await db.transaction(async()=>{await db.prepare('INSERT INTO sessions(token_hash,user_id,last_seen) VALUES(?,?,?)').run(hashSessionToken(token),userId,Date.now());return db.prepare('SELECT id,name,email,role FROM users WHERE id=?').get(userId);});return json(res,200,{user:u},{'set-cookie':`${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/${process.env.NODE_ENV==='production'?'; Secure':''}`});}
async function uploadCv(req,res,user){
 const contentType=req.headers['content-type']||'';if(!contentType.includes('multipart/form-data'))return json(res,400,{error:'Upload a PDF or DOCX file.'});const boundary=contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.slice(1).find(Boolean);if(!boundary)return json(res,400,{error:'Invalid upload.'});const data=await readBody(req,5*1024*1024+65536);const parts=data.toString('latin1').split(`--${boundary}`);let filename='',file=Buffer.alloc(0);for(const part of parts){const i=part.indexOf('\r\n\r\n');if(i<0)continue;const head=part.slice(0,i);const m=head.match(/filename="([^"]+)"/);if(m){filename=basename(m[1]);file=Buffer.from(part.slice(i+4).replace(/\r\n$/,''),'latin1');}}
 const ext=extname(filename).toLowerCase();if(!['.pdf','.docx'].includes(ext))return json(res,400,{error:'Only PDF and DOCX files are supported.'});if(file.length>5*1024*1024)return json(res,413,{error:'The file must be 5 MB or smaller.'});const valid=ext==='.pdf'?file.subarray(0,5).toString()==='%PDF-':file.subarray(0,2).toString('hex')==='504b';if(!valid)return json(res,400,{error:'The file contents do not match its extension.'});await mkdir(UPLOAD_DIR,{recursive:true,mode:0o700});const filepath=resolve(UPLOAD_DIR,`${user.id}-${randomBytes(12).toString('hex')}${ext}`);await writeFile(filepath,file,{mode:0o600});
 try{const text=ext==='.pdf'?await extractPdf(file):docxText(file);const found=await findCvSkills(text);
  const old=(await profile(user.id));if(old?.cv_path&&old.cv_path!==filepath)try{await unlink(old.cv_path);}catch{}(await db.prepare('UPDATE profiles SET cv_path=? WHERE user_id=?').run(filepath,user.id));(await db.prepare('DELETE FROM cv_candidates WHERE user_id=?').run(user.id));for(const id of found)await db.prepare('INSERT INTO cv_candidates(user_id,skill_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(user.id,id);return json(res,200,{status:'complete',found:found.length,candidates:(await db.prepare('SELECT c.id,s.name FROM cv_candidates c JOIN skills s ON s.id=c.skill_id WHERE c.user_id=?').all(user.id))});
 }catch(e){try{await unlink(filepath)}catch{}return json(res,422,{status:'failed',error:`CV processing failed: ${e.message} Manual skill entry is still available.`});}
}
export async function handleRequest(req,res){
 const incoming=new URL(req.url,'http://localhost');const rewrittenPath=incoming.searchParams.get('__path');if(rewrittenPath&&rewrittenPath.startsWith('/api/')){incoming.searchParams.delete('__path');req.url=`${rewrittenPath}${incoming.search}`;}
 const origin=req.headers.origin;const allowedOrigins=[process.env.PUBLIC_ORIGIN,process.env.VERCEL_URL&&`https://${process.env.VERCEL_URL}`,process.env.VERCEL_PROJECT_PRODUCTION_URL&&`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`].filter(Boolean);
 if(origin&&allowedOrigins.includes(origin)){res.setHeader('access-control-allow-origin',origin);res.setHeader('access-control-allow-credentials','true');res.setHeader('vary','Origin');}
 if(req.method==='OPTIONS'){
  if(origin&&!allowedOrigins.includes(origin))return json(res,403,{error:'Origin is not allowed.'});
  res.writeHead(204,{'access-control-allow-methods':'GET,POST,PUT,PATCH,DELETE,OPTIONS','access-control-allow-headers':'content-type,accept','access-control-max-age':'600'});return res.end();
 }
 try{return await route(req,res);}catch(e){console.error(e);if(!res.headersSent)return json(res,e.status||500,{error:e.status?e.message:'The request could not be completed.'});res.end();}
}
const server=http.createServer(handleRequest);
const isDirectRun=process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url;
if(isDirectRun){if(db.dialect==='sqlite')await mkdir(dirname(DB_PATH),{recursive:true});await mkdir(UPLOAD_DIR,{recursive:true,mode:0o700});server.listen(PORT,process.env.HOST||'0.0.0.0',()=>console.log(`SkillBridge running on http://localhost:${PORT}`));}
export default handleRequest;

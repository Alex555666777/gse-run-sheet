import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
let writes='enabled', attachmentSpace=true;
const state={posts:[],replies:[],files:new Map()};
globalThis.Deno={serve(){},env:{get:(k)=>({SUPABASE_URL:'https://mock.invalid',SUPABASE_SERVICE_ROLE_KEY:'fake-service-key',BOARD_PUBLIC_WRITES:writes})[k]}};
globalThis.fetch=async (path,init={})=>{
 const u=new URL(path), p=u.pathname,method=init.method||'GET';
 if(p.endsWith('/fm_board_consume'))return Response.json(true);
 if(p.endsWith('/fm_board_reserve_upload'))return Response.json(attachmentSpace);
 if(p.endsWith('/fm_board_posts')){
  if(method==='POST'){state.posts.push({...JSON.parse(init.body),created_at:'2026-12-14T00:00:00Z',hidden:false});return new Response(null,{status:201})}
  const id=u.searchParams.get('id')?.slice(3);
  const filters=(row)=>!row.hidden&&(!id||row.id===id)&&(!u.searchParams.has('owner_digest')||(u.searchParams.get('owner_digest')==='is.null'?!row.owner_digest:row.owner_digest===u.searchParams.get('owner_digest').slice(3)))&&(!u.searchParams.has('owner_recovery_digest')||row.owner_recovery_digest===u.searchParams.get('owner_recovery_digest').slice(3))&&(!u.searchParams.has('owner_recovery_expires')||row.owner_recovery_expires>u.searchParams.get('owner_recovery_expires').slice(3));
  if(method==='PATCH'){const row=state.posts.find(filters);if(row)Object.assign(row,JSON.parse(init.body));return Response.json(row?[{id}]:[])}
  return Response.json(state.posts.filter(filters).map(row=>u.searchParams.get('select')==='id'?{id:row.id}:{...row,fm_board_replies:state.replies.filter(r=>r.post_id===row.id)}));
 }
 if(p.endsWith('/fm_board_replies')){state.replies.push(JSON.parse(init.body));return new Response(null,{status:201})}
 if(p.includes('/storage/v1/object/')){
  const id=p.split('/').at(-1);
  if(method==='POST'){state.files.set(id,init.body);return new Response(null,{status:201})}
  return state.files.has(id)?new Response(state.files.get(id)):new Response(null,{status:404});
 }
 throw Error('Unexpected path: '+path);
};
const src=await readFile(new URL('./supabase/functions/follow-me-board/index.ts',import.meta.url),'utf8');
const {handle}=await import('data:text/javascript,'+encodeURIComponent(src));
const u='https://mock.invalid/functions/v1/follow-me-board',origin='https://gserobotics.com';
const read=(suffix='')=>handle(new Request(u+suffix));
const write=(fields,opts={})=>{
 const body=new FormData();for(const [k,v] of Object.entries(fields))body.append(k,v);
 return handle(new Request(u,{method:'POST',headers:{origin:opts.origin||origin},body}));
};
const owner='1'.repeat(64);
const post={owner_token:owner,id:crypto.randomUUID(),author:'Workshop guest',message:'Testing 1, 2',category:'Idea',link:'https://www.amazon.science/'};
writes='';assert.equal((await write(post)).status,503);writes='enabled';
assert.equal((await write(post,{origin:'https://not-the-board.invalid'})).status,403);
assert.equal((await write({...post,link:'javascript:alert(1)'})).status,400);
assert.equal((await write({...post,file:new File(['not a pdf'],'fake.pdf',{type:'application/pdf'})})).status,400);
const withFile={...post,file:new File(['%PDF-1.7 mock'],'test.pdf',{type:'application/pdf'})};
attachmentSpace=false;assert.equal((await write(withFile)).status,429);attachmentSpace=true;
assert.equal((await write(withFile)).status,201);
assert.equal((await write(post)).status,200);
assert.equal((await write({reply_to:post.id,author:'Another guest',message:'Second client'})).status,201);
const list=await (await read()).json();
assert.equal(list.posts.length,1);assert.equal(list.posts[0].link,post.link);assert.equal(list.posts[0].fm_board_replies[0].message,'Second client');
const file=await read('?file='+post.id);assert.equal(file.headers.get('content-disposition'),'attachment; filename="attachment.pdf"');
assert.equal(await file.text(),'%PDF-1.7 mock');assert.notEqual(state.posts[0].owner_digest,owner);
const edit={owner_action:'edit',id:post.id,owner_token:owner,category:'Comment',author:'Updated name',message:'Updated text',link:'https://example.com/'};
assert.equal((await write({...edit,owner_token:'2'.repeat(64)})).status,403);
assert.equal((await write({...edit,link:'javascript:alert(1)'})).status,400);
assert.equal((await write({...edit,message:'x'.repeat(501)})).status,400);
writes='';assert.equal((await write(edit)).status,503);writes='enabled';
assert.equal((await write(edit)).status,200);
const edited=(await (await read()).json()).posts[0];
assert.equal(edited.message,edit.message);assert.equal(edited.author,edit.author);assert.equal(edited.category,edit.category);
assert.equal(edited.link,edit.link);assert.equal(edited.file_name,'test.pdf');assert.equal(edited.fm_board_replies.length,1);assert.equal(state.posts[0].hidden,false);
assert.equal((await write({owner_action:'remove',id:post.id})).status,403);
assert.equal((await write({owner_action:'remove',id:post.id,owner_token:'2'.repeat(64)})).status,403);
assert.equal((await write({owner_action:'remove',id:post.id,owner_token:owner})).status,200);
assert.equal((await (await read()).json()).posts.length,0);assert.equal((await read('?file='+post.id)).status,404);
console.log('PASS: two-client read/write flow against a fake storage adapter; public writing, writes-off switch, upload budget, input validation, retry, PDF and moderation checks');

const code='3'.repeat(64),recovered='4'.repeat(64),old=crypto.randomUUID();
const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))),x=>x.toString(16).padStart(2,'0')).join('');
state.posts.push({id:old,hidden:false,owner_digest:null,owner_recovery_digest:digest,owner_recovery_expires:'2000-01-01T00:00:00.000Z'});
const claim={id:old,owner_action:'recover',recovery_code:code,owner_token:recovered};
assert.equal((await write(claim)).status,403);
state.posts.at(-1).owner_recovery_expires='2099-01-01T00:00:00.000Z';
assert.equal((await write({...claim,recovery_code:'5'.repeat(64)})).status,403);
assert.equal((await write({...edit,id:old,owner_token:code})).status,403);
assert.equal((await write(claim)).status,200);
assert.equal((await write({...claim,owner_token:'5'.repeat(64)})).status,403);
assert.equal((await write(claim)).status,200);
assert.equal(state.posts.at(-1).owner_recovery_digest,null);
assert.equal((await write({...edit,id:old,owner_token:recovered})).status,200);
console.log('PASS: expired/invalid/reused codes rejected; the original browser can retry without granting another browser access');
const fresh={...post,id:crypto.randomUUID(),link:''};
assert.equal((await write(fresh)).status,201);
const add={...edit,id:fresh.id,file:new File(['%PDF-1.7 appended'],'new.pdf',{type:'application/pdf'})};
assert.equal((await write({...add,owner_token:'2'.repeat(64)})).status,403);
assert.equal((await write({...add,file:new File(['not a pdf'],'fake.pdf',{type:'application/pdf'})})).status,400);
attachmentSpace=false;assert.equal((await write(add)).status,429);attachmentSpace=true;
assert.equal((await write(add)).status,200);
assert.equal(await (await read('?file='+fresh.id)).text(),'%PDF-1.7 appended');
assert.equal((await write(add)).status,409);
const result=await (await read()).json();assert.equal(result.capabilities.editAttachment,true);assert.equal(result.posts.find(x=>x.id===fresh.id).file_name,'new.pdf');
console.log('PASS: edit file attachment, owner authorization, file validation, budget, existing file preserved');

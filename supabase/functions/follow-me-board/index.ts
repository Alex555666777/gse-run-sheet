// This is the only public entry point. Keep the service-role key off GitHub Pages.
const categories = ['Idea','Question','Comment','Let’s collaborate'];
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const env = (name) => Deno.env.get(name) || '';
const cap = 10_000_000;
const ownerPattern=/^[0-9a-f]{64}$/;
async function ownerDigest(token){
 const ab=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
 return Array.from(new Uint8Array(ab),n=>n.toString(16).padStart(2,'0')).join('');
}
function linkOf(raw) {
 if(!raw)return null;
 if(raw.length>1500)throw new Error('Use a shorter web address.');
 let u;try{u=new URL(raw)}catch{throw new Error('Enter a full http:// or https:// address.')}
 if(!['http:','https:'].includes(u.protocol)||!u.hostname||u.username||u.password)throw new Error('Use a web address without login details.');
 return u.href;
}
async function readForm(req) {
 if(!req.headers.get('content-type')?.startsWith('multipart/form-data;'))throw new Error('Invalid post format.');
 const reader=req.body?.getReader();
 if(!reader)throw new Error('No post data.');
 const chunks=[];let size=0;
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
  if(size>cap+32_000){await reader.cancel();throw new Error('Maximum attachment size is 10 MB.');}
  chunks.push(value);
 }
 return new Response(new Blob(chunks),{headers:{'Content-Type':req.headers.get('content-type')}}).formData();
}
export async function handle(req) {
 const origin=req.headers.get('Origin');
 const allowed=(env('BOARD_ORIGINS')||'https://gserobotics.com').split(',').map(x=>x.trim());
 const cors=new Headers({'Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
 if(origin&&allowed.includes(origin))cors.set('Access-Control-Allow-Origin',origin);
 const json=(v,status=200)=>Response.json(v,{status,headers:cors});
 if(origin&&!allowed.includes(origin))return json({error:'Origin not allowed.'},403);
 if(req.method==='OPTIONS'){
  cors.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');cors.set('Access-Control-Allow-Headers','content-type');
  return new Response(null,{status:204,headers:cors});
 }
 const base=env('SUPABASE_URL'), key=env('SUPABASE_SERVICE_ROLE_KEY');
 if(!base||!key)return json({error:'Board storage is not configured.'},503);
 const request=(path,init={})=>fetch(base+path,{...init,headers:{apikey:key,Authorization:'Bearer '+key,...init.headers}});
 const db=(path,init)=>request('/rest/v1/'+path,init);
 const dbJson=async(path,init)=>{const res=await db(path,init);if(!res.ok)throw new Error('storage');return res.json()};
 const postJson=(body)=>({method:'POST',headers:{'Content-Type':'application/json','Prefer':'return=minimal'},body:JSON.stringify(body)});
 const storage='fm-board-attachments';
 const object='/storage/v1/object/'+storage+'/';
 const rate=(scope,limit)=>dbJson('rpc/fm_board_consume',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({p_scope:scope,p_cap:limit})});
 const params=new URL(req.url).searchParams, fileId=params.get('file');
 try{
 if(req.method==='GET'){
  if(fileId!==null){
   if(!uuid.test(fileId))return json({error:'File not found.'},404);
   const [row]=await dbJson('fm_board_posts?select=file_type&id=eq.'+fileId+'&hidden=is.false&limit=1');
   if(!row?.file_type)return json({error:'File not found.'},404);
   const response=await request('/storage/v1/object/authenticated/'+storage+'/'+fileId);
   if(!response.ok)return json({error:'File unavailable.'},404);
   cors.set('Content-Type',row.file_type);
   cors.set('Content-Security-Policy',"default-src 'none'; sandbox");
   cors.set('Content-Disposition',row.file_type==='application/pdf'?'attachment; filename="attachment.pdf"':'inline; filename="attachment.jpg"');
   return new Response(response.body,{headers:cors});
  }
  const posts=await dbJson('fm_board_posts?select=id,category,author,message,created_at,link,file_name,file_type,fm_board_replies(author,message,created_at)&hidden=is.false&fm_board_replies.hidden=is.false&fm_board_replies.order=created_at.asc&fm_board_replies.limit=100&order=created_at.desc,id.desc&limit=100');
  return json({posts,capabilities:{editAttachment:true}});
 }
 if(req.method!=='POST')return json({error:'Method not allowed.'},405);
 let body;try{body=await readForm(req)}catch(e){return json({error:e.message},400)}
 const field=(key)=>typeof body.get(key)==='string'?body.get(key).trim():'';
 const ownerToken=field('owner_token'), action=field('owner_action');
 if(action==='recover'){
  const id=field('id'),code=field('recovery_code');
  if(!uuid.test(id)||!ownerPattern.test(code)||!ownerPattern.test(ownerToken)||code===ownerToken)
   return json({error:'This recovery link is invalid or expired.'},403);
  const oldDigest=await ownerDigest(code),digest=await ownerDigest(ownerToken),now=new Date().toISOString();
  const query=new URLSearchParams({select:'id',id:'eq.'+id,hidden:'is.false',owner_digest:'is.null',owner_recovery_digest:'eq.'+oldDigest,owner_recovery_expires:'gt.'+now});
  const rows=await dbJson('fm_board_posts?'+query,{method:'PATCH',headers:{'Content-Type':'application/json','Prefer':'return=representation'},body:JSON.stringify({owner_digest:digest,owner_recovery_digest:null,owner_recovery_expires:null})});
  if(rows.length===1)return json({ok:true});
  const [retry]=await dbJson('fm_board_posts?select=id&id=eq.'+id+'&owner_digest=eq.'+digest+'&hidden=is.false&limit=1');
  if(retry)return json({ok:true});
  return json({error:'This recovery link is invalid, expired, or already used.'},403);
 }
 if(action){
  const id=field('id');
  if(!['remove','edit'].includes(action)||!uuid.test(id)||!ownerPattern.test(ownerToken))return json({error:'You can only manage your own posts.'},403);
  let changes={hidden:true};
  if(action==='edit'){
   if(env('BOARD_PUBLIC_WRITES')!=='enabled')return json({error:'Editing is temporarily unavailable.'},503);
   const author=field('author'),message=field('message'),category=field('category');
   if(!author||author.length>40||!message||message.length>500||!categories.includes(category))
    return json({error:'Check the name, message and category.'},400);
   let link;try{link=linkOf(field('link'))}catch(e){return json({error:e.message},400)}
   changes={author,message,category,link};
  }
  const digest=await ownerDigest(ownerToken);
  const target='fm_board_posts?select=id&id=eq.'+id+'&owner_digest=eq.'+digest+'&hidden=is.false';
  const upload=action==='edit'?body.get('file'):null;
  if(upload instanceof File&&(upload.name||upload.size)){
   const [post]=await dbJson(target.replace('select=id','select=id,file_type')+'&limit=1');
   if(!post)return json({error:'This post is not yours or was already removed.'},403);
   if(post.file_type)return json({error:'This post already has an attachment. Existing files are preserved.'},409);
   const type=upload.type,name=upload.name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,120)||'Attachment';
   if(!upload.size||upload.size>cap||!['image/jpeg','application/pdf'].includes(type))return json({error:'Choose a JPEG or PDF up to 10 MB.'},400);
   const bytes=new Uint8Array(await upload.arrayBuffer()),magic=type==='image/jpeg'?[0xff,0xd8,0xff]:[37,80,68,70,45];
   if(!magic.every((v,i)=>bytes[i]===v))return json({error:'The file does not look like a JPEG or PDF.'},400);
   if(!await rate('uploads',12))return json({error:'Upload limit reached. Try again later.'},429);
   if(!await dbJson('rpc/fm_board_reserve_upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({p_bytes:bytes.byteLength})}))return json({error:'The board’s attachment storage is full.'},429);
   const uploaded=await request(object+id,{method:'POST',headers:{'Content-Type':type,'x-upsert':'false'},body:bytes});
   if(!uploaded.ok)return json({error:'Unable to attach the file. Try again later.'},409);
   // Do not replace existing files. Only commit metadata after the object exists.
   let updated;
   try{updated=await dbJson(target+'&file_type=is.null',{method:'PATCH',headers:{'Content-Type':'application/json','Prefer':'return=representation'},body:JSON.stringify({...changes,file_name:name,file_type:type})})}
   catch(e){throw e} // Keep object on ambiguous DB failure; never delete a possibly committed file.
   if(updated.length!==1){await request('/storage/v1/object/'+storage,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[id]})});return json({error:'The post changed while editing. Refresh and try again.'},409)}
   return json({ok:true});
  }
  const updated=await dbJson(target,{method:'PATCH',headers:{'Content-Type':'application/json','Prefer':'return=representation'},body:JSON.stringify(changes)});
  if(updated.length!==1)return json({error:'This post is not yours or was already removed.'},403);
  return json({ok:true});
 }
 if(env('BOARD_PUBLIC_WRITES')!=='enabled')return json({error:'Posting is temporarily unavailable.'},503);
 if(ownerToken&&!ownerPattern.test(ownerToken))return json({error:'Invalid post key. Start a new post and try again.'},400);
 const author=field('author'),message=field('message'),category=field('category'),postId=field('reply_to'),id=field('id');
 if(!author||author.length>40||!message||message.length>500||
    (!postId&&!categories.includes(category))||(postId&&!uuid.test(postId))||(!postId&&!uuid.test(id)))
  return json({error:'Check the name, message and category.'},400);
 if(postId){
  const [post]=await dbJson('fm_board_posts?select=id&id=eq.'+postId+'&hidden=is.false&limit=1');
  if(!post)return json({error:'Post not found.'},404);
  if(!await rate('replies',120))return json({error:'Too many replies. Try again later.'},429);
  if(!(await db('fm_board_replies',postJson({post_id:postId,author,message}))).ok)throw new Error('reply');
  return json({ok:true},201);
 }
 let link;try{link=linkOf(field('link'))}catch(e){return json({error:e.message},400)}
 const f=body.get('file');let type=null,name=null,bytes=null;
 if(f instanceof File&&(f.name||f.size)){
  type=f.type;name=f.name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,120)||'Attachment';
  if(!f.size||f.size>cap||!['image/jpeg','application/pdf'].includes(type))return json({error:'Choose a JPEG or PDF up to 10 MB.'},400);
  bytes=new Uint8Array(await f.arrayBuffer());
  const magic=type==='image/jpeg'?[0xff,0xd8,0xff]:[37,80,68,70,45];
  if(!magic.every((v,i)=>bytes[i]===v))return json({error:'The file does not look like a JPEG or PDF.'},400);
 }
 const [prior]=await dbJson('fm_board_posts?select=id&id=eq.'+id+'&limit=1');
 if(prior)return json({ok:true},200);
 if(!await rate('posts',40)||bytes&&!await rate('uploads',12))return json({error:'Posting limit reached. Try again later.'},429);
 if(bytes){
  if(!await dbJson('rpc/fm_board_reserve_upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({p_bytes:bytes.byteLength})}))return json({error:'The board’s attachment storage is full. You can still post without an attachment.'},429);
  const uploaded=await request(object+id,{method:'POST',headers:{'Content-Type':type,'x-upsert':'false'},body:bytes});
  if(!uploaded.ok)throw new Error('upload');
 }
 const result=await db('fm_board_posts',postJson({id,author,message,category,link,file_name:name,file_type:type,owner_digest:ownerToken?await ownerDigest(ownerToken):null}));
 if(!result.ok){
  if(bytes)await request('/storage/v1/object/'+storage,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[id]})});
  throw new Error('post');
 }
 return json({ok:true},201);
 } catch { return json({error:'Board storage is temporarily unavailable. Try again.'},503); }
}
Deno.serve(handle);

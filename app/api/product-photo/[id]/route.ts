import {env} from 'cloudflare:workers';

const DATA_URI_RE=/^data:image\/(jpeg|jpg|png|webp|gif|avif);base64,([A-Za-z0-9+/=]+)$/;

export async function GET(_:Request,{params}:{params:Promise<{id:string}>}){
 const {id}=await params;
 if(!id||id.length>140)return new Response(null,{status:404});
 const row=await env.DB!.prepare("SELECT body FROM entries WHERE id=? AND kind='product-photo'").bind('photo:'+id).first<{body:string}>();
 if(!row)return new Response(null,{status:404});
 const match=row.body.match(DATA_URI_RE);
 if(!match)return new Response(null,{status:404});
 try{
  const mime='image/'+(match[1]==='jpg'?'jpeg':match[1]);
  const bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));
  return new Response(bytes,{headers:{'Content-Type':mime,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Cache-Control':'private, max-age=86400'}});
 }catch{
  return new Response(null,{status:404});
 }
}

import {env} from 'cloudflare:workers';

const DATA_URI_RE=/^data:image\/(jpeg|jpg|png|webp|gif|avif);base64,([A-Za-z0-9+/=]+)$/;

export async function GET(req:Request,{params}:{params:Promise<{id:string}>}){
 const {id}=await params;
 if(!id||id.length>140)return new Response(null,{status:404});
 const photo=await env.DB!.prepare("SELECT json_extract(body,'$.photo') FROM entries WHERE kind='article' AND id=?").bind(id).first<string>("json_extract(body,'$.photo')");
 if(!photo)return new Response(null,{status:404});
 if(photo==='/photos/journal.jpg')return Response.redirect(new URL(photo,req.url),302);
 const match=photo.match(DATA_URI_RE);
 if(!match)return new Response(null,{status:404});
 try{
  const mime='image/'+(match[1]==='jpg'?'jpeg':match[1]);
  const bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));
  return new Response(bytes,{headers:{'Content-Type':mime,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",'Cache-Control':'private, max-age=60'}});
 }catch{
  return new Response(null,{status:404});
 }
}

// Pont avec IA LIST : le client ouvre LIST dans son sous-compte GHL et y retrouve son parcours, ses ressources et ses messages.
// Appel de serveur à serveur seulement. LIST a déjà vérifié la personne avec la session signée de GHL; ici, un secret prouve que c'est bien LIST.
// Le dossier est trouvé par clients.ghl_location_id. Zéro ou plusieurs dossiers pour ce sous-compte : rien n'est montré.
// La clé serveur contourne les règles d'accès de la base : chaque requête est donc bornée à CE client et à ce qu'il voit déjà dans le portail.
import {createHash, timingSafeEqual} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {offerKey, rowScopeAllowed} from '../src/entitlements.mjs';
import {offerLabel} from '../src/offers.mjs';
import {oneToOneResource} from '../src/onboarding-resources.mjs';

const LOCATION=/^[A-Za-z0-9]{15,40}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EQUIPE='Courtier Growth';
export const MAX_MESSAGE=4000;

const fail=(res,status,error)=>res.status(status).json({error});
const must=r=>{if(r.error)throw r.error;return r.data};
const texte=(v,max)=>String(v??'').slice(0,max);
const https=v=>{try{const u=new URL(v);return u.protocol==='https:'?u.href:''}catch{return ''}};

function header(req,name){
 const headers=req.headers||{};
 if(typeof headers.get==='function')return headers.get(name)??undefined;
 const key=Object.keys(headers).find(k=>k.toLowerCase()===name);
 return key===undefined?undefined:headers[key];
}
function autorise(req){
 const attendu=String(process.env.LIST_APP_KEY_SHA256||'').trim().toLowerCase();
 if(!/^[0-9a-f]{64}$/.test(attendu))return null;
 const m=/^Bearer\s+(\S{32,512})$/i.exec(String(header(req,'authorization')||'').trim());
 if(!m)return false;
 return timingSafeEqual(Buffer.from(createHash('sha256').update(m[1]).digest('hex')),Buffer.from(attendu));
}
function corps(req){
 const b=req.body;
 if(b==null||b==='')return null;
 if(typeof b==='string'||Buffer.isBuffer(b)){if(b.length>20000)return null;return JSON.parse(String(b))}
 return typeof b==='object'&&!Array.isArray(b)?b:null;
}
function serverDb(){
 const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_ARCHIVE_SECRET_KEY;
 return url&&key?createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}}):null;
}
/** La personne du dossier qui signe un message venu de LIST : jamais un administrateur. */
async function membreDe(db,client){
 const [membres,admins]=await Promise.all([db.from('client_memberships').select('user_id').eq('client_id',client.id),db.from('app_admins').select('user_id')]);
 const equipe=new Set(must(admins).map(a=>a.user_id));
 return must(membres).map(m=>m.user_id).filter(id=>id&&!equipe.has(id)).sort()[0]||null;
}
async function lire(db,client){
 const du=t=>db.from(t).select('*').eq('client_id',client.id);
 const [etapes,actions,rencontres,ressources,messages,membre]=await Promise.all([
  du('onboarding_steps').limit(200),du('tasks').eq('client_visible',true).limit(300),
  du('coachings').eq('published',true).order('meeting_at',{ascending:false}).limit(20),
  du('resources').eq('client_visible',true).limit(200),
  du('portal_messages').order('created_at',{ascending:false}).limit(60),membreDe(db,client)]);
 const permis=r=>!r.offer_scope||rowScopeAllowed(client.offer,r.offer_scope);
 const liens=must(ressources).filter(permis).map(r=>({id:r.id,nom:texte(r.label,160),categorie:texte(r.category,60),url:https(r.url)})).filter(r=>r.url);
 const cours=liens.find(r=>r.categorie==='Formations')?.url||(offerKey(client.offer)==='individual'?oneToOneResource('education').url:'');
 return {
  offre:offerLabel(client.offer)||'',
  formation:cours||null,
  etapes:must(etapes).filter(permis).sort((a,b)=>a.position-b.position).map(s=>({id:s.id,titre:texte(s.title,200),a:s.owner==='Client'?'client':'equipe',fait:!!s.done,valide:!!s.validated})),
  actions:must(actions).filter(permis).map(t=>({id:t.id,titre:texte(t.title,300),a:t.owner==='Client'?'client':'equipe',echeance:t.due_date||null,fait:t.status==='Terminé'})),
  rencontres:must(rencontres).map(r=>({id:r.id,titre:texte(r.title,200),date:r.meeting_at||null,resume:texte(r.summary,3000),priorite:texte(r.priority,600),revoir:https(r.replay_url)||null})),
  ressources:liens,
  messages:must(messages).reverse().map(m=>({id:m.id,equipe:m.sender_name===EQUIPE,texte:texte(m.body,MAX_MESSAGE),date:m.created_at,pieces:Array.isArray(m.attachments)?m.attachments.length:0})),
  ecrire:!!membre,
 };
}
const garder=(db,client,changes)=>db.from('bot_audit_log').insert({actor:'list-app',action:'update',client_id:client.id,changes,reason:'Geste du client dans IA LIST'});

async function agir(db,client,b){
 if(b.action==='etape'||b.action==='tache'){
  if(typeof b.id!=='string'||!UUID.test(b.id)||typeof b.fait!=='boolean')return 400;
  // Seulement ce qui revient au client. Une étape que l'équipe a validée ne bouge plus.
  const q=b.action==='etape'
   ?db.from('onboarding_steps').update({done:b.fait}).eq('id',b.id).eq('client_id',client.id).eq('owner','Client').eq('validated',false)
   :db.from('tasks').update({status:b.fait?'Terminé':'À faire'}).eq('id',b.id).eq('client_id',client.id).eq('owner','Client').eq('client_visible',true);
  if(!must(await q.select('id')).length)return 404;
  await garder(db,client,{[b.action]:b.id,fait:b.fait});
  return 200;
 }
 if(b.action==='message'){
  const body=typeof b.texte==='string'?b.texte.trim():'';
  if(!body||body.length>MAX_MESSAGE||typeof b.id!=='string'||!UUID.test(b.id))return 400;
  const membre=await membreDe(db,client);if(!membre)return 409;
  const r=await db.from('portal_messages').insert({id:b.id,client_id:client.id,sender_id:membre,sender_name:'Membre du dossier',body});
  // Même numéro deux fois : un nouvel essai après une coupure, pas un deuxième message.
  if(r.error&&r.error.code!=='23505')throw r.error;
  return 200;
 }
 return 400;
}

export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(header(req,'origin')!==undefined)return fail(res,403,'Origine refusée.');
 if(String(req.method||'').toUpperCase()!=='POST')return fail(res,405,'Méthode non permise.');
 const ok=autorise(req);
 if(ok===null)return fail(res,503,'Configuration serveur indisponible.');
 if(!ok)return fail(res,401,'Accès refusé.');
 let b;try{b=corps(req)}catch{b=null}
 if(!b||typeof b.location!=='string'||!LOCATION.test(b.location))return fail(res,400,'Requête invalide.');
 try{
  const db=serverDb();if(!db)return fail(res,503,'Configuration serveur indisponible.');
  const trouves=must(await db.from('clients').select('id,offer,status,ghl_location_id').eq('ghl_location_id',b.location).limit(2));
  if(trouves.length!==1||trouves[0].ghl_location_id!==b.location)return fail(res,404,'Aucun dossier relié.');
  const client=trouves[0];
  if(b.action!=='lire'){
   const etat=await agir(db,client,b);
   if(etat!==200)return fail(res,etat,etat===409?'Aucune personne reliée à ce dossier.':etat===404?'Élément introuvable.':'Requête invalide.');
  }
  return res.status(200).json(await lire(db,client));
 }catch{return fail(res,502,'Service indisponible.')}
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import dispatch from '../api/[slug].js';
import handler from '../routes/list-app.js';

const cle='k'.repeat(40),LOC='LocFictive0000000001',AUTRE='LocFictive0000000002';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
Object.assign(process.env,{LIST_APP_KEY_SHA256:createHash('sha256').update(cle).digest('hex'),SUPABASE_URL:'https://db.test.invalid',SUPABASE_ARCHIVE_SECRET_KEY:'cle-test'});
const base=()=>({
 clients:[{id:id(1),offer:'1:1',status:'Actif',ghl_location_id:LOC,email:'prive@example.test'},{id:id(2),offer:'Groupe',status:'Actif',ghl_location_id:AUTRE}],
 client_memberships:[{client_id:id(1),user_id:'u-admin'},{client_id:id(1),user_id:'u-client'}],app_admins:[{user_id:'u-admin'}],bot_audit_log:[],
 onboarding_steps:[{id:id(11),client_id:id(1),title:'À toi',owner:'Client',position:2,done:false,validated:false},{id:id(12),client_id:id(1),title:'Validée',owner:'Client',position:1,done:true,validated:true},{id:id(13),client_id:id(1),title:'À nous',owner:'Courtier Growth',position:3,done:false,validated:false},{id:id(14),client_id:id(2),title:'Autre dossier',owner:'Client',position:1,done:false,validated:false},{id:id(15),client_id:id(1),title:'Groupe seulement',owner:'Client',position:4,offer_scope:'group',done:false,validated:false}],
 tasks:[{id:id(21),client_id:id(1),title:'Relancer',owner:'Client',status:'À faire',client_visible:true,due_date:'2027-01-05'},{id:id(22),client_id:id(1),title:'Interne',owner:'Client',status:'À faire',client_visible:false}],
 coachings:[{id:id(31),client_id:id(1),title:'Appel',summary:'Résumé',transcript:'PRIVÉ',published:true,meeting_at:'2026-12-20T15:00:00Z',replay_url:'javascript:alert(1)'},{id:id(32),client_id:id(1),title:'Brouillon',published:false}],
 resources:[{id:id(41),client_id:id(1),label:'Drive',category:'Documents',url:'https://drive.example.test/a',client_visible:true},{id:id(42),client_id:id(1),label:'Piège',category:'Documents',url:'javascript:alert(1)',client_visible:true},{id:id(43),client_id:id(1),label:'Caché',category:'CRM',url:'https://x.test',client_visible:false}],
 portal_messages:[{id:id(51),client_id:id(1),sender_name:'Courtier Growth',body:'Salut',created_at:'2026-12-01T10:00:00Z',attachments:[{path:'secret/chemin'}]},{id:id(52),client_id:id(2),sender_name:'Courtier Growth',body:'Autre client',created_at:'2026-12-02T10:00:00Z'}],
});
// Une petite base REST : eq, limit, update, insert. Assez pour vérifier ce que la route demande vraiment.
function fausseBase(t,db){
 const avant=globalThis.fetch;t.after(()=>{globalThis.fetch=avant});
 globalThis.fetch=async(entree,init={})=>{
  const u=new URL(String(entree)),table=u.pathname.split('/').pop(),m=(init.method||'GET').toUpperCase(),lignes=db[table];
  assert.ok(lignes,'table inconnue '+table);
  if(m==='POST'&&db.refuse!==table){const l=JSON.parse(init.body);if(lignes.some(x=>x.id&&x.id===l.id))return new Response(JSON.stringify({code:'23505',message:'x'}),{status:409});lignes.push({created_at:'2026-12-27T12:00:00Z',...l});return new Response(null,{status:201})}
  let r=lignes;for(const [k,v] of u.searchParams)if(v.startsWith('eq.'))r=r.filter(x=>String(x[k])===v.slice(3));
  const o=u.searchParams.get('order');if(o){const [k,sens]=o.split('.');r=[...r].sort((a,b)=>String(a[k]).localeCompare(String(b[k]))*(sens==='desc'?-1:1))}
  if(db.refuse===table&&m!=='GET')return new Response(JSON.stringify({code:'P0001',message:'Dossier inaccessible'}),{status:400,headers:{'content-type':'application/json'}});
  if(m==='PATCH')r.forEach(x=>Object.assign(x,JSON.parse(init.body)));
  return new Response(JSON.stringify(r.slice(0,Number(u.searchParams.get('limit')||1e3))),{status:200,headers:{'content-type':'application/json'}});
 };
}
const appel=async(body,{headers={authorization:'Bearer '+cle},method='POST',h=handler}={})=>{const res={h:{},setHeader(k,v){this.h[k]=v},status(c){this.code=c;return this},json(b){this.body=b;return this}};await h({method,url:'/api/list-app',query:{slug:'list-app'},headers,body},res);return res};

test('sans la bonne clé, avec une origine ou en GET : rien',async t=>{fausseBase(t,base());
 assert.equal((await appel({location:LOC,action:'lire'},{headers:{}})).code,401);
 assert.equal((await appel({location:LOC,action:'lire'},{headers:{authorization:'Bearer '+'z'.repeat(40)}})).code,401);
 assert.equal((await appel({location:LOC,action:'lire'},{headers:{authorization:'Bearer '+cle,origin:'https://x.test'}})).code,403);
 assert.equal((await appel(null,{method:'GET'})).code,405);
});
test('le client reçoit SON dossier, seulement ce qu’il voit déjà',async t=>{fausseBase(t,base());
 const r=await appel({location:LOC,action:'lire'},{h:dispatch}),s=JSON.stringify(r.body);
 assert.equal(r.code,200);assert.deepEqual(r.body.etapes.map(e=>e.titre),['Validée','À toi','À nous']);
 assert.deepEqual(r.body.actions.map(a=>a.titre),['Relancer']);assert.deepEqual(r.body.ressources.map(x=>x.nom),['Drive']);
 assert.equal(r.body.rencontres.length,1);assert.equal(r.body.rencontres[0].revoir,null);assert.equal(r.body.messages[0].pieces,1);
 for(const x of ['PRIVÉ','Autre','Caché','prive@','secret/chemin','javascript','u-client'])assert.equal(s.includes(x),false,x);
 assert.match(r.body.formation,/^https:\/\/ghl\.courtiergrowth\.com\/courses/);
});
test('sous-compte inconnu, en double ou mal écrit : aucun dossier',async t=>{const db=base();fausseBase(t,db);
 assert.equal((await appel({location:'LocFictive0000000009',action:'lire'})).code,404);
 db.clients[1].ghl_location_id=LOC;assert.equal((await appel({location:LOC,action:'lire'})).code,404);
 for(const l of ['',null,'a,b','*'])assert.equal((await appel({location:l,action:'lire'})).code,400);
});
test('cocher : seulement ce qui revient au client, dans son dossier',async t=>{const db=base();fausseBase(t,db);
 assert.equal((await appel({location:LOC,action:'etape',id:id(11),fait:true})).code,200);assert.equal(db.onboarding_steps[0].done,true);assert.equal(db.onboarding_steps[0].validated,false);
 for(const n of [12,13,14])assert.equal((await appel({location:LOC,action:'etape',id:id(n),fait:n!==12})).code,404,String(n));
 assert.equal(db.onboarding_steps[1].done,true);
 assert.equal((await appel({location:LOC,action:'tache',id:id(21),fait:true})).code,200);assert.equal(db.tasks[0].status,'Terminé');
 assert.equal((await appel({location:LOC,action:'tache',id:id(22),fait:true})).code,404);
 assert.equal(db.bot_audit_log.length,2);
});
test('un message : signé par le client, jamais par un administrateur, jamais en double',async t=>{const db=base();fausseBase(t,db);const m={location:LOC,action:'message',id:id(99),texte:'  Bonjour  '};
 assert.equal((await appel(m)).code,200);assert.equal((await appel(m)).code,200);
 const l=db.portal_messages.filter(x=>x.id===id(99));assert.equal(l.length,1);assert.equal(l[0].sender_id,'u-client');assert.equal(l[0].body,'Bonjour');assert.equal(l[0].client_id,id(1));
 for(const x of ['',' '.repeat(5),'a'.repeat(4001),7])assert.equal((await appel({...m,id:id(98),texte:x})).code,400);
 db.client_memberships=[];assert.equal((await appel({...m,id:id(97)})).code,409);
});
test('la base refuse l’écriture (règle inconnue) : jamais un faux succès, et la lecture marche encore',async t=>{const db=base();fausseBase(t,db);
 for(const [table,b] of [['portal_messages',{action:'message',id:id(96),texte:'x'}],['onboarding_steps',{action:'etape',id:id(11),fait:true}],['tasks',{action:'tache',id:id(21),fait:true}]]){db.refuse=table;const r=await appel({location:LOC,...b});assert.equal(r.code,502,table);assert.equal(JSON.stringify(r.body).includes('inaccessible'),false);assert.equal((await appel({location:LOC,action:'lire'})).code,200)}
 assert.equal(db.portal_messages.some(m=>m.id===id(96)),false);
});
test('les messages se lisent du plus vieux au plus récent',async t=>{const db=base();fausseBase(t,db);db.portal_messages.unshift({id:id(53),client_id:id(1),sender_name:'Membre du dossier',body:'Après',created_at:'2026-12-05T10:00:00Z'});
 assert.deepEqual((await appel({location:LOC,action:'lire'})).body.messages.map(m=>[m.texte,m.equipe]),[['Salut',true],['Après',false]]);
});

import { supabase } from './supabase.js';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
export default {async fetch(request, body){
 try {
 if(process.env.VERCEL_ENV!=='preview') return json({error:'Preview only'},403);
 if(request.method!=='POST')return json({error:'POST only'},405);
 const b=body;
 if(typeof b.idToken!=='string'||!process.env.LINE_CHANNEL_ID)return json({error:'LINE login required'},401);
 const v=await fetch('https://api.line.me/oauth2/v2.1/verify',{method:'POST',body:new URLSearchParams({id_token:b.idToken,client_id:process.env.LINE_CHANNEL_ID})});
 const profile=await v.json(); if(!v.ok||!profile.sub)return json({error:'LINE verification failed'},401);
 const get=async path=>{const r=await supabase.request(path);if(!r.ok)throw Error('Database lookup failed');return r.json();};
 const members=await get('members?line_user_id=eq.'+encodeURIComponent(profile.sub)+'&select=id');
 if(members.length!==1)return json({error:'Member not found'},404);
 const transactions=await get(`membership_transactions?member_id=eq.${members[0].id}&transaction_type=eq.renewal&payment_status=eq.pending&select=id`);
 const ids=transactions.map(t=>String(t.id)).filter(x=>/^\d+$/.test(x));
 if(!ids.length)return json({quotes:[]});
 const quotes=await get(`gym_renewal_quote_test?transaction_id=in.(${ids.join(',')})&select=*`);
 if(b.action==='list')return json({quotes});
 if(b.action!=='submit')return json({error:'Invalid action'},400);
 const q=quotes.find(x=>String(x.transaction_id)===String(b.transaction_id));
 if(!q||q.updated_at!==b.quote_updated_at)return json({error:'Quote changed; reload'},409);
 const slip=b.slip_data;
 if(typeof slip!=='string'||slip.length>1400000||!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(slip))return json({error:'JPEG/PNG only, max 1 MB'},400);
 const r=await supabase.request('gym_renewal_slip_test',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({transaction_id:q.transaction_id,quote_updated_at:q.updated_at,amount:q.amount,slip_data:slip})});
 if(r.status===409)return json({error:'Already submitted'},409);
 if(!r.ok)return json({error:'Save failed'},502);
 return json({success:true});
 }catch(e){return json({error:'Request failed'},500);}
}};

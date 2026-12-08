import { pushMemberCard, pushLineMessage } from "./lib/line.js";
async function verifyLineIdToken(idToken, lineChannelId) {
  if (!idToken) {
    throw new Error("ไม่พบ LINE ID token");
  }

  const verifyBody = new URLSearchParams({
    id_token: idToken,
    client_id: lineChannelId
  });

  const verifyResponse = await fetch(
    "https://api.line.me/oauth2/v2.1/verify",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: verifyBody
    }
  );

  const lineProfile = await verifyResponse.json();

  if (!verifyResponse.ok || !lineProfile.sub) {
    const error = new Error(
      "ยืนยันตัวตนกับ LINE ไม่สำเร็จ"
    );

    error.details = lineProfile;
    throw error;
  }

  return {
    userId: lineProfile.sub,
    displayName: lineProfile.name || "สมาชิก",
    pictureUrl: lineProfile.picture || null
  };
}
export default {
  async fetch(request) {
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store"
        }
      });

    if (request.method !== "POST") {
      return json(
        { error: "Method not allowed" },
        405
      );
    }

    try {
      

      const supabaseUrl =
        process.env.SUPABASE_URL;

      const supabaseSecretKey =
        process.env.SUPABASE_SECRET_KEY;

      if (
        !supabaseUrl ||
        !supabaseSecretKey
      ) {
        return json(
          {
            error:
              "ตั้งค่า Supabase Environment Variables ไม่ครบ"
          },
          500
        );
      }

      const body = await request.json();
const mode = String(
  body.mode || "admin_create"
).trim();

if (!["line_register","private_registration_payment"].includes(mode)) {
  const accessKey =
    request.headers.get("x-admin-key");

  const adminKey =
    process.env.ADMIN_KEY;

  const ownerKey =
    process.env.OWNER_KEY;

  if (["owner_approve_registration", "owner_reject_registration", "owner_delete_registration", "owner_private_registration_quote", "owner_approve_private_registration"].includes(mode)) {
    if (
      !ownerKey ||
      !accessKey ||
      accessKey !== ownerKey
    ) {
      return json(
        {
          error:
            "ไม่มีสิทธิ์อนุมัติสมาชิก"
        },
        401
      );
    }
  } else {
    if (
      !adminKey ||
      !accessKey ||
      accessKey !== adminKey
    ) {
      return json(
        {
          error:
            "ไม่มีสิทธิ์ใช้งานหน้า Admin"
        },
        401
      );
    }
  }
}
  if (mode === "private_registration_payment") {
    const profile=await verifyLineIdToken(String(body.idToken||""),process.env.LINE_CHANNEL_ID);
    const id=Number(body.registrationId);
    const headers={apikey:supabaseSecretKey,Authorization:`Bearer ${supabaseSecretKey}`,"Content-Type":"application/json",Prefer:"return=representation"};
    const base=`${supabaseUrl}/rest/v1/member_registration?line_user_id=eq.${encodeURIComponent(profile.userId)}&registration_status=eq.pending&membership_plan=in.(private_session,private_monthly)&private_request_status=in.(awaiting_payment,pending_review)`;
    const r=await fetch(base+"&select=id,membership_plan,private_request_status,private_quote_amount,private_quote_sessions,private_quote_start,private_quote_end,private_quote_terms,private_quote_sent_at,preferred_language,payment_method&order=id.desc&limit=2",{headers});
    if(!r.ok)return json({error:"lookup_failed"},502);
    const rows=await r.json(); const q=Number.isSafeInteger(id)&&id>0?rows.find(x=>x.id===id):rows.length===1?rows[0]:null;
    if(!q)return json({error:"quote_not_found"},404);
    if(body.action==="get")return json({success:true,quote:q});
    if(body.action!=="submit"||q.private_request_status!=="awaiting_payment"||!q.private_quote_sent_at||body.version!==q.private_quote_sent_at||Number(q.private_quote_amount)<=0)return json({error:"quote_changed"},409);
    const method=body.payment_method||"transfer";
    if(!["cash","transfer"].includes(method))return json({error:"invalid_payment_method"},400);
    if(method==="cash"){
      if(body.data||body.mime)return json({error:"unexpected_slip"},400);
      const now=new Date().toISOString();
      const saved=await fetch(base+`&id=eq.${q.id}&private_request_status=eq.awaiting_payment&private_quote_sent_at=eq.${encodeURIComponent(q.private_quote_sent_at)}`,{method:"PATCH",headers,body:JSON.stringify({slip_url:null,slip_uploaded_at:null,private_payment_submitted_at:now,private_request_status:"pending_review",payment_method:"cash",payment_amount:q.private_quote_amount})});
      if(!saved.ok||!(await saved.json()).length)return json({error:"submit_failed"},409);
      return json({success:true});
    }
    const mime=String(body.mime||""), data=String(body.data||"");
    if(!["image/jpeg","image/png"].includes(mime)||!data||data.length>1400000)return json({error:"invalid_slip"},400);
    let bytes;try{bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));}catch{return json({error:"invalid_slip"},400);}
    if(!bytes.length||bytes.length>1048576||!(mime==="image/jpeg"?bytes[0]===255&&bytes[1]===216:bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71))return json({error:"invalid_slip"},400);
    const key=`${profile.userId.replace(/[^a-zA-Z0-9_-]/g,"_")}/private-registration-${q.id}-${crypto.randomUUID()}.${mime==="image/png"?"png":"jpg"}`;
    const upload=await fetch(`${supabaseUrl}/storage/v1/object/payment-slips/${key}`,{method:"POST",headers:{...headers,"Content-Type":mime,"x-upsert":"false"},body:bytes});
    if(!upload.ok)return json({error:"upload_failed"},502);
    const now=new Date().toISOString();
    const saved=await fetch(base+`&id=eq.${q.id}&private_request_status=eq.awaiting_payment&private_quote_sent_at=eq.${encodeURIComponent(q.private_quote_sent_at)}`,{method:"PATCH",headers,body:JSON.stringify({slip_url:key,slip_uploaded_at:now,private_payment_submitted_at:now,private_request_status:"pending_review",payment_method:"transfer",payment_amount:q.private_quote_amount})});
    if(!saved.ok||!(await saved.json()).length)return json({error:"submit_failed"},409);
    return json({success:true});
  }
  if (mode === "line_register") {
  const lineChannelId = process.env.LINE_CHANNEL_ID;

  if (!lineChannelId) {
    return json(
      { error: "ยังไม่ได้ตั้งค่า LINE_CHANNEL_ID" },
      500
    );
  }

  const idToken = String(body.idToken || "").trim();

  const lineProfile = await verifyLineIdToken(
    idToken,
    lineChannelId
  );

  const firstName = String(body.firstName || "").trim();
  const lastName = String(body.lastName || "").trim();
  const nickname = String(body.nickname || "").trim();
  const phone = String(body.phone || "").trim();
  const email = String(body.email || "").trim();
  const birthDate = String(body.birthDate || "").trim();
  const gender = String(body.gender || "").trim();
  const nationality =String(body.nationality || "").trim();
  const medicalConditions = String(body.medicalConditions || "").trim();

  const allergies =
    String(body.allergies || "").trim();

  const emergencyContactName =
    String(body.emergencyContactName || "").trim();

  const emergencyContactRelationship =
    String(body.emergencyContactRelationship || "").trim();

  const emergencyContactPhone =
    String(body.emergencyContactPhone || "").trim();

  const membershipPlan =
    String(body.membershipPlan || "").trim();

  const paymentMethod =
    String(body.paymentMethod || "").trim();
    // =====================================
// TERMS & HEALTH CONSENT
// =====================================

const termsAccepted =
  body.termsAccepted === true;

const termsVersion =
  String(body.termsVersion || "").trim();

const healthConsent =
  body.healthConsent === true;
    const slipBase64 =
  String(body.slipBase64 || "").trim();

const slipMimeType =
  String(body.slipMimeType || "").trim();

const slipFileName =
  String(body.slipFileName || "").trim();
    // =====================================
// MEMBERSHIP PRICE
// Backend เป็นผู้กำหนดราคาจริง
// =====================================

const MEMBERSHIP_PRICES = {
  thai: {
    drop_in: 500,
    class_pass_4: 1500,
    class_pass_8: 2000,
    class_pass_12: 2500,
    adult_monthly: 2900,
    kids_monthly: 2900,
    private: null, private_session: null, private_monthly: null
  },

  foreigner: {
    drop_in: 500,
    class_pass_12: 3000,
    adult_monthly: 3500,
    kids_monthly: 3500,
    private: null, private_session: null, private_monthly: null
  }
};

if (
  !["thai", "foreigner"].includes(nationality)
) {
  return json(
    {
      error: "กรุณาเลือกสัญชาติ"
    },
    400
  );
}
if (!membershipPlan) {
  return json(
    { error: "กรุณาเลือกแผนสมาชิก" },
    400
  );
}
const nationalityPrices =
  MEMBERSHIP_PRICES[nationality];

if (
  !Object.prototype.hasOwnProperty.call(
    nationalityPrices,
    membershipPlan
  )
) {
  return json(
    {
      error:
        "แพ็กเกจนี้ไม่สามารถใช้กับสัญชาติที่เลือกได้"
    },
    400
  );
}

const isPrivateRequest = ["private_session", "private_monthly"].includes(membershipPlan);
if (isPrivateRequest && paymentMethod) return json({error:"Private registration does not accept payment before quotation"},400);
const paymentAmount =
  nationalityPrices[membershipPlan];
if (paymentMethod === "transfer") {
  if (!slipBase64 || !slipMimeType) {
    return json(
      { error: "กรุณาแนบหลักฐานการโอน" },
      400
    );
  }

  const allowedMimeTypes = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  if (!allowedMimeTypes.includes(slipMimeType)) {
    return json(
      { error: "ประเภทไฟล์สลิปไม่ถูกต้อง" },
      400
    );
  }
}
  if (!firstName || !lastName || !nickname || !phone) {
    return json(
      { error: "กรุณากรอกข้อมูลที่จำเป็นให้ครบ" },
      400
    );
  }

  if (!isPrivateRequest && !["cash", "transfer"].includes(paymentMethod)) {
    return json(
      { error: "วิธีชำระเงินไม่ถูกต้อง" },
      400
    );
  }
  // =====================================
// VALIDATE CONSENT
// =====================================

if (!termsAccepted) {
  return json(
    {
      error:
        "กรุณายอมรับข้อตกลงและเงื่อนไขก่อนสมัครสมาชิก"
    },
    400
  );
}

if (termsVersion !== "2026-01") {
  return json(
    {
      error:
        "เวอร์ชันข้อตกลงไม่ถูกต้อง กรุณาเปิดหน้าสมัครใหม่"
    },
    400
  );
}

if (!healthConsent) {
  return json(
    {
      error:
        "กรุณาให้ความยินยอมเกี่ยวกับข้อมูลสุขภาพ"
    },
    400
  );
}

  const supabaseHeaders = {
    apikey: supabaseSecretKey,
    Authorization: `Bearer ${supabaseSecretKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };
// =====================================
// ป้องกัน LINE เดิมสมัครสมาชิกซ้ำ
// =====================================

// 1. ตรวจว่า LINE ID นี้เป็น Member อยู่แล้วหรือไม่
const existingMemberResponse = await fetch(
  `${supabaseUrl}/rest/v1/members` +
    `?line_user_id=eq.${encodeURIComponent(
      lineProfile.userId
    )}` +
    `&select=id,display_name,member_status` +
    `&limit=1`,
  {
    headers: supabaseHeaders
  }
);

if (!existingMemberResponse.ok) {
  const details =
    await existingMemberResponse.text();

  return json(
    {
      error:
        "ตรวจสอบข้อมูลสมาชิกเดิมไม่สำเร็จ",
      details
    },
    500
  );
}

const existingMembers =
  await existingMemberResponse.json();

if (existingMembers.length > 0) {
  return json({
    success: true,
    state: "member",
    alreadyMember: true,
    member: existingMembers[0]
  });
}


// 2. ถ้ายังไม่เป็น Member
// ตรวจว่ามีใบสมัคร pending อยู่แล้วหรือไม่
const pendingRegistrationResponse =
  await fetch(
    `${supabaseUrl}/rest/v1/member_registration` +
      `?line_user_id=eq.${encodeURIComponent(
        lineProfile.userId
      )}` +
      `&registration_status=eq.pending` +
      `&select=id,registration_status,created_at` +
      `&order=created_at.desc` +
      `&limit=1`,
    {
      headers: supabaseHeaders
    }
  );

if (!pendingRegistrationResponse.ok) {
  const details =
    await pendingRegistrationResponse.text();

  return json(
    {
      error:
        "ตรวจสอบคำขอสมัครเดิมไม่สำเร็จ",
      details
    },
    500
  );
}

const pendingRegistrations =
  await pendingRegistrationResponse.json();

if (pendingRegistrations.length > 0) {
  return json({
    success: true,
    state: "pending",
    alreadyRegistered: true,
    registration:
      pendingRegistrations[0]
  });
}
// =====================================
// UPLOAD PAYMENT SLIP
// =====================================

let slipPath = null;
let slipUploadedAt = null;

if (paymentMethod === "transfer") {
  try {
    // ตัด data:image/...;base64, ออก
    // เผื่อ frontend ส่งมาทั้ง data URL
    const base64Data =
      slipBase64.includes(",")
        ? slipBase64.split(",").pop()
        : slipBase64;

    if (!base64Data) {
      return json(
        { error: "ข้อมูลสลิปไม่ถูกต้อง" },
        400
      );
    }

    const binaryString =
      atob(base64Data);

    const bytes =
      new Uint8Array(binaryString.length);

    for (
      let index = 0;
      index < binaryString.length;
      index += 1
    ) {
      bytes[index] =
        binaryString.charCodeAt(index);
    }

    // จำกัดไฟล์จริงไม่เกิน 5 MB
    if (bytes.byteLength > 5 * 1024 * 1024) {
      return json(
        {
          error:
            "ไฟล์สลิปมีขนาดเกิน 5 MB"
        },
        400
      );
    }

    const extensionMap = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp"
    };

    const extension =
      extensionMap[slipMimeType];

    const safeUserId =
      lineProfile.userId.replace(
        /[^a-zA-Z0-9_-]/g,
        "_"
      );

    const storageFileName =
      `${safeUserId}/${Date.now()}.${extension}`;

    const uploadResponse = await fetch(
      `${supabaseUrl}/storage/v1/object/payment-slips/` +
        encodeURIComponent(storageFileName)
          .replace(/%2F/g, "/"),
      {
        method: "POST",
        headers: {
          apikey: supabaseSecretKey,
          Authorization:
            `Bearer ${supabaseSecretKey}`,
          "Content-Type": slipMimeType,
          "x-upsert": "false"
        },
        body: bytes
      }
    );

    if (!uploadResponse.ok) {
      const details =
        await uploadResponse.text();

      return json(
        {
          error:
            "อัปโหลดหลักฐานการโอนไม่สำเร็จ",
          details
        },
        500
      );
    }

    slipPath = storageFileName;
    slipUploadedAt =
      new Date().toISOString();

  } catch (slipError) {
    console.error(
      "Payment slip upload error:",
      slipError
    );

    return json(
      {
        error:
          "เกิดข้อผิดพลาดขณะอัปโหลดสลิป",
        details:
          slipError instanceof Error
            ? slipError.message
            : String(slipError)
      },
      500
    );
  }
}
  const registrationResponse = await fetch(
    `${supabaseUrl}/rest/v1/member_registration`,
    {
      method: "POST",
      headers: supabaseHeaders,
      body: JSON.stringify({
        line_user_id: lineProfile.userId,
        line_display_name: lineProfile.displayName,
        line_picture_url: lineProfile.pictureUrl,
        first_name: firstName,
        last_name: lastName,
        nickname,
        phone,
        email: email || null,
        birth_date: birthDate || null,
        gender: gender || null,
       nationality: nationality,
        medical_conditions: medicalConditions || null,
        allergies: allergies || null,
        emergency_contact_name:
          emergencyContactName || null,
        emergency_contact_relationship:
          emergencyContactRelationship || null,
        emergency_contact_phone:
          emergencyContactPhone || null,
        membership_plan: membershipPlan,
        payment_method: isPrivateRequest ? null : paymentMethod,
        ...(isPrivateRequest ? {private_request_status:"pending_quote",private_request_note:String(body.privateRequestNote||"").trim().slice(0,1000),preferred_language:body.preferredLanguage==="en"?"en":"th"}:{}),
        payment_status: "pending",
        registration_status: "pending",
        payment_amount: paymentAmount,

// หลักฐานการยอมรับข้อตกลง
terms_accepted: true,
terms_version: termsVersion,
terms_accepted_at:
  new Date().toISOString(),

// ความยินยอมข้อมูลสุขภาพ
health_consent: true,
health_consent_at:
  new Date().toISOString(),

slip_url: slipPath,
slip_uploaded_at: slipUploadedAt
      })
    }
  );

  if (!registrationResponse.ok) {
    const details = await registrationResponse.text();

    return json(
      {
        error: "บันทึกคำขอสมัครสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const registrations =
    await registrationResponse.json();

  return json({
    success: true,
    registration: registrations[0]
  });
}
if (mode === "owner_private_registration_quote") {
  const id=Number(body.registrationId), amount=Number(body.amount), start=String(body.start||""), end=String(body.end||""), terms=String(body.terms||"").trim();
  const validDate=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
  if(!Number.isSafeInteger(id)||id<1||!Number.isFinite(amount)||amount<=0||amount>99999999||Math.abs(amount*100-Math.round(amount*100))>0.00001||!validDate(start)||!validDate(end)||end<start||terms.length>1000)return json({error:"ตรวจสอบราคา วันที่ และเงื่อนไข"},400);
  const headers={apikey:supabaseSecretKey,Authorization:`Bearer ${supabaseSecretKey}`,"Content-Type":"application/json",Prefer:"return=representation"};
  const path=`${supabaseUrl}/rest/v1/member_registration?id=eq.${id}&registration_status=eq.pending&membership_plan=in.(private_session,private_monthly)`;
  const r=await fetch(path+"&select=*",{headers});if(!r.ok)return json({error:"อ่านคำขอไม่สำเร็จ"},502);
  const q=(await r.json())[0];if(!q||!["pending_quote","awaiting_payment"].includes(q.private_request_status)||!q.line_user_id)return json({error:"คำขอไม่พร้อมแจ้งยอด"},409);
  const sessions=q.membership_plan==="private_session"?Number(body.sessions):null;
  if(sessions!==null&&(!Number.isSafeInteger(sessions)||sessions<1||sessions>10000))return json({error:"จำนวนครั้งไม่ถูกต้อง"},400);
  if(q.private_request_status==="awaiting_payment"&&(Number(q.private_quote_amount)!==amount||q.private_quote_sessions!==sessions||q.private_quote_start!==start||q.private_quote_end!==end||String(q.private_quote_terms||"")!==terms))return json({error:"แจ้งยอดแล้ว ไม่สามารถเปลี่ยนราคาในขั้นนี้"},409);
  const patch={private_quote_amount:amount,private_quote_sessions:sessions,private_quote_start:start,private_quote_end:end,private_quote_terms:terms};
  const saved=await fetch(path+`&private_request_status=eq.${q.private_request_status}`,{method:"PATCH",headers,body:JSON.stringify(patch)});
  if(!saved.ok||!(await saved.json()).length)return json({error:"บันทึกยอดไม่สำเร็จ"},409);
  const en=q.preferred_language==="en";
  const plan=q.membership_plan==="private_session"?(en?"Private Class Pass":"Private รายครั้ง"):(en?"Private Monthly":"Private รายเดือน");
  const txt=(text,extra={})=>({type:"text",text:String(text),wrap:true,...extra});
  const row=(label,value)=>({type:"box",layout:"horizontal",spacing:"sm",contents:[txt(label,{color:"#666666",size:"sm",flex:4}),txt(value,{align:"end",size:"sm",weight:"bold",flex:6})]});
  const flex={type:"flex",altText:en?"GAMBIT membership quotation":"GAMBIT แจ้งยอดสมัครสมาชิก",contents:{type:"bubble",header:{type:"box",layout:"vertical",backgroundColor:"#171717",contents:[txt("GAMBIT JIUJITSU",{color:"#FFFFFF",weight:"bold",size:"xl"}),txt(en?"Membership quotation":"แจ้งยอดสมัครสมาชิก",{color:"#FFFFFF",size:"sm"})]},body:{type:"box",layout:"vertical",spacing:"md",contents:[txt(plan,{weight:"bold",size:"xl"}),txt(en?"Amount due":"ยอดที่ต้องชำระ",{color:"#666666",size:"sm"}),txt(`${amount.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} THB`,{weight:"bold",size:"xxl",color:"#15803D"}),{type:"separator"},row(en?"Sessions":"จำนวนครั้ง",sessions===null?(en?"Unlimited":"ไม่จำกัด"):String(sessions)),row(en?"Start date":"วันเริ่มต้น",start),row(en?"Expiry date":"วันหมดอายุ",end),...(terms?[txt(terms,{size:"sm"})]:[]),txt(en?"Choose cash or bank transfer. Membership activates after payment confirmation.":"เลือกเงินสดหรือเงินโอน เปิดสิทธิ์หลังยืนยันการรับเงิน",{size:"sm",color:"#991B1B"})]},footer:{type:"box",layout:"vertical",contents:[{type:"button",style:"primary",color:"#171717",action:{type:"uri",label:en?"Choose payment method":"เลือกวิธีชำระเงิน",uri:"https://gym-liff.vercel.app/private-registration-payment.html?lang="+(en?"en":"th")+"&id="+id}}]}}};
  try{const token=process.env.LINE_CHANNEL_ACCESS_TOKEN;if(!token)throw Error("LINE token missing");const sent=await fetch("https://api.line.me/v2/bot/message/push",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify({to:q.line_user_id,messages:[flex]})});if(!sent.ok)throw Error("LINE push failed");}catch(e){return json({error:"บันทึกยอดแล้ว แต่ส่ง LINE ไม่สำเร็จ กรุณาส่งซ้ำ"},502);}
  const done=await fetch(path+`&private_request_status=eq.${q.private_request_status}`,{method:"PATCH",headers,body:JSON.stringify({private_quote_sent_at:new Date().toISOString(),private_request_status:"awaiting_payment"})});
  if(!done.ok||!(await done.json()).length)return json({error:"ส่ง LINE แล้ว แต่บันทึกสถานะไม่สำเร็จ"},502);
  return json({success:true});
}

if (["owner_reject_registration", "owner_delete_registration"].includes(mode)) {
  const deleting = mode === "owner_delete_registration";
  const registrationId = Number(body.registrationId);
  const rejectionReason = String(body.rejectionReason || "").trim();

  if (!Number.isSafeInteger(registrationId) || registrationId <= 0) {
    return json({ error: "Registration ID ไม่ถูกต้อง" }, 400);
  }
  if (!rejectionReason || rejectionReason.length > 1000) {
    return json({ error: "กรุณาระบุเหตุผลที่ปฏิเสธ (ไม่เกิน 1000 ตัวอักษร)" }, 400);
  }

  const response = await fetch(
    `${supabaseUrl}/rest/v1/member_registration` +
      `?id=eq.${registrationId}&registration_status=eq.pending&select=id,line_user_id,registration_status,rejected_at,rejected_by,rejection_reason,preferred_language`,
    {
      method: "PATCH",
      headers: {
        apikey: supabaseSecretKey,
        Authorization: `Bearer ${supabaseSecretKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        registration_status: "rejected",
        rejected_at: new Date().toISOString(),
        rejected_by: deleting ? "owner_deleted" : "owner",
        rejection_reason: rejectionReason
      })
    }
  );
  if (!response.ok) {
    console.error("Reject registration failed:", await response.text());
    return json({ error: "ปฏิเสธคำขอไม่สำเร็จ" }, 500);
  }
  const rows = await response.json();
  if (!rows.length) {
    return json({ error: "ไม่พบคำขอที่รอตรวจสอบ หรือคำขอถูกดำเนินการแล้ว" }, 409);
  }
  // LINE delivery is best-effort: never undo a recorded rejection.
  const rejectedRegistration = rows[0];
  let lineNotification = { status: "not_sent" };
  if (deleting) return json({success:true,registration:rejectedRegistration,lineNotification});
  if (rejectedRegistration.line_user_id) {
    try {
      await pushLineMessage(
        rejectedRegistration.line_user_id,
        (rejectedRegistration.preferred_language === "en" ? ["Gambit Jiu-Jitsu | Membership application", "Your application was declined.", `Reason: ${rejectionReason}`, "Please submit a new application."] : [
          "Gambit Jiu-Jitsu | แจ้งผลคำขอสมัครสมาชิก",
          "ขออภัย คำขอสมัครสมาชิกของคุณยังไม่สามารถอนุมัติได้",
          `เหตุผล: ${rejectionReason}`,
          "กรุณาสมัครใหม่ทั้งหมด หากมีข้อสงสัยติดต่อผ่าน LINE นี้ได้ค่ะ"
        ]).join("\n")
      );
      lineNotification = { status: "sent" };
    } catch (lineError) {
      console.error("LINE rejection notification failed:", lineError);
      lineNotification = { status: "failed" };
    }
  } else {
    lineNotification = { status: "no_line_user_id" };
  }
  return json({
    success: true,
    message: "ปฏิเสธคำขอเรียบร้อยแล้ว",
    registration: rejectedRegistration,
    lineNotification
  });
}

if (mode === "owner_approve_private_registration") {
  const id = Number(body.registrationId), belt = Number(body.beltLevelId), stripes = Number(body.stripeCount);
  const group = String(body.memberGroup || ""), date = String(body.beltAwardedDate || ""), note = String(body.ownerNote || "").trim();
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(belt) || belt < 1 || body.stripeCount == null || body.stripeCount === "" || !Number.isInteger(stripes) || stripes < 0 || stripes > 4 || !["adult","kids"].includes(group) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || note.length > 1000 || body.confirmPayment !== true) return json({error:"กรุณาตรวจสอบข้อมูลสมาชิกและยืนยันรับเงิน"},400);
  const headers = {apikey:supabaseSecretKey, Authorization:`Bearer ${supabaseSecretKey}`, "Content-Type":"application/json"};
  const base = `${supabaseUrl}/rest/v1/`;
  const b = await fetch(base+`belt_levels?id=eq.${belt}&active=eq.true&select=id`,{headers});
  if (!b.ok || !(await b.json()).length) return json({error:"ระดับสายไม่ถูกต้อง"},400);
  const r = await fetch(base+`member_registration?id=eq.${id}&select=line_user_id,preferred_language`,{headers});
  if (!r.ok) return json({error:"โหลดคำขอไม่สำเร็จ"},502);
  const reg = (await r.json())[0];
  if (!reg) return json({error:"ไม่พบคำขอ"},404);
  const rpc = await fetch(base+"rpc/gym_approve_private_registration",{method:"POST",headers,body:JSON.stringify({p_registration_id:id,p_member_group:group,p_belt_level_id:belt,p_stripe_count:stripes,p_awarded_date:date,p_owner_note:note||null})});
  if (!rpc.ok) { const detail = await rpc.json().catch(()=>({})); console.error("Private approval failed",detail); return json({error:"อนุมัติไม่สำเร็จ",details:detail.message||"Database error"},409); }
  const result = await rpc.json();
  let lineNotification = {status:"not_sent"};
  if (!result.already_approved) {
    try {
      const mr = await fetch(base+`members?id=eq.${Number(result.member_id)}&select=*`,{headers});
      if (!mr.ok) throw new Error("Member lookup failed");
      const member = (await mr.json())[0];
      if (!member) throw new Error("Member missing");
      await pushMemberCard(reg.line_user_id,member,reg.preferred_language === "en" ? "Membership approved" : "สมัครสมาชิกเรียบร้อยแล้ว");
      lineNotification = {status:"sent"};
    } catch(e) { console.error("Private approval LINE failed",e); lineNotification={status:"failed"}; }
  }
  return json({success:true,...result,lineNotification});
}
if (mode === "owner_approve_registration") {
  const registrationId =
    Number(body.registrationId);

  const membershipStartDate =
    String(
      body.membershipStartDate || ""
    ).trim();

  const membershipExpiryDate =
    String(
      body.membershipExpiryDate || ""
    ).trim();
const memberGroup =
  String(
    body.memberGroup || ""
  ).trim();
  const beltLevelId =
  Number(body.beltLevelId);

const stripeCount =
  Number(body.stripeCount);
  const beltAwardedDate =
  String(
    body.beltAwardedDate || ""
  ).trim();
  const totalSessions =
    body.totalSessions === null ||
    body.totalSessions === "" ||
    body.totalSessions === undefined
      ? null
      : Number(body.totalSessions);

  const remainingSessions =
    body.remainingSessions === null ||
    body.remainingSessions === "" ||
    body.remainingSessions === undefined
      ? null
      : Number(body.remainingSessions);

  const ownerNote =
    String(body.ownerNote || "").trim();

  if (
    !Number.isInteger(registrationId) ||
    registrationId <= 0
  ) {
    return json(
      {
        error:
          "Registration ID ไม่ถูกต้อง"
      },
      400
    );
  }

  if (
    !membershipStartDate ||
    !membershipExpiryDate
  ) {
    return json(
      {
        error:
          "กรุณากำหนดวันที่เริ่มและวันที่หมดอายุ"
      },
      400
    );
  }

  if (
    membershipExpiryDate <
    membershipStartDate
  ) {
    return json(
      {
        error:
          "วันที่หมดอายุต้องไม่ก่อนวันที่เริ่มสมาชิก"
      },
      400
    );
  }
if (
  !["adult", "kids"].includes(memberGroup)
) {
  return json(
    {
      error:
        "กรุณาเลือกกลุ่มสมาชิก ADULT หรือ KIDS"
    },
    400
  );
}
if (
  !Number.isInteger(beltLevelId) ||
  beltLevelId <= 0
) {
  return json(
    {
      error: "กรุณาเลือกระดับสาย"
    },
    400
  );
}

if (
  !Number.isInteger(stripeCount) ||
  stripeCount < 0 ||
  stripeCount > 4
) {
  return json(
    {
      error:
        "Rank Bar ต้องอยู่ระหว่าง 0–4 ขีด"
    },
    400
  );
}
if (
  !beltAwardedDate ||
  !/^\d{4}-\d{2}-\d{2}$/.test(
    beltAwardedDate
  )
) {
  return json(
    {
      error:
        "กรุณาระบุวันที่ได้รับสายปัจจุบัน"
    },
    400
  );
}
  const supabaseHeaders = {
    apikey: supabaseSecretKey,
    Authorization:
      `Bearer ${supabaseSecretKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };
const beltResponse = await fetch(
  `${supabaseUrl}/rest/v1/belt_levels` +
    `?id=eq.${beltLevelId}` +
    `&active=eq.true` +
    `&select=id,code,name_th` +
    `&limit=1`,
  {
    headers: supabaseHeaders
  }
);

if (!beltResponse.ok) {
  const details =
    await beltResponse.text();

  return json(
    {
      error:
        "ตรวจสอบระดับสายไม่สำเร็จ",
      details
    },
    500
  );
}

const beltRows =
  await beltResponse.json();

if (!beltRows.length) {
  return json(
    {
      error:
        "ไม่พบระดับสายที่เลือก"
    },
    400
  );
}
  // อ่านคำขอสมัคร
  const registrationResponse = await fetch(
    `${supabaseUrl}/rest/v1/member_registration` +
      `?id=eq.${registrationId}` +
      `&select=*` +
      `&limit=1`,
    {
      headers: supabaseHeaders
    }
  );

  if (!registrationResponse.ok) {
    const details =
      await registrationResponse.text();

    return json(
      {
        error:
          "อ่านข้อมูลคำขอสมัครไม่สำเร็จ",
        details
      },
      500
    );
  }

  const registrationRows =
    await registrationResponse.json();

  const registration =
    registrationRows[0];

  if (!registration) {
    return json(
      {
        error:
          "ไม่พบคำขอสมัครสมาชิก"
      },
      404
    );
  }

  if (
    registration.registration_status !==
    "pending"
  ) {
    return json(
      {
        error:
          "คำขอนี้ไม่ได้อยู่ในสถานะรออนุมัติ"
      },
      400
    );
  }

  const membershipPlan =
    String(
      registration.membership_plan || ""
    ).trim();

  if (["private_session","private_monthly"].includes(membershipPlan)) return json({error:"Private registration requires quotation and payment review before approval"},409);
  const isClassPass =
  membershipPlan.startsWith(
    "class_pass_"
  );

const isDropIn =
  membershipPlan === "drop_in";

const isSessionBased =
  isClassPass || isDropIn;
let finalTotalSessions = totalSessions;
let finalRemainingSessions = remainingSessions;

if (isDropIn) {

  finalTotalSessions = 1;
  finalRemainingSessions = 1;

} else if (isClassPass) {

  if (
    !Number.isInteger(totalSessions) ||
    totalSessions <= 0
  ) {
    return json(
      {
        error:
          "กรุณาระบุจำนวนครั้งทั้งหมด"
      },
      400
    );
  }

  if (
    !Number.isInteger(remainingSessions) ||
    remainingSessions < 0 ||
    remainingSessions > totalSessions
  ) {
    return json(
      {
        error:
          "จำนวนครั้งคงเหลือไม่ถูกต้อง"
      },
      400
    );
  }

  finalTotalSessions =
    totalSessions;

  finalRemainingSessions =
    remainingSessions;
}

  // เช็กว่ามีสมาชิก LINE คนนี้อยู่แล้วหรือไม่
  const existingMemberResponse =
    await fetch(
      `${supabaseUrl}/rest/v1/members` +
        `?line_user_id=eq.${encodeURIComponent(
          registration.line_user_id
        )}` +
        `&select=id` +
        `&limit=1`,
      {
        headers: supabaseHeaders
      }
    );

  if (!existingMemberResponse.ok) {
    const details =
      await existingMemberResponse.text();

    return json(
      {
        error:
          "ตรวจสอบสมาชิกเดิมไม่สำเร็จ",
        details
      },
      500
    );
  }

  const existingMembers =
    await existingMemberResponse.json();

  const memberPayload = {
    line_user_id:
      registration.line_user_id,

    display_name:
      registration.line_display_name ||
      [
        registration.first_name,
        registration.last_name
      ]
        .filter(Boolean)
        .join(" ") ||
      registration.nickname ||
      "สมาชิก",

    nickname:
      registration.nickname || null,

    phone:
      registration.phone || null,

    member_status: "active",
    member_group:
  memberGroup,


    membership_plan:
      membershipPlan || null,

    membership_start_date:
      membershipStartDate,

    membership_expiry_date:
      membershipExpiryDate,

   total_sessions:
  isSessionBased
    ? finalTotalSessions
    : null,

remaining_sessions:
  isSessionBased
    ? finalRemainingSessions
    : null,
    is_guest: false,

    created_by: "owner"
  };

  let member;

  if (existingMembers.length > 0) {
    const memberId =
      existingMembers[0].id;

    const memberResponse = await fetch(
      `${supabaseUrl}/rest/v1/members` +
        `?id=eq.${memberId}`,
      {
        method: "PATCH",
        headers: supabaseHeaders,
        body: JSON.stringify(
          memberPayload
        )
      }
    );

    if (!memberResponse.ok) {
      const details =
        await memberResponse.text();

      return json(
        {
          error:
            "อัปเดตสมาชิกไม่สำเร็จ",
          details
        },
        500
      );
    }

    const rows =
      await memberResponse.json();

    member = rows[0];
  } else {
    const memberResponse = await fetch(
      `${supabaseUrl}/rest/v1/members`,
      {
        method: "POST",
        headers: supabaseHeaders,
        body: JSON.stringify(
          memberPayload
        )
      }
    );

    if (!memberResponse.ok) {
      const details =
        await memberResponse.text();

      return json(
        {
          error:
            "สร้างสมาชิกไม่สำเร็จ",
          details
        },
        500
      );
    }

    const rows =
      await memberResponse.json();

    member = rows[0];
  }

  if (!member?.id) {
    return json(
      {
        error:
          "อนุมัติแล้วแต่ไม่พบ Member ID"
      },
      500
    );
  }
  // =====================================
// AUTO CLASS ACCESS
// สร้างสิทธิ์คลาสตามกลุ่มสมาชิก
// =====================================

const allowedClassNames =
  memberGroup === "kids"
    ? [
        "Kids BJJ"
      ]
    : [
        "Adult BJJ",
        "No-Gi",
        "BJJ Gi Basic"
      ];

const classFilter =
  encodeURIComponent(
    `(${allowedClassNames.join(",")})`
  );

const classResponse =
  await fetch(
    `${supabaseUrl}/rest/v1/classes` +
     `?name=in.${classFilter}` +
      `&active=eq.true` +
      `&select=id,name`,
    {
      headers: supabaseHeaders
    }
  );

if (!classResponse.ok) {
  const details =
    await classResponse.text();

  return json(
    {
      error:
        "สร้างสมาชิกสำเร็จ แต่โหลดสิทธิ์คลาสไม่สำเร็จ",
      member,
      details
    },
    500
  );
}

const allowedClasses =
  await classResponse.json();

if (!allowedClasses.length) {
  return json(
    {
      error:
        "ไม่พบคลาสสำหรับกลุ่มสมาชิกที่เลือก",
      member
    },
    500
  );
}
// =====================================
// CREATE / UPDATE MEMBER CLASS ACCESS
// =====================================

const existingClassAccessResponse =
  await fetch(
    `${supabaseUrl}/rest/v1/member_classes` +
      `?member_id=eq.${member.id}` +
      `&select=id,class_id,status`,
    {
      headers: supabaseHeaders
    }
  );

if (!existingClassAccessResponse.ok) {
  const details =
    await existingClassAccessResponse.text();

  return json(
    {
      error:
        "ตรวจสอบสิทธิ์คลาสเดิมไม่สำเร็จ",
      member,
      details
    },
    500
  );
}

const existingClassAccess =
  await existingClassAccessResponse.json();

for (const classItem of allowedClasses) {

  const existing =
    existingClassAccess.find(
      (item) =>
        Number(item.class_id) ===
        Number(classItem.id)
    );

  if (existing) {

    if (existing.status !== "active") {

      const updateAccessResponse =
        await fetch(
          `${supabaseUrl}/rest/v1/member_classes` +
            `?id=eq.${existing.id}`,
          {
            method: "PATCH",
            headers: supabaseHeaders,
            body: JSON.stringify({
              status: "active"
            })
          }
        );

      if (!updateAccessResponse.ok) {
        const details =
          await updateAccessResponse.text();

        return json(
          {
            error:
              "เปิดสิทธิ์คลาสเดิมไม่สำเร็จ",
            member,
            details
          },
          500
        );
      }
    }

  } else {

    const createAccessResponse =
      await fetch(
        `${supabaseUrl}/rest/v1/member_classes`,
        {
          method: "POST",
          headers: supabaseHeaders,
          body: JSON.stringify({
            member_id: member.id,
            class_id: classItem.id,
            status: "active"
          })
        }
      );

    if (!createAccessResponse.ok) {
      const details =
        await createAccessResponse.text();

      return json(
        {
          error:
            "สร้างสิทธิ์เข้าเรียนไม่สำเร็จ",
          member,
          details
        },
        500
      );
    }
  }
}
// บันทึกระดับสายเริ่มต้น + Rank Bar
const beltHistoryResponse =
  await fetch(
    `${supabaseUrl}/rest/v1/member_belt_history`,
    {
      method: "POST",
      headers: supabaseHeaders,
      body: JSON.stringify({
        member_id: member.id,
        belt_level_id: beltLevelId,
        stripe_count: stripeCount,
        awarded_date:
  beltAwardedDate,
        awarded_by: "Owner",
        note:
          ownerNote || null
      })
    }
  );

if (!beltHistoryResponse.ok) {
  const details =
    await beltHistoryResponse.text();

  return json(
    {
      error:
        "สร้างสมาชิกสำเร็จ แต่บันทึกระดับสายไม่สำเร็จ",
      member,
      details
    },
    500
  );
}
  // ปิดคำขอสมัคร
  const approvalResponse = await fetch(
    `${supabaseUrl}/rest/v1/member_registration` +
      `?id=eq.${registrationId}`,
    {
      method: "PATCH",
      headers: supabaseHeaders,
      body: JSON.stringify({
  registration_status:
    "approved",

  member_id:
    member.id,

  approved_by:
    "owner",

  approved_at:
    new Date().toISOString(),

  coach_note:
    ownerNote || null
})
    }
  );

  if (!approvalResponse.ok) {
    const details =
      await approvalResponse.text();

    return json(
      {
        error:
          "สร้างสมาชิกสำเร็จ แต่เปลี่ยนสถานะคำขอไม่สำเร็จ",
        member,
        details
      },
      500
    );
  }
// ส่ง Member Card ไป LINE หลังอนุมัติสมาชิกใหม่
let lineNotification = { status: "not_sent" };
if (registration.line_user_id) {
  try {
    await pushMemberCard(
      registration.line_user_id,
      member,
      "✅ สมัครสมาชิกเรียบร้อยแล้ว"
    );
    lineNotification = { status: "sent" };
  } catch (lineError) {
    console.error("LINE new member card push failed:", lineError);
    lineNotification = { status: "failed" };
  }
} else {
  lineNotification = { status: "no_line_user_id" };
}
  return json({
    success: true,
    message: "อนุมัติสมาชิกเรียบร้อยแล้ว",
    member,
    lineNotification
  });
}
const nickname =
        String(body.nickname || "").trim();

      const fullName =
        String(body.fullName || "").trim();

      const phone =
        String(body.phone || "").trim();

      const memberStatus =
        String(
          body.memberStatus || "active"
        ).trim();
        const membershipStartDate =
  String(body.membershipStartDate || "").trim();

const membershipExpiryDate =
  String(body.membershipExpiryDate || "").trim();

      const classIds = Array.isArray(
        body.classIds
      )
        ? body.classIds
            .map(Number)
            .filter(Number.isInteger)
        : [];

      if (!nickname && !fullName) {
        return json(
          {
            error:
              "กรุณากรอกชื่อเล่นหรือชื่อจริง"
          },
          400
        );
      }

      if (
        ![
          "active",
          "inactive",
          "suspended"
        ].includes(memberStatus)
      ) {
        return json(
          {
            error:
              "สถานะสมาชิกไม่ถูกต้อง"
          },
          400
        );
      }

      const supabaseHeaders = {
        apikey: supabaseSecretKey,
        Authorization:
          `Bearer ${supabaseSecretKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation"
      };

      const memberResponse = await fetch(
        `${supabaseUrl}/rest/v1/members`,
        {
          method: "POST",
          headers: supabaseHeaders,
          body: JSON.stringify({
            nickname: nickname || null,
            full_name: fullName || null,
            phone: phone || null,
            member_status: memberStatus,
            membership_start_date:
            membershipStartDate || null,
            membership_expiry_date:
            membershipExpiryDate || null,
            is_guest: false
          })
        }
      );

      if (!memberResponse.ok) {
        const details =
          await memberResponse.text();

        return json(
          {
            error:
              "เพิ่มข้อมูลสมาชิกไม่สำเร็จ",
            details
          },
          500
        );
      }

      const createdMembers =
        await memberResponse.json();

      const member =
        createdMembers[0];

      if (!member?.id) {
        return json(
          {
            error:
              "เพิ่มสมาชิกแล้ว แต่ไม่พบ member id"
          },
          500
        );
      }

      let enrollments = [];

      if (classIds.length > 0) {
        const uniqueClassIds = [
          ...new Set(classIds)
        ];

        const enrollmentRows =
          uniqueClassIds.map(
            (classId) => ({
              member_id: member.id,
              class_id: classId,
              status: "active"
            })
          );

        const enrollmentResponse =
          await fetch(
            `${supabaseUrl}/rest/v1/member_classes`,
            {
              method: "POST",
              headers: supabaseHeaders,
              body: JSON.stringify(
                enrollmentRows
              )
            }
          );

        if (!enrollmentResponse.ok) {
          const details =
            await enrollmentResponse.text();

          return json(
            {
              error:
                "สร้างสมาชิกสำเร็จ แต่ลงทะเบียนคลาสไม่สำเร็จ",
              member,
              details
            },
            500
          );
        }

        enrollments =
          await enrollmentResponse.json();
      }

      return json({
        success: true,
        member,
        enrollments
      });
    } catch (error) {
  console.error("Create member error:", error);

  return json(
    {
      error: "ระบบเพิ่มสมาชิกเกิดข้อผิดพลาด",
      details:
        error && typeof error === "object" && "details" in error
          ? error.details
          : error instanceof Error
            ? error.message
            : String(error)
    },
    500
  );
}
  }
};

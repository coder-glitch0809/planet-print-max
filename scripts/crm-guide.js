const admin = require('firebase-admin');
const { crmGuideChats, crmGuideText } = require('../telegram-staff');
require('dotenv').config({quiet:true});

async function main() {
  const send = process.argv.includes('--send');
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const text = crmGuideText();
  if (!token || text.length > 4000) throw Error('Configuration or guide length');
  admin.initializeApp({credential:admin.credential.cert(require('../firebase-config.json'))});
  const db = admin.firestore();
  try {
    const [users,links] = await Promise.all([
      db.collection('users').select('role','phone','permissions').get(),
      db.collection('telegramStaff').select('accountId','phone','chatId','userId').get()
    ]);
    const records = snap => snap.docs.map(doc=>({...doc.data(),id:doc.id}));
    const recipients = crmGuideChats(records(users),records(links));
    console.log({eligible:recipients.eligible,privateChats:recipients.chats.length,length:text.length});
    if (!recipients.chats.length) return;
    const api = async (method,body) => {
      const response = await fetch('https://api.telegram.org/bot'+token+'/'+method,{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)
      });
      const data = await response.json();
      if (!data.ok) throw Object.assign(Error(),{code:data.error_code});
      return data.result;
    };
    if (!send) {
      console.log({botAvailable:!!(await api('getMe',{})).is_bot});
      return;
    }
    let delivered=0;
    for (const chat_id of recipients.chats) {
      const chat = await api('getChat',{chat_id});
      if (chat.type!=='private'|| String(chat.id)!==chat_id) continue;
      const msg = await api('sendMessage',{chat_id,text,protect_content:true,disable_web_page_preview:true});
      if (msg.message_id && String(msg.chat.id)===chat_id) console.log({delivered:++delivered});
    }
  } finally { await db.terminate(); }
}
main().catch(e=>{ console.error('CRM guide:',e.cause?.code || e.code || e.name); process.exitCode=1; });

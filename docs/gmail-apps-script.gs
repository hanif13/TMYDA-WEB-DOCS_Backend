/**
 * ส่งอีเมลของระบบสมาชิกผ่าน Gmail (ฟรี ~100 ฉบับ/วัน) — Google Apps Script web app
 *
 * วิธีติดตั้ง (ทำครั้งเดียว ด้วยบัญชี Gmail ที่จะใช้ส่ง เช่น tmyda.info@gmail.com):
 * 1. เปิด https://script.google.com → New project → วางโค้ดนี้แทนโค้ดเดิม → บันทึก
 * 2. Project Settings (รูปเฟือง) → Script Properties → Add property
 *      ชื่อ MAIL_SECRET  ค่า = รหัสลับยาว ๆ ที่ตั้งเอง (ใช้ค่าเดียวกับ GAS_MAIL_SECRET ใน Railway)
 * 3. Deploy → New deployment → Select type: Web app
 *      Execute as: Me   ·   Who has access: Anyone   → Deploy → อนุญาตสิทธิ์ (Allow)
 * 4. คัดลอก Web app URL (ลงท้าย /exec) ไปใส่ GAS_MAIL_URL ใน Railway
 *
 * ระบบหลังบ้านจะส่ง { secret, to, subject, html, name } มาเป็น JSON — ไม่มีรหัสลับใดอยู่ในโค้ดนี้
 */
function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('MAIL_SECRET');
    if (!secret || body.secret !== secret) return json_({ ok: false, error: 'forbidden' });
    if (!body.to || !body.subject || !body.html) return json_({ ok: false, error: 'missing fields' });
    GmailApp.sendEmail(body.to, body.subject, 'กรุณาเปิดอีเมลนี้ในโปรแกรมที่แสดง HTML ได้', {
      htmlBody: body.html,
      name: body.name || 'กลุ่มฟิตยะตุลฮัก',
    });
    return json_({ ok: true, remaining: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

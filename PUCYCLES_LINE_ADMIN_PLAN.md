# PUCYCLES — LINE Admin Notification Setup & Testing Guide

ระบบแจ้งเตือนแอดมินผ่าน **LINE Messaging API (LINE Official Account)** สร้างและเตรียมโค้ดไว้ครบทุกส่วนแล้ว เหลือเพียงเชื่อมต่อ LINE OA + ใส่ Env บน Vercel + สร้าง Webhook บน Supabase ครับ

---

## 4 เหตุการณ์ที่ระบบส่งแจ้งเตือนเข้า LINE อัตโนมัติ

1. **ออเดอร์ใหม่เข้า (`new_order`)**
   - แยกหัวข้อชัด: 🇹🇭 ออเดอร์ในประเทศ vs 🌍 ออเดอร์ต่างประเทศ (ต้องแจ้งค่าส่ง)
   - แสดงเลขออเดอร์, ชื่อ, อีเมล, ประเทศ/เมือง/รหัสไปรษณีย์, **น้ำหนักรวม (kg)** (สำหรับต่างชาติ), รายการสินค้า, ยอดรวม THB และปุ่มกดเข้าหน้าออเดอร์นั้นทันที
2. **ลูกค้าต่างชาติกดยอมรับค่าส่งแล้ว (`shipping_quote_accepted`)**
   - แจ้งยอดสินค้า + ค่าส่ง + ยอดรวมสุทธิ THB ที่ลูกค้าตกลงแล้ว (Western Union) พร้อมปุ่มเข้าออเดอร์
3. **ลูกค้าแนบสลิปโอนเงิน (`payment_submitted`)**
   - แสดงรูปสลิปในการ์ด (พร้อมปุ่มเปิดรูปเต็ม) + ยอดที่ต้องได้รับ (THB) + ปุ่ม **"ตรวจสลิปและยืนยัน"**
4. **ออเดอร์ถูกยกเลิก (`cancelled`)**
   - แจ้งเลขออเดอร์, ชื่อลูกค้า, สาเหตุ (ลูกค้ายกเลิก / แอดมินยกเลิก / หมดเวลาจองอัตโนมัติ) พร้อมแจ้งว่าคืนยอดจองสินค้ากลับสต็อกแล้ว

*(เหตุการณ์อื่น เช่น `low_stock` หรือเปลี่ยนสถานะยิบย่อย ระบบจะไม่ส่งเข้า LINE เพื่อประหยัดโควต้า 200 ข้อความฟรี/เดือน)*

---

## คำสั่งแอดมินที่ใช้ได้ทันทีในกลุ่ม LINE (Reply ฟรี ไม่เสียโควต้า)

1. **ยืนยัน / ปฏิเสธสลิปผ่านปุ่มบนการ์ดสลิป:**
   - กด `✅ ยืนยันรับเงิน` -> บอทถามย้ำ 1 จังหวะ -> กด `✅ ยืนยันเลย` -> ตัดสต็อกและเปลี่ยนสถานะเป็น `paid` ทันที
   - กด `❌ ปฏิเสธสลิป` -> เลือกเหตุผลสำเร็จรูป (EN/TH) หรือพิมพ์เอง `ปฏิเสธ <4ตัวท้าย> <เหตุผล>`
2. **แจ้ง / แก้ไขค่าส่งต่างประเทศ:**
   - พิมพ์ `ค่าส่ง <4ตัวท้าย> <บาท>` หรือ `quote <4ตัวท้าย> <บาท>` เช่น `ค่าส่ง F136 1450`
3. **เช็กงานค้างทั้งหมด:**
   - พิมพ์ `ค้าง` หรือ `สรุป`
4. **ดูคำสั่งทั้งหมด / เช็กสถานะ:**
   - พิมพ์ `คำสั่ง`, `เช็ค`, หรือ `id`

*(ต้องรันไฟล์ [202612300002_line_bot_admin_actions.sql](supabase/migrations/202612300002_line_bot_admin_actions.sql) ใน Supabase SQL Editor ก่อนใช้งานคำสั่งเหล่านี้)*

---

## ขั้นตอนการเชื่อมต่อและทดสอบ (ทำตามลำดับ 1 -> 5)

### ขั้นตอนที่ 1: รัน SQL Migration บน Supabase
นำไฟล์ [202612270001_line_admin_notifications.sql](supabase/migrations/202612270001_line_admin_notifications.sql) ไปรันใน **Supabase Dashboard -> SQL Editor**
- เพิ่มการแจ้งเตือนตอน `cancelled` และ `shipping_quote_accepted`
- สร้างตาราง `public.line_notification_logs` กันส่งซ้ำและเก็บประวัติการส่ง

### ขั้นตอนที่ 2: เตรียมค่าจาก LINE Developers Console
1. สร้าง LINE Official Account -> เปิด **Messaging API**
2. เปิดอนุญาตให้บอทเข้ากลุ่มได้ (**LINE Official Account Manager -> Settings -> Response settings -> Allow account to join group chats = Enabled**) และปิด Auto-reply messages (เพื่อให้บอทไม่ตอบมั่ว)
3. ใน **LINE Developers Console -> Messaging API Channel** คัดลอก 2 ค่า:
   - `Channel secret` (แท็บ Basic settings) -> ใช้เป็น `LINE_CHANNEL_SECRET`
   - `Channel access token (long-lived)` (แท็บ Messaging API -> กด Issue) -> ใช้เป็น `LINE_CHANNEL_ACCESS_TOKEN`

### ขั้นตอนที่ 3: หา Group ID / User ID อัตโนมัติ (ง่ายมาก!)
1. ใส่ค่า `LINE_CHANNEL_ACCESS_TOKEN` และ `LINE_CHANNEL_SECRET` ลงใน **Vercel -> Project Settings -> Environment Variables** แล้ว Redeploy
2. ใน **LINE Developers Console -> Messaging API -> Webhook settings**:
   - Webhook URL: `https://<โดเมนเว็บของคุณ>/api/webhooks/line-bot`
   - กด **Verify** (ต้องขึ้น Success) และเปิด **Use webhook**
3. **เชิญบอทเข้ากลุ่มแอดมิน** (หรือแอดเพื่อนคุย 1:1) -> บอทจะส่ง **`Group ID`** (ขึ้นต้นด้วย `C...`) หรือ **`User ID`** (ขึ้นต้นด้วย `U...`) มาให้ทันที *(หรือพิมพ์คำว่า `id` ในแชทได้ตลอดเวลา)*
4. คัดลอก ID ที่ได้ไปใส่ใน Vercel Env ชื่อ `LINE_ADMIN_TARGET_ID` *(ใส่หลายกลุ่ม/หลายคนได้โดยคั่นด้วยลูกน้ำ `,`)*

### ขั้นตอนที่ 4: ใส่ Env บน Vercel ให้ครบทั้ง 5 ตัวแล้ว Redeploy
| Variable | แหล่งที่มา |
| --- | --- |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Developers Console -> Messaging API -> Channel access token |
| `LINE_CHANNEL_SECRET` | LINE Developers Console -> Basic settings -> Channel secret |
| `LINE_ADMIN_TARGET_ID` | ID ที่บอทตอบกลับตอนเข้ากลุ่มหรือตอนพิมพ์ `id` (เช่น `Cxxxxxxxx...`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Dashboard -> Project Settings -> API -> `service_role` secret key |
| `SUPABASE_WEBHOOK_SECRET` | ตั้งรหัสสุ่มยาวๆ เอง (เช่น 32+ ตัวอักษร) เพื่อใช้คู่กับขั้นตอนที่ 5 |

*(และตรวจสอบว่า `NEXT_PUBLIC_SITE_URL` ตั้งเป็น `https://<โดเมนจริงของคุณ>` เพื่อให้ปุ่มเปิดออเดอร์ใน LINE กดลิงก์ได้ถูกต้อง)*

### ขั้นตอนที่ 5: ตั้งค่า Supabase Database Webhook
ไปที่ **Supabase Dashboard -> Database -> Webhooks -> Create a new hook**:
- **Name:** `pucycles-line-notify`
- **Table:** `public.admin_notifications`
- **Events:** เลือกเฉพาะ **`Insert`**
- **Type:** `HTTP Request`
- **Method:** `POST`
- **URL:** `https://<โดเมนเว็บของคุณ>/api/webhooks/line-notify`
- **HTTP Headers:** เพิ่ม 2 บรรทัด:
  - `Content-Type`: `application/json`
  - `x-webhook-secret`: `<ค่าเดียวกับ SUPABASE_WEBHOOK_SECRET บน Vercel>`

---

## วิธีทดสอบ
1. เข้าหน้าเว็บ `/admin/settings` -> ดูการ์ด **"แจ้งเตือนผ่าน LINE"** ต้องขึ้นสถานะสีเขียว **"เชื่อมต่อ LINE พร้อมใช้งาน"**
2. กดปุ่ม **"ส่งข้อความทดสอบเข้า LINE"** -> การ์ดทดสอบสีเขียวจะเด้งเข้า LINE ทันที
3. ลองสั่งซื้อทดสอบ (ทั้งไทยและต่างชาติ), ลองกดยอมรับค่าส่ง, ลองแนบสลิป, และลองกดยกเลิก -> ตรวจสอบว่าทั้ง 4 การ์ดเด้งครบและปุ่มกดเปิดออเดอร์ใช้งานได้จริง!
4. *(ถ้าส่งไม่เข้า)* เช็กตาราง `public.line_notification_logs` ใน Supabase จะเห็น error ชัดเจนทุกครั้ง

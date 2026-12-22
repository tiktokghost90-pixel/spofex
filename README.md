# Spofex - متجر البرمجيات

متجر حديث لبيع بطاقات وأكواد البرمجيات مع نظام دفع بالعملات المشفرة.

## التشغيل المحلي (بدون قاعدة بيانات)

الموقع يعمل حالياً بـ localStorage للتطوير والاختبار:

```bash
npm install
npm run dev
```

افتح http://localhost:5173

## لوحة الإدارة

اذهب إلى `#admin` أو انقر على "Admin" في التذييل

كلمة المرور: `skodler`

### إعدادات اللوحة

1. **Discord Invite URL**: رابط دعوة سيرفر Discord الخاص بك
2. **Discord Webhook URL**: رابط webhook Discord لإرسال إشعارات الطلبات
3. **Accent Color**: لون الموقع (مثال: #8b7cff)
4. **Binance Pay ID**: معرف Binance Pay الخاص بك
5. **USDT Address**: عنوان محفظة USDT
6. **USDT Network**: الشبكة (TRC20, ERC20, BEP20)

### إدارة المنتجات

- إضافة منتجات جديدة
- تعديل الاسم والوصف والصورة
- تعديل الأسعار والمخزون لكل خطة

### الطلبات

- عرض جميع الطلبات
- معلومات العميل والمنتج والدفع

## إعداد قاعدة البيانات (للإنتاج)

### Cloudflare D1

```bash
npx wrangler d1 create spofex
```

ضع `database_id` في `wrangler.toml`

```bash
npx wrangler d1 migrations apply spofex --local
```

### Cloudflare R2 (لصور الإثبات)

```bash
npx wrangler r2 bucket create spofex-proofs
```

### النشر

```bash
npm run build
npx wrangler pages deploy dist
```

### متغيرات البيئة

في إعدادات Cloudflare Pages:

```
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN
ADMIN_SALT=your_salt
ADMIN_PASSWORD_HASH=your_hash
PAY_BINANCE_ID=your_binance_id
PAY_USDT_ADDRESS=your_usdt_address
PAY_USDT_NETWORK=TRC20
```

## إنشاء كلمة مرور الإدارة

```bash
node hash-password.mjs "your-password"
```

## الميزات

- ✅ تصميم حديث وعصري
- ✅ دعم RTL واللغة الإنجليزية
- ✅ الدفع بـ Binance Pay و USDT
- ✅ إشعارات Discord webhook للطلبات
- ✅ إدارة المخزون
- ✅ لوحة إدارة كاملة
- ✅ نظام سلة التسوق
- ✅ صور المنتجات

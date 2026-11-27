# HelloTalk Clone 🌍

تطبيق اجتماعي متكامل لتبادل اللغات والتواصل الصوتي، مبني بـ Python + WebSockets + SQLite.

> 🚀 مستوحى من تطبيق HelloTalk — بني بالكامل من الصفر بكود مفتوح المصدر.

---

## ✨ المميزات

| الميزة | التفاصيل |
|---|---|
| 👤 **الحسابات** | تسجيل، دخول، JWT tokens، بروفايل، صورة متحركة (WebP/GIF) |
| 🏠 **الفيد** | منشورات، إعجاب، تعليق، صور وفيديوهات، Infinite Scroll |
| 🔍 **اكتشف** | استكشاف المنشورات العامة وبحث المستخدمين |
| 💬 **شات برايفت** | رسائل فورية 1-على-1 عبر WebSocket Real-Time |
| 👥 **المتابعة** | Follow/Unfollow + قوائم متابعين ومتابَعين |
| 🌍 **لغات** | Native / Learning language badges كما في HelloTalk |
| 🔴 **أونلاين** | مؤشر متواجد/غير متواجد real-time |
| 📱 **APK جاهز** | تطبيق أندرويد WebView يتصل بالسيرفر |

---

## 🚀 تشغيل محلي

### المتطلبات
- Python 3.11+
- pip

### الخطوات

```bash
# 1. استنسخ المشروع
git clone https://github.com/YOUR_USERNAME/hellotalk-clone.git
cd hellotalk-clone

# 2. ثبّت المتطلبات
pip install -r requirements.txt

# 3. شغّل السيرفر
python server.py
```

ثم افتح المتصفح على: **http://localhost:8080**

---

## 📱 تطبيق الأندرويد (APK)

ملف `HelloTalk.apk` يمكن تحميله وتثبيته مباشرة على أي هاتف أندرويد.

بعد التثبيت، افتح التطبيق وأدخل رابط السيرفر (IP جهازك على شبكة Wi-Fi المحلية).

---

## 🗄️ قاعدة البيانات

SQLite — يُنشأ ملف `hellotalk.db` تلقائياً عند أول تشغيل.

**الجداول الرئيسية:**
- `users` — الحسابات والبروفايلات
- `posts` / `likes` / `comments` — المنشورات والتفاعلات
- `follows` — نظام المتابعة
- `conversations` / `messages` — المحادثات الخاصة

---

## 🛠️ التقنيات المستخدمة

| الطبقة | التقنية |
|---|---|
| Backend | Python 3.11 + aiohttp |
| Database | SQLite3 (built-in) |
| Auth | JWT manual (hmac + hashlib) |
| Real-time | WebSockets |
| Frontend | Vanilla HTML / CSS / JavaScript |
| Android | Java (WebView) + Android SDK |

---

## 📂 هيكل المشروع

```
hellotalk-clone/
├── server.py          ← الخادم الرئيسي (REST API + WebSocket)
├── database.py        ← طبقة قاعدة البيانات SQLite
├── auth.py            ← نظام المصادقة JWT
├── requirements.txt   ← متطلبات Python
├── Procfile           ← للنشر على Heroku/Railway
├── HelloTalk.apk      ← تطبيق الأندرويد الجاهز
└── static/
    ├── index.html     ← واجهة SPA
    ├── style.css      ← التصميم الكامل
    ├── app.js         ← منطق التطبيق
    └── avatars/       ← الصور الافتراضية
```

---

## 🔐 الأمان

- كلمات المرور مشفرة بـ SHA-256
- المصادقة عبر JWT tokens (صالحة 30 يوم)
- CORS مفتوح (للتطوير المحلي)
- التحقق من صلاحيات المستخدم في كل API endpoint

---

## 📄 الرخصة

MIT License — مفتوح المصدر بالكامل.

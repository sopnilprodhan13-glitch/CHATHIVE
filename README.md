# ChatHive — Real-Time Chat, HD Calls & 4GB+ P2P File Sharing

শুধুমাত্র **GitHub Pages**-এ আপলোড করলেই কোনো আলাদা সার্ভার সেটআপ ছাড়াই ক্রস-ডিভাইস P2P চ্যাট, অডিও/ভিডিও কল, ভয়েস নোট, ৪ জিবি+ ফাইল ট্রান্সফার এবং ইনস্টলযোগ্য PWA কাজ করে!

## ১. GitHub দিয়ে লাইভ করার নিয়ম (মাত্র ২ ধাপ)

1. পুরো ফোল্ডারটি আপনার GitHub রিপোজিটরিতে পুশ/আপলোড করুন।
2. GitHub-এ **Settings → Pages → Build and deployment → Source: Deploy from a branch (`main` / `/ (root)`)** সিলেক্ট করে **Save** দিন।
3. পাওয়া `https://<username>.github.io/<repo>/` লিংকটি আপনার এবং বন্ধুর ফোনে খুলুন:
   - দুজনে **Continue with Email → Signup now** দিয়ে অ্যাকাউন্ট তৈরি করুন (উদাঃ `@alice` এবং `@bob`)।
   - দুজন অনলাইনে থাকা অবস্থায় `@username` সার্চ করে বা **🔗 Share My Invite Link** পাঠিয়ে বন্ধু যুক্ত করুন, চ্যাট করুন, কল করুন ও ৪ জিবি+ ফাইল শেয়ার করুন!

## ২. ঐচ্ছিক: অতিরিক্ত ক্লাউড ফিচার (চাইলে পরে যুক্ত করতে পারেন)

- **Firebase Auth (Google/Facebook) ও অফলাইন চ্যাট হিস্ট্রি**:
  - Firebase Console-এ প্রজেক্ট খুলে [`firebase/firestore.rules`](./firebase/firestore.rules) এবং [`firebase/database.rules.json`](./firebase/database.rules.json) সেট করুন, তারপর সাইটের **☁️ Connect Firebase** বাটন থেকে Config সেভ করুন।
- **অ্যাপ বন্ধ থাকা অবস্থায় Background Web Push**:
  - [`render.yaml`](./render.yaml) ব্যবহার করে `push-server/` Render-এ ডিপ্লয় করে URL-টি সাইটের Cloud Setup-এ বসিয়ে দিন।
- **অফলাইন ৪ জিবি+ স্টোরেজ (Cloudflare R2)**:
  - [`r2-worker/worker.js`](./r2-worker/worker.js) Cloudflare Worker-এ ডিপ্লয় করুন।

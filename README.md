# NYFF HR — desktop (Electron)

HR tizimining **NYFF (New York Fast Food) versiyasi**: `NestJS_HR_System_NYFF` (backend) va `ReactJS_HR_System_NYFF`
(UI) ni bitta Windows dasturiga ("NYFF HR") yig'adi. Asli — `../ElectronJS_HR_System` ("HR System", boshqa mijozlar
uchun); bu nusxa undan alohida dastur (o'z nomi, `appId`, baza va sozlamalar papkasi), bir kompyuterda ikkalasi
to'qnashmaydi (faqat 3001-port — bir vaqtda bittasi ishlaydi).
Reja: [../NestJS_HR_System_NYFF/PLAN.md](../NestJS_HR_System_NYFF/PLAN.md).

Har NYFF filialida kassir kompyuteriga o'rnatiladi: terminal hodisalarini qabul qiladi (davomat, oylik, Telegram —
odatdagidek) va Sozlamalar → **NYFF** da markaz manzili hamda filialning HR kaliti kiritilsa, terminalda **Kirish /
Chiqish** bosib o'tilgan hodisalarni NYFF markaziga (`https://fast.newyork24.uz`) yuboradi; hodisa bo'lmasa ham har 5
daqiqada "tirikman" xabari ketadi. NYFF ulanganda oylik, ish rejasi, ruxsat va to'lovlar NYFF admin panelida ("HR davomat")
yuritiladi — xodimlar ismi va o'tishlari markazga boradi, rasm bormaydi; Telegram boti ham hamma filialga bitta bo'lishi
mumkin (admin panelda ulanadi). "NYFF Offline" (kassaning offline dasturi) bilan aloqasi yo'q.

## Qanday ishlaydi

- Backend Electron'ning fon jarayonida (`utilityProcess`) ishlaydi va UI'ni o'zi beradi: `http://127.0.0.1:3001`.
  Boshqa kompyuterlar `http://<kompyuter-IP>:3001` orqali ulanadi.
- **Windows bilan birga yashirin ishga tushadi** (`--hidden`, faqat tray). Tray menyusida yoqib-o'chiriladi.
- Oyna yopilsa dastur **tray'da ishlashda davom etadi** — terminal hodisalari qabul qilinadi va NYFF'ga yuboriladi.
  To'liq to'xtatish faqat tray → "To'xtatish va chiqish" (tasdiqlash bilan).
- Backend tushib qolsa **o'zi qayta ko'tariladi** (5 s → 60 s gacha).
- Kompyuter yonganda PostgreSQL kech ko'tarilsa — 2 daqiqagacha kutadi.
- O'rnatuvchi Windows Firewall'da dastur va 3001-portni ochadi (qoidalar — "NYFF HR", administrator huquqi so'raladi).

## Talablar

- Windows 10/11 x64, PostgreSQL 16+ (servis sifatida).

## Sozlamalar va ma'lumotlar

`%APPDATA%\NYFF HR\`:

| Fayl / papka | Nima |
|---|---|
| `config.json` | Port (3001), PostgreSQL ulanishi (`db`: standart `postgres` / `root`, baza `hr_nyff`), JWT kaliti, `storageDir`, `autoStart` |
| `logs\backend.log` | Jurnal (oldingisi — `backend.prev.log`) |

Barcha ma'lumot, xodim rasmlari ham, NYFF sozlamasi (manzil, HR kaliti) va yuborilmagan hodisalar navbati ham,
PostgreSQL bazasida turadi — boshqa kompyuterga o'tishda bazani ko'chirish yetadi. Hodisa suratlari saqlanmaydi: faqat
Telegram xabari bilan yuboriladi va yetkazilgach o'chiriladi (NYFF'ga surat yuborilmaydi).
`storageDir` (`data\storage\`) faqat eski versiyadan yangilanganda o'qiladi (NYFF versiyasida ishlatilmaydi).

PostgreSQL paroli boshqacha bo'lsa — `config.json` dagi `db.password` ni o'zgartirib, dasturni qayta oching
(xato oynasidagi "Sozlamalar faylini ochish" tugmasi faylni ko'rsatadi).

## Yig'ish

```bash
npm install
node node_modules/electron/install.js   # Electron binary yuklanmagan bo'lsa (node_modules/electron/dist bo'sh)
npm run build        # UI + backend (_NYFF nusxalaridan) → app-resources/, keyin dist/NYFF-HR-Setup-<versiya>.exe
npm start            # dev: app-resources/ dan ishga tushirish (avval npm run prepare-app)
npm start -- --hidden
```

Windows ikonkasi — tayyor `build/icon.ico` (16…256, `build/icon.png` dan yasalgan). electron-builder 26 PNG'ni `.ico` ga
o'zi o'girmoqchi bo'lganda uning ikonka vositasi (`icons@1.1.0`, wasm) ba'zi kompyuterlarda
`WebAssembly.Memory(): could not allocate memory` bilan yiqiladi; tayyor `.ico` berilsa u chaqirilmaydi. `icon.png`
o'zgarsa `icon.ico` ni ham qayta yasang (kamida 256×256 bo'lsin).

`npm start` VS Code terminalida ham ishlaydi (`scripts/start.js` VS Code uzatadigan `ELECTRON_RUN_AS_NODE` ni olib tashlaydi).
`HR_DESKTOP_DATA_DIR` — test uchun boshqa ma'lumotlar papkasi (o'z `config.json` i bilan).

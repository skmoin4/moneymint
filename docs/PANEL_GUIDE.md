# MoneyMint Panel — User Guide (Hinglish)

Ye guide aapke aur aapke staff ke liye hai: panel roz kaise chalana hai. Har kaam ke steps
diye hain. Screen pe jo naam dikhte hain (English me), guide me wahi likhe hain taaki dhoondhna
aasaan ho.

> Panel ka address: `https://panel.<aapka-domain>` (deploy ke baad). Sab log — Admin, Master
> Distributor (MD), Distributor, Retailer — isi panel me login karte hain; har role ko sirf
> uske kaam ke menu dikhte hain.

**Sections**
1. [Login aur account ki suraksha](#1-login-aur-account-ki-suraksha)
2. [Kaun kya kar sakta hai](#2-kaun-kya-kar-sakta-hai)
3. [Admin: roz ka kaam (Dashboard, Pendings, Complaints)](#3-admin-roz-ka-kaam)
4. [Network banana: MD, Distributor, Retailer](#4-network-banana)
5. [KYC approve karna](#5-kyc-approve-karna)
6. [Commission set karna](#6-commission-set-karna)
7. [Paisa: balance dena, balance requests, payouts](#7-paisa)
8. [Vendor (API) jodna aur routing](#8-vendor-api-jodna-aur-routing)
9. [Transactions, refund aur reports](#9-transactions-refund-aur-reports)
10. [Integrations: SMS, WhatsApp, Email, bank verify, payout, AEPS](#10-integrations)
11. [System Health, Security aur Settings](#11-system-health-security-aur-settings)
12. [Distributor / MD ke liye](#12-distributor--md-ke-liye)
13. [Retailer ke liye](#13-retailer-ke-liye)
14. [Roz / hafte ki checklist](#14-roz--hafte-ki-checklist)
15. [Aam sawaal (FAQ)](#15-aam-sawaal-faq)

---

## 1. Login aur account ki suraksha

![Login](guide/00-login.jpg)

- Mobile number + password se login. Password bhool gaye → login page pe **Forgot password**
  → mobile pe OTP aayega.
- **Login Security** (menu me sabse upar): yahan
  - **Two-factor login** on karein — Google Authenticator / Microsoft Authenticator app se
    6-digit code. Admin ke liye ye **zaroor** on karein. Setup ke baad dikhne wale
    **recovery codes** kahin surakshit likh lein (phone kho jaye to inse login hoga).
  - **Active sessions** — kaun-kaun se device se aap logged in ho. Koi anjaan device dikhe to
    **Sign out** dabayein aur password badal dein. **Log out of all devices** sab jagah se
    nikal deta hai.
  - **Change password**.
  - (Sirf Admin) **Require two-factor login** — kisi role ke sab users ke liye 2FA zaroori kar
    sakte ho.

![Login Security](guide/16-login-security.jpg)

Achhi baatein:
- Galat password 10 baar → wo account 15 minute ke liye lock (OTP login tab bhi chalega).
- Panel 30 minute ka token use karta hai aur khud renew kar leta hai; 30 din tak use na karo
  to dobara login karna padta hai.

## 2. Kaun kya kar sakta hai

| Kaam | Admin | MD | Distributor | Retailer |
|---|---|---|---|---|
| Recharge, bill, DMT, AEPS karna | ✔ | ✔ | ✔ | ✔ |
| Apne niche users banana | ✔ (MD) | ✔ (Distributor) | ✔ (Retailer) | — |
| Niche walon ko balance transfer | ✔ | ✔ | ✔ | — |
| Balance request approve (apne direct users ki) | ✔ | ✔ | ✔ | — |
| Apne network ki reports / transactions dekhna | ✔ sab | ✔ apna network | ✔ apna network | sirf apni |
| Pending ka "Check status" | ✔ | ✔ | ✔ | — |
| Transaction ko haath se Success/Fail/Refund | ✔ | — | — | — |
| KYC approve / reject | ✔ | sirf dekh sakte | sirf dekh sakte | apna KYC bharna |
| Commission packs banana | ✔ | — | — | — |
| Payout (bank withdrawal) approve | ✔ | sirf dekh sakte | sirf dekh sakte | withdraw request |
| Vendor (API), routing, integrations, settings | ✔ | — | — | — |
| Kaunsa vendor (API) laga, vendor ka jawab, vendor margin, API-wise report | ✔ | — | — | — |

> Haath se settle/refund sirf Admin isliye kar sakta hai kyunki usme vendor ki pushti ke bina
> paisa hilta hai — distributor aur retailer mil ke galat refund na le sakein. Aap kis vendor se
> recharge karwate ho aur vendor kitna margin deta hai, ye bhi sirf Admin ko dikhta hai; baaki sab
> ko sirf operator, status aur operator ref (receipt wala number) dikhta hai.

## 3. Admin: roz ka kaam

### Dashboard

![Dashboard](guide/01-dashboard.jpg)

Upar ke boxes: **Pending Transactions**, **Balance Requests**, **Complaints**, **KYC Update
Requests** — inme jo bhi number 0 se zyada ho, wahi aaj ka kaam hai. Box pe click karke seedha
us page pe jaate hain. Neeche aaj ki sale, vendor (API) wise sale aur balance dikhte hain.

### Pendings (sabse zaroori)

![Pendings](guide/10-pending.jpg)

**Reports → Pendings**. PENDING matlab vendor ne abhi pakka jawab nahi diya. Paisa retailer ke
wallet se kat chuka hai aur ruka hua hai.

Kya karein:
1. Ghabrayein nahi — system khud vendor se poochhta rehta hai (pehli baar ~1.5 minute baad,
   phir har 2 minute, ~1 ghante tak). Vendor ka callback aate hi bhi settle ho jaata hai.
2. Bahut der se pending ho to row ka **Check status** dabayein (vendor se abhi poochhega).
3. Vendor ke portal / support se pakka pata karein. Tabhi:
   - recharge hua tha → **Action → Success** (operator ref daal sakte ho),
   - nahi hua → **Action → Failed** (paisa retailer ko wapas).
4. **Kabhi bhi andaze se Failed mat karein** — agar vendor ne recharge kar diya tha aur aapne
   Failed karke paisa lauta diya, to nuksaan aapka hai.
5. Kai rows ek saath: checkbox lagayein → **Apply action** → Go.
6. **Send to API** (sirf Admin): vendor ne request kabhi receive hi nahi ki ho (pakka pata ho)
   tabhi doosre API pe bhejein — warna double recharge ho sakta hai.

### Complaints

![Complaints](guide/13-complaints.jpg)

**Reports → Complaints**. Har complaint ek ticket hai (ticket #, priority, kisko assign).
Ticket kholein → transaction ki details dekhein → reply likhein (user ko notification jaata
hai) → **Internal note** sirf staff ko dikhta hai → status **Resolved / Closed** karein.

## 4. Network banana

![Users](guide/02-users.jpg)

**Users → Users List**:
- **Add User**: naam, mobile, password, role. Admin MD banata hai, MD Distributor, Distributor
  Retailer. (Naya user pehli baar login karke apna password badal le.)
- Upar **Which users**: "Everyone below me" (poora network) ya "Only my direct users". Role /
  status / naam se dhoondh sakte ho; **Under** column batata hai kiske niche hai.
- **Commission Pack** column: user ka pack yahin chunein (section 6).
- **Status**: Active / Inactive / Suspended — suspend karte hi wo user turant bahar ho jaata hai.
- AEPS ke liye retailer ka **AEPS outlet id** (AEPS switch se milta hai) yahin bharte hain.
- 2FA on wale user ka phone kho jaye to Admin yahin se uska 2FA reset kar sakta hai.

## 5. KYC approve karna

![KYC](guide/11-kyc.jpg)

**Users → KYC Requests** (sirf Admin approve kar sakta hai):
1. Request kholein: PAN, Aadhaar (aage-peeche), photo, dukaan ki photo, bank proof dekhein.
   Aadhaar number hamesha chhupa (XXXX XXXX 1234) dikhta hai.
2. **Duplicate warning** aaye (ye Aadhaar/PAN kisi aur account pe bhi hai) to dhyan se dekhein.
3. Sab theek → **Approve**. Galat → **Reject** + wajah likhein, aur jo document dobara chahiye
   unpe tick karein (baaki purane hi rahenge).
4. eKYC vendor jodne ke baad **eKYC Settings** tab me PAN check / Aadhaar OTP on kar sakte ho.

"KYC required for services" on karne pe bina approved KYC wale users recharge/DMT nahi kar
paate.

## 6. Commission set karna

![Commission Packs](guide/03-commission.jpg)

**Commission → Commission Packs**. Har user ka ek pack hota hai. Retailer ko uske pack ka rate
milta hai; upar wala Distributor / MD **apne rate aur neeche wale ke rate ka farak** kamata hai.

Udaharan (Jio ₹300): Retailer pack 2% (₹6), Distributor pack 2.5% (₹1.50), MD pack 2.8% (₹0.90).

Steps:
1. **New pack name** → **Add** (jaise "Retailer Gold", "Distributor Standard", "MD Standard").
2. Pack chunein → operator ki line me **+ Add slab** → Commission (user ko milta hai) ya
   Surcharge (user se liya jaata hai, DMT/BBPS me aam), % ya flat ₹, aur chahein to amount
   range (₹100–₹1000 alag, ₹1001–₹5000 alag).
3. Ek type ke sab operators ek saath: **Set for all** → operator type → value → Apply.
4. **Copy pack** se ek pack ki copy bana ke thoda badal sakte ho.
5. **TDS on commission** (%): har commission me se kata jaata hai (rate apne CA se poochh lein).
6. Users list me har user ka pack chunein.

Reports: **Commission Distribution** — har transaction pe kisko kitna mila, platform ka margin.

## 7. Paisa

### Balance dena (Transfer)

![Transfer](guide/04-transfer.jpg)

**Balance → Transfer Balance**: user chunein, amount, payment mode (Cash/NEFT/UPI…), UTR
(optional) → transfer. Paisa aapke wallet se kat ke unke wallet me jaata hai, dono ki ledger
me entry hoti hai. Admin apne wallet me paisa **self-fund** se daalta hai (platform ka float).

### Balance requests (retailer ne bank me paisa jama kiya)

![Balance requests](guide/21-dist-balance-requests.jpg)

**Balance → Balance Requests**: retailer amount + UTR + kis account me jama kiya, bhejta hai.
Uska direct upar wala (Distributor) bank statement me UTR milake **Approve** karta hai — paisa
approve karne wale ke wallet se retailer ko jaata hai. Ek UTR sirf ek baar chal sakta hai.
Apne bank account **Balance → Bank Details** me daalein (retailer ko wahi dikhte hain).

### Online top-up (Add Money)

Retailer **Add Money** se UPI / card / netbanking ya apne personal **UPI QR** se paisa daal
sakta hai — Razorpay ke confirm karte hi wallet me aata hai. **Main Payment Summary** me
Gateway / QR / Bank sab ka hisaab.

### Payouts (retailer ka paisa uske bank me)

![Payouts](guide/12-payouts.jpg)

**Balance → Payouts**: "Waiting approval" tab me requests. Account ka naam bank se verify hua
hai ya nahi, KYC naam se milta hai ya nahi — dekh ke **Approve** (bank ko bhej deta hai) ya
**Reject** (wajah likhein; paisa + fee wapas wallet me). "Processing" atka ho to **Check
status**; bank se pakka pata ho tabhi **Mark success / Mark failed**.
Kitne tak automatic jaye, fee, daily limit — **Integrations → Payouts** me set hota hai.

## 8. Vendor (API) jodna aur routing

Vendor (recharge API company) ka account khulne ke baad unka **API document** chahiye. Code me
koi badlav nahi lagta — sab panel se:

**Step 1 — API → Add API / APIs**

![Add API](guide/05-providers.jpg)

Naam, Code (jaise `VENDORX`), Type (Recharge / BBPS / DMT / AEPS), Base URL, API Key, API Secret
(vendor deta hai). Yahan vendor ka **wallet (float)** bhi dikhta hai — vendor ke paas jitna
paisa jama kiya, utna yahan **top-up** karein; har recharge pe ghatta hai.

**Step 2 — API → API Parsing Setting**

![API Parsing Setting](guide/07-api-parsing.jpg)

Vendor chunein, Mode **Live vendor API**. Vendor ke document se bharein:
1. **Recharge request**: Member ID, Method (GET/POST), **Recharge URL** jisme `{mobile}`
   `{amount}` `{opcode}` `{txnid}` `{apikey}` jaise khaane hain.
2. **Reading the reply**: status kis field me aata hai, success / failure / pending ke shabd,
   operator ref aur vendor txn id ke field.
3. **Status check URL** (pending ke liye).
4. **Callback**: upar dikhne wala **Callback URL** copy karke vendor ko dein; unke callback ke
   param naam bharein.
5. **Operator codes**: har operator ka vendor wala code ("Our code") aur vendor kitna margin
   deta hai ("Vendor margin to us").
6. **Preview** (request kaisi jaayegi) aur **Test a sample reply** (vendor ke document ka sample
   jawab chipka ke dekhein ki sahi padha ja raha hai) → **Save**.
Har request/jawab ka log neeche dikhta hai — gadbad ho to yahin dekhein.

**Step 3 — API → Provider API Setting**

![Provider API Setting](guide/06-provider-api-setting.jpg)

Har operator ke liye **API 1 → API 5**: pehle API 1 pe jaata hai; vendor bilkul na mile (down)
tabhi API 2. Upar ke tools: **Global API Update** (sab operators ka API 1 badlo), **Set API
Provider wise** (ek type ke sab operators), **Api to Api Switch** (ek vendor ki jagah doosra),
**Stop All Api Users**. "When an API replies FAILED, try the next API" on karein to FAILED pe
agla API try hota hai (PENDING kabhi doosre API pe nahi jaata — double recharge se bachav).

**Step 4 (optional) — API → API Routing**

![API Routing](guide/08-api-routing.jpg)

Niyam bana sakte ho: "Jio ₹100–₹500 → API 2", "Gujarat circle → Vendor X", "raat 11–6 →
Vendor Y", kisi khaas user / API user ke liye alag vendor. **Test routing** se bina bheje dekh
lo ki kaunsa niyam lagega.

Baaki: **Operators** (operator jodna/band karna), **Operator Series** (number ki series → operator
+ circle, auto-detect ke liye), **Recharge Plans**, **Circles**.

## 9. Transactions, refund aur reports

![Transaction History](guide/09-transactions.jpg)

**Reports → Transaction History**: date, status, mobile, user, vendor, source (App/Web/API) se
filter; **Export** se CSV. Row me **Response** dabake vendor ka poora jawab aur logs.

**Refund** (sirf Admin, SUCCESS transaction pe — jaise complaint sahi nikli): Action → Refund.
Retailer ko poora paisa wapas, aur jisko commission / cashback mila tha unse wapas, vendor float
bhi wapas — sab ledger me. Ek transaction ka refund ek hi baar ho sakta hai.

**Add Transaction** (Manual): vendor ki taraf se hua transaction jo system me nahi aaya, uska
hisaab barabar karne ke liye.

**Insights / Reports**: Account Summary, Activation, Distributor Primary, Cashback, Profit (vendor
margin − payouts). **Account Ledger**: har rupaye ka aana-jaana.

## 10. Integrations

![Integrations](guide/14-integrations.jpg)

**Admin → Integrations** aur **Admin → SMS & Push** — sab vendor ke document se bharte hain.
Har ek me **Test mode** hai (sirf log, kuch bahar nahi jaata) aur ek **test bhejne** ka button.

| Tab | Kis liye | Kab on karein |
|---|---|---|
| SMS & Push → SMS Gateway | OTP, transaction SMS | DLT registration + SMS provider ke baad; har SMS template ka DLT ID bharein |
| SMS & Push → Push | App notification | Firebase key server pe lagne ke baad |
| Bank account verification | DMT beneficiary / payout account ka naam bank se check (penny-drop) | Vendor account ke baad; fee per check set karein |
| Payouts | Retailer ka paisa bank me | Payout account (RazorpayX / Cashfree) ke baad; vendor ko webhook URL dein |
| AEPS | Fingerprint se cash withdrawal / balance | AEPS switch account ke baad; retailers ke outlet id bharein |
| WhatsApp | WhatsApp pe messages, broadcast | Meta se templates approve hone ke baad |
| Email (SMTP) | Email broadcast, notification copy | SMTP account + domain SPF/DKIM ke baad |

## 11. System Health, Security aur Settings

![System Health](guide/15-system-health.jpg)

- **Admin → System Health**: har 5 minute check — atke pending, vendor float kam, backup purana,
  disk bhar rahi, server errors, payouts atke. Problem pe Telegram / webhook pe alert (server pe
  set karna hota hai). **Send test alert** se check karein.
- **Admin → Security & IP Whitelist**: Admin login sirf office IP se — IP whitelist; login aur
  activity history; SMS logs.
- **Admin → Settings**: app ka minimum version / update link, maintenance message, support
  phone/email, referral reward %, transfer auto-commission.
- **Admin → Broadcast / News**: sab users ko SMS / WhatsApp / Email / notification; upar chalne
  wali News patti.

## 12. Distributor / MD ke liye

![Distributor dashboard](guide/20-dist-dashboard.jpg)

- **Users List**: apne retailer (Distributor) ya distributor (MD) banayein; poora network dekhein.
- **Transfer Balance**: apne wallet se niche walon ko balance.
- **Balance Requests**: retailer ki request bank statement se milake approve — paisa aapke wallet
  se jaata hai.
- **Pendings / Transaction History**: apne network ke transactions (kaunsa vendor laga, ye nahi
  dikhta); pending pe **Check status**.
  Success/Fail/Refund Admin karta hai — complaint daalein.
- **Commission Distribution / My Commission**: aapne kitna kamaya.
- **KYC Requests**: apne network ki KYC ka status (approve Admin karta hai).
- **Withdraw to Bank**: apni kamai apne bank me (KYC aur bank account verify hona chahiye).

## 13. Retailer ke liye

![Recharge](guide/30-recharge.jpg)

- **Services → Recharge**: operator, number, amount → Recharge. PENDING aaye to dobara mat
  karein — thodi der me khud SUCCESS/FAILED hoga (fail pe paisa wapas). Mobile app me bhi yahi.
- **Bill Payment**: operator + consumer number → **Fetch bill** → Pay.
- **Money Transfer (DMT)**: customer (remitter) ka mobile → naya ho to register → beneficiary
  (naam, account, IFSC) jodein — "verify" se bank se naam check (fee lagti hai) → amount, IMPS/NEFT.
- **AEPS**: fingerprint device (Mantra/Morpho) + uski RD service computer me → customer ka Aadhaar,
  bank, amount → **Capture fingerprint** → submit → receipt print. Cash withdrawal ka paisa aapke
  wallet me aata hai (aap customer ko cash dete ho).
- **Add Money**: UPI / card se wallet me paisa ya apna UPI QR.
- **Balance Requests**: bank/cash jama kiya to UTR ke saath request.
- **Withdraw to Bank**: wallet ka paisa apne bank account me.
- **My KYC**: documents upload karke KYC bhejein (Aadhaar number surakshit, chhupa rehta hai).
- **Complaints**: kisi transaction ki shikayat — ticket number milta hai, reply notification me.

![Withdraw](guide/32-withdraw.jpg)

## 14. Roz / hafte ki checklist

**Roz (Admin):**
- [ ] Dashboard: Pending, Balance Requests, Complaints, KYC — sab 0 tak laayein.
- [ ] Pendings: purane pending vendor se confirm karke settle.
- [ ] Vendor float (Add API page): kam ho to vendor ke paas paisa jama karke top-up.
- [ ] Payouts: "Waiting approval" check.
- [ ] System Health: koi laal (problem) to nahi.

**Hafte me:**
- [ ] Vendor ke statement se apna Transaction History (Export) milayein.
- [ ] Commission Distribution / Profit report dekhein.
- [ ] Active sessions aur Security logs pe nazar (anjaan login to nahi).
- [ ] Backup ka alert / System Health me "last backup" taaza hai.

## 15. Aam sawaal (FAQ)

**Recharge PENDING hai, retailer pareshan hai.** Check status karein; system bhi khud karta hai.
Vendor se pakka hone se pehle Failed mat karein.

**Retailer kehta hai paisa kata, recharge nahi hua.** Transaction History me status dekhein —
FAILED hai to paisa wapas aa chuka hai (Account Ledger me "Refund"). SUCCESS hai aur customer ko
nahi mila → vendor se operator ref ke saath poochhein; galat nikla to Admin Refund kare.

**Login nahi ho raha.** 10 galat password → 15 min lock; OTP se login karein ya Forgot password.
Account suspended ho to uska distributor / admin Users List me Active kare. 2FA ka phone kho gaya →
recovery code, ya Admin 2FA reset kare.

**Balance request approve karte waqt "insufficient balance".** Approve karne wale ke wallet me
paisa nahi hai — pehle use upar se transfer milna chahiye.

**Amount me 10.555 jaisa daalne pe error.** Paise tak hi (2 decimal) amount chalta hai.

**Naya vendor jodna hai.** Section 8 ke 4 steps; pehle Simulator mode me, phir Live; ek chhota
recharge karke Transaction History me jawab dekhein.

**SMS nahi ja rahe.** SMS & Push me gateway Test mode me hoga — DLT + provider ke baad Live karein.
Tab tak OTP SMS Logs me dikhte hain.

---

*Guide panel ke saath badalti hai: naya feature aaye to is file ko update karein
(`docs/PANEL_GUIDE.md`, screenshots `docs/guide/`).*

// The activation screen a sold copy of a Madar system shows before it is licensed.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderActivation(state) {
  const { product_name = 'مدار سويت', install_id = '', reason = 'none', license = null, support = '201094708407' } = state;
  const expired = reason === 'expired';
  const revoked = reason === 'revoked';
  const blocked = expired || revoked;
  const codeForm = `
       <h1>تفعيل ${esc(product_name)}</h1>
       <p class="sub">أول تشغيل على الجهاز ده محتاج كود التفعيل اللي وصلك من مدار. الكود بيسجل مدة الاشتراك وحدود الباقة تلقائياً.</p>
       <input class="code-input" id="code" name="code" placeholder="MS-XXXX-XXXX-XXXX" autocomplete="off"
              spellcheck="false" inputmode="text" autofocus oninput="this.value=fmt(this.value)">
       <button class="btn" type="submit" id="btn">تفعيل النظام</button>
       <div class="err" id="err">${reason === 'activation_limit' ? 'الكود مستخدم على عدد الأجهزة المسموح. كلم الدعم لزيادتها.' : ''}</div>
       <div class="hint">مش لاقي الكود؟ كلمنا على واتساب وهنبعتلك واحد على طول.</div>`;
  const blockedBox = `
       <h1>${expired ? 'انتهى اشتراكك' : 'الترخيص موقوف'}</h1>
       <p class="sub">${esc(product_name)} — ${expired ? 'الاشتراك انتهت مدته، ومحتاج تجديد عشان النظام يشتغل تاني.' : 'الكود موقوف من إدارة مدار.'}</p>
       <div class="${expired ? 'warn-box' : 'bad-box'}">
         ${license ? `الكود: <b dir="ltr">${esc(license.code)}</b><br>العميل: <b>${esc(license.customer?.company || license.customer?.name || '')}</b><br>${expired ? `انتهى في <b>${esc(license.expires_on)}</b>` : ''}` : 'تواصل مع الدعم لتجديد أو إرجاع الترخيص.'}
       </div>
       <a class="btn" style="display:block;text-align:center;text-decoration:none;margin-top:16px"
          href="https://wa.me/${esc(support)}?text=${encodeURIComponent('مرحباً مدار، عايز أجدد اشتراك ' + product_name + (license ? ' — الكود ' + license.code : ''))}">جدد الاشتراك على واتساب</a>`;
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(product_name)} — تفعيل النسخة</title>
<style>
:root{--ink:#0b1220;--blue:#2f6bff;--line:#e4e9f2;--muted:#64748b;--bad:#e0483d;--ok:#0f9d58}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;color:#0b1220;
  font:15px/1.65 "Cairo","Tajawal",-apple-system,"Segoe UI",system-ui,sans-serif;
  background:radial-gradient(900px 520px at 82% -8%,rgba(47,107,255,.28),transparent 60%),
             radial-gradient(700px 480px at 10% 110%,rgba(47,107,255,.16),transparent 60%),#0a0f1a}
.card{width:100%;max-width:520px;background:#fff;border-radius:20px;padding:30px 30px 26px;
  box-shadow:0 40px 100px rgba(0,0,0,.45)}
.brand{display:flex;align-items:center;gap:12px;margin-bottom:22px}
.mark{width:46px;height:46px;border-radius:13px;background:linear-gradient(135deg,#2f6bff,#8fb0ff);
  display:grid;place-items:center;color:#fff;font-weight:800;font-size:21px}
.brand b{display:block;font-size:16px;line-height:1.2}
.brand span{font-size:12px;color:var(--muted)}
h1{font-size:22px;margin:0 0 6px}
p.sub{margin:0 0 20px;color:var(--muted);font-size:13.5px}
.code-input{width:100%;padding:15px 16px;border:1.5px solid var(--line);border-radius:12px;font-size:20px;
  letter-spacing:2px;text-align:center;direction:ltr;font-family:ui-monospace,Menlo,monospace;outline:none;text-transform:uppercase}
.code-input:focus{border-color:var(--blue);box-shadow:0 0 0 4px rgba(47,107,255,.14)}
.btn{width:100%;margin-top:14px;padding:13px 18px;border-radius:12px;border:1px solid var(--blue);
  background:var(--blue);color:#fff;font:inherit;font-weight:600;cursor:pointer}
.btn:hover{background:#1e4fd6}
.btn[disabled]{opacity:.6;cursor:default}
.err{color:var(--bad);font-size:13.5px;margin-top:12px;min-height:20px}
.hint{font-size:12.5px;color:var(--muted);margin-top:10px}
.meta{border-top:1px solid var(--line);margin-top:22px;padding-top:14px;font-size:12px;color:var(--muted);
  display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;direction:ltr}
.meta a{color:var(--blue);text-decoration:none}
.ok-box{background:#f2fbf5;border:1px solid #bfe8d0;border-radius:14px;padding:16px 18px;margin-bottom:6px}
.ok-box .t{font-weight:700;color:#0b7a44;margin-bottom:4px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
.kv{background:#f7f9fd;border:1px solid var(--line);border-radius:11px;padding:10px 12px}
.kv .k{font-size:11.5px;color:var(--muted)}
.kv .v{font-weight:600;font-size:14.5px}
.warn-box{background:#fdf3e2;border:1px solid #f4dfb8;border-radius:14px;padding:14px 16px;color:#8a5b0c;font-size:13.5px}
.bad-box{background:#fdecea;border:1px solid #f6cdc7;border-radius:14px;padding:14px 16px;color:#a83226;font-size:13.5px}
@media(max-width:420px){.card{padding:22px 18px}.grid{grid-template-columns:1fr}}
</style>
</head>
<body>
<script>
  /* The gate is refusing to serve the app. A service worker from an earlier
     session must not hide this screen or keep a cached shell alive, so drop
     both before anything else runs. */
  try {
    if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then(function (rs) { rs.forEach(function (r) { r.unregister(); }); }).catch(function () {});
    if (window.caches) caches.keys().then(function (ks) { ks.forEach(function (k) { caches.delete(k); }); }).catch(function () {});
  } catch (e) {}
</script>
<form class="card" id="f" onsubmit="return submitCode(event)">
  <div class="brand"><div class="mark">M</div><div><b>مدار</b><span>MADAR — أنظمة إدارة</span></div></div>
  ${blocked ? blockedBox : codeForm}
  <div class="meta">
    <span>معرّف الجهاز: <b dir="ltr">${esc(install_id)}</b></span>
    <a href="https://wa.me/${esc(support)}" target="_blank" rel="noopener">دعم مدار</a>
  </div>
</form>
<script>
function fmt(v){ v = String(v).toUpperCase().replace(/[^A-Z0-9]/g,''); const p = v.slice(0,2), rest = v.slice(2);
  let out = p; for (let i=0;i<rest.length;i+=4){ out += '-' + rest.slice(i,i+4); } return out.replace(/-+$/,''); }
async function submitCode(e){
  e.preventDefault();
  const btn = document.getElementById('btn'), err = document.getElementById('err');
  if (!btn || !err) return false;
  const code = document.getElementById('code').value.trim();
  if (!code) return false;
  btn.disabled = true; btn.textContent = 'جاري التحقق...'; err.textContent = '';
  try {
    const r = await fetch('/__madar/activate', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ code }) });
    const j = await r.json();
    if (!j.ok) { err.textContent = j.message_ar || j.error || 'الكود غير صحيح'; btn.disabled=false; btn.textContent='تفعيل النظام'; return false; }
    const L = j.license;
    document.getElementById('f').innerHTML = \`
      <div class="brand"><div class="mark">M</div><div><b>مدار</b><span>MADAR — أنظمة إدارة</span></div></div>
      <div class="ok-box"><div class="t">تم تفعيل النسخة ✓</div>
        <div style="font-size:13.5px;color:#0b7a44">النظام اتسجل باسم العميل وصلاحية الكود اتحددت.</div></div>
      <div class="grid">
        <div class="kv"><div class="k">العميل</div><div class="v">\${L.customer.company || L.customer.name}</div></div>
        <div class="kv"><div class="k">الباقة</div><div class="v">\${L.plan.name_ar}</div></div>
        <div class="kv"><div class="k">صالح حتى</div><div class="v">\${L.expires_on}</div></div>
        <div class="kv"><div class="k">الأيام المتبقية</div><div class="v">\${L.days_remaining} يوم</div></div>
        <div class="kv"><div class="k">المستخدمين</div><div class="v">\${L.plan.limits.seats ?? 'بلا حد'}</div></div>
        <div class="kv"><div class="k">الفروع</div><div class="v">\${L.plan.limits.branches ?? 'بلا حد'}</div></div>
      </div>
      <button class="btn" type="button" onclick="location.href='/'">ادخل النظام</button>\`;
  } catch (x) {
    err.textContent = 'تعذر الاتصال بسيرفر الترخيص. راجع الإنترنت وحاول تاني.';
    btn.disabled = false; btn.textContent = 'تفعيل النظام';
  }
  return false;
}
</script>
</body>
</html>`;
}

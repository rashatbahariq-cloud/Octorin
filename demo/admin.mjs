// لوحة التحرير التجريبية (CMS) — تعمل في المتصفح وتحفظ في localStorage عند توفره.
export const ADMIN_HTML = (articles, sections, authors) => {
  const data = JSON.stringify({ articles, sections, authors }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>لوحة التحرير — وكالة EEN (تجريبي)</title>
<meta name="robots" content="noindex,nofollow">
<link rel="stylesheet" href="../assets/een.css">
<style>
body{background:var(--bg-soft)}
.top{background:var(--navy-900);color:#fff;display:flex;gap:1rem;align-items:center;padding:.6rem 1rem;flex-wrap:wrap}
.top .logo{color:#fff}.top select{min-block-size:38px;border-radius:4px;padding-inline:.5rem;font:inherit}
.top .demo{margin-inline-start:auto;font-size:.8rem;color:#c9d2e3}
.layout{display:grid;grid-template-columns:220px 1fr;min-block-size:calc(100vh - 56px)}
.side{background:var(--surface);border-inline-end:1px solid var(--line);padding:1rem;display:grid;gap:.25rem;align-content:start}
.side a{padding:.55rem .75rem;border-radius:4px;font-weight:600;font-size:.92rem}.side a:hover,.side a.on{background:var(--bg-soft);text-decoration:none}.side a.on{border-inline-start:3px solid var(--accent)}
.side h4{margin:.8rem 0 .2rem;font-size:.75rem;color:var(--text-muted)}
.main{padding:1.25rem;max-inline-size:1100px}
.grid4{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.75rem;margin-block:1rem}
.stat{background:var(--surface);border:1px solid var(--line);padding:1rem;border-radius:6px}.stat b{font-size:1.8rem;display:block}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:1rem;margin-block:1rem}
table{inline-size:100%;border-collapse:collapse;font-size:.9rem}th,td{text-align:start;padding:.5rem;border-block-end:1px solid var(--line);vertical-align:top}th{color:var(--text-muted);font-weight:600}
.badge{display:inline-block;padding:.1rem .55rem;border-radius:99px;font-size:.75rem;font-weight:700;background:var(--bg-soft);border:1px solid var(--line)}
.s-Published{background:#e6f4ea;color:#14532d}.s-Draft{background:#eef;color:#334}.s-Submitted,.s-InReview{background:#fff4d6;color:#7a5200}.s-NeedsRevision{background:#fde7e9;color:#8a1020}.s-Approved{background:#e3f0ff;color:#0b3d82}.s-Scheduled{background:#efe6ff;color:#4a1d96}.s-Archived{background:#eee;color:#555}
label.f{display:grid;gap:.25rem;font-weight:600;font-size:.88rem;margin-block-end:.8rem}
input[type=text],select.f,textarea,input[type=search]{font:inherit;border:1px solid var(--line);background:var(--surface);color:var(--text);padding:.5rem .7rem;border-radius:4px;inline-size:100%}
textarea{min-block-size:140px;line-height:1.7}
.bar{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}
.btn.red{background:var(--red-600);color:#fff;border-color:var(--red-600)}
.note{font-size:.82rem;color:var(--text-muted)}.ok{color:#14532d}.err{color:var(--red-600);font-weight:600}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:1rem}@media(max-width:760px){.layout{grid-template-columns:1fr}.cols{grid-template-columns:1fr}.side{grid-auto-flow:column;overflow-x:auto}}
.chk{color:#14532d;font-weight:700}.no{color:#bbb}
</style></head><body>
<div class="top"><a class="logo" href="../index.html"><small>وكالة</small><b>EEN</b></a><strong>لوحة التحرير</strong>
<label>الدور الحالي: <select id="role" aria-label="الدور الحالي"></select></label>
<span class="demo">تجريبي: التغييرات تُحفظ في متصفحك فقط ولا تؤثر على صفحات الموقع</span></div>
<div class="layout"><nav class="side" id="nav" aria-label="القائمة"></nav><main class="main" id="view" tabindex="-1"></main></div>
<script>
(function(){
var SEED=${data};
var STATUS={Draft:'مسودة',Submitted:'مُقدَّم',InReview:'قيد المراجعة',NeedsRevision:'يحتاج تعديلاً',Approved:'معتمد',Scheduled:'مجدول',Published:'منشور',Archived:'مؤرشف'};
var PERMS={'article.create':'إنشاء','article.edit':'تحرير','article.submit':'تقديم','article.review':'مراجعة','article.approve':'اعتماد','article.schedule':'جدولة','article.publish':'نشر وإلغاء نشر','article.archive':'أرشفة','breaking':'العاجل','users':'المستخدمون','audit':'سجل التدقيق'};
var ALL=Object.keys(PERMS);
var ROLES={
 owner:['مالك النظام',ALL],
 gm:['المدير العام',ALL],
 chief:['رئيس التحرير',['article.create','article.edit','article.submit','article.review','article.approve','article.schedule','article.publish','article.archive','breaking','audit']],
 deputy:['نائب رئيس التحرير',['article.create','article.edit','article.submit','article.review','article.approve','article.schedule','article.publish','article.archive','breaking']],
 head:['مدير القسم',['article.create','article.edit','article.submit','article.review','article.approve','article.schedule']],
 editor:['المحرر',['article.create','article.edit','article.submit','article.review']],
 journalist:['الصحفي',['article.create','article.edit','article.submit']],
 correspondent:['المراسل',['article.create','article.edit','article.submit']],
 photographer:['المصور',[]],
 video:['محرر الفيديو',[]],
 social:['مسؤول التواصل الاجتماعي',[]],
 ads:['مسؤول الإعلانات',[]]
};
// الانتقالات: من → [إلى، الصلاحية، التسمية]
var FLOW={
 Draft:[['Submitted','article.submit','تقديم للمراجعة']],
 Submitted:[['InReview','article.review','بدء المراجعة']],
 InReview:[['NeedsRevision','article.review','إعادة للتعديل'],['Approved','article.approve','اعتماد']],
 NeedsRevision:[['Submitted','article.submit','إعادة التقديم']],
 Approved:[['Scheduled','article.schedule','جدولة'],['Published','article.publish','نشر الآن']],
 Scheduled:[['Published','article.publish','نشر الآن'],['Approved','article.schedule','إلغاء الجدولة']],
 Published:[['Archived','article.archive','أرشفة'],['Approved','article.publish','إلغاء النشر']],
 Archived:[]
};
var mem=null;
function load(){try{var s=localStorage.getItem('een-admin');if(s)return JSON.parse(s)}catch(e){}return mem}
function persist(){mem=S;try{localStorage.setItem('een-admin',JSON.stringify(S))}catch(e){}}
var S=load()||{role:'chief',articles:SEED.articles,audit:[],versions:{},breaking:{on:true,id:'iraq-2'}};
var cur=null,view='dashboard',timer=null;
var $=function(i){return document.getElementById(i)};
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(m){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]})}
function has(p){return ROLES[S.role][1].indexOf(p)>-1}
function secName(id){var s=SEED.sections.filter(function(x){return x.id===id})[0];return s?s.ar:id}
function log(action,id){S.audit.unshift({t:new Date().toISOString(),role:ROLES[S.role][0],action:action,id:id||''});S.audit=S.audit.slice(0,200);persist()}
function canEdit(a){
 if(!has('article.edit'))return false;
 if(S.role==='journalist'||S.role==='correspondent')return a.status==='Draft'||a.status==='NeedsRevision';
 if(a.status==='Published'||a.status==='Archived')return has('article.publish');
 return true;
}
function badge(s){return '<span class="badge s-'+s+'">'+STATUS[s]+'</span>'}
function fmtT(t){try{return new Date(t).toLocaleString('ar-IQ-u-nu-latn',{dateStyle:'medium',timeStyle:'short'})}catch(e){return t}}

function nav(){
 var items=[['dashboard','لوحة المؤشرات',1],['articles','الأخبار',1],['breaking','الأخبار العاجلة',has('breaking')],['roles','الأدوار والصلاحيات',1],['audit','سجل التدقيق',has('audit')],['planned','قيد البناء',1]];
 $('nav').innerHTML=items.filter(function(i){return i[2]}).map(function(i){return '<a href="#'+i[0]+'" class="'+(view===i[0]||(view==='editor'&&i[0]==='articles')?'on':'')+'">'+i[1]+'</a>'}).join('');
}
function render(){
 nav();var v=$('view');
 if(view==='dashboard')v.innerHTML=dash();
 else if(view==='articles')v.innerHTML=list();
 else if(view==='editor')v.innerHTML=editor();
 else if(view==='breaking')v.innerHTML=brk();
 else if(view==='roles')v.innerHTML=roles();
 else if(view==='audit')v.innerHTML=auditV();
 else v.innerHTML=planned();
 bind();
}
function dash(){
 var c={};S.articles.forEach(function(a){c[a.status]=(c[a.status]||0)+1});
 var todo=S.articles.filter(function(a){return (FLOW[a.status]||[]).some(function(t){return has(t[1])})});
 return '<h1 class="h-lg">لوحة المؤشرات</h1><p class="note">الدور: <b>'+ROLES[S.role][0]+'</b></p><div class="grid4">'+Object.keys(STATUS).map(function(k){return '<div class="stat">'+badge(k)+'<b>'+(c[k]||0)+'</b></div>'}).join('')+'</div>'+
 '<div class="panel"><h2 class="h-md">بانتظار إجراء من دورك ('+todo.length+')</h2>'+(todo.length?'<table><tbody>'+todo.slice(0,8).map(function(a){return '<tr><td><a href="#editor" data-edit="'+a.id+'">'+esc(a.title_ar)+'</a></td><td>'+badge(a.status)+'</td></tr>'}).join('')+'</tbody></table>':'<p class="note">لا شيء بانتظارك.</p>')+'</div>'+
 '<div class="panel"><h2 class="h-md">آخر العمليات</h2>'+auditRows(S.audit.slice(0,5))+'</div>';
}
function auditRows(a){return a.length?'<table><thead><tr><th>الوقت</th><th>الدور</th><th>العملية</th></tr></thead><tbody>'+a.map(function(r){return '<tr><td>'+fmtT(r.t)+'</td><td>'+esc(r.role)+'</td><td>'+esc(r.action)+(r.id?' <span class="note">('+esc(r.id)+')</span>':'')+'</td></tr>'}).join('')+'</tbody></table>':'<p class="note">لا عمليات مسجلة بعد.</p>'}
var filt={q:'',st:''};
function list(){
 var rows=S.articles.filter(function(a){return (!filt.st||a.status===filt.st)&&(!filt.q||a.title_ar.indexOf(filt.q)>-1||a.title_en.toLowerCase().indexOf(filt.q.toLowerCase())>-1)});
 return '<div class="bar"><h1 class="h-lg">الأخبار</h1>'+(has('article.create')?'<button class="btn btn--primary" data-act="new">+ خبر جديد</button>':'<span class="note">ليس لدورك صلاحية الإنشاء</span>')+'</div>'+
 '<div class="bar" style="margin-block:1rem"><input type="search" id="fq" placeholder="بحث بالعنوان" value="'+esc(filt.q)+'" style="max-inline-size:280px"><select class="f" id="fs" style="max-inline-size:200px"><option value="">كل الحالات</option>'+Object.keys(STATUS).map(function(k){return '<option value="'+k+'"'+(filt.st===k?' selected':'')+'>'+STATUS[k]+'</option>'}).join('')+'</select></div>'+
 '<div class="panel"><table><thead><tr><th>العنوان</th><th>القسم</th><th>الحالة</th><th>آخر تحديث</th></tr></thead><tbody>'+(rows.map(function(a){return '<tr><td><a href="#editor" data-edit="'+a.id+'">'+esc(a.title_ar)+'</a></td><td>'+secName(a.sec)+'</td><td>'+badge(a.status)+'</td><td>'+fmtT(a.updated)+'</td></tr>'}).join('')||'<tr><td colspan="4" class="note">لا نتائج.</td></tr>')+'</tbody></table></div>';
}
function editor(){
 var a=S.articles.filter(function(x){return x.id===cur})[0];if(!a)return '<p>لم يُحدَّد خبر.</p>';
 var ro=!canEdit(a),dis=ro?' disabled':'';
 var flow=(FLOW[a.status]||[]).filter(function(t){return has(t[1])});
 var vers=(S.versions[a.id]||[]);
 return '<div class="bar"><a href="#articles" class="btn">‹ الأخبار</a><h1 class="h-lg">تحرير الخبر</h1>'+badge(a.status)+'</div>'+
 (ro?'<p class="note err">للقراءة فقط: دورك أو حالة الخبر لا تسمح بالتحرير.</p>':'')+
 '<div class="panel"><div class="cols"><label class="f">العنوان (عربي)<input type="text" id="e_title_ar" value="'+esc(a.title_ar)+'"'+dis+'></label><label class="f">Title (English)<input type="text" id="e_title_en" dir="ltr" value="'+esc(a.title_en)+'"'+dis+'></label>'+
 '<label class="f">الملخص (عربي)<textarea id="e_sum_ar" style="min-block-size:70px"'+dis+'>'+esc(a.sum_ar)+'</textarea></label><label class="f">Summary (English)<textarea id="e_sum_en" dir="ltr" style="min-block-size:70px"'+dis+'>'+esc(a.sum_en)+'</textarea></label>'+
 '<label class="f">النص (عربي)<textarea id="e_body_ar"'+dis+'>'+esc(a.body_ar)+'</textarea></label><label class="f">Body (English)<textarea id="e_body_en" dir="ltr"'+dis+'>'+esc(a.body_en)+'</textarea></label></div>'+
 '<label class="f" style="max-inline-size:260px">القسم<select class="f" id="e_sec"'+dis+'>'+SEED.sections.map(function(s){return '<option value="'+s.id+'"'+(s.id===a.sec?' selected':'')+'>'+s.ar+'</option>'}).join('')+'</select></label>'+
 '<p class="note" id="saved">'+(ro?'':'يُحفظ تلقائياً أثناء الكتابة.')+'</p></div>'+
 '<div class="panel"><h2 class="h-md">دورة النشر</h2>'+(a.note?'<p class="correction"><b>ملاحظة المراجعة:</b> '+esc(a.note)+'</p>':'')+
 (flow.length?'<label class="f">ملاحظة (مطلوبة عند الإعادة للتعديل)<input type="text" id="e_note" placeholder="سبب الإعادة"></label><div class="bar">'+flow.map(function(t,i){return '<button class="btn '+(t[0]==='Published'?'btn--primary':t[0]==='NeedsRevision'?'red':'')+'" data-act="go" data-to="'+t[0]+'">'+t[2]+'</button>'}).join('')+'</div><p class="note err" id="err"></p>':'<p class="note">لا إجراءات متاحة لدورك على هذه الحالة. لا يُسمح بالنشر دون صلاحية صريحة.</p>')+'</div>'+
 '<div class="panel"><h2 class="h-md">سجل الإصدارات ('+vers.length+')</h2>'+(vers.length?'<table><tbody>'+vers.map(function(v,i){return '<tr><td>'+fmtT(v.t)+'</td><td>'+esc(v.title_ar)+'</td><td>'+(ro?'':'<button class="btn" data-act="restore" data-i="'+i+'">استعادة</button>')+'</td></tr>'}).join('')+'</tbody></table>':'<p class="note">لا إصدارات سابقة بعد. تُنشأ عند أول تعديل.</p>')+'</div>';
}
function brk(){
 var b=S.breaking;
 return '<h1 class="h-lg">الأخبار العاجلة</h1><div class="panel"><p class="note">يظهر الشريط الأحمر في الموقع عند وجود خبر عاجل مفعَّل فقط. (في النسخة النهائية يتحدث الموقع فوراً.)</p>'+
 '<label class="f">الخبر العاجل<select class="f" id="b_id">'+S.articles.filter(function(a){return a.status==='Published'}).map(function(a){return '<option value="'+a.id+'"'+(a.id===b.id?' selected':'')+'>'+esc(a.title_ar)+'</option>'}).join('')+'</select></label>'+
 '<label class="bar"><input type="checkbox" id="b_on"'+(b.on?' checked':'')+'> تفعيل الشريط العاجل</label><p><button class="btn btn--primary" data-act="saveb">حفظ</button> <span class="note" id="bmsg"></span></p></div>';
}
function roles(){
 return '<h1 class="h-lg">الأدوار والصلاحيات</h1><p class="note">كل مستخدم يرى ويستخدم ما تسمح به صلاحياته فقط. جرّب تبديل الدور من الأعلى.</p><div class="panel" style="overflow:auto"><table><thead><tr><th>الدور</th>'+ALL.map(function(p){return '<th>'+PERMS[p]+'</th>'}).join('')+'</tr></thead><tbody>'+Object.keys(ROLES).map(function(r){return '<tr'+(r===S.role?' style="background:var(--bg-soft)"':'')+'><td><b>'+ROLES[r][0]+'</b></td>'+ALL.map(function(p){return '<td class="'+(ROLES[r][1].indexOf(p)>-1?'chk':'no')+'">'+(ROLES[r][1].indexOf(p)>-1?'✓':'–')+'</td>'}).join('')+'</tr>'}).join('')+'</tbody></table></div>';
}
function auditV(){return '<h1 class="h-lg">سجل التدقيق</h1><div class="panel">'+auditRows(S.audit)+'</div>'}
function planned(){
 var L=['إدارة الصور والملفات','مركز الفيديو والبث','الإعلانات والحملات','الإشعارات','الإحصاءات','إدارة المستخدمين الفعلية مع MFA','إدارة الأقسام والوسوم والصفحات الثابتة','المساعد التحريري (AI Desk)'];
 return '<h1 class="h-lg">قيد البناء</h1><div class="panel"><p>هذه الوحدات <b>غير موجودة في النسخة التجريبية</b>، وهي مخططة في المرحلة الثانية. لم نضع لها واجهات وهمية.</p><ul>'+L.map(function(x){return '<li>'+x+'</li>'}).join('')+'</ul></div>';
}
function snap(a){var v=S.versions[a.id]||(S.versions[a.id]=[]);v.unshift({t:new Date().toISOString(),title_ar:a.title_ar,title_en:a.title_en,sum_ar:a.sum_ar,sum_en:a.sum_en,body_ar:a.body_ar,body_en:a.body_en,sec:a.sec});S.versions[a.id]=v.slice(0,20)}
function art(){return S.articles.filter(function(x){return x.id===cur})[0]}
function bind(){
 document.querySelectorAll('[data-edit]').forEach(function(l){l.onclick=function(){cur=l.dataset.edit;view='editor';render()}});
 var fq=$('fq');if(fq)fq.oninput=function(){filt.q=fq.value;var p=fq.selectionStart;render();var n=$('fq');n.focus();n.setSelectionRange(p,p)};
 var fs=$('fs');if(fs)fs.onchange=function(){filt.st=fs.value;render()};
 if(view==='editor'){
  var a=art();
  ['title_ar','title_en','sum_ar','sum_en','body_ar','body_en','sec'].forEach(function(k){var e=$('e_'+k);if(!e||e.disabled)return;e.oninput=e.onchange=function(){
   if(!(S.versions[a.id]||[]).length)snap(a); // نسخة قبل أول تعديل
   a[k]=e.value;a.updated=new Date().toISOString();clearTimeout(timer);$('saved').textContent='جارٍ الحفظ…';
   timer=setTimeout(function(){snap(a);log('حفظ تلقائي',a.id);persist();var s=$('saved');if(s)s.textContent='تم الحفظ تلقائياً '+fmtT(new Date().toISOString())},900)}});
 }
}
document.addEventListener('click',function(e){
 var b=e.target.closest('[data-act]');if(!b)return;var act=b.dataset.act;
 if(act==='new'){var id='n'+Date.now();S.articles.unshift({id:id,sec:'iraq',status:'Draft',breaking:false,author:'a1',updated:new Date().toISOString(),title_ar:'خبر جديد (مسودة)',title_en:'New story (draft)',sum_ar:'',sum_en:'',body_ar:'',body_en:'',note:''});log('إنشاء مسودة',id);persist();cur=id;if(location.hash==='#editor'){view='editor';render()}else location.hash='#editor'}
 if(act==='go'){var a=art(),to=b.dataset.to,t=(FLOW[a.status]||[]).filter(function(x){return x[0]===to})[0];
  if(!t||!has(t[1])){$('err').textContent='غير مصرّح لك بهذا الإجراء.';return}
  var note=($('e_note')||{}).value||'';
  if(to==='NeedsRevision'&&!note.trim()){$('err').textContent='اكتب ملاحظة تبيّن سبب الإعادة للتعديل.';return}
  if(to==='NeedsRevision')a.note=note.trim();else if(to==='Submitted'||to==='Approved'||to==='Published')a.note=to==='Submitted'?a.note:'';
  var from=a.status;a.status=to;a.updated=new Date().toISOString();log('نقل الحالة: '+STATUS[from]+' ← '+STATUS[to],a.id);persist();render()}
 if(act==='restore'){var a2=art(),v=S.versions[a2.id][+b.dataset.i];['title_ar','title_en','sum_ar','sum_en','body_ar','body_en','sec'].forEach(function(k){a2[k]=v[k]});a2.updated=new Date().toISOString();log('استعادة إصدار',a2.id);persist();render()}
 if(act==='saveb'){S.breaking={on:$('b_on').checked,id:$('b_id').value};log('تحديث الخبر العاجل',S.breaking.id);persist();$('bmsg').textContent='تم الحفظ'}
});
var sel=$('role');sel.innerHTML=Object.keys(ROLES).map(function(r){return '<option value="'+r+'"'+(r===S.role?' selected':'')+'>'+ROLES[r][0]+'</option>'}).join('');
sel.onchange=function(){S.role=sel.value;persist();if(view==='breaking'&&!has('breaking')||view==='audit'&&!has('audit'))view='dashboard';render()};
function route(){var h=(location.hash||'#dashboard').slice(1);if(h==='editor'&&!cur)h='articles';view=['dashboard','articles','editor','breaking','roles','audit','planned'].indexOf(h)>-1?h:'dashboard';if(view==='breaking'&&!has('breaking')||view==='audit'&&!has('audit'))view='dashboard';render()}
window.addEventListener('hashchange',route);route();
})();
</script></body></html>`;
};

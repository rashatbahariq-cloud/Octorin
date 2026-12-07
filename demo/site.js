// سكربت الموقع التجريبي: الوضع الليلي، الحفظ، نسخ الرابط، البحث العربي المُطبَّع، الأرشيف.
(function () {
  var d = document, root = d.documentElement, mem = {};
  function get(k) { try { var v = localStorage.getItem(k); return v === null ? (mem[k] || null) : v; } catch (e) { return mem[k] || null; } }
  function set(k, v) { mem[k] = v; try { localStorage.setItem(k, v); } catch (e) {} }
  function toast(t) { var n = d.createElement('div'); n.className = 'toast'; n.setAttribute('role', 'status'); n.textContent = t; d.body.appendChild(n); setTimeout(function () { n.remove(); }, 2200); }

  var th = get('een-theme');
  if (!th) th = (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  root.setAttribute('data-theme', th);

  function saved() { try { return JSON.parse(get('een-saved') || '[]'); } catch (e) { return []; } }
  function paintSave(b) { var on = saved().indexOf(b.dataset.save) > -1; b.setAttribute('aria-pressed', on); b.textContent = on ? b.dataset.on : b.dataset.off; }

  d.addEventListener('click', function (e) {
    var t = e.target.closest('[data-action],[data-save],[data-copy]');
    if (!t) return;
    if (t.dataset.action === 'theme') { var n = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; root.setAttribute('data-theme', n); set('een-theme', n); }
    if (t.dataset.save) { var s = saved(), i = s.indexOf(t.dataset.save); if (i > -1) s.splice(i, 1); else s.push(t.dataset.save); set('een-saved', JSON.stringify(s)); paintSave(t); }
    if (t.hasAttribute('data-copy')) {
      var done = function () { toast(t.dataset.done); };
      try { navigator.clipboard.writeText(location.href).then(done, function () { toast(location.href); }); } catch (err) { toast(location.href); }
    }
  });
  d.querySelectorAll('[data-save]').forEach(paintSave);

  // تطبيع عربي: التشكيل، التطويل، توحيد الألف والياء والتاء المربوطة
  function norm(s) {
    return String(s).toLowerCase().replace(/[ً-ٰٟـ]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  }
  var IDX = window.EEN_INDEX, res = d.getElementById('results'), cnt = d.getElementById('count');
  if (IDX && res) {
    var li = function (a) { return '<li><time>' + a.month + '</time><div><span class="kicker">' + a.sec + '</span><h3 class="h-md"><a href="' + a.url + '">' + a.title + '</a></h3><p class="muted">' + a.sum + '</p></div></li>'; };
    var show = function (list, empty) { res.innerHTML = list.map(li).join(''); if (cnt) cnt.textContent = list.length ? list.length + ' ' + (root.lang === 'ar' ? 'نتيجة' : 'results') : empty; };
    var q = d.getElementById('q'), fs = d.getElementById('f-sec'), fm = d.getElementById('f-mon');
    var none = root.lang === 'ar' ? 'لا توجد نتائج.' : 'No results.';
    if (q) {
      var run = function () { var k = norm(q.value.trim()); show(k ? IDX.filter(function (a) { return norm(a.title + ' ' + a.sum + ' ' + a.sec).indexOf(k) > -1; }) : [], k ? none : ''); };
      q.addEventListener('input', run);
    } else if (fs) {
      var run2 = function () { show(IDX.filter(function (a) { return (!fs.value || a.secId === fs.value) && (!fm.value || a.month === fm.value); }), none); };
      fs.addEventListener('change', run2); fm.addEventListener('change', run2); run2();
    } else {
      var ids = saved(); show(IDX.filter(function (a) { return ids.indexOf(a.id) > -1; }), root.lang === 'ar' ? 'لم تحفظ أي خبر بعد.' : 'Nothing saved yet.');
    }
  }
})();

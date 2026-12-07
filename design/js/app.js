// تبديل الوضع الليلي والاتجاه/اللغة في النموذج التصميمي فقط.
(function () {
  var root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem("marsad-theme"); } catch (e) {}
  var prefersDark = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  root.setAttribute("data-theme", saved || (prefersDark ? "dark" : "light"));

  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-action]");
    if (!t) return;
    if (t.dataset.action === "theme") {
      var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("marsad-theme", next); } catch (err) {}
    }
    if (t.dataset.action === "lang") {
      var en = root.lang === "ar";
      root.lang = en ? "en" : "ar";
      root.dir = en ? "ltr" : "rtl";
      t.textContent = en ? "العربية" : "EN";
    }
  });
})();

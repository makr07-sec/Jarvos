// jarvos.app speaks English and German on the same addresses. English is what
// the HTML says (crawlers, and visitors without JavaScript, get it); German
// sits right next to it:
//   <span data-l="en">…</span><span data-l="de" lang="de-CH">…</span>
//   data-de-alt, data-de-aria-label for attributes, data-de-text for a text
//   that cannot hold two elements (title, option).
// Loaded in <head>, so the page is never painted in the wrong language.
(function () {
  "use strict";
  var KEY = "jarvos-lang"; // the visitor's own choice, not a tracker
  var choice = "auto";
  try {
    var saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "de") choice = saved;
  } catch (e) {}
  var wanted =
    choice === "auto" ? (navigator.languages && navigator.languages[0]) || navigator.language || "en" : choice;
  var german = String(wanted).toLowerCase().indexOf("de") === 0;
  var root = document.documentElement;
  if (german) {
    root.lang = "de-CH";
    root.setAttribute("data-lang", "de");
  }

  window.jarvosLang = {
    german: german,
    t: function (en, de) {
      return german ? de : en;
    },
  };

  document.addEventListener("DOMContentLoaded", function () {
    if (german) {
      ["alt", "aria-label"].forEach(function (name) {
        document.querySelectorAll("[data-de-" + name + "]").forEach(function (el) {
          el.setAttribute(name, el.getAttribute("data-de-" + name));
        });
      });
      document.querySelectorAll("[data-de-text]").forEach(function (el) {
        el.textContent = el.getAttribute("data-de-text");
      });
    }
    var picker = document.getElementById("lang");
    if (!picker) return;
    picker.value = choice;
    picker.closest(".lang-pick").hidden = false;
    picker.addEventListener("change", function () {
      try {
        if (picker.value === "auto") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, picker.value);
      } catch (e) {}
      location.reload();
    });
  });
})();

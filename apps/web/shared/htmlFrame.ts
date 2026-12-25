// The first script in an HTML block's frame (shared/html.ts), as text: it runs
// there, not here, before the block's own code. It does what a page alone in a
// sandbox can't: remembers what it stores, follows the app's colors, and tells
// the app how tall it is, what stopped it and what it wasn't let to load.
// Nothing in it is a guard the frames don't already give, but one: the
// connections browsers' policies don't cover are taken away.

export const FRAME_SCRIPT = String.raw`function (given) {
  "use strict";
  var app = parent.parent, root = document.documentElement;
  var say = function (kestra, more) { app.postMessage(Object.assign({ kestra: kestra }, more), "*"); };
  ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport", "webkit"].forEach(function (name) {
    try { delete window[name]; } catch (e) {}
    if (name in window) try { Object.defineProperty(window, name, { value: undefined }); } catch (e) {}
  });

  var later;
  function storage(start, keep) {
    var items = new Map(Object.entries(start));
    var changed = function () {
      if (!keep) return;
      clearTimeout(later);
      later = setTimeout(function () { say("keep", { items: Object.fromEntries(items) }); }, 250);
    };
    var api = {
      getItem: function (k) { return items.has(String(k)) ? items.get(String(k)) : null; },
      setItem: function (k, v) { items.set(String(k), String(v)); changed(); },
      removeItem: function (k) { items.delete(String(k)); changed(); },
      clear: function () { items.clear(); changed(); },
      key: function (i) { return Array.from(items.keys())[i] ?? null; }
    };
    return new Proxy(api, {
      get: function (t, k) { return k === "length" ? items.size : k in t ? t[k] : items.get(k); },
      set: function (t, k, v) { api.setItem(k, v); return true; },
      has: function (t, k) { return k in t || items.has(k); },
      deleteProperty: function (t, k) { api.removeItem(k); return true; },
      ownKeys: function () { return Array.from(items.keys()); },
      getOwnPropertyDescriptor: function (t, k) { return items.has(k) ? { value: items.get(k), enumerable: true, configurable: true, writable: true } : undefined; }
    });
  }
  Object.defineProperty(window, "localStorage", { value: storage(given.kept, true) });
  Object.defineProperty(window, "sessionStorage", { value: storage({}, false) });

  var sheet = document.createElement("style");
  function dress(look) {
    root.dataset.kestra = look.dark ? "dark" : "light";
    var vars = Object.keys(look.colors).map(function (k) { return "--kestra-" + k + ":" + look.colors[k]; }).join(";");
    sheet.textContent = ":root{" + vars + "}" + (given.styled
      ? ":where(html){color-scheme:" + (look.dark ? "dark" : "light") + ";background:var(--kestra-bg);color:var(--kestra-text);font:15px/1.5 var(--kestra-font)}"
      : "");
  }
  dress(given.look);
  document.head.append(sheet);

  var last = 0, told = 0;
  function measure() {
    // Its content's own height, which a page as tall as its window doesn't have.
    var tall = Math.ceil(Math.max(root.getBoundingClientRect().height, document.body ? document.body.scrollHeight : 0));
    if (Math.abs(tall - last) < 2 || told > 200) return;
    last = tall;
    told++;
    say("height", { height: tall });
  }

  // Live data: window.kestra asks the app, which checks what this person allowed.
  var asked = 0, waiting = new Map(), watchers = [];
  function ask(database, op, args) {
    return new Promise(function (done, fail) {
      waiting.set(++asked, { done: done, fail: fail });
      say("ask", { n: asked, database: database, op: op, args: JSON.parse(JSON.stringify(args || {})) });
    });
  }
  Object.defineProperty(window, "kestra", { value: Object.freeze({
    databases: Object.freeze(given.databases.map(function (d) { return Object.freeze({ id: d.id, title: d.title, canEdit: d.edit }); })),
    database: function (name) {
      var key = String(name === undefined ? "" : name).trim().toLowerCase();
      var found = given.databases.find(function (d) { return !key || d.id === key || d.title.trim().toLowerCase() === key; });
      if (!found) throw new Error("No database called " + JSON.stringify(name) + " here: you can't open it, or it isn't named in a <meta name=\"kestra:reads\"> tag.");
      return Object.freeze({
        id: found.id, title: found.title, canEdit: found.edit,
        info: function () { return ask(found.id, "info"); },
        rows: function (options) { return ask(found.id, "rows", options); },
        add: function (values) { return ask(found.id, "add", { values: values }); },
        update: function (row, values) { return ask(found.id, "update", { row: row && row.id ? row.id : row, values: values }); },
        onChange: function (fn) {
          var w = { id: found.id, fn: fn };
          watchers.push(w);
          return function () { watchers = watchers.filter(function (x) { return x !== w; }); };
        }
      });
    },
    open: function (row) { say("open", { page: String(row && row.id ? row.id : row) }); }
  }) });

  addEventListener("message", function (e) {
    var said = e.source === app && e.data;
    if (!said) return;
    if (said.kestra === "look") dress(said.look);
    else if (said.kestra === "answer") {
      var w = waiting.get(said.n);
      waiting.delete(said.n);
      if (w) said.error ? w.fail(new Error(said.error)) : w.done(said.value);
    } else if (said.kestra === "changed") watchers.forEach(function (x) { if (x.id === said.database) x.fn(); });
  });
  addEventListener("error", function (e) { if (e.message) say("error", { message: String(e.message).replace(/^Uncaught /, "").slice(0, 300) }); });
  addEventListener("unhandledrejection", function (e) { say("error", { message: String((e.reason && e.reason.message) || e.reason).slice(0, 300) }); });
  addEventListener("securitypolicyviolation", function (e) { if (/^https?:/.test(e.blockedURI)) say("blocked", { address: e.blockedURI.slice(0, 500) }); });
  addEventListener("keydown", function (e) { if (e.key === "Escape" && !e.defaultPrevented) say("escape"); });
  addEventListener("click", function (e) {
    var link = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!link || e.defaultPrevented) return;
    var to = link.getAttribute("href");
    if (to.charAt(0) === "#") {
      e.preventDefault();
      var at = document.getElementById(decodeURIComponent(to.slice(1)));
      if (at) at.scrollIntoView({ behavior: "smooth" });
    } else if (/^(https?:|mailto:)/i.test(to)) {
      e.preventDefault();
      say("link", { address: to.slice(0, 2000) });
    }
  });
  addEventListener("DOMContentLoaded", function () {
    var seen = new ResizeObserver(measure);
    seen.observe(root);
    if (document.body) seen.observe(document.body);
    measure();
    say("ready");
  });
}`;

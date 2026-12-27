// Plain words instead of an empty page when a browser is too old for the app (#1347).
// Written for old browsers: no modules and no newer syntax. The app still tries to start.
(function () {
  var missing = !("noModule" in document.createElement("script")) || typeof window.structuredClone !== "function" ||
    !Array.prototype.at || !Object.hasOwn || !window.AbortSignal || !window.AbortSignal.timeout;
  // The app's own code uses this pattern when it loads; Safari has it from 16.4.
  try { new RegExp("(?<!a)b"); } catch (e) { missing = true; }
  if (!missing) return;
  var note = document.createElement("div");
  note.setAttribute("role", "alert");
  note.id = "browser-too-old";
  note.style.cssText = "position:relative;z-index:9999;padding:16px;background:#fff;color:#111;font:16px/1.5 sans-serif";
  note.appendChild(document.createTextNode(
    "This browser is too old for Scenographist. Update it, or use a current version of Chrome, Edge, Firefox or Safari. Your saved work is not affected."));
  document.body.insertBefore(note, document.body.firstChild);
})();

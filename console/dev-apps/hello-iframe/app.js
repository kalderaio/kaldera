// A dependency-free bridge client, so this example runs without a build step. Real apps import
// connectToShell from "@openkaldera/app-sdk/bridge", which implements the same protocol with types.
(function () {
  const out = document.getElementById("out");
  const pending = new Map();
  let seq = 0;
  const show = (label, value) => (out.textContent = label + "\n" + JSON.stringify(value, null, 2));

  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const m = e.data;
    if (!m || m.kal !== 1) return;
    if (m.kind === "response" && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
    }
  });

  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = "r" + ++seq;
      pending.set(id, { resolve, reject });
      window.parent.postMessage({ kal: 1, kind: "request", id, method, params }, "*");
    });
  }

  call("context.get").then(
    (ctx) => {
      document.body.classList.toggle("dark", ctx.theme === "dark");
      show("Context from the console:", ctx);
    },
    (err) => show("Could not reach the console:", String(err)),
  );
  document.getElementById("notify").onclick = () => call("notify", { type: "success", header: "Hello", content: "Sent through the bridge." });
  document.getElementById("token").onclick = () =>
    call("token.get", { scopes: ["read:ST01"] }).then((t) => show("Token granted:", t), (err) => show("Token refused:", err.message));
  document.getElementById("go").onclick = () => call("navigate", { path: "/stations" });
})();

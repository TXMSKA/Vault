// Runs before a built page in the walk: the worker's part is played from the scene, so each screen is drawn with made-up data and nothing else.
// `scene` is set by the walk just before this file.
(() => {
  const listeners = [], stored = { paused: scene.paused ?? [], never: scene.never ?? [] };
  const at = location.pathname.split("/").pop();
  const info = () => ({ state: scene.state ?? "ready", language: scene.language, browser: "edge" });
  const answer = message => {
    switch (message.type) {
      case "focus": return { token: "01234567-89ab-4cde-8f01-23456789abcd", locked: scene.state === "locked" };
      case "list": return { ...info(), field: scene.field ?? "password", site: scene.site, here: scene.here ?? [], all: scene.all ?? [] };
      case "size": window.parent.__deliver?.({ type: "size", token: message.token, height: message.height, active: message.active }); return {};
      case "state": return info();
      case "site": return scene.site ? { url: `https://${scene.site}/`, host: scene.site, paused: stored.paused.includes(scene.site) } : {};
      case "logins": return { here: scene.here ?? [], all: scene.all ?? [] };
      case "code": return { code: "482913", left: 18 };
      case "pictures": return { pictures: {} };
      case "reveal": return { value: "made-up-password" };
      case "copy": case "copy-made": return { ms: 60000 };
      case "notice": return { ...info(), ...scene.notice };
      case "notice-size": return {};
      case "notice-save": return { done: scene.notice.view === "changed" ? "updated" : "saved" };
      case "notice-reveal": return { password: "made-up-password" };
      case "fill": return { error: "other_site", site: "shop.example.com" };
      default: return {};
    }
  };
  window.__deliver = message => { for (const listener of listeners) listener(message, { id: "stand-in" }, () => {}); };
  window.chrome = {
    runtime: { id: "stand-in", sendMessage: async message => answer(message), getURL: path => `${location.origin}/${path}`, onMessage: { addListener: run => listeners.push(run) } },
    i18n: { getUILanguage: () => scene.language },
    storage: { local: { get: async defaults => ({ ...defaults, ...stored }), set: async values => { Object.assign(stored, values); } }, onChanged: { addListener() {} } },
    tabs: { query: async () => [{ id: 1 }] },
    permissions: { contains: async () => true, request: async () => true },
    privacy: { services: { passwordSavingEnabled: { get: async () => ({ value: !scene.only, levelOfControl: scene.only ? "controlled_by_this_extension" : "controllable_by_this_extension" }), set: async () => { scene.only = true; }, clear: async () => { scene.only = false; } } } },
  };
})();

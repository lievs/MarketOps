const form = document.querySelector("#settings");
const originInput = document.querySelector("#origin");
const secretInput = document.querySelector("#secret");
const status = document.querySelector("#status");
const check = document.querySelector("#check");
const { config, lastCheck } = await chrome.storage.local.get(["config", "lastCheck"]);
if (config) {
  originInput.value = config.origin;
  secretInput.value = config.secret;
}
if (lastCheck) status.textContent = `${new Date(lastCheck.at).toLocaleString("ru-RU")} · ${lastCheck.message}`;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const url = new URL(originInput.value.trim());
    const secure = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1");
    if (!secure || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Укажите HTTPS-адрес MarketOps без пути и параметров.");
    }
    const secret = secretInput.value.trim();
    if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error("Ключ должен состоять из 64 шестнадцатеричных знаков.");
    const pattern = `${url.protocol}//${url.hostname}/*`;
    if (!(await chrome.permissions.request({ origins: [pattern] }))) throw new Error("Разрешите доступ к адресу MarketOps.");
    const old = (await chrome.storage.local.get("config")).config;
    await chrome.storage.local.set({ config: { origin: url.origin, secret } });
    if (old?.origin) {
      const previous = new URL(old.origin);
      const oldPattern = `${previous.protocol}//${previous.hostname}/*`;
      if (oldPattern !== pattern) await chrome.permissions.remove({ origins: [oldPattern] });
    }
    status.textContent = "Настройки сохранены.";
  } catch (error) { status.textContent = error.message; }
});

check.addEventListener("click", async () => {
  check.disabled = true;
  status.textContent = "Проверяем очередь…";
  try { status.textContent = await chrome.runtime.sendMessage("check-prices"); }
  catch (error) { status.textContent = error.message; }
  finally { check.disabled = false; }
});

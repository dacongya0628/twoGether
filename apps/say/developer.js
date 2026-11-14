"use strict";

/** Render the same administrator-managed contacts on both public pages. */
async function loadDeveloper() {
  const contact = document.getElementById("developer-contact");
  const codes = document.getElementById("developer-codes");
  try {
    const response = await fetch(apiBase + "/content/developer", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const { data } = await response.json();
    contact.textContent = data.name;
    if (data.email) {
      const email = document.createElement("a");
      email.href = "mailto:" + encodeURIComponent(data.email); email.textContent = data.email;
      contact.append(" · ", email);
    }
    for (const [field, label] of [["wechatQr", "微信联系"], ["qqQr", "QQ 联系"]]) {
      if (!data[field]) continue;
      const url = new URL(data[field], location.origin);
      if (!["https:", "http:"].includes(url.protocol)) continue;
      const figure = document.createElement("figure"), image = document.createElement("img"), caption = document.createElement("figcaption");
      image.src = url.href; image.alt = label + "二维码"; image.loading = "lazy";
      image.addEventListener("error", () => figure.remove(), { once: true });
      caption.textContent = label; figure.append(image, caption); codes.append(figure);
    }
  } catch { contact.textContent = "联系信息暂不可用，请稍后刷新重试。"; }
}

void loadDeveloper();

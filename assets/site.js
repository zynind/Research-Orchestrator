import "./relay.js";

// The zip for this computer comes first. A browser does not say which chip a Mac has.
const agent = navigator.userAgent;
const phone = /Android|iPhone|iPad/.test(agent) || (/Mac/.test(agent) && navigator.maxTouchPoints > 1);
const os = phone ? "" : /Mac/.test(agent) ? "mac" : /Windows/.test(agent) ? "win" : "";
const [hero, closing] = document.querySelectorAll("[data-downloads]");
const main = hero.querySelector(`[data-os="${os || "win"}"]`);
hero.querySelector(".dl-btn--main").classList.remove("dl-btn--main");
main.classList.add("dl-btn--main");
hero.prepend(main);
if (os) main.querySelector("span").textContent = `Download for ${os === "mac" ? "Mac" : "Windows"}`;
closing.append(...[...hero.querySelectorAll("[data-os]")].map((link) => link.cloneNode(true)));

const nav = document.querySelector(".nav");
const onScroll = () => nav.classList.toggle("is-scrolled", scrollY > 12);
addEventListener("scroll", onScroll, { passive: true });
onScroll();

if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  // Letters and windows are measured, so fonts, images, and the entrance have to be done first.
  if (document.readyState !== "complete") await new Promise((done) => addEventListener("load", done, { once: true }));
  await document.fonts.ready;
  const { startLogoPhysics } = await import("./logos.js");
  await Promise.allSettled(document.querySelector(".hero").getAnimations({ subtree: true }).map((a) => a.finished));
  startLogoPhysics();
}

import "./relay.js";

// The zip for this computer comes first. A browser does not say which chip a Mac has.
const agent = navigator.userAgent;
const phone = /Android|iPhone|iPad/.test(agent) || (/Mac/.test(agent) && navigator.maxTouchPoints > 1);
const os = phone ? "" : /Mac/.test(agent) ? "mac" : /Windows/.test(agent) ? "win" : /Linux/.test(agent) ? "linux" : "";
const [hero, closing] = document.querySelectorAll("[data-downloads]");
const main = hero.querySelector(`[data-os="${os || "win"}"]`);
hero.querySelector(".dl-btn--main").classList.remove("dl-btn--main");
main.classList.add("dl-btn--main");
hero.prepend(main);
if (os) main.querySelector("span").textContent = `Download for ${{ mac: "Mac", win: "Windows", linux: "Linux" }[os]}`;
closing.append(...[...hero.querySelectorAll("[data-os]")].map((link) => link.cloneNode(true)));

const nav = document.querySelector(".nav");
const onScroll = () => nav.classList.toggle("is-scrolled", scrollY > 12);
addEventListener("scroll", onScroll, { passive: true });
onScroll();

// A letter starts a little inside its own box, each letter by its own amount. In a large heading that
// shows, so every line is moved to start exactly on the edge of the page.
const headings = [...document.querySelectorAll("h1, h2")].map((heading) => {
  const words = heading.textContent.trim().split(/\s+/).map((word) => {
    const span = document.createElement("span");
    span.textContent = word;
    return span;
  });
  heading.replaceChildren(...words.flatMap((word, index) => (index === 0 ? [word] : [" ", word])));
  return { heading, words };
});
const pen = document.createElement("canvas").getContext("2d");
const alignLines = () => {
  for (const { heading, words } of headings) {
    const { fontWeight, fontSize, fontFamily } = getComputedStyle(heading);
    pen.font = `${fontWeight} ${fontSize} ${fontFamily}`;
    for (const word of words) word.style.marginLeft = "";
    const tops = words.map((word) => word.offsetTop);
    for (const [index, word] of words.entries()) {
      if (index > 0 && tops[index] === tops[index - 1]) continue;
      // One pixel stays, as small text has it too.
      word.style.marginLeft = `${Math.min(0, pen.measureText(word.textContent[0]).actualBoundingBoxLeft + 1)}px`;
    }
  }
};
await document.fonts.ready;
alignLines();
addEventListener("resize", alignLines);

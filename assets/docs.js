// The contents start closed where they would push the text down, and mark the part being read.
const contents = document.querySelector("aside details");
const narrow = matchMedia("(max-width: 900px)");
const fit = () => (contents.open = !narrow.matches);
narrow.addEventListener("change", fit);
fit();
contents.addEventListener("click", (event) => {
  if (narrow.matches && event.target.closest("a")) contents.open = false;
});

const articles = [...document.querySelectorAll("article")];
const mark = () => {
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  const current = atEnd ? articles.at(-1) : articles.findLast((article) => article.getBoundingClientRect().top < 160);
  for (const link of contents.querySelectorAll("a")) {
    if (link.hash === `#${current?.id}`) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
};
addEventListener("scroll", mark, { passive: true });
mark();

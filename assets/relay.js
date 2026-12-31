const section = document.querySelector(".relay");
const stage = section.querySelector(".stage");
const timed = [...section.querySelectorAll("[data-from]")];
const stacked = [...section.querySelectorAll(".link, .panel, li")];
const pins = matchMedia("(min-width: 1081px) and (min-height: 700px)");
const stacks = matchMedia("(max-width: 1080px)");
const clamp = (value) => Math.min(1, Math.max(0, value));
const setProgress = (el, progress) => el.style.setProperty("--p", progress.toFixed(4));
function draw() {
  if (stacks.matches) {
    const line = innerHeight * 0.74;
    const tops = stacked.map((el) => el.getBoundingClientRect().top);
    for (const [index, el] of stacked.entries()) {
      setProgress(el, clamp((line - tops[index]) / (el.matches(".link") ? 46 : 70)));
    }
    return;
  }
  let scrolled = 1;
  if (pins.matches) {
    const padding = parseFloat(getComputedStyle(section).paddingTop);
    const { top, height } = section.getBoundingClientRect();
    const heldAt = parseFloat(getComputedStyle(stage).top);
    scrolled = clamp((heldAt - top - padding) / (height - padding - stage.offsetHeight));
  }
  for (const el of timed) {
    const from = Number(el.dataset.from);
    const progress = clamp((scrolled - from) / (Number(el.dataset.to) - from));
    setProgress(el, 1 - (1 - progress) ** 3);
  }
  section.style.setProperty("--scrolled", scrolled.toFixed(4));
}
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  let frame = 0;
  const queue = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };
  addEventListener("scroll", queue, { passive: true });
  addEventListener("resize", queue);
  draw();
}

import { expect, it } from "vite-plus/test";

import { opensApp } from "./mainAppLocation";

it("opens on Research from the index or a remembered draft, and nowhere else", () => {
  expect(opensApp("/", "navigate", "")).toBe(true);
  expect(opensApp("/draft/a", "navigate", "")).toBe(true);
  expect(opensApp("/draft/a", "reload", "")).toBe(false);
  expect(opensApp("/draft/a", "navigate", "http://127.0.0.1:5733/")).toBe(false);
  expect(opensApp("/environment/thread", "navigate", "")).toBe(false);
  expect(opensApp("/settings/threads", "navigate", "")).toBe(false);
});

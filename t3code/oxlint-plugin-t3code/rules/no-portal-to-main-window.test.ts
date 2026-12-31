import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-portal-to-main-window", {
  filename: "apps/web/src/components/Example.tsx",
});

describe("t3code/no-portal-to-main-window", () => {
  rule.valid(
    "allows the window's own container",
    `
      const a = createPortal(<Menu />, usePortalContainer());
      const b = createPortal(<Menu />, popoutWindow.document.body);
    `,
  );

  rule.invalid("reports document.body", `const a = createPortal(<Menu />, document.body);`);

  rule.invalid(
    "reports it through the ReactDOM namespace",
    `const a = ReactDOM.createPortal(<Menu />, document.body);`,
  );
});

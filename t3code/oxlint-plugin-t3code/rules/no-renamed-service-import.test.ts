import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-renamed-service-import");

describe("t3code/no-renamed-service-import", () => {
  rule.valid(
    "allows namespaces, packages, and other names",
    `
      import * as Foo from "./Foo.ts";
      import { make as makeGenerator } from "@effect/openapi-generator/JsonSchemaGenerator";
      import { isFoo as isBar, make } from "./Foo.ts";
    `,
  );

  rule.invalid("reports a renamed layer", `import { layer as layerFoo } from "./Foo.ts";`);

  rule.invalid("reports a renamed make", `import { make as makeFoo } from "../foo/Foo.ts";`);
});

import { defineRule } from "@oxlint/plugins";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Disallow renaming a service module's `make` or `layer` on import.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!node.source.value.startsWith(".")) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue;
          const { imported, local } = specifier;
          const name = imported.type === "Identifier" ? imported.name : imported.value;
          if ((name === "make" || name === "layer") && local.name !== name) {
            context.report({
              node: specifier,
              message: `Import the service module as a namespace (import * as Foo from "./Foo.ts") and use Foo.${name}.`,
            });
          }
        }
      },
    };
  },
});

import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, isIdentifier } from "../utils.ts";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow portals into the main window's `document.body`.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const isPortal =
          isIdentifier(Option.some(callee), "createPortal") ||
          (callee.type === "MemberExpression" &&
            Option.getOrUndefined(getPropertyName(callee.property)) === "createPortal");
        const target = node.arguments[1];
        if (
          isPortal &&
          target?.type === "MemberExpression" &&
          isIdentifier(Option.some(target.object), "document") &&
          Option.getOrUndefined(getPropertyName(target.property)) === "body"
        ) {
          context.report({
            node,
            message:
              "`document` is the main window's, so in a thread pop-out this opens in the wrong window. Mount in usePortalContainer().",
          });
        }
      },
    };
  },
});

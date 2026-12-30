const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: { comment: "Comments are not allowed. Say it in the code: a name, a constant, a function or a test." },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments())
          if (comment.type !== "Shebang") context.report({ loc: comment.loc, messageId: "comment" });
      },
    };
  },
};

const plugin = { meta: { name: "no-comments" }, rules: { "no-comments": rule } };

export const noComments = {
  plugins: { "no-comments": plugin },
  linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
  rules: { "no-comments/no-comments": "error" },
};

export default plugin;

# Research Orchestrator

`t3code/` is a copy of T3 Code. Research is `workflows/` plus files of its own inside `t3code/`.

- Run `node check.ts` before you say the work is done. It covers format, lint, types, translations, tests, and whether Research still stays apart from T3 Code.
- Research gets files of its own. When it must hook into an upstream file, keep the edit small and list the file in `upstream.json`. Update T3 Code only with `node upstream.ts update`.
- The app and a study may be running. Never write to `.t3-dev/` or `~/.t3/`, stop only processes you started, and start a real study or a paid agent only when asked.

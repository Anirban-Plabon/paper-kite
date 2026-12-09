// Code-block languages, imported statically: the bundle is one classic script (no lazy chunks),
// so everything it can highlight must be inside it. Add a language here and rebuild.
import { LanguageDescription, StreamLanguage } from "@codemirror/language";
import { python } from "@codemirror/lang-python";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { cpp } from "@codemirror/lang-cpp";
import { sql } from "@codemirror/lang-sql";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { yaml } from "@codemirror/lang-yaml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { tcl } from "@codemirror/legacy-modes/mode/tcl";
import { verilog } from "@codemirror/legacy-modes/mode/verilog";
import { perl } from "@codemirror/legacy-modes/mode/perl";
import { toml } from "@codemirror/legacy-modes/mode/toml";

const d = (name, alias, support) => LanguageDescription.of({ name, alias, support });

export const codeLanguages = [
  d("Python", ["python", "py"], python()),
  d("JavaScript", ["javascript", "js", "ts", "typescript", "jsx", "tsx"], javascript({ typescript: true, jsx: true })),
  d("JSON", ["json"], json()),
  d("C++", ["c", "cpp", "c++", "h", "hpp", "cc"], cpp()),
  d("SQL", ["sql"], sql()),
  d("HTML", ["html", "xml"], html()),
  d("CSS", ["css"], css()),
  d("YAML", ["yaml", "yml"], yaml()),
  d("Shell", ["sh", "bash", "shell", "zsh", "csh", "tcsh"], StreamLanguage.define(shell)),
  d("Tcl", ["tcl"], StreamLanguage.define(tcl)),
  d("Verilog", ["verilog", "v", "sv", "systemverilog"], StreamLanguage.define(verilog)),
  d("Perl", ["perl", "pl"], StreamLanguage.define(perl)),
  d("TOML", ["toml"], StreamLanguage.define(toml)),
];

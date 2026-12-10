// Code-block languages, imported statically: the bundle is one classic script (no lazy chunks),
// so everything it can highlight must be inside it. Add a language here and rebuild.
import { LanguageDescription, LanguageSupport, StreamLanguage } from "@codemirror/language";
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
import { kotlin, java, scala, csharp } from "@codemirror/legacy-modes/mode/clike";
import { go } from "@codemirror/legacy-modes/mode/go";
import { rust } from "@codemirror/legacy-modes/mode/rust";

const d = (name, alias, support) => LanguageDescription.of({ name, alias, support });
// legacy (stream) modes are bare languages; a description needs them wrapped as a LanguageSupport
const legacy = (mode) => new LanguageSupport(StreamLanguage.define(mode));

export const codeLanguages = [
  d("Python", ["python", "py"], python()),
  d("JavaScript", ["javascript", "js", "ts", "typescript", "jsx", "tsx"], javascript({ typescript: true, jsx: true })),
  d("JSON", ["json"], json()),
  d("C++", ["c", "cpp", "c++", "h", "hpp", "cc"], cpp()),
  d("SQL", ["sql"], sql()),
  d("HTML", ["html", "xml"], html()),
  d("CSS", ["css"], css()),
  d("YAML", ["yaml", "yml"], yaml()),
  d("Shell", ["sh", "bash", "shell", "zsh", "csh", "tcsh"], legacy(shell)),
  d("Tcl", ["tcl"], legacy(tcl)),
  d("Verilog", ["verilog", "v", "sv", "systemverilog"], legacy(verilog)),
  d("Perl", ["perl", "pl"], legacy(perl)),
  d("TOML", ["toml"], legacy(toml)),
  d("Kotlin", ["kotlin", "kt", "kts"], legacy(kotlin)),
  d("Java", ["java"], legacy(java)),
  d("Scala", ["scala"], legacy(scala)),
  d("C#", ["csharp", "cs", "c#"], legacy(csharp)),
  d("Go", ["go", "golang"], legacy(go)),
  d("Rust", ["rust", "rs"], legacy(rust)),
];

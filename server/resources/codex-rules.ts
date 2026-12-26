import { field, type FileForm } from "./forms";

type Pattern = (string | string[])[];
type Literal = { value: string | Pattern; start: number; end: number };
const choices = ["forbidden", "prompt", "allow"];
const decisionHint = "Forbidden blocks the command. Prompt asks first. Allow can run outside the sandbox without asking.";

function invalid(): never { throw new Error("Review this file in Codex. Only literal prefix rules with valid examples can be edited here."); }

export function exampleArgs(input: string): string[] {
  const result: string[] = [];
  const token = /\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s"'\\]+))(?=\s|$)/y;
  const text = input.trim();
  while (token.lastIndex < text.length) {
    const item = token.exec(text);
    if (!item) throw new Error("Use simple arguments, with quotes around spaces and no shell escapes.");
    result.push((item[1] ?? item[2] ?? item[3])!);
  }
  return result;
}

function patternOf(value: unknown): Pattern {
  if (!Array.isArray(value) || !value.length || value.some((entry) => {
    const alternatives: unknown[] = Array.isArray(entry) ? entry : [entry];
    return !alternatives.length || alternatives.some((arg) => typeof arg !== "string" || !arg.trim() || /[\r\n\0]/.test(arg));
  })) invalid();
  return value;
}

export function prefixMatches(pattern: Pattern, argv: string[]) {
  return pattern.every((part, i) => Array.isArray(part) ? part.includes(argv[i]!) : part === argv[i]);
}

// Read a small declarative subset. No evaluation, variable expansion, includes, or partial edits to unknown Starlark.
export function codexRules(text: string) {
  let pos = 0;
  const token = /(?:\s|#[^\n]*)*("(?:[^"\\\r\n]|\\.)*"|'[^'\\\r\n]*'|\w+|[\[\](),=]|$)/y;
  function read() {
    token.lastIndex = pos;
    const result = token.exec(text);
    if (!result) invalid();
    const raw = result[1]!;
    return { raw, start: token.lastIndex - raw.length, end: token.lastIndex };
  }
  function take(raw: string) {
    const next = read();
    if (next.raw !== raw) return false;
    pos = next.end;
    return true;
  }
  function literal(depth = 0): Literal {
    const { raw, start, end } = read();
    pos = end;
    if (raw.startsWith("'")) return { start, end, value: raw.slice(1, -1) };
    if (raw.startsWith('"')) {
      try { return { start, end, value: JSON.parse(raw) }; } catch { invalid(); }
    }
    if (raw !== "[" || depth >= 2) invalid();
    const value: Pattern = [];
    while (!take("]")) {
      const part = literal(depth + 1).value;
      if (Array.isArray(part) && !part.every((item) => typeof item === "string")) invalid();
      value.push(part as string | string[]);
      if (!take(",") && read().raw !== "]") invalid();
    }
    return { start, end: pos, value };
  }
  const rules = [];
  while (read().raw) {
    if (!take("prefix_rule") || !take("(")) invalid();
    const insert = pos;
    const args: Record<string, Literal> = Object.create(null);
    while (!take(")")) {
      const key = read().raw;
      if (!["pattern", "decision", "justification", "match", "not_match"].includes(key) || args[key] || !take(key) || !take("=")) invalid();
      args[key] = literal();
      if (!take(",") && read().raw !== ")") invalid();
    }
    const pattern = patternOf(args.pattern?.value);
    const decision = args.decision?.value ?? "allow";
    if (typeof decision !== "string" || !choices.includes(decision)) invalid();
    if (args.justification && (typeof args.justification.value !== "string" || !args.justification.value.trim())) invalid();
    for (const key of ["match", "not_match"]) {
      const examples = args[key]?.value ?? [];
      if (!Array.isArray(examples)) invalid();
      for (const example of examples) {
        const argv = Array.isArray(example) ? example : exampleArgs(example);
        if (!argv.length || prefixMatches(pattern, argv) !== (key === "match")) invalid();
      }
    }
    rules.push({ pattern, decision, args, insert });
  }
  if (!rules.length) invalid();
  return rules;
}

export function codexRuleForm(text: string): FileForm {
  const rules = text ? codexRules(text) : [];
  const fields: FileForm["fields"] = [];
  for (let i = 0; i < Math.max(1, rules.length); i++) {
    const rule = rules[i];
    const label = rules.length > 1 ? `${i + 1}. ` : "";
    const union = rule?.pattern.some(Array.isArray);
    fields.push(field(`prefix${i}`, label + "Command prefix", rule && (union ? JSON.stringify(rule.pattern) : rule.pattern.join("\n")),
      union ? "JSON list. A nested list means any one of those arguments." : "One word or argument per line. All following arguments will also match.", { required: true, multiline: true }),
      field(`decision${i}`, label + "Decision", rule?.decision ?? "prompt", decisionHint, { required: true, options: choices }));
  }
  return { fields, render(values) {
    const changes: { start: number; end: number; text: string }[] = [];
    for (let i = 0; i < Math.max(1, rules.length); i++) {
      const rule = rules[i];
      const raw = values[`prefix${i}`]!;
      let pattern;
      try { pattern = patternOf(rule?.pattern.some(Array.isArray) ? JSON.parse(raw) : raw.split(/\r?\n/)); }
      catch { throw new Error("Enter a non-empty prefix without blank arguments."); }
      const decision = values[`decision${i}`];
      if (!rule) return `prefix_rule(pattern = ${JSON.stringify(pattern)}, decision = "${decision}")\n`;
      if (raw !== fields[i * 2]!.value) changes.push({ ...rule.args.pattern!, text: JSON.stringify(pattern) });
      if (decision !== rule.decision) changes.push(rule.args.decision ? { ...rule.args.decision, text: JSON.stringify(decision) }
        : { start: rule.insert, end: rule.insert, text: `decision = "${decision}", ` });
    }
    let next = text;
    for (const change of changes.sort((a, b) => b.start - a.start)) next = next.slice(0, change.start) + change.text + next.slice(change.end);
    codexRules(next);
    return next;
  } };
}

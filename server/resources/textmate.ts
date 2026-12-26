import { SaxesParser } from "saxes";
import { field, type FileForm } from "./forms";

// SAX events only: no DTD resolver, external resources, DOM or XML reserialization.
export function textMateForm(text: string): FileForm {
  const parser = new SaxesParser();
  const stack: { tag: string; key?: string; start: number; text: string }[] = [];
  const colors: { start: number; value: string; label: string }[] = [];
  let group = 0;
  parser.on("doctype", (declaration) => {
    // Most TextMate files include the public Apple plist declaration, which stays inert.
    if (!/^\s*plist(?:\s+PUBLIC\s+"-[^"<>]+"\s+"https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd")?\s*$/.test(declaration)) throw new Error("Unsupported plist declaration.");
  });
  parser.on("opentag", ({ name }) => {
    if (!stack.length && name !== "plist" || stack.length > 32) throw new Error("Expected a TextMate plist.");
    if (name === "dict" && stack.length === 3 && stack[1]?.key === "settings" && stack[2]?.tag === "array") group++;
    stack.push({ tag: name, start: parser.position, text: "" });
  });
  parser.on("text", (value) => {
    const node = stack.at(-1);
    if (node?.tag === "key" || node?.tag === "string") node.text += value;
  });
  parser.on("closetag", () => {
    const node = stack.pop()!;
    const parent = stack.at(-1);
    if (parent?.tag !== "dict") return;
    if (node.tag === "key") { parent.key = node.text; return; }
    if (node.tag === "string" && stack.length === 5 && stack[1]?.key === "settings" && stack[2]?.tag === "array" && stack[3]?.key === "settings" &&
      parent.key && /^[\w.-]{1,60}$/.test(parent.key) && /^#[a-f\d]{6}(?:[a-f\d]{2})?$/i.test(node.text) && text.startsWith(node.text + "</string>", node.start)) {
      colors.push({ start: node.start, value: node.text, label: `${group} · ${parent.key}` });
    }
    parent.key = undefined;
  });
  parser.write(text).close();
  if (!colors.length) throw new Error("No editable TextMate colors in this plist.");
  return {
    fields: colors.map(({ label, value }, i) => field(String(i), label, value, "TextMate settings group · #RRGGBB or #RRGGBBAA")),
    render(values) {
      let offset = 0;
      let output = "";
      for (const [i, color] of colors.entries()) {
        const value = values[i]!;
        if (value === color.value) continue;
        if (!/^#[a-f\d]{6}(?:[a-f\d]{2})?$/i.test(value)) throw new Error("Enter a hex color such as #457ACC.");
        output += text.slice(offset, color.start) + value;
        offset = color.start + color.value.length;
      }
      return output + text.slice(offset);
    },
  };
}

export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "className") node.className = value;
    else if (name.startsWith("on") && typeof value === "function") {
      node.addEventListener(name.slice(2).toLowerCase(), value);
    } else if (value !== undefined && value !== null) node.setAttribute(name, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function button(text, onClick, className = "button") {
  return element("button", { type: "button", className, onClick }, text);
}

export function errorMessage(error) {
  if (error?.code === "PGRST202") {
    return "This needs a database update: run the newest migration files in Supabase (see the README), then try again.";
  }
  return error instanceof Error ? error.message : String(error?.message || error);
}

import { button, element, errorMessage } from "./ui.js";

// Either member can name themselves or their partner; both of you see the same names.
export function namesCard(store) {
  const fields = element("div", { className: "stack" });
  const save = button("Save names", saveNames);
  const card = element("div", { className: "card", id: "name-settings" },
    element("h3", {}, "Names"),
    element("p", { className: "muted small" }, "Shown to both of you throughout the app. Leave blank to use “Partner”."),
    fields, save);
  let inputs = [];

  function render(data) {
    const editing = inputs.some(({ input }) => input === document.activeElement || input.value !== input.dataset.saved);
    if (editing || !data.profiles.length) return;
    const ordered = [...data.profiles].sort((a, b) => (a.id === store.user.id ? -1 : b.id === store.user.id ? 1 : 0));
    inputs = ordered.map((profile) => {
      const input = element("input", { type: "text", maxlength: 40, autocomplete: "off",
        placeholder: profile.id === store.user.id ? "Your name" : "Partner" });
      input.value = profile.display_name || "";
      input.dataset.saved = input.value;
      return { id: profile.id, input };
    });
    fields.replaceChildren(...inputs.map(({ id, input }) =>
      element("label", {}, id === store.user.id ? "Your name" : "Your partner's name", input)));
  }

  async function saveNames() {
    const changed = inputs.filter(({ input }) => input.value.trim() !== input.dataset.saved);
    if (!changed.length) { store.notify("Names are up to date."); return; }
    save.disabled = true;
    try {
      for (const { id, input } of changed) {
        const { error } = await store.supabase.rpc("set_display_name", { p_user_id: id, p_name: input.value.trim() });
        if (error) {
          if (error.code === "PGRST202") throw new Error("Names need a database update: run migration 20260101000012_lifelock_display_names.sql.");
          throw error;
        }
        input.value = input.value.trim();
        input.dataset.saved = input.value;
      }
      store.notify("Names saved.");
      await store.refresh();
    } catch (error) { store.notify(errorMessage(error), true); }
    finally { save.disabled = false; }
  }

  const unsubscribe = store.subscribe(render);
  return { card, dispose: unsubscribe };
}

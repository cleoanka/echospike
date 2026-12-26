// How the human looks: one choice for Walk and Play, kept in this browser. It is drawing only.
(() => {
  "use strict";
  const lists = window.BodyView?.features?.looks;
  if (!lists) return;

  const STORE = "echospike.look", PARTS = ["skin", "hair", "top", "bottom", "shoes"];
  const people = lists.bodies.filter(body => lists.defaults[body]);
  const wearing = body => ({ ...lists.defaults[body], colors: { ...lists.defaults[body].colors } });
  const state = { body: "robot", last: people[0], glow: false, ...Object.fromEntries(people.map(body => [body, wearing(body)])) };   // every body keeps its own clothes
  const listeners = [];

  // Only what exists is taken from the last visit.
  try {
    const saved = JSON.parse(localStorage.getItem(STORE)) || {};
    if (lists.bodies.includes(saved.body)) state.body = saved.body;
    if (people.includes(saved.last)) state.last = saved.last;
    state.glow = saved.glow === true;
    for (const body of people) {
      const own = saved[body] || {};
      if (lists.outfits.includes(own.outfit)) state[body].outfit = own.outfit;
      if (lists.hairs.includes(own.hair)) state[body].hair = own.hair;
      for (const part of PARTS) if (Object.hasOwn(lists.colors[part], own.colors?.[part])) state[body].colors[part] = own.colors[part];
    }
  } catch { /* storage is switched off, or holds something else */ }

  const look = () => (state.body === "robot" ? null : { body: state.body, ...state[state.body], glow: state.glow });

  function change(apply) {
    apply();
    if (state.body !== "robot") state.last = state.body;
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* it works, but is not remembered */ }
    for (const tell of listeners) tell(look());
  }

  // Clothes and colours belong to a person: choosing them dresses the last one.
  const dress = apply => change(() => {
    if (state.body === "robot") state.body = state.last;
    apply(state[state.body]);
  });

  const any = list => list[Math.floor(Math.random() * list.length)];
  function surprise() {
    dress(() => {
      const before = JSON.stringify(look());
      do {
        state.body = any(people);
        const own = state[state.body];
        own.outfit = any(lists.outfits);
        own.hair = any(lists.hairs);
        for (const part of PARTS) own.colors[part] = any(Object.keys(lists.colors[part]));
        while (own.colors.bottom === own.colors.top) own.colors.bottom = any(Object.keys(lists.colors.bottom));
      } while (JSON.stringify(look()) === before);
    });
  }

  const word = text => text[0].toUpperCase() + text.slice(1);
  const make = (tag, props = {}, ...children) => {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children);
    return el;
  };

  // A row of buttons of which one is on.
  function choices(label, list, get, set) {
    const row = make("div", { className: "seg", role: "group", ariaLabel: label });
    for (const value of list) row.append(make("button", { type: "button", textContent: word(value), onclick: () => set(value) }));
    listeners.push(() => [...row.children].forEach((button, i) => button.setAttribute("aria-pressed", list[i] === get())));
    return row;
  }

  const worn = key => (state.body === "robot" ? null : state[state.body][key]);
  const bodies = () => choices("Body", lists.bodies, () => state.body, body => change(() => { state.body = body; }));
  const outfits = () => choices("Outfit", lists.outfits, () => worn("outfit"), outfit => dress(own => { own.outfit = outfit; }));
  const hairs = () => choices("Hair", lists.hairs, () => worn("hair"), hair => dress(own => { own.hair = hair; }));
  const surpriseButton = () => make("button", { type: "button", className: "btn", textContent: "Surprise me", onclick: surprise });

  function swatches(part) {
    const names = Object.keys(lists.colors[part]), name = make("output"), row = make("div", { className: "swatches", role: "group", ariaLabel: `Colour: ${part}` });
    for (const colour of names) {
      const button = make("button", { type: "button", ariaLabel: colour, title: colour, onclick: () => dress(own => { own.colors[part] = colour; }) });
      button.style.setProperty("--c", `#${lists.colors[part][colour].toString(16).padStart(6, "0")}`);
      row.append(button);
    }
    listeners.push(() => {
      const chosen = worn("colors")?.[part];
      name.textContent = chosen || "";
      [...row.children].forEach((button, i) => button.setAttribute("aria-pressed", names[i] === chosen));
    });
    return make("div", { className: "swatch-row" }, make("span", { textContent: part === "hair" ? "Hair" : word(part) }), row, name);
  }

  window.EchoLook = {
    look,
    onChange(tell) { listeners.push(tell); tell(look()); },
    // Everything, for the Look tab of Walk
    fillPanel(panel) {
      const control = (label, ...parts) => make("div", { className: "control" }, make("h2", { textContent: label }), make("div", { className: "field" }, ...parts));
      const glow = choices("Light of the joints", ["off", "on"], () => (state.glow || state.body === "robot" ? "on" : "off"), value => dress(() => { state.glow = value === "on"; }));
      panel.append(make("div", { className: "wardrobe" }, control("Body", bodies()), control("Outfit", outfits()), control("Hair", hairs()), surpriseButton()),
        make("div", { className: "control" }, make("h2", { textContent: "Colours" }), ...PARTS.map(swatches), make("div", { className: "swatch-row" }, make("span", { textContent: "Joint light" }), glow)),
        make("p", { className: "hint", textContent: "Only the drawing changes: the brain and the physics do not know about it. Play uses the same look." }));
      for (const tell of listeners) tell(look());
    },
    // The short form, for the row in Play
    fillRow(row) {
      row.append(bodies(), outfits(), surpriseButton());
      for (const tell of listeners) tell(look());
    },
  };
})();

/**
 * Realistic Live UI replies for the dev gallery: each one is a whole assistant
 * message (prose around one ```live-ui fence), written the way the prompt
 * contract asks a model to write them. The source of truth is
 * contracts/live-ui/samples.json, which the native snapshot tests render too.
 */
import data from "../../../../contracts/live-ui/samples.json";
import legacy from "../../../../contracts/live-ui/legacy-reply.json";

export interface LiveUISample {
  id: string;
  label: string;
  prompt: string;
  reply: string;
}

export const LIVE_UI_SAMPLES: LiveUISample[] = data.samples;


/** A reply saved with the retired `:::` learning blocks, to show history converting. */
export const LEGACY_REPLY: { prompt: string; reply: string } = legacy;

/** Mermaid, which stays for diagrams with branches; drawn in the app's colours, fitted to the column. */
export const MERMAID_REPLY = [
  "A request to the API goes through the edge cache first; only a miss reaches the model.",
  "",
  "```mermaid",
  "flowchart LR",
  "  U[User] --> E{Edge cache}",
  "  E -- hit --> R[Cached reply]",
  "  E -- miss --> A[API server]",
  "  A --> Q[(Queue)] --> W[Worker] --> M[Model]",
  "  M --> A",
  "  A --> R",
  "```",
  "",
  "And the same handshake as a sequence:",
  "",
  "```mermaid",
  "sequenceDiagram",
  "  participant C as Client",
  "  participant S as Server",
  "  C->>S: ClientHello",
  "  S-->>C: ServerHello, certificate",
  "  C->>S: Key exchange",
  "  S-->>C: Finished",
  "```",
].join("\n");

/**
 * A practice turn on the web: an exercise card the reader answers in (with Run
 * for SQL) and code blocks that run in place, in the browser (SQL, Python) and
 * in the sandbox (C). Web only, so it is not in the shared contract samples.
 */
export const PRACTICE_REPLY = [
  "Voici la requête de l'exemple : clique sur **Run** pour l'exécuter sur l'échantillon HR.",
  "",
  "```sql",
  "SELECT e.employee_id",
  "      ,e.last_name",
  "      ,e.salary",
  "FROM   employees e",
  "WHERE  e.department_id = 90",
  "ORDER BY e.salary DESC;",
  "```",
  "",
  "À toi de jouer :",
  "",
  "```live-ui",
  JSON.stringify({
    title: "Chapitre 1 : pratique",
    ui: [
      {
        type: "exercise",
        title: "Exercice 1 : le département informatique",
        tag: "SQL",
        prompt: "Affiche l'identifiant, le nom, le prénom et le salaire des employés du département informatique (`department_id = 60`), du salaire le plus élevé au plus bas.",
        language: "sql",
        placeholder: "SELECT …",
        hints: ["Toutes les colonnes demandées sont dans la table EMPLOYEES.", "Le tri décroissant s'écrit avec DESC après la colonne."],
      },
      {
        type: "exercise",
        title: "Exercice 2 : réflexion",
        tag: "Réflexion",
        prompt: "**Pourquoi la table EMPLOYEES ne suffit-elle pas à retrouver le département informatique à partir de son nom ?**",
        placeholder: "Je pense qu'il faut…",
        hints: ["Où est stocké le nom d'un département ?"],
      },
    ],
  }),
  "```",
  "",
  "Le même calcul en Python et en C :",
  "",
  "```python",
  "salaires = [9000, 6000, 4800, 4800, 4200]",
  "print(f\"Moyenne IT : {sum(salaires) / len(salaires):.0f}\")",
  "```",
  "",
  "```c",
  "#include <stdio.h>",
  "",
  "int main(void) {",
  "    int salaires[] = {9000, 6000, 4800, 4800, 4200};",
  "    int total = 0;",
  "    for (int i = 0; i < 5; i++) total += salaires[i];",
  "    printf(\"Moyenne IT : %d\\n\", total / 5);",
  "    return 0;",
  "}",
  "```",
].join("\n");

const fence = (view: unknown) => "```live-ui\n" + JSON.stringify(view) + "\n```";

/**
 * The intelligent-UI set (2026-10): views for what people do with an answer.
 * Kept here, not in contracts/live-ui/samples.json, until the native renderers
 * draw these types too (the native snapshot suite renders every contract sample).
 */
export const INTELLIGENT_SAMPLES: LiveUISample[] = [
  {
    id: "recipe",
    label: "Recipe · rescales for the guests, timers on each step",
    prompt: "Sunday roast chicken for 6, what do I need and how do I time it?",
    reply: [
      "A 1.8 kg chicken feeds six with leftovers. Start the potatoes as the bird goes in, and rest the chicken while they crisp.",
      "",
      fence({
        title: "Roast chicken with crispy potatoes",
        ui: [
          {
            type: "recipe",
            servings: 6,
            yieldLabel: "people",
            ingredients: [
              { name: "whole chicken", qty: 1.8, unit: "kg" },
              { name: "floury potatoes", qty: 1200, unit: "g", note: "peeled, halved" },
              { name: "butter", qty: 60, unit: "g", note: "softened" },
              { name: "garlic", qty: 1, unit: "head" },
              { name: "lemon", qty: 1 },
              { name: "olive oil", qty: 3, unit: "tbsp" },
              { name: "thyme", qty: 0.5, unit: "bunch" },
              { name: "flaky salt", note: "to taste" },
            ],
            steps: [
              { text: "Heat the oven to 220 °C. Rub the butter under the skin, season well, and put the lemon and garlic inside." },
              { text: "Parboil the potatoes in salted water, then drain and rough them up in the pan.", minutes: 10 },
              { text: "Roast the chicken; after 20 minutes add the potatoes with the oil around it.", minutes: 70 },
              { text: "Rest the chicken under foil while the potatoes finish crisping.", minutes: 15 },
            ],
          },
        ],
      }),
      "",
      "If the juices at the thigh run pink, give it ten more minutes.",
    ].join("\n"),
  },
  {
    id: "choices",
    label: "Choices · a follow-up question answered with a tap",
    prompt: "Help me plan a week of running.",
    reply: [
      "Happy to. One thing changes the whole plan, so let me ask it first.",
      "",
      fence({
        title: "Where are you starting from?",
        ui: [
          {
            type: "choices",
            question: "How much do you run right now?",
            options: [
              { label: "Not at all", detail: "Starting from zero", prompt: "I don't run at all yet." },
              { label: "Once or twice a week", detail: "Up to 5 km at a time", prompt: "I run once or twice a week, up to 5 km." },
              { label: "Three or more times", detail: "Comfortable at 10 km", prompt: "I run three or more times a week and 10 km is comfortable." },
              { label: "Training for a race", detail: "I'll tell you which", prompt: "I'm training for a race." },
            ],
          },
        ],
      }),
    ].join("\n"),
  },
  {
    id: "compare",
    label: "Compare · options side by side, pick one",
    prompt: "Which phone plan should I take? I use about 15 GB a month and travel in the EU.",
    reply: [
      "At 15 GB with EU roaming, the middle plan is the best value; the unlimited one only pays off above about 40 GB.",
      "",
      fence({
        title: "Three plans for 15 GB a month",
        ui: [
          {
            type: "compare",
            recommend: 1,
            options: [
              { name: "Basic", price: "€9.99/mo", tagline: "Cheapest, if you stay on Wi-Fi.", pros: ["Lowest price", "No contract"], cons: ["10 GB: you'd run out", "No EU roaming"], facts: [{ label: "Data", value: "10 GB" }, { label: "Roaming", value: "None" }], prompt: "Let's go with Basic." },
              { name: "Plus", price: "€14.99/mo", tagline: "Covers your usage with room to spare.", pros: ["25 GB", "EU roaming included", "5G"], cons: ["12-month term"], facts: [{ label: "Data", value: "25 GB" }, { label: "Roaming", value: "EU, 20 GB" }], prompt: "Let's go with Plus." },
              { name: "Unlimited", price: "€24.99/mo", tagline: "Only worth it if you stream on mobile.", pros: ["Unlimited data", "Worldwide roaming"], cons: ["€120 a year more than Plus"], facts: [{ label: "Data", value: "Unlimited" }, { label: "Roaming", value: "Worldwide" }], prompt: "Let's go with Unlimited." },
            ],
          },
        ],
      }),
    ].join("\n"),
  },
  {
    id: "cards",
    label: "Cards · places to pick from, each opens a follow-up",
    prompt: "Good places for dinner near Bairro Alto tonight?",
    reply: [
      "Four that take walk-ins on a Saturday if you go before 20:00.",
      "",
      fence({
        title: "Dinner near Bairro Alto",
        ui: [
          {
            type: "cards",
            items: [
              { title: "Taberna da Rua das Flores", subtitle: "Portuguese petiscos", meta: "€€", rating: 4.6, tags: ["Walk-in", "Small plates"], prompt: "Tell me more about Taberna da Rua das Flores." },
              { title: "Cervejaria Trindade", subtitle: "Seafood in an old monastery", meta: "€€", rating: 4.3, tags: ["Groups", "Historic"], prompt: "Tell me more about Cervejaria Trindade." },
              { title: "Pharmacia", subtitle: "Terrace with a view", meta: "€€€", rating: 4.4, tags: ["Terrace"], prompt: "Tell me more about Pharmacia." },
              { title: "A Cevicheria", subtitle: "Peruvian, tiny room", meta: "€€€", rating: 4.5, tags: ["Queue early"], prompt: "Tell me more about A Cevicheria." },
            ],
          },
        ],
      }),
    ].join("\n"),
  },
  {
    id: "tabs-flashcards",
    label: "Tabs and flashcards · revise a topic",
    prompt: "Help me revise the French Revolution for my exam.",
    reply: [
      "Here are the essentials by theme, then cards to test yourself.",
      "",
      fence({
        title: "The French Revolution",
        ui: [
          {
            type: "tabs",
            tabs: [
              { label: "Causes", children: [{ type: "callout", tone: "insight", text: "Debt from wars, a frozen tax system and bread prices that doubled in 1788." }] },
              { label: "Timeline", children: [{ type: "timeline", items: [{ time: "1789", label: "Estates-General; storming of the Bastille" }, { time: "1792", label: "Monarchy abolished" }, { time: "1793–94", label: "The Terror" }, { time: "1799", label: "Napoleon's coup" }] }] },
              { label: "Key people", children: [{ type: "text", text: "**Robespierre** led the Terror; **Danton** opposed it; **Louis XVI** was executed in 1793." }] },
            ],
          },
          {
            type: "flashcards",
            title: "Test yourself",
            cards: [
              { front: "When was the Bastille stormed?", back: "14 July 1789." },
              { front: "What was the Terror?", back: "1793–94: the Committee of Public Safety executed some 17,000 people as enemies of the Revolution." },
              { front: "Who ended the Revolution in 1799?", back: "Napoleon Bonaparte, in the coup of 18 Brumaire." },
            ],
          },
        ],
      }),
    ].join("\n"),
  },
  {
    id: "budget-donut",
    label: "Donut · a budget whose slices move with the sliders",
    prompt: "I take home €2,400 a month. How should I split it?",
    reply: [
      "A 50/30/20 split is a good start: needs first, then wants, then savings. Drag rent and savings to see where the rest goes.",
      "",
      fence({
        title: "Your monthly budget",
        currency: "EUR",
        data: { income: 2400 },
        let: { other: "max(0, income - rent - savings - food)" },
        ui: [
          {
            type: "row",
            children: [
              { type: "slider", id: "rent", label: "Rent", min: 400, max: 1600, step: 25, value: 900, format: "currency" },
              { type: "slider", id: "savings", label: "Savings", min: 0, max: 1000, step: 25, value: 475, format: "currency" },
              { type: "slider", id: "food", label: "Food", min: 150, max: 800, step: 25, value: 350, format: "currency" },
            ],
          },
          {
            type: "chart",
            kind: "donut",
            format: "currency",
            parts: [
              { label: "Rent", value: "rent" },
              { label: "Food", value: "food" },
              { label: "Savings", value: "savings" },
              { label: "Everything else", value: "other" },
            ],
          },
        ],
      }),
    ].join("\n"),
  },
  {
    id: "timer",
    label: "Timer · intervals that count down, round after round",
    prompt: "Give me a quick Tabata for my lunch break.",
    reply: [
      "Twenty seconds flat out, ten seconds rest, eight times: four minutes. Warm up for a minute first.",
      "",
      fence({
        title: "Lunch-break Tabata",
        ui: [{ type: "timer", intervals: [{ label: "Work", seconds: 20 }, { label: "Rest", seconds: 10 }], rounds: 8 }],
      }),
    ].join("\n"),
  },
  {
    id: "schedule",
    label: "Schedule · a training week you tick off",
    prompt: "Plan my first week of running, I'm starting from zero.",
    reply: [
      "Three short sessions with a rest day between each, so your legs recover. Walk-run is the point: you should be able to talk the whole time.",
      "",
      fence({
        title: "Week 1: walk-run",
        ui: [
          {
            type: "schedule",
            id: "week1",
            days: [
              { label: "Mon", items: [{ label: "Walk-run 20 min", time: "07:00", detail: "1 min run, 2 min walk, ×7", tag: "Run" }] },
              { label: "Tue", items: [] },
              { label: "Wed", items: [{ label: "Walk-run 20 min", time: "07:00", detail: "1 min run, 2 min walk, ×7", tag: "Run" }, { label: "Stretch 10 min", tag: "Mobility" }] },
              { label: "Thu", items: [] },
              { label: "Fri", items: [{ label: "Walk-run 24 min", time: "07:00", detail: "90 s run, 2 min walk, ×7", tag: "Run" }] },
              { label: "Sat", items: [{ label: "Easy walk 40 min", tag: "Walk" }] },
              { label: "Sun", items: [] },
            ],
          },
        ],
      }),
    ].join("\n"),
  },
];

/**
 * Intelligent Live UI (MDX + inline `---js` `useState` + JSX primitives &
 * sandboxed `live-html` escape hatch) demos for `/dev/live-ui`.
 */
export const MDX_INTELLIGENT_SAMPLES: LiveUISample[] = [
  {
    id: "bake-sale",
    label: "MDX+JSX · Bake sale profit planner (live useState + Slider + Checkbox + Chart)",
    prompt: "Help me plan our school bake sale pricing and profit target.",
    reply: [
      "Adjust the tray count, unit price, and add-ons to see net profit update live:",
      "",
      "```live-ui",
      "---js",
      "const [trays, setTrays] = useState(6);",
      "const [price, setPrice] = useState(3.5);",
      "const [frosting, setFrosting] = useState(true);",
      "const [giftBox, setGiftBox] = useState(false);",
      "const units = trays * 12;",
      "const costPerUnit = 0.85 + (frosting ? 0.35 : 0) + (giftBox ? 0.45 : 0);",
      "const revenue = units * price;",
      "const totalCost = units * costPerUnit;",
      "const profit = revenue - totalCost;",
      "const margin = revenue > 0 ? profit / revenue : 0;",
      "const chartPoints = [",
      "  { label: 'Revenue', y: revenue },",
      "  { label: 'Ingredients', y: totalCost },",
      "  { label: 'Net profit', y: profit }",
      "];",
      "---",
      "<Stack>",
      "  <Heading title=\"Bake Sale Planner\" />",
      "  <Grid columns={2}>",
      "    <Slider label=\"Trays (12 each)\" min={2} max={20} step={1} value={trays} onChange={(v) => setTrays(v)} />",
      "    <Slider label=\"Price per item\" min={1.5} max={8} step={0.25} format=\"currency\" value={price} onChange={(v) => setPrice(v)} />",
      "  </Grid>",
      "  <Stack direction=\"row\">",
      "    <Checkbox label=\"Cream cheese frosting (+$0.35/ea)\" checked={frosting} onChange={(v) => setFrosting(v)} />",
      "    <Checkbox label=\"Ribbon gift box (+$0.45/ea)\" checked={giftBox} onChange={(v) => setGiftBox(v)} />",
      "  </Stack>",
      "  <Grid columns={3}>",
      "    <Metric label=\"Net profit\" value={profit} format=\"currency\" emphasis={true} />",
      "    <Metric label=\"Units baked\" value={units} format=\"integer\" />",
      "    <Metric label=\"Margin\" value={margin} format=\"percent\" />",
      "  </Grid>",
      "  <Chart kind=\"bar\" title=\"Breakdown\" data={chartPoints} xKey=\"label\" yKey=\"y\" format=\"currency\" />",
      "  <Button variant=\"primary\" label=\"Draft shopping list\" prompt={`Write a shopping list for ${units} cupcakes${frosting ? ' with cream cheese frosting' : ''}.`} />",
      "</Stack>",
      "```",
    ].join("\n"),
  },
  {
    id: "launch-tasks",
    label: "MDX+JSX · Launch tasks (Checkbox progress + Tabs + Sortable Table + Async Image)",
    prompt: "Give me an interactive launch readiness checklist with owner table.",
    reply: [
      "Track readiness live across engineering, docs, and communications:",
      "",
      "```intelligent-ui",
      "---js",
      "const [qaDone, setQaDone] = useState(true);",
      "const [docsDone, setDocsDone] = useState(false);",
      "const [commsDone, setCommsDone] = useState(false);",
      "const completed = (qaDone ? 1 : 0) + (docsDone ? 1 : 0) + (commsDone ? 1 : 0);",
      "const owners = [",
      "  { area: 'QA & Load', owner: 'Mira', hours: 4, status: qaDone ? 'Ready' : 'Pending' },",
      "  { area: 'Release Notes', owner: 'Theo', hours: 2, status: docsDone ? 'Ready' : 'Pending' },",
      "  { area: 'Launch Post', owner: 'Sora', hours: 3, status: commsDone ? 'Ready' : 'Pending' }",
      "];",
      "---",
      "<Stack>",
      "  <Heading title=\"Launch Readiness\" />",
      "  <Progress label=\"Milestones complete\" value={completed} max={3} />",
      "  <Tabs>",
      "    <Tab label=\"Checklist\">",
      "      <Checkbox label=\"Run regression & red-team security suite\" checked={qaDone} onChange={(v) => setQaDone(v)} />",
      "      <Checkbox label=\"Publish changelog & API docs\" checked={docsDone} onChange={(v) => setDocsDone(v)} />",
      "      <Checkbox label=\"Approve launch announcement\" checked={commsDone} onChange={(v) => setCommsDone(v)} />",
      "    </Tab>",
      "    <Tab label=\"Owners\">",
      "      <Table title=\"Workstreams\" rows={owners} columns={[{ key: 'area', label: 'Area' }, { key: 'owner', label: 'Owner' }, { key: 'hours', label: 'Est. hrs' }, { key: 'status', label: 'Status' }]} />",
      "    </Tab>",
      "  </Tabs>",
      "  <Image query=\"Minimalist editorial launch stage\" caption=\"Async-resolved visual plate\" />",
      "</Stack>",
      "```",
    ].join("\n"),
  },
  {
    id: "html-pendulum",
    label: "HTML Escape Hatch · Sandboxed Canvas harmonic pendulum (SandboxDocumentFrame)",
    prompt: "Simulate a damped harmonic pendulum I can adjust.",
    reply: [
      "This simulation runs in Alevr's opaque-origin `SandboxDocumentFrame` with zero network access and Phase 1 tokens:",
      "",
      "```live-html",
      "<title>Damped Harmonic Pendulum</title>",
      "<div style=\"display:flex;flex-direction:column;gap:12px\">",
      "  <canvas id=\"c\" width=\"600\" height=\"240\" style=\"width:100%;height:240px;border-radius:10px;background:hsl(var(--surface-3));border:1px solid hsl(var(--border-hairline))\"></canvas>",
      "  <div style=\"display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px\">",
      "    <label>Damping <input id=\"damp\" type=\"range\" min=\"0\" max=\"0.05\" step=\"0.002\" value=\"0.006\"/></label>",
      "    <button id=\"kick\" type=\"button\" style=\"padding:6px 12px;border-radius:999px;border:1px solid hsl(var(--border-subtle));background:hsl(var(--surface-2));cursor:pointer\">Impulse</button>",
      "  </div>",
      "</div>",
      "<script>",
      "const cv = document.getElementById('c'); const ctx = cv.getContext('2d');",
      "let theta = 1.0, omega = 0, running = true;",
      "const dampEl = document.getElementById('damp');",
      "document.getElementById('kick').onclick = () => { omega += 0.14; };",
      "window.addEventListener('alevr:visibility', (e) => { running = e.detail.visible; });",
      "function frame(){",
      "  if (running) {",
      "    const d = Number(dampEl.value);",
      "    omega += (-0.015 * Math.sin(theta) - d * omega);",
      "    theta += omega;",
      "    ctx.clearRect(0, 0, cv.width, cv.height);",
      "    const ox = cv.width / 2, oy = 32, len = 165;",
      "    const bx = ox + Math.sin(theta) * len, by = oy + Math.cos(theta) * len;",
      "    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--foreground') ? 'hsl(' + getComputedStyle(document.documentElement).getPropertyValue('--foreground') + ')' : '#111';",
      "    ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(bx, by); ctx.stroke();",
      "    ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.arc(bx, by, 14, 0, Math.PI * 2); ctx.fill();",
      "  }",
      "  requestAnimationFrame(frame);",
      "}",
      "requestAnimationFrame(frame);",
      "</script>",
      "```",
    ].join("\n"),
  },
];

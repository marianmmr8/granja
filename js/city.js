// Edificios públicos: qué se puede hacer dentro del colegio, el hospital, los bomberos,
// el ayuntamiento, el cine y la biblioteca. script.js pone el dibujo y el dinero.
(() => {
  const MINUTE = 60000;
  const CIVIC = ["school", "hospital", "fire", "townhall", "cinema", "library"];

  // --- Colegio: cursos que mejoran la granja para siempre ---
  const COURSES = {
    crops: { icon: "🌱", name: "Agricultura", effect: "tus cultivos crecen un 5 % más rápido" },
    animals: { icon: "🐄", name: "Ganadería", effect: "tus animales producen un 5 % más rápido" },
    craft: { icon: "🔨", name: "Oficios", effect: "tiendas y molino trabajan un 5 % más rápido" },
    trade: { icon: "💶", name: "Comercio", effect: "ganas un 5 % más con todas las ventas" }
  };
  const COURSE_PRICES = [1500, 4000, 9000, 18000, 35000];
  const COURSE_MINUTES = [2, 4, 8, 15, 25];

  // --- Hospital: cada dolencia necesita unos productos de la granja ---
  const ILLNESSES = [
    { name: "Un resfriado", cure: "Caldo calentito", items: { verduras: 3, eggs: 1 } },
    { name: "Mucho cansancio", cure: "Desayuno con energía", items: { cereales: 3, eggs: 2 } },
    { name: "Un susto", cure: "Infusión de flores", items: { margaritas: 3 } },
    { name: "Dolor de barriga", cure: "Dieta suave", items: { lechugas: 2, cereales: 2 } },
    { name: "Un tobillo torcido", cure: "Vendas de lana", items: { lana: 2 } },
    { name: "Falta de vitaminas", cure: "Zumo de tomate", items: { tomates: 3, verduras: 2 } },
    { name: "Huesos débiles", cure: "Merienda con leche", items: { leche: 2, cereales: 2 } },
    { name: "Un corte pequeño", cure: "Gasas de algodón", items: { algodon: 2 } },
    { name: "No duerme bien", cure: "Almohada de lavanda", items: { lavanda: 2, lana: 1 } }
  ];
  const BEDS = 3;
  const PATIENT_MS = 45000;
  const TREAT_MS = 30000;

  // --- Bomberos: hay que elegir el equipo adecuado; la primera opción es la buena ---
  const ALARMS = [
    { icon: "🐱", text: "Un gato se ha quedado en lo alto de un pino y no sabe bajar.", tools: ["Escalera", "Manguera", "Bomba de agua"] },
    { icon: "🔥", text: "Sale fuego de una papelera junto a la plaza.", tools: ["Extintor", "Escalera", "Cuerda"] },
    { icon: "🌊", text: "La tormenta ha llenado de agua un sótano.", tools: ["Bomba de agua", "Extintor", "Escalera"] },
    { icon: "🌳", text: "Un árbol caído corta la calle del mercado.", tools: ["Motosierra", "Manguera", "Botiquín"] },
    { icon: "🍳", text: "Se ha prendido el aceite de una sartén. ¡Con agua sería peor!", tools: ["Manta ignífuga", "Manguera", "Bomba de agua"] },
    { icon: "🏠", text: "Arde el tejado de un pajar entero.", tools: ["Manguera", "Extintor", "Manta ignífuga"] },
    { icon: "🐑", text: "Una oveja ha resbalado y está al fondo de un barranco.", tools: ["Cuerda y arnés", "Manguera", "Extintor"] },
    { icon: "🐝", text: "Un enjambre se ha instalado en la puerta del colegio.", tools: ["Traje de apicultor", "Manguera", "Motosierra"] },
    { icon: "🚪", text: "Un vecino se ha dejado las llaves dentro; la ventana del primer piso está abierta.", tools: ["Escalera", "Motosierra", "Bomba de agua"] },
    { icon: "🤕", text: "Una ciclista se ha caído y tiene un raspón.", tools: ["Botiquín", "Escalera", "Extintor"] }
  ];
  const ALARM_MS = 3 * MINUTE;
  const RESCUE_MS = 20000;

  // --- Ayuntamiento ---
  const POLICIES = {
    market: { icon: "🎪", name: "Feria del mercado", effect: "+10 % en ventas", skill: "trade" },
    garden: { icon: "🌻", name: "Huertos urbanos", effect: "cultivos un 10 % más rápidos", skill: "crops" },
    works: { icon: "🏭", name: "Turno extra", effect: "tiendas y molino un 10 % más rápidos", skill: "craft" },
    ranch: { icon: "🐓", name: "Semana del ganado", effect: "animales un 10 % más rápidos", skill: "animals" }
  };
  const POLICY_WAIT = 5 * MINUTE;
  const TAX_PER_HOUSE = 20;
  const TAX_CAP = 30 * MINUTE;

  // --- Cine ---
  const FILMS = [
    { icon: "🐥", name: "Pollitos al rescate", cost: 200, minutes: 2, base: 300, each: 4, corn: 6 },
    { icon: "🤠", name: "Aventura en el granero", cost: 800, minutes: 5, base: 900, each: 12, corn: 12 },
    { icon: "🚜", name: "La noche de los tractores", cost: 2000, minutes: 10, base: 2000, each: 26, corn: 20 }
  ];

  // --- Biblioteca: la primera respuesta es la correcta ---
  const QUESTIONS = [
    ["¿En cuántas partes se divide el estómago de una vaca?", "Cuatro", "Una", "Diez"],
    ["¿Qué fabrican las abejas con el néctar?", "Miel", "Leche", "Seda"],
    ["¿De qué animal sale la lana?", "De la oveja", "De la gallina", "De la vaca"],
    ["¿Qué parte de la zanahoria nos comemos normalmente?", "La raíz", "La flor", "La semilla"],
    ["¿Qué necesitan las plantas para fabricar su alimento?", "Luz del sol", "Música", "Nieve"],
    ["¿Con qué cereal se hacen las palomitas?", "Maíz", "Trigo", "Arroz"],
    ["¿Cuántos días tarda más o menos en nacer un pollito?", "21", "3", "200"],
    ["¿Hacia dónde mira un girasol joven?", "Hacia el sol", "Hacia el norte", "Hacia el suelo"],
    ["¿De dónde sale la harina del pan?", "Del trigo molido", "De la patata frita", "De la leche"],
    ["¿Qué planeta está más cerca del Sol?", "Mercurio", "Marte", "Júpiter"],
    ["¿Cuántas patas tiene una araña?", "Ocho", "Seis", "Diez"],
    ["¿Qué gas respiramos para vivir?", "Oxígeno", "Helio", "Neón"],
    ["¿Cuál es el río más largo de la península ibérica?", "El Tajo", "El Ebro", "El Miño"],
    ["¿Quién escribió «Don Quijote de la Mancha»?", "Miguel de Cervantes", "Lope de Vega", "Federico García Lorca"],
    ["¿Cuántos meses tienen 31 días?", "Siete", "Cinco", "Diez"],
    ["¿Qué fruto es, para la botánica, el tomate?", "Una fruta", "Una raíz", "Una hoja"],
    ["¿Qué color se obtiene al mezclar azul y amarillo?", "Verde", "Naranja", "Morado"],
    ["¿Qué estación viene después del invierno?", "Primavera", "Otoño", "Verano"],
    ["¿Cuánto es 7 × 8?", "56", "54", "64"],
    ["¿Qué animal es el más alto del mundo?", "La jirafa", "El elefante", "El camello"],
    ["¿En qué continente está Egipto?", "África", "Asia", "Europa"],
    ["¿Qué hacen las lombrices en el huerto?", "Airean la tierra", "Se comen las flores", "Polinizan"],
    ["¿Cómo se llama la cría de la oveja?", "Cordero", "Ternero", "Potro"],
    ["¿Qué hay que hacer antes de cruzar la calle?", "Mirar a los dos lados", "Correr", "Cerrar los ojos"]
  ];

  const finite = (value, fallback = 0) => (Number.isFinite(value) && value >= 0 ? value : fallback);
  // Orden de las opciones: siempre el mismo para la misma pregunta y distinto entre preguntas.
  const shuffled = (options, seed) => options.map((text, index) => ({ text, right: index === 0 }))
    .sort((a, b) => ((a.text.length * 31 + a.text.charCodeAt(0) * 7 + seed * 17) % 23) - ((b.text.length * 31 + b.text.charCodeAt(0) * 7 + seed * 17) % 23));

  function createCity(env) {
    const own = () => env.state().city;
    const pick = list => list[Math.floor(Math.random() * list.length)];

    function fresh() {
      const now = Date.now();
      return {
        skills: { crops: 0, animals: 0, craft: 0, trade: 0 }, course: null,
        patients: [], nextPatientAt: now, healed: 0,
        alarm: { index: Math.floor(Math.random() * ALARMS.length), tool: null, until: 0 }, nextAlarmAt: 0, rescues: 0,
        policy: null, policyAt: 0, taxAt: now,
        show: null, quiz: { index: Math.floor(Math.random() * QUESTIONS.length), nextAt: 0, last: null }
      };
    }

    // Recupera lo guardado comprobando cada dato: una partida antigua o dañada no debe romper nada.
    function restore(saved) {
      const base = fresh();
      if (!saved || typeof saved !== "object") return base;
      const now = Date.now();
      Object.keys(base.skills).forEach(key => {
        const level = saved.skills && saved.skills[key];
        base.skills[key] = Number.isInteger(level) ? Math.max(0, Math.min(COURSE_PRICES.length, level)) : 0;
      });
      if (saved.course && COURSES[saved.course.key]) {
        base.course = { key: saved.course.key, until: Math.min(finite(saved.course.until, now), now + 25 * MINUTE), ms: finite(saved.course.ms, MINUTE) || MINUTE };
      }
      if (Array.isArray(saved.patients)) {
        base.patients = saved.patients.filter(p => p && ILLNESSES[p.illness]).slice(0, BEDS)
          .map(p => ({ illness: p.illness, look: Number.isInteger(p.look) ? Math.abs(p.look) : 0, until: Math.min(finite(p.until), now + TREAT_MS) }));
      }
      base.nextPatientAt = Math.min(finite(saved.nextPatientAt, now), now + PATIENT_MS);
      base.healed = finite(saved.healed);
      if (saved.alarm && ALARMS[saved.alarm.index]) {
        const tool = saved.alarm.tool;
        base.alarm = { index: saved.alarm.index, tool: ALARMS[saved.alarm.index].tools.includes(tool) ? tool : null, until: Math.min(finite(saved.alarm.until), now + RESCUE_MS) };
      }
      base.nextAlarmAt = Math.min(finite(saved.nextAlarmAt), now + ALARM_MS);
      base.rescues = finite(saved.rescues);
      base.policy = POLICIES[saved.policy] ? saved.policy : null;
      base.policyAt = Math.min(finite(saved.policyAt), now);
      base.taxAt = Math.min(finite(saved.taxAt, now), now);
      if (saved.show && FILMS[saved.show.film]) {
        base.show = { film: saved.show.film, popcorn: Boolean(saved.show.popcorn), until: Math.min(finite(saved.show.until, now), now + 10 * MINUTE) };
      }
      if (saved.quiz && QUESTIONS[saved.quiz.index]) {
        base.quiz = { index: saved.quiz.index, nextAt: Math.min(finite(saved.quiz.nextAt), now + 2 * MINUTE), last: null };
      }
      return base;
    }

    const built = kind => Boolean(env.state().buildings[kind]);
    // Multiplicador que suman el colegio y el ayuntamiento.
    function boost(skill) {
      const city = own();
      if (!city) return 1;
      const policy = built("townhall") && city.policy && POLICIES[city.policy].skill === skill ? 0.1 : 0;
      return 1 + (city.skills[skill] || 0) * 0.05 + policy;
    }

    const taxes = now => Math.floor(Math.min(TAX_CAP, now - own().taxAt) / MINUTE * env.state().township.houses * TAX_PER_HOUSE);
    const alarmActive = now => built("fire") && now >= own().nextAlarmAt;
    const filmIncome = (film, popcorn) => Math.round((film.base + env.population() * film.each) * (popcorn ? 1.5 : 1));
    const illnessPay = illness => Math.round(Object.entries(illness.items).reduce((sum, [key, qty]) => sum + env.value(key) * qty, 0) * 1.7 + 60);

    let signature = "";
    // Avanza el tiempo. Devuelve true si algo ha cambiado y hay que repintar.
    function tick(now) {
      const city = own();
      if (city.course && now >= city.course.until) {
        const { key } = city.course;
        city.skills[key] += 1;
        city.course = null;
        env.announce(`🎓 Curso de ${COURSES[key].name} terminado: ${COURSES[key].effect}.`);
        env.sfx("levelup");
        env.addXp(40);
        env.changed();
      }
      if (built("hospital")) {
        // Si has estado fuera, las camas libres se han ido ocupando
        while (city.patients.length < BEDS && now >= city.nextPatientAt) {
          const possible = ILLNESSES.map((_, index) => index).filter(index =>
            Object.keys(ILLNESSES[index].items).every(env.unlocked) && !city.patients.some(p => p.illness === index));
          if (!possible.length) break;
          city.patients.push({ illness: pick(possible), look: Math.floor(Math.random() * 7), until: 0 });
          city.nextPatientAt = Math.max(city.nextPatientAt + PATIENT_MS, now - PATIENT_MS * BEDS);
        }
        if (city.patients.length >= BEDS && city.nextPatientAt < now) city.nextPatientAt = now + PATIENT_MS;
      }
      const next = [
        city.patients.map(p => `${p.illness}${p.until ? (now >= p.until ? "ok" : "…") : ""}`), alarmActive(now), city.alarm.tool, city.alarm.until > now,
        city.show && now >= city.show.until, city.course && city.course.key, now >= city.quiz.nextAt, now - city.policyAt > POLICY_WAIT, Math.floor(taxes(now) / 100)
      ].join("|");
      if (next === signature) return false;
      signature = next;
      return true;
    }

    // Aviso para el mapa: "ready" (recoger), "todo" (hay algo que hacer), "busy" o nada.
    function status(kind, now = Date.now()) {
      const city = own();
      if (kind === "school") return city.course ? "busy" : Object.values(city.skills).some(level => level < COURSE_PRICES.length) ? "todo" : "";
      if (kind === "hospital") return city.patients.some(p => p.until && now >= p.until) ? "ready" : city.patients.some(p => !p.until) ? "todo" : city.patients.length ? "busy" : "";
      if (kind === "fire") return !alarmActive(now) ? "" : city.alarm.tool ? (now >= city.alarm.until ? "ready" : "busy") : "todo";
      if (kind === "townhall") return taxes(now) >= 200 ? "ready" : city.policy ? "" : "todo";
      if (kind === "cinema") return city.show ? (now >= city.show.until ? "ready" : "busy") : "todo";
      if (kind === "library") return now >= city.quiz.nextAt ? "todo" : "";
      return "";
    }

    function summary(kind) {
      const state = status(kind);
      return {
        school: { todo: "Elige un curso para mejorar tu granja.", busy: "Hay un curso en marcha." },
        hospital: { ready: "¡Un paciente ya está curado!", todo: "Hay pacientes esperando.", busy: "Los pacientes se están recuperando." },
        fire: { ready: "¡El equipo ha vuelto del aviso!", todo: "¡Hay una emergencia! Elige el equipo.", busy: "El equipo está en camino." },
        townhall: { ready: "Hay impuestos por recoger.", todo: "Elige una medida para el pueblo." },
        cinema: { ready: "¡La película ha terminado! Recoge la taquilla.", todo: "La sala está libre: elige una película.", busy: "Se está proyectando una película." },
        library: { todo: "Hay una pregunta con premio." }
      }[kind][state] || "Todo tranquilo por ahora. Entra a echar un vistazo.";
    }

    /* ---------- Paneles ---------- */

    const { node, action } = env;
    const title = text => node("h3", "", text);
    const note = text => node("p", "interior-note", text);
    const clock = ms => `${Math.floor(ms / MINUTE)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

    function countdown(until, total, label) {
      const box = node("div", "civic-wait");
      box.dataset.until = String(until);
      box.dataset.total = String(total);
      const bar = node("div", "interior-progress");
      bar.append(node("span"));
      box.append(node("small", "", label), bar, node("strong", "civic-clock"));
      refreshOne(box, Date.now());
      return box;
    }
    function refreshOne(box, now) {
      const left = Math.max(0, Number(box.dataset.until) - now);
      box.querySelector(".interior-progress span").style.width = `${100 - Math.min(100, left / Number(box.dataset.total) * 100)}%`;
      box.querySelector(".civic-clock").textContent = clock(Math.ceil(left / 1000) * 1000);
    }
    const refresh = root => root.querySelectorAll("[data-until]").forEach(box => refreshOne(box, Date.now()));

    // Tarjeta con icono, texto, lo que pide y un botón.
    function card({ icon, name, items = {}, lines = [], go = "", enabled = true, onClick }) {
      const missing = Object.entries(items).filter(([key, qty]) => env.have(key) < qty);
      const ready = enabled && !missing.length;
      const box = action(undefined, `recipe-card${ready ? " can-make" : ""}`, !ready, onClick);
      const copy = node("span", "recipe-card-copy");
      copy.append(node("strong", "", name));
      if (Object.keys(items).length) {
        const chips = node("span", "recipe-card-items");
        Object.entries(items).forEach(([key, qty]) => {
          const chip = node("span", env.have(key) >= qty ? "ok" : "missing", `${env.icon(key)} ${env.have(key)}/${qty}`);
          chip.title = env.name(key, qty);
          chips.append(chip);
        });
        copy.append(chips);
      }
      lines.filter(Boolean).forEach(line => copy.append(node("small", "", line)));
      box.append(node("span", "recipe-card-icon", icon), copy, node("span", "recipe-card-go", ready ? go : ""));
      return box;
    }
    const cards = list => {
      const holder = node("div", "recipe-cards");
      holder.append(...list);
      return holder;
    };
    const done = (text, fx, sound = "coin") => {
      env.announce(text);
      if (fx) env.fx(fx);
      env.sfx(sound);
      env.changed();
    };

    const PANELS = {
      school() {
        const city = own();
        const content = [title(city.course ? "Curso en marcha" : "Elige qué estudia el pueblo")];
        if (city.course) content.push(countdown(city.course.until, city.course.ms, `${COURSES[city.course.key].icon} ${COURSES[city.course.key].name}`));
        content.push(cards(Object.entries(COURSES).map(([key, course]) => {
          const level = city.skills[key];
          const last = level >= COURSE_PRICES.length;
          const price = COURSE_PRICES[level];
          return card({
            icon: course.icon, name: `${course.name} · nivel ${level}/${COURSE_PRICES.length}`,
            items: last ? {} : { verduras: 3 * (level + 1), eggs: 2 * (level + 1) },
            lines: [last ? "¡Ya lo sabéis todo!" : `Cada nivel: ${course.effect}`, last ? "" : `💶 ${env.euro(price)} · ⏱️ ${COURSE_MINUTES[level]} min · los ingredientes son para el comedor`],
            go: "Estudiar", enabled: !last && !city.course && env.state().money >= price,
            onClick() {
              env.take({ verduras: 3 * (level + 1), eggs: 2 * (level + 1) });
              env.state().money -= price;
              const ms = COURSE_MINUTES[level] * MINUTE;
              city.course = { key, until: Date.now() + ms, ms };
              done(`Empieza el curso de ${course.name}.`, `🎓 -${env.euro(price)}`, "levelup");
            }
          });
        })));
        content.push(note("Solo hay un aula: decide qué necesita antes tu granja. Lo aprendido es para siempre y se suma nivel a nivel."));
        return content;
      },

      hospital() {
        const city = own();
        const now = Date.now();
        const content = [title(city.patients.length ? `Pacientes: ${city.patients.length} de ${BEDS} camas` : "No hay pacientes: ¡todo el mundo está sano!")];
        city.patients.forEach(patient => {
          const illness = ILLNESSES[patient.illness];
          const pay = illnessPay(illness);
          if (patient.until && now < patient.until) {
            content.push(countdown(patient.until, TREAT_MS, `💊 ${illness.name}: recuperándose`));
          } else if (patient.until) {
            content.push(cards([card({
              icon: "😊", name: "¡Paciente curado!", lines: [`Tenía: ${illness.name.toLowerCase()}`], go: `Alta · ${env.euro(env.bonus(pay))}`,
              onClick() {
                city.patients.splice(city.patients.indexOf(patient), 1);
                city.healed += 1;
                city.nextPatientAt = Math.max(city.nextPatientAt, Date.now() + 15000);
                const earned = env.earn(pay);
                env.addXp(12);
                done(`Has dado el alta a un paciente y ganas ${env.euro(earned)}.`, `😊 +${env.euro(earned)}`);
              }
            })]));
          } else {
            content.push(cards([card({
              icon: "🤒", name: illness.name, items: illness.items, lines: [`${illness.cure} · paga ${env.euro(env.bonus(pay))}`], go: "Curar",
              onClick() {
                env.take(illness.items);
                patient.until = Date.now() + TREAT_MS;
                done(`${illness.cure} en marcha: estará bien en ${TREAT_MS / 1000} segundos.`, "💊", "harvest");
              }
            })]));
          }
        });
        content.push(note(`Cada paciente necesita productos de tu granero, y pagan más que el mercado. Personas curadas: ${city.healed}.`));
        return content;
      },

      fire() {
        const city = own();
        const now = Date.now();
        const reward = 450 + env.state().township.level * 150;
        const next = () => {
          city.alarm = { index: (city.alarm.index + 1 + Math.floor(Math.random() * (ALARMS.length - 1))) % ALARMS.length, tool: null, until: 0 };
          city.nextAlarmAt = Date.now() + ALARM_MS;
        };
        const content = [];
        if (!alarmActive(now)) {
          content.push(title("Todo tranquilo"), countdown(city.nextAlarmAt, ALARM_MS, "🚒 Preparando el camión para el próximo aviso"));
        } else {
          const alarm = ALARMS[city.alarm.index];
          content.push(title("¡Emergencia!"));
          const story = node("p", "civic-story");
          story.append(node("span", "", alarm.icon), node("strong", "", alarm.text));
          content.push(story);
          if (!city.alarm.tool) {
            const tools = node("div", "interior-actions");
            shuffled(alarm.tools, city.alarm.index).forEach(({ text }) => tools.append(action(text, "interior-button", false, () => {
              city.alarm.tool = text;
              city.alarm.until = Date.now() + RESCUE_MS;
              done(`El equipo sale con: ${text.toLowerCase()}.`, "🚒 ¡En marcha!", "siren");
            })));
            content.push(title("¿Qué equipo llevan?"), tools);
          } else if (now < city.alarm.until) {
            content.push(countdown(city.alarm.until, RESCUE_MS, `🚒 En camino con: ${city.alarm.tool.toLowerCase()}`));
          } else {
            const right = city.alarm.tool === alarm.tools[0];
            const pay = right ? reward : Math.round(reward * 0.25);
            content.push(cards([card({
              icon: right ? "🏅" : "😅", name: right ? "¡Rescate perfecto!" : "Costó, pero lo resolvieron",
              lines: [right ? "Era justo el equipo que hacía falta. Además traen un material de obra." : `Lo mejor habría sido: ${alarm.tools[0].toLowerCase()}.`], go: env.euro(env.bonus(pay)),
              onClick() {
                const earned = env.earn(pay);
                env.addXp(right ? 25 : 8);
                let extra = "";
                if (right) {
                  const material = pick(["bricks", "glass", "tools"]);
                  env.state().township[material] += 1;
                  extra = ` +1 ${{ bricks: "🧱", glass: "🪟", tools: "🛠️" }[material]}`;
                  city.rescues += 1;
                }
                next();
                done(`Aviso resuelto: ganas ${env.euro(earned)}.${extra}`, `🚒 +${env.euro(earned)}${extra}`);
              }
            })]));
          }
        }
        content.push(note(`Piensa bien el equipo: si aciertas, el premio es completo. Llega un aviso cada 3 minutos. Rescates perfectos: ${city.rescues}.`));
        return content;
      },

      townhall() {
        const city = own();
        const now = Date.now();
        const amount = taxes(now);
        const people = env.population();
        const content = [title("Impuestos del pueblo")];
        const row = node("div", "interior-actions");
        row.append(action(amount > 0 ? `💶 Recoger ${env.euro(amount)}` : "💶 Nada que recoger todavía", "interior-button collect", amount <= 0, () => {
          const collected = taxes(Date.now());
          env.state().money += collected;
          city.taxAt = Date.now();
          done(`Has recogido ${env.euro(collected)} de impuestos.`, `💶 +${env.euro(collected)}`);
        }));
        content.push(row, note(`${people} habitantes pagan ${env.euro(env.state().township.houses * TAX_PER_HOUSE)} por minuto. La caja se llena en 30 minutos: construye viviendas para recaudar más.`));
        const wait = city.policyAt + POLICY_WAIT - now;
        content.push(title("Medida en vigor (solo una)"));
        if (city.policy && wait > 0) content.push(countdown(city.policyAt + POLICY_WAIT, POLICY_WAIT, "Podrás cambiarla dentro de"));
        content.push(cards(Object.entries(POLICIES).map(([key, policy]) => card({
          icon: policy.icon, name: policy.name, lines: [policy.effect[0].toUpperCase() + policy.effect.slice(1), city.policy === key ? "✅ En vigor" : ""],
          go: "Aprobar", enabled: city.policy !== key && (!city.policy || wait <= 0),
          onClick() {
            city.policy = key;
            city.policyAt = Date.now();
            done(`Aprobado: ${policy.name}.`, policy.icon, "levelup");
          }
        }))));
        return content;
      },

      cinema() {
        const city = own();
        const now = Date.now();
        const content = [];
        if (city.show) {
          const film = FILMS[city.show.film];
          const pay = filmIncome(film, city.show.popcorn);
          if (now < city.show.until) {
            content.push(title("En pantalla"), countdown(city.show.until, film.minutes * MINUTE, `${film.icon} ${film.name}${city.show.popcorn ? " · 🍿" : ""}`), note(`La taquilla dará ${env.euro(env.bonus(pay))} al terminar.`));
          } else {
            content.push(title("¡Fin de la película!"), cards([card({
              icon: "🎟️", name: `Taquilla de ${film.name}`, lines: ["El público sale encantado."], go: env.euro(env.bonus(pay)),
              onClick() {
                city.show = null;
                const earned = env.earn(pay);
                env.addXp(5 + film.minutes * 4);
                done(`La taquilla ha recaudado ${env.euro(earned)}.`, `🎟️ +${env.euro(earned)}`);
              }
            })]));
          }
        } else {
          content.push(title("Elige la película"));
          const play = (index, popcorn) => {
            const film = FILMS[index];
            if (popcorn) env.take({ maiz: film.corn });
            env.state().money -= film.cost;
            city.show = { film: index, popcorn, until: Date.now() + film.minutes * MINUTE };
            done(`Empieza «${film.name}».`, film.icon, "levelup");
          };
          content.push(cards(FILMS.flatMap((film, index) => [false, true].map(popcorn => card({
            icon: popcorn ? "🍿" : film.icon, name: film.name + (popcorn ? " con palomitas" : ""), items: popcorn ? { maiz: film.corn } : {},
            lines: [`Alquiler ${env.euro(film.cost)} · ${film.minutes} min · taquilla ${env.euro(env.bonus(filmIncome(film, popcorn)))}`],
            go: "Proyectar", enabled: env.state().money >= film.cost, onClick: () => play(index, popcorn)
          })))));
        }
        content.push(note("Cuantos más habitantes, más entradas. Las palomitas gastan maíz, pero suben la taquilla un 50 %."));
        return content;
      },

      library() {
        const { quiz } = own();
        const now = Date.now();
        const reward = 200 + env.state().township.level * 60;
        const content = [];
        if (quiz.last && now < quiz.nextAt) content.push(node("p", `civic-result${quiz.last.right ? " right" : ""}`, quiz.last.right ? "✅ ¡Correcto!" : `❌ La respuesta era: ${quiz.last.answer}`));
        if (now < quiz.nextAt) {
          content.push(title("Buscando otra pregunta"), countdown(quiz.nextAt, 90000, "📚 La persona bibliotecaria está eligiendo un libro"));
        } else {
          const [question, ...answers] = QUESTIONS[quiz.index];
          content.push(title(question));
          const options = node("div", "interior-actions civic-answers");
          shuffled(answers, quiz.index).forEach(({ text, right }) => options.append(action(text, "interior-button plain", false, () => {
            quiz.last = { right, answer: answers[0] };
            quiz.index = (quiz.index + 1 + Math.floor(Math.random() * (QUESTIONS.length - 1))) % QUESTIONS.length;
            quiz.nextAt = Date.now() + (right ? 90000 : 45000);
            if (right) {
              const earned = env.earn(reward);
              env.addXp(15);
              done(`¡Respuesta correcta! Ganas ${env.euro(earned)}.`, `📚 +${env.euro(earned)}`);
            } else {
              done(`La respuesta correcta era: ${answers[0]}.`, "📖 ¡Casi!", "dig");
            }
          })));
          content.push(options, note(`Premio por acertar: ${env.euro(env.bonus(reward))}.`));
        }
        content.push(note("Además, la biblioteca sube un 30 % todos tus ingresos."));
        return content;
      }
    };

    return { fresh, restore, tick, status, summary, boost, refresh, panel: kind => PANELS[kind]() };
  }

  window.GranjaCity = { CIVIC, createCity, BEDS, FILMS };
})();

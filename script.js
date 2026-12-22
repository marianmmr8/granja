(async () => {
  const SAVE_KEY = "granjita-feliz-save-v1";
  const USERS_KEY = "granjita-feliz-users-v1";
  const SESSION_KEY = "granjita-feliz-session-v1";
  const OAUTH_GUEST_ADOPT_KEY = "granjita-oauth-guest-adopt-v1";
  let currentUser = null;
  let currentProfileName = null;
  let supabaseUser = null;
  let authMode = "login";
  let authOperationPending = false;
  let authSyncInProgress = false;
  let cloudLoadFailedLock = false;
  let skipNextUnloadSave = false;
  let pendingCloudUploadAfterBoot = false;
  let oauthErrorMessage = "";
  const supabaseClient = window.GranjaSupabase && window.GranjaSupabase.configured
    ? window.GranjaSupabase.client
    : null;

  function hashPassword(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function loadUsers() {
    try {
      const raw = window.localStorage.getItem(USERS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveUsers(users) {
    window.localStorage.setItem(USERS_KEY, JSON.stringify(users));
  }

  function getSaveKeyForUser(userId) {
    return userId ? `granjita-feliz-save-user-${userId}` : SAVE_KEY;
  }

  function getActiveSaveKey() {
    return getSaveKeyForUser(currentUser);
  }

  function isValidSavePayload(obj) {
    return Boolean(
      obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      (Number.isFinite(obj.money) || Array.isArray(obj.plots) || (obj.township && typeof obj.township === "object"))
    );
  }

  function saveProgressScore(obj) {
    if (!isValidSavePayload(obj)) return 0;
    const earned = Number.isFinite(obj.totalEarned) ? obj.totalEarned : 0;
    const seeds = Number.isInteger(obj.goldenSeeds) ? obj.goldenSeeds : 0;
    const level = obj.township && Number.isInteger(obj.township.level) ? obj.township.level : 1;
    const xp = obj.township && Number.isFinite(obj.township.xp) ? obj.township.xp : 0;
    const plotsExtra = Array.isArray(obj.plots) ? Math.max(0, obj.plots.length - 2) : 0;
    const hasCrops = Array.isArray(obj.plots) && Array.isArray(obj.plots) && obj.plots.some(p => p && p.crop);
    const animals = (Number(obj.hens) || 0) + (Number(obj.cows) || 0) + (Number(obj.sheep) || 0);
    const invSum = obj.inventory && typeof obj.inventory === "object"
      ? Object.values(obj.inventory).reduce((s, n) => s + (Number(n) > 0 ? Number(n) : 0), 0)
      : 0;
    const moneyDiff = Number.isFinite(obj.money) && obj.money !== 500 ? 1 : 0;
    return seeds * 1000000 + (level - 1) * 10000 + xp * 10 + earned + plotsExtra * 500 + animals * 200 + invSum * 10 + (hasCrops ? 50 : 0) + moneyDiff;
  }

  function saveTimestamp(obj) {
    if (!isValidSavePayload(obj)) return 0;
    if (Number.isFinite(obj.savedAt) && obj.savedAt > 0) return obj.savedAt;
    if (Number.isFinite(obj.lastTick) && obj.lastTick > 0) return obj.lastTick;
    return 0;
  }

  function pickBestSave(remoteSave, localSave) {
    const remoteValid = isValidSavePayload(remoteSave);
    const localValid = isValidSavePayload(localSave);
    if (remoteValid && !localValid) return { chosen: remoteSave, source: "remote" };
    if (!remoteValid && localValid) return { chosen: localSave, source: "local" };
    if (!remoteValid && !localValid) return { chosen: null, source: "none" };

    const remoteScore = saveProgressScore(remoteSave);
    const localScore = saveProgressScore(localSave);
    if (remoteScore > 0 && localScore === 0) return { chosen: remoteSave, source: "remote" };
    if (localScore > 0 && remoteScore === 0) return { chosen: localSave, source: "local" };

    const remoteTs = saveTimestamp(remoteSave);
    const localTs = saveTimestamp(localSave);
    if (remoteTs !== localTs) {
      return remoteTs >= localTs
        ? { chosen: remoteSave, source: "remote" }
        : { chosen: localSave, source: "local" };
    }
    return remoteScore >= localScore
      ? { chosen: remoteSave, source: "remote" }
      : { chosen: localSave, source: "local" };
  }

  function readLocalSaveForUser(userId) {
    try {
      const raw = window.localStorage.getItem(getSaveKeyForUser(userId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return isValidSavePayload(parsed) ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function deriveDisplayNameFromUser(user) {
    if (!user) return null;
    const meta = user.user_metadata || {};
    const raw = (meta.username || meta.full_name || meta.name || (user.email ? user.email.split("@")[0] : "") || "")
      .trim();
    if (!raw) return null;
    const clamped = raw.slice(0, 24).trim();
    if (clamped.length >= 2) return clamped;
    return `${clamped}1`;
  }

  async function loadProfileName(userId, fallbackMetaName = null) {
    if (!supabaseClient) return fallbackMetaName;
    const { data, error } = await supabaseClient
      .from("profiles")
      .select("username")
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      console.error("No se pudo cargar el perfil.", error);
      return fallbackMetaName;
    }
    if (data && data.username) return data.username;
    if (fallbackMetaName) {
      supabaseClient
        .from("profiles")
        .upsert({ id: userId, username: fallbackMetaName }, { onConflict: "id" })
        .then(({ error: upsertErr }) => {
          if (upsertErr) console.warn("No se pudo guardar el nombre de perfil inicial.", upsertErr);
        });
    }
    return fallbackMetaName;
  }

  async function syncRemoteAndLocalSave(userId) {
    const localSave = readLocalSaveForUser(userId);
    if (!supabaseClient) {
      return { status: localSave ? "local_only" : "empty", hasSave: Boolean(localSave), needsCloudUpload: false };
    }
    const { data, error } = await supabaseClient
      .from("game_saves")
      .select("save_data, updated_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      console.error("No se pudo cargar la partida desde Supabase.", error);
      return { status: "error", error, hasSave: Boolean(localSave), needsCloudUpload: false };
    }
    const remoteRaw = data && isValidSavePayload(data.save_data) ? data.save_data : null;
    if (remoteRaw && !Number.isFinite(remoteRaw.savedAt) && data.updated_at) {
      const parsedTs = Date.parse(data.updated_at);
      if (Number.isFinite(parsedTs)) remoteRaw.savedAt = parsedTs;
    }
    const { chosen, source } = pickBestSave(remoteRaw, localSave);
    if (chosen) {
      try {
        window.localStorage.setItem(getSaveKeyForUser(userId), JSON.stringify(chosen));
      } catch (e) { }
      return {
        status: "ok",
        hasSave: true,
        needsCloudUpload: source === "local"
      };
    }
    return { status: "empty", hasSave: false, needsCloudUpload: true };
  }

  async function restoreSession() {
    authSyncInProgress = true;
    try {
      const urlObj = new URL(window.location.href);
      const hashParams = new URLSearchParams(urlObj.hash.replace(/^#/, ""));
      const oauthError = urlObj.searchParams.get("error_description") || hashParams.get("error_description");
      const hadOauthParams = urlObj.searchParams.has("code")
        || urlObj.searchParams.has("error")
        || hashParams.has("access_token")
        || hashParams.has("error");

      if (oauthError) {
        oauthErrorMessage = `No se pudo iniciar sesión con Google: ${oauthError}`;
      }

      if (supabaseClient) {
        const { data, error } = await supabaseClient.auth.getSession();
        if (hadOauthParams && window.history && typeof window.history.replaceState === "function") {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
        if (error) {
          console.error("No se pudo recuperar la sesión de Supabase.", error);
        } else if (data.session && data.session.user) {
          const authedUser = data.session.user;
          const metaName = deriveDisplayNameFromUser(authedUser);
          const [profileName, syncResult] = await Promise.all([
            loadProfileName(authedUser.id, metaName),
            syncRemoteAndLocalSave(authedUser.id)
          ]);
          let adoptGuest = false;
          try {
            adoptGuest = window.sessionStorage.getItem(OAUTH_GUEST_ADOPT_KEY) === "1";
            window.sessionStorage.removeItem(OAUTH_GUEST_ADOPT_KEY);
          } catch (e) { }

          supabaseUser = authedUser;
          currentUser = authedUser.id;
          currentProfileName = profileName;
          if (syncResult.status === "error") {
            cloudLoadFailedLock = !syncResult.hasSave;
            saveErrorMessage = syncResult.hasSave
              ? "Cargada copia local; reconectando con la nube..."
              : "No se pudo descargar tu partida de la nube. Recarga para reintentar.";
          } else {
            cloudLoadFailedLock = false;
            if (!syncResult.hasSave && adoptGuest) {
              const guestSave = readLocalSaveForUser(null);
              if (guestSave && saveProgressScore(guestSave) > 0) {
                try {
                  guestSave.savedAt = Date.now();
                  window.localStorage.setItem(getSaveKeyForUser(authedUser.id), JSON.stringify(guestSave));
                } catch (e) { }
              }
              pendingCloudUploadAfterBoot = true;
            } else {
              pendingCloudUploadAfterBoot = Boolean(syncResult.needsCloudUpload);
            }
          }
          return;
        }
      }
      try { window.sessionStorage.removeItem(OAUTH_GUEST_ADOPT_KEY); } catch (e) { }
      try {
        const savedUser = window.localStorage.getItem(SESSION_KEY);
        const users = loadUsers();
        if (savedUser && users[savedUser]) currentUser = savedUser;
      } catch (e) { }
    } finally {
      authSyncInProgress = false;
    }
  }
  const {
    CROPS,
    ANIMAL_UNLOCK_LEVEL,
    RESOURCE_VALUES,
    RESOURCE_NAMES,
    RESOURCE_SINGULAR,
    RESOURCE_ICONS,
    CITY_SHOPS,
    TOWN_BUILDINGS,
    UNLOCK_ZONES,
    SHOP_RECIPES,
    FEED_RECIPES,
    FEED_MILL,
    MISSION_DEFS,
    ORDER_CUSTOMERS
  } = window.GranjaData;
  const { mountainRange, mountainPines, headParts, bodyParts, poseParts, KEEPERS, CUSTOMERS } = window.GranjaModels;
  const { CIVIC, createCity } = window.GranjaCity;
  const isCivic = kind => CIVIC.includes(kind);
  const { writeModelMatrix, computeViewProjection } = window.GranjaMath3D;

  const BUSINESS_PRODUCTION_MS = {
    bakery: 32000,
    restaurant: 35000,
    clothing: 30000,
    florist: 28000,
    burger: 34000,
    hotel: 36000,
    helipad: 38000,
    mill: 15000
  };
  function createBusinessState() {
    return {
      bakery: { stock: { cereales: 0, eggs: 0, leche: 0, harina: 0 }, products: { pan: 0, tartas: 0 }, queue: [], sold: { pan: 0, tartas: 0 } },
      restaurant: { stock: { carne: 0, tomates: 0, lechugas: 0, papas: 0, eggs: 0 }, products: { platos: 0 }, queue: [], sold: 0 },
      clothing: { stock: { lana: 0 }, products: { ropa: 0 }, queue: [], sold: 0 },
      florist: { stock: { rosas: 0, claveles: 0, tulipanes: 0, girasoles: 0, lavanda: 0, margaritas: 0, orquideas: 0, lirios: 0, amapolas: 0 }, products: { ramos: 0 }, queue: [], sold: 0 },
      burger: { products: { platos: 0 }, queue: [], sold: 0 },
      hotel: { products: { platos: 0 }, queue: [], sold: 0 },
      helipad: { products: { platos: 0 }, queue: [], sold: 0 },
      mill: { products: {}, queue: [], sold: 0 }
    };
  }
  const PLOT_SPOTS = [
    { x: -5, z: -7.5, zone: "food" }, { x: -5, z: 7.5, zone: "flower" },
    { x: -1.5, z: -7.5, zone: "food" }, { x: -1.5, z: 7.5, zone: "flower" },
    { x: 2, z: -7.5, zone: "food" }, { x: 2, z: 7.5, zone: "flower" },
    { x: 5.5, z: -7.5, zone: "food" }, { x: 5.5, z: 7.5, zone: "flower" },
    { x: 9, z: -7.5, zone: "food" }, { x: 9, z: 7.5, zone: "flower" },
    { x: 12.5, z: -7.5, zone: "food" }, { x: 12.5, z: 7.5, zone: "flower" },
    { x: -5, z: -11, zone: "food" }, { x: -5, z: 11, zone: "flower" },
    { x: -1.5, z: -11, zone: "food" }, { x: -1.5, z: 11, zone: "flower" },
    { x: 2, z: -11, zone: "food" }, { x: 2, z: 11, zone: "flower" },
    { x: 5.5, z: -11, zone: "food" }, { x: 5.5, z: 11, zone: "flower" },
    { x: 9, z: -11, zone: "food" }, { x: 9, z: 11, zone: "flower" },
    { x: 12.5, z: -11, zone: "food" }, { x: 12.5, z: 11, zone: "flower" }
  ];
  const CORE_PLOTS = PLOT_SPOTS.length;
  const ANIMAL_PRODUCTION_MS = { eggs: 20000, milk: 40000, wool: 30000 };
  const ORDER_DURATION_MS = 180000;
  // Los pedidos con algo fabricado dan más tiempo, para poder prepararlo.
  const PRODUCT_ORDER_DURATION_MS = 300000;
  const WATERING_PRICE = 2500;
  const TRACTOR_PRICE = 15000;
  // Puntos para pasar de cada nivel: los primeros van rápido y los últimos se hacen de rogar.
  const xpForLevel = level => level * 120 + 40 * (level - 1) * (level - 1);
  // Cada animal pasa por: hambre -> comiendo -> producto listo. Los `timers` son los que están comiendo.
  const ANIMALS = {
    hen: { count: "hens", timers: "henTimers", stock: "eggs", resource: "eggs", ms: ANIMAL_PRODUCTION_MS.eggs, icon: "🐔", one: "gallina", many: "gallinas", zone: "coop", price: 30 },
    cow: { count: "cows", timers: "cowTimers", stock: "milk", resource: "leche", ms: ANIMAL_PRODUCTION_MS.milk, icon: "🐄", one: "vaca", many: "vacas", zone: "cows", price: 180 },
    sheep: { count: "sheep", timers: "sheepTimers", stock: "wool", resource: "lana", ms: ANIMAL_PRODUCTION_MS.wool, icon: "🐑", one: "oveja", many: "ovejas", zone: "sheep", price: 130 }
  };
  const ZONE_ANIMAL = { coop: "hen", cows: "cow", sheep: "sheep" };
  const STARTING_FEED = 6;
  const createFeedState = () => ({ hen: STARTING_FEED, sheep: 0, cow: 0 });
  const TRACTOR_ROUTE = [
    { x: -7, z: 13 }, { x: 14.5, z: 13 }, { x: 14.5, z: -13 }, { x: -7, z: -13 }
  ];
  const COOP = { x: -20, z: -12 };
  const COW_PEN = { x: -20, z: 1, growRight: false };
  const SHEEP_PEN = { x: -20, z: 14, growRight: false };
  const MARKET = { x: 18, z: -3.6 };

  // --- Trazado del valle: calles, puentes y sitio de cada edificio ---
  const SEA_Z = 43;
  const RIVER_X = -11;
  const WEST_ROAD_X = -14;
  const STREETS_X = [23, 34.5, 46, 57.5];
  const LANE_Z = 16.2;
  const BRIDGE_HALF = 3;
  const BRIDGES = [{ z: -12, width: 2.8 }, { z: 0, width: 4.2, red: true }, { z: LANE_Z, width: 2.8 }];
  const BUILD_BOUNDS = { left: -33, right: 71, back: -15.2, front: 39.2 };
  const MAX_VISIBLE_HOUSES = 16;
  // Barrio de casas junto a la última calle, empezando por la avenida
  const HOUSE_SPOTS = [2, 8, -4, 14, 20, -10, 26, 32].flatMap(z => [{ x: 62, z }, { x: 69, z }]);
  const houseSpots = HOUSE_SPOTS.map(spot => ({ ...spot }));
  const MOVABLE = { ...CITY_SHOPS, ...TOWN_BUILDINGS, mill: FEED_MILL, coop: COOP, cows: COW_PEN, sheep: SHEEP_PEN };
  const DEFAULT_LAYOUT = Object.fromEntries(Object.entries(MOVABLE).map(([id, { x, z }]) => [id, { x, z }]));
  // Terreno que ocupa cada edificio alrededor de su centro: izquierda, derecha, fondo y frente.
  const FOOTPRINTS = {
    shop: [-3.6, 2.8, -2.4, 2.7], house: [-2, 1.7, -1.6, 2.1], helipad: [-3.6, 3, -2.8, 2.9],
    plot: [-1.6, 1.6, -1.5, 1.5], mill: [-3.8, 4, -1.9, 2.6], coop: [-5.4, 2.9, -1.6, 5.6], pen: [-9.8, 3.1, -3.8, 3.3]
  };
  // Lo que no se puede tapar: río, vía, calles, huertos, mercado...
  const FIXED_AREAS = [
    [-13.8, -8.2, -60, 60], [-15.2, -12.8, -14, 30], [-15.2, 59.5, -2.2, 2.2], [-15.2, 59.5, LANE_Z - 1.6, LANE_Z + 1.6],
    ...STREETS_X.map(x => [x - 1.9, x + 1.9, -14, 35]),
    [-7.4, 14.9, 5.3, 13.6], [-7.4, 14.9, -13, -5.3], [-8, -5, -16.4, -13.4],
    [15.9, 20.1, -5.6, -2], [-8.2, -3.6, 19.1, 23.9], [47.6, 56.4, 18.9, 27.1]
  ].map(([left, right, back, front]) => ({ left, right, back, front }));
  let layoutVersion = 0;

  const CUSTOMER_COLORS = [
    { shirt: [0.83, 0.35, 0.42], pants: [0.24, 0.37, 0.56] },
    { shirt: [0.3, 0.55, 0.78], pants: [0.42, 0.32, 0.22] },
    { shirt: [0.86, 0.6, 0.23], pants: [0.37, 0.41, 0.55] }
  ];
  const MILESTONE_STEP = 50000;
  const TUTORIAL_STORAGE_KEY = "granjita-tutorial-v1";
  const TUTORIAL_STEPS = [
    {
      title: "🌱 Bienvenido a La Granjita Feliz",
      text: "Tu objetivo es cultivar, recoger productos, fabricar artículos y atender pedidos. Empieza con una parcela: elige una semilla, espera a que crezca y recógela."
    },
    {
      title: "🌾 Planta y cosecha",
      text: "Acércate a una parcela vacía y pulsa E. Elige una semilla. Cuando el cultivo esté maduro, vuelve a pulsar E para guardarlo en el granero."
    },
    {
      title: "🐔 Alimenta a tus animales",
      text: "Los animales producen cuando comen. Fabrica sacos de pienso en el molino, entra en su corral y dales de comer. Al rato tendrán huevos, leche o lana para recoger."
    },
    {
      title: "🏘️ Fabrica y entrega",
      text: "Pulsa una tienda para entrar. Verás qué puedes fabricar con lo que tienes en el granero: pulsa una receta y espera. Luego véndela allí o úsala en un pedido. En el mercado los precios cambian cada 4 minutos: decide qué vender, qué guardar y qué fabricar según el sitio que te quede en el granero."
    },
    {
      title: "🚂 Haz crecer el pueblo",
      text: "Envía el tren para conseguir materiales, construye casas y desbloquea zonas. Cada 40 habitantes, tus tiendas ganan una casilla de producción. Lo que no traiga el tren también se puede comprar, más caro. Tú eliges dónde va cada edificio, y con 🏗️ los mueves cuando quieras. Usa el botón «Cómo jugar» si quieres repetir esta guía."
    }
  ];
  const CONTEXT_HINTS = {
    plot: "Las parcelas vacías sirven para plantar. Las maduras se recogen con E.",
    coop: "Las gallinas ponen un huevo cada vez que comen. Entra para darles pienso.",
    cowPen: "Las vacas dan leche cuando comen. Entra para darles pienso.",
    sheepPen: "Las ovejas dan lana cuando comen. Entra para darles pienso.",
    mill: "Aquí conviertes tus cosechas en sacos de pienso para los animales.",
    market: "Elige qué vender y qué guardar: los precios cambian cada 4 minutos.",
    bakery: "Entra y pulsa una receta para hornearla.",
    restaurant: "Elige el plato que quieres preparar y reúne sus ingredientes.",
    clothing: "La tienda de ropa puede fabricar abrigo, manta o bufanda.",
    florist: "Elige un ramo y reúne las flores necesarias.",
    burger: "Construye la hamburguesería para preparar pedidos gourmet.",
    hotel: "El hotel pide desayunos y ramos de lujo.",
    helipad: "El helipuerto exporta pedidos con mejores recompensas."
  };
  let tutorialStep = 0;
  let tutorialContextTimer = null;
  let tutorialSeenKinds = [];
  let tutorialDismissed = false;

  function loadTutorialProgress() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(TUTORIAL_STORAGE_KEY) || "{}");
      tutorialDismissed = Boolean(saved.dismissed);
      tutorialSeenKinds = Array.isArray(saved.seenKinds) ? saved.seenKinds : [];
    } catch (error) {
      console.warn("No se pudo leer el progreso del tutorial.", error);
      tutorialDismissed = false;
      tutorialSeenKinds = [];
    }
  }

  function saveTutorialProgress() {
    try {
      window.localStorage.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify({
        dismissed: tutorialDismissed,
        seenKinds: tutorialSeenKinds
      }));
    } catch (error) {
      console.warn("No se pudo guardar el progreso del tutorial.", error);
    }
  }

  function renderTutorialStep() {
    const step = TUTORIAL_STEPS[tutorialStep];
    if (!step || !elements.tutorialModal) return;
    const playerName = currentProfileName
      || (currentUser && users[currentUser] ? users[currentUser].username : null)
      || "granjero";
    elements.tutorialTitle.textContent = tutorialStep === 0
      ? `🌱 Hola, ${playerName}. Bienvenido a La Granjita Feliz`
      : step.title;
    elements.tutorialStepText.textContent = step.text;
    elements.tutorialProgress.replaceChildren();
    TUTORIAL_STEPS.forEach((_, index) => {
      const dot = document.createElement("span");
      dot.className = index <= tutorialStep ? "active" : "";
      elements.tutorialProgress.appendChild(dot);
    });
    elements.tutorialNext.textContent = tutorialStep === TUTORIAL_STEPS.length - 1
      ? "¡Empezar a jugar!"
      : "Siguiente";
  }

  function openTutorial() {
    tutorialStep = 0;
    renderTutorialStep();
    elements.tutorialModal.hidden = false;
  }

  function closeTutorial() {
    tutorialDismissed = true;
    saveTutorialProgress();
    elements.tutorialModal.hidden = true;
  }

  function showContextHint(kind) {
    const text = CONTEXT_HINTS[kind];
    if (!text || tutorialSeenKinds.includes(kind) || !elements.tutorialContext) return;
    tutorialSeenKinds.push(kind);
    saveTutorialProgress();
    elements.tutorialContextText.textContent = text;
    elements.tutorialContext.hidden = false;
    if (tutorialContextTimer) window.clearTimeout(tutorialContextTimer);
    tutorialContextTimer = window.setTimeout(() => {
      elements.tutorialContext.hidden = true;
    }, 8000);
  }

  function initializeTutorial() {
    loadTutorialProgress();
    elements.tutorialNext.addEventListener("click", () => {
      if (tutorialStep < TUTORIAL_STEPS.length - 1) {
        tutorialStep += 1;
        renderTutorialStep();
      } else {
        closeTutorial();
      }
    });
    elements.tutorialSkip.addEventListener("click", closeTutorial);
    elements.tutorialClose.addEventListener("click", closeTutorial);
    elements.tutorialHelpButton.addEventListener("click", openTutorial);
    if (!tutorialDismissed) openTutorial();
  }
  let bulkMode = 1;
  let activeEvent = null;
  let nextEventAt = Date.now() + 45000;
  let timeOfDayMode = "auto"; // "auto" | "day" | "sunset" | "night"
  let cameraZoom = 1.0;
  let aerialView = false;
  let cameraYaw = 0;
  let camPanX = 0;
  let camPanZ = 0;
  let floatingDockActive = false;
  let pointerDownOnStage = false;
  const playSfx = type => window.GranjaSound.play(type);

  // Lo que los edificios públicos (js/city.js) necesitan del resto del juego
  const city = createCity({
    state: () => state,
    node: (...args) => makeNode(...args), action: (...args) => makeAction(...args),
    euro: amount => euro(amount), bonus: amount => withBonuses(amount), earn: amount => earnMoney(amount), addXp: points => addXp(points),
    icon: key => RESOURCE_ICONS[key], name: (key, qty) => ingredientName(key, qty), value: key => RESOURCE_VALUES[key],
    unlocked: key => isIngredientUnlocked(key), population: () => state.township.houses * 10,
    have: key => state.inventory[key] || 0,
    take: items => Object.entries(items).forEach(([key, qty]) => { state.inventory[key] = Math.max(0, state.inventory[key] - qty); }),
    announce: text => announce(text), sfx: type => playSfx(type), fx: text => spawnHarvestFx(interiorFxX(), 30, text),
    changed: () => {
      updateHud();
      updateInteractionUI();
      saveGame();
    }
  });
  const emptyBuildings = () => Object.fromEntries(Object.keys(TOWN_BUILDINGS).map(key => [key, false]));

  function createMissionsState() {
    return {
      harvest: { count: 0, target: 10 },
      comandas: { count: 0, target: 2 },
      mine: { count: 0, target: 10 },
      transport: { count: 0, target: 2 }
    };
  }

  function createTownshipState() {
    return {
      xp: 0,
      level: 1,
      houses: 1,
      cash: 10,
      barnCapacity: 150,
      bricks: 0,
      glass: 0,
      tools: 0,
      ingots: 0,
      picks: 8,
      copper: 0,
      silver: 0,
      gold: 0,
      trainReturnsAt: 0
    };
  }
  const state = {
    money: 500,
    totalEarned: 0,
    nextMilestone: MILESTONE_STEP,
    goldenSeeds: 0,
    buildings: emptyBuildings(),
    city: city.fresh(),
    unlockedZones: { river: false, mountain: false, district: false },
    township: createTownshipState(),
    missions: createMissionsState(),
    plots: PLOT_SPOTS.slice(0, 2).map(spot => ({ ...spot, crop: null })),
    player: { x: -1, z: -1.2, angle: 0 },
    inventory: Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [key, 0])),
    hens: 0,
    henTimers: [],
    eggs: 0,
    cows: 0,
    cowTimers: [],
    milk: 0,
    sheep: 0,
    sheepTimers: [],
    wool: 0,
    feed: createFeedState(),
    businesses: createBusinessState(),
    businessTick: 0,
    businessElapsed: 0,
    watering: false,
    tractor: false,
    tractorVehicle: null,
    lastTick: Date.now()
  };
  const elements = {
    money: document.getElementById("money"),
    goal: document.getElementById("goal"),
    plotCount: document.getElementById("plot-count"),
    plotPrice: document.getElementById("plot-price"),
    buyPlot: document.getElementById("buy-plot"),
    goalProgressLabel: document.getElementById("goal-progress-label"),
    goalProgress: document.getElementById("goal-progress"),
    henCount: document.getElementById("hen-count"),
    coopHensVisual: document.getElementById("coop-hens-visual"),
    eggStatus: document.getElementById("egg-status"),
    eggCount: document.getElementById("egg-count"),
    inventoryTotal: document.getElementById("inventory-total"),
    inventoryBreakdown: document.getElementById("inventory-breakdown"),
    buyHen: document.getElementById("buy-hen"),
    cowCount: document.getElementById("cow-count"),
    cowStatus: document.getElementById("cow-status"),
    buyCow: document.getElementById("buy-cow"),
    sheepCount: document.getElementById("sheep-count"),
    sheepStatus: document.getElementById("sheep-status"),
    buySheep: document.getElementById("buy-sheep"),
    bakeryStatus: document.getElementById("bakery-status"),
    restaurantStatus: document.getElementById("restaurant-status"),
    clothingStatus: document.getElementById("clothing-status"),
    floristStatus: document.getElementById("florist-status"),
    businessProductionList: document.getElementById("business-production-list"),
    ordersList: document.getElementById("orders-list"),
    sellCowButton: document.getElementById("sell-cow-button"),
    visitorLabel: document.getElementById("visitor-label"),
    buyWatering: document.getElementById("buy-watering"),
    buyTractor: document.getElementById("buy-tractor"),
    buyLibrary: document.getElementById("buy-library"),
    buyBurger: document.getElementById("buy-burger"),
    buyHotel: document.getElementById("buy-hotel"),
    buyHelipad: document.getElementById("buy-helipad"),
    cityLevel: document.getElementById("city-level"),
    cityPop: document.getElementById("city-pop"),
    cityCash: document.getElementById("city-cash"),
    matBricks: document.getElementById("mat-bricks"),
    matGlass: document.getElementById("mat-glass"),
    matTools: document.getElementById("mat-tools"),
    matIngots: document.getElementById("mat-ingots"),
    trainStatus: document.getElementById("train-status"),
    trainButton: document.getElementById("train-button"),
    planeStatus: document.getElementById("plane-status"),
    planeButton: document.getElementById("plane-button"),
    housesCount: document.getElementById("houses-count"),
    demandStatus: document.getElementById("demand-status"),
    buyHouse: document.getElementById("buy-house"),
    picksCount: document.getElementById("picks-count"),
    openMineBtn: document.getElementById("open-mine-btn"),
    openMatch3Btn: document.getElementById("open-match3-btn"),
    eventPill: document.getElementById("event-pill"),
    eventStatus: document.getElementById("event-status"),
    goldenSeedsBadge: document.getElementById("golden-seeds-badge"),
    prestigeInfo: document.getElementById("prestige-info"),
    prestigeButton: document.getElementById("prestige-button"),
    announcements: document.getElementById("announcements"),
    saveStatus: document.getElementById("save-status"),
    interactionTitle: document.getElementById("interaction-title"),
    interactionDescription: document.getElementById("interaction-description"),
    interactButton: document.getElementById("interact-button"),
    seedPicker: document.getElementById("seed-picker"),
    barnPill: document.getElementById("barn-pill"),
    barnCapLabel: document.getElementById("barn-cap-label"),
    upgradeBarnBtn: document.getElementById("upgrade-barn-btn"),
    seedButtons: {},
    canvas: document.getElementById("farm-canvas"),
    zoneSignsLayer: document.getElementById("zone-signs-layer"),
    zonePopover: document.getElementById("zone-popover"),
    zonePopoverTitle: document.getElementById("zone-popover-title"),
    zonePopoverBody: document.getElementById("zone-popover-body"),
    zonePopoverActions: document.getElementById("zone-popover-actions"),
    zonePopoverClose: document.getElementById("zone-popover-close"),
    tutorialModal: document.getElementById("tutorial-modal"),
    tutorialTitle: document.getElementById("tutorial-title"),
    tutorialStepText: document.getElementById("tutorial-step-text"),
    tutorialProgress: document.getElementById("tutorial-progress"),
    tutorialNext: document.getElementById("tutorial-next"),
    tutorialSkip: document.getElementById("tutorial-skip"),
    tutorialClose: document.getElementById("tutorial-close"),
    tutorialHelpButton: document.getElementById("tutorial-help-btn"),
    tutorialContext: document.getElementById("tutorial-context"),
    tutorialContextText: document.getElementById("tutorial-context-text"),
    webglMessage: document.getElementById("webgl-message")
  };
  const keys = { up: false, down: false, left: false, right: false };
  const joystickVector = { x: 0, y: 0 };
  const euro = value => `${Math.floor(value).toLocaleString("es-ES")} €`;
  const formatResourceCount = (key, amount) =>
    `${amount} ${amount === 1 ? RESOURCE_SINGULAR[key] : RESOURCE_NAMES[key]}`;
  const nextPlotPrice = () => 50 + Math.max(0, state.plots.length - 2) * 50;
  const inventoryCount = () => Object.values(state.inventory).reduce((total, amount) => total + amount, 0);
  const barnFreeSpace = () => Math.max(0, (state.township.barnCapacity || 150) - inventoryCount());
  const isCropUnlocked = key => (CROPS[key] ? state.township.level >= (CROPS[key].unlockLevel || 1) : false);

  function storeInBarn(key, amount) {
    const free = barnFreeSpace();
    if (free <= 0) {
      announce("🏠 ¡Granero lleno! Vende productos o amplíalo con materiales o dinero.");
      return 0;
    }
    const stored = Math.min(free, amount);
    state.inventory[key] = (state.inventory[key] || 0) + stored;
    if (stored < amount) {
      announce("🏠 Granero al límite: el resto de la recogida sigue en el corral.");
    }
    return stored;
  }

  function collectAnimalProduct(animal, max = Infinity) {
    const { stock, resource } = ANIMALS[animal];
    const quantity = Math.min(state[stock], max);
    if (quantity <= 0) return 0;
    const stored = storeInBarn(resource, quantity);
    state[stock] -= stored;
    return stored;
  }

  function animalStatus(animal) {
    const info = ANIMALS[animal];
    const count = state[info.count];
    const ready = state[info.stock];
    const eating = state[info.timers].length;
    return { count, ready, eating, hungry: Math.max(0, count - ready - eating), feed: state.feed[animal] };
  }

  function feedAnimals(animal, max = Infinity) {
    const { hungry, feed } = animalStatus(animal);
    const fed = Math.min(hungry, feed, max);
    if (fed <= 0) return 0;
    state.feed[animal] -= fed;
    for (let i = 0; i < fed; i += 1) state[ANIMALS[animal].timers].push(0);
    return fed;
  }

  // Avanza a los animales que están comiendo y devuelve cuántos productos nuevos hay.
  function advanceAnimals(animal, elapsed) {
    const { timers, stock, ms } = ANIMALS[animal];
    const pending = state[timers].map(timer => timer + elapsed * city.boost("animals"));
    state[timers] = pending.filter(timer => timer < ms);
    const produced = pending.length - state[timers].length;
    state[stock] += produced;
    return produced;
  }

  function removeCows(amount) {
    state.cows = Math.max(0, state.cows - amount);
    // Se van primero las que tienen hambre.
    state.cowTimers.length = Math.min(state.cowTimers.length, state.cows);
  }

  function restoreAnimalTimers(saved, animal) {
    const { timers, count, stock, ms } = ANIMALS[animal];
    const free = Math.max(0, state[count] - state[stock]);
    state[timers] = (Array.isArray(saved[timers]) ? saved[timers] : [])
      .filter(timer => Number.isFinite(timer) && timer >= 0)
      .slice(0, free)
      .map(timer => timer % ms);
  }

  function restoreFeed(saved) {
    if (saved.feed && typeof saved.feed === "object") {
      return Object.fromEntries(Object.keys(ANIMALS).map(animal => [
        animal, Number.isInteger(saved.feed[animal]) && saved.feed[animal] >= 0 ? saved.feed[animal] : 0
      ]));
    }
    // Partidas anteriores al pienso: se regalan sacos para empezar.
    return Object.fromEntries(Object.entries(ANIMALS).map(([animal, info]) => [
      animal, state[info.count] > 0 ? Math.min(60, Math.max(12, state[info.count] * 2)) : (animal === "hen" ? STARTING_FEED : 0)
    ]));
  }

  function serializeLayout() {
    const at = ({ x, z }) => [x, z];
    return {
      ...Object.fromEntries(Object.entries(MOVABLE).map(([id, place]) => [id, at(place)])),
      houses: houseSpots.map(at)
    };
  }

  // Coloca cada edificio donde lo dejó el jugador; lo que falte o no sea válido va a su sitio de siempre.
  function restoreLayout(saved) {
    const layout = saved && typeof saved === "object" ? saved : {};
    const put = (place, value, fallback) => {
      const ok = Array.isArray(value) && value.length === 2 && value.every(Number.isFinite) &&
        value[0] >= BUILD_BOUNDS.left && value[0] <= BUILD_BOUNDS.right &&
        value[1] >= BUILD_BOUNDS.back && value[1] <= BUILD_BOUNDS.front;
      place.x = ok ? value[0] : fallback.x;
      place.z = ok ? value[1] : fallback.z;
    };
    Object.entries(MOVABLE).forEach(([id, place]) => put(place, layout[id], DEFAULT_LAYOUT[id]));
    const houses = Array.isArray(layout.houses) ? layout.houses : [];
    houseSpots.forEach((place, index) => put(place, houses[index], HOUSE_SPOTS[index]));
    layoutVersion += 1;
  }

  function hasMaterials(mats) {
    if (!mats) return true;
    const ts = state.township;
    return ts.bricks >= (mats.bricks || 0) && ts.glass >= (mats.glass || 0) && ts.tools >= (mats.tools || 0);
  }

  // Precio de cada material si no quieres esperar al tren: caro a propósito.
  const MATERIAL_PRICES = { bricks: 600, glass: 800, tools: 1000 };
  const MATERIAL_NAMES = { bricks: "ladrillo", glass: "cristal", tools: "herramienta" };

  function missingMaterials(mats = {}) {
    return Object.fromEntries(Object.keys(MATERIAL_PRICES).map(key => [key, Math.max(0, (mats[key] || 0) - state.township[key])]));
  }

  // Precio completo: el dinero de la obra más los materiales que falten.
  function fullCost(def) {
    const missing = missingMaterials(def.materials);
    return def.cost + Object.entries(MATERIAL_PRICES).reduce((sum, [key, price]) => sum + missing[key] * price, 0);
  }

  function payFor(def) {
    const missing = missingMaterials(def.materials);
    state.money -= fullCost(def);
    Object.keys(MATERIAL_PRICES).forEach(key => {
      state.township[key] += missing[key] - ((def.materials && def.materials[key]) || 0);
    });
  }

  function buyMaterial(key) {
    if (state.money < MATERIAL_PRICES[key]) return;
    state.money -= MATERIAL_PRICES[key];
    state.township[key] += 1;
    playSfx("harvest");
    announce(`Has comprado 1 ${MATERIAL_NAMES[key]}.`);
    updateHud();
    saveGame();
  }

  // Granero: con materiales (+30) o con dinero (+50, cada vez 50.000 € más caro).
  const BARN_CASH_STEP = 50000;
  const BARN_CASH_SPACES = 50;

  function barnCashPrice() {
    return BARN_CASH_STEP * ((state.township.barnBought || 0) + 1);
  }

  function barnMaterialCost() {
    const grown = (state.township.barnCapacity || 150) - 150 - (state.township.barnBought || 0) * BARN_CASH_SPACES;
    const steps = Math.max(1, Math.floor(grown / 30) + 1);
    return { bricks: 1 + steps, glass: 1 + steps, tools: 2 + steps };
  }

  function growBarn(spaces) {
    state.township.barnCapacity = (state.township.barnCapacity || 150) + spaces;
    playSfx("levelup");
    addXp(50);
    announce(`🏠 ¡Granero ampliado a ${state.township.barnCapacity} espacios!`);
    updateHud();
    saveGame();
  }

  function buyBarnSpace() {
    const price = barnCashPrice();
    if (state.money < price) return;
    state.money -= price;
    state.township.barnBought = (state.township.barnBought || 0) + 1;
    growBarn(BARN_CASH_SPACES);
  }

  function spendMaterials(mats) {
    if (!mats) return;
    state.township.bricks -= (mats.bricks || 0);
    state.township.glass -= (mats.glass || 0);
    state.township.tools -= (mats.tools || 0);
  }

  function formatMatCost(mats) {
    if (!mats) return "";
    const parts = [];
    if (mats.bricks) parts.push(`${mats.bricks}🧱`);
    if (mats.glass) parts.push(`${mats.glass}🪟`);
    if (mats.tools) parts.push(`${mats.tools}🛠️`);
    return parts.join(" ");
  }

  function buildSeedPickerDOM() {
    if (!elements.seedPicker) return;
    elements.seedPicker.replaceChildren();
    elements.seedButtons = {};
    const makeGroup = (label, cat) => {
      const span = document.createElement("span");
      span.className = cat === "flower" ? "seed-group-label" : "";
      span.textContent = label;
      elements.seedPicker.appendChild(span);
      Object.entries(CROPS).filter(([, c]) => c.category === cat).forEach(([key, crop]) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `seed-choice${cat === "flower" ? " flower-choice" : ""}${selectedSeed === key ? " selected" : ""}`;
        btn.setAttribute("aria-pressed", String(selectedSeed === key));
        btn.addEventListener("click", () => {
          if (!isCropUnlocked(key)) {
            announce(`🔒 ${crop.name} se desbloquea al Nivel ${crop.unlockLevel}.`);
            return;
          }
          selectSeed(key);
        });
        elements.seedButtons[key] = btn;
        elements.seedPicker.appendChild(btn);
      });
    };
    makeGroup("Alimentos:", "food");
    makeGroup("Flores (Floristería):", "flower");
  }

  function refreshSeedButtons() {
    Object.entries(elements.seedButtons).forEach(([key, btn]) => {
      if (!btn) return;
      const crop = CROPS[key];
      const unlocked = isCropUnlocked(key);
      btn.classList.toggle("locked", !unlocked);
      btn.classList.toggle("selected", unlocked && selectedSeed === key);
      const label = unlocked
        ? `${crop.icon} ${crop.name} · ${crop.cost} € · ${formatSeconds(cropGrowMs(key))}`
        : `🔒 ${crop.name} (Nv.${crop.unlockLevel})`;
      if (btn.textContent !== label) btn.textContent = label;
    });
  }
  let selectedSeed = "verduras";
  let nearbyTarget = null;
  const visitors = [];
  const townVisitors = [];
  let nextVisitorAt = Date.now() + 1800;
  let nextTownVisitorAt = Date.now() + 4000;
  let saveErrorMessage = "";
  let preserveUnreadableSave = false;
  let gl = null;
  let program = null;
  let meshes = null;
  let locations = null;

  // Las 24 primeras parcelas tienen sitio fijo; las demás van al campo del sur y,
  // si se llena, a cualquier hueco libre. Devuelve null si ya no queda terreno.
  function spotForIndex(index) {
    if (PLOT_SPOTS[index]) return PLOT_SPOTS[index];
    const zone = index % 2 === 1 ? "flower" : "food";
    for (let z = 20.5; z <= 38; z += 3.5) {
      for (let x = -5; x <= 16; x += 3.5) if (isFreeSpot("plot", { x, z })) return { x, z, zone };
    }
    for (let z = BUILD_BOUNDS.back + 2; z <= BUILD_BOUNDS.front; z += 3.5) {
      for (let x = BUILD_BOUNDS.left + 2; x <= BUILD_BOUNDS.right; x += 3.5) if (isFreeSpot("plot", { x, z })) return { x, z, zone };
    }
    return null;
  }

  // Coloca las parcelas de más al cargar: donde estaban o, en partidas antiguas, en su campo nuevo.
  function settleExtraPlots(saved) {
    const extra = state.plots.splice(CORE_PLOTS);
    extra.forEach((plot, offset) => {
      const index = CORE_PLOTS + offset;
      const before = saved.layout && saved.plots[index];
      const place = before && Number.isFinite(before.x) && Number.isFinite(before.z) ? { x: before.x, z: before.z } : null;
      const zone = index % 2 === 1 ? "flower" : "food";
      const spot = place && isFreeSpot("plot", place) ? { ...place, zone } : spotForIndex(index);
      // Sin hueco (partidas enormes): se conserva la parcela en la orilla.
      state.plots.push({ ...(spot || { x: 3.75, z: 38, zone }), crop: plot.crop });
    });
  }

  function createTractorVehicle() {
    return { x: -6, z: 1, targetIndex: 1, angle: 0 };
  }

  function getCoopLayout() {
    const groups = Math.max(1, Math.ceil(Math.min(20, Math.max(1, state.hens)) / 5));
    const { x, z } = COOP;
    const back = z + 1.55;
    const width = 4.8 + (groups - 1) * 0.9;
    const depth = 3;
    return {
      x,
      z,
      left: x + 2.4 - width,
      right: x + 2.4,
      back,
      front: back + depth,
      width,
      depth
    };
  }

  function validCrop(crop) {
    return crop === null || (
      crop &&
      Object.prototype.hasOwnProperty.call(CROPS, crop.type) &&
      Number.isFinite(crop.plantedAt) &&
      Number.isFinite(crop.growMs) &&
      crop.growMs > 0
    );
  }

  function migrateSave(saved) {
    if (!saved || typeof saved !== "object") return null;
    const v = Number(saved.version) || 1;
    const out = { ...saved, version: 8 };
    if (Array.isArray(out.villageOrders)) {
      out.villageOrders = out.villageOrders.map(normalizeOrder);
    }
    if (v < 4 && !out.businesses) out.businesses = createBusinessState();
    if (!out.township || typeof out.township !== "object") {
      out.township = createTownshipState();
    }
    const existingItems = out.inventory && typeof out.inventory === "object"
      ? Object.values(out.inventory).reduce((sum, amount) =>
        sum + (Number.isInteger(amount) && amount > 0 ? amount : 0), 0)
      : 0;
    const savedCapacity = Number.isInteger(out.township.barnCapacity) && out.township.barnCapacity >= 60
      ? out.township.barnCapacity
      : 60;
    out.township.barnCapacity = Math.max(savedCapacity, Math.ceil(existingItems / 30) * 30);
    return out;
  }

  function simulateOfflineProgress(offlineSeconds) {
    const ms = offlineSeconds * 1000;
    let ripeCrops = 0;
    state.plots.forEach(p => {
      if (p.crop) {
        p.crop.plantedAt -= ms;
        if (Date.now() - p.crop.plantedAt >= p.crop.growMs) ripeCrops += 1;
      }
    });
    const addedEggs = advanceAnimals("hen", ms);
    const addedMilk = advanceAnimals("cow", ms);
    const addedWool = advanceAnimals("sheep", ms);
    const shopsWorked = processBusinessQueues(ms);
    const trainArrived = state.township.trainReturnsAt > 0 && state.township.trainReturnsAt <= Date.now();
    const parts = [];
    if (ripeCrops > 0) parts.push(`${ripeCrops} cosechas listas`);
    if (addedEggs > 0) parts.push(`+${addedEggs} 🥚`);
    if (addedMilk > 0) parts.push(`+${addedMilk} 🥛`);
    if (addedWool > 0) parts.push(`+${addedWool} 🧶`);
    if (shopsWorked) parts.push("🏘️ productos terminados");
    if (trainArrived) parts.push("🚂 tu tren llegó");
    if (parts.length > 0) {
      elements.interactionTitle.textContent = "🌙 ¡Tu ciudad siguió trabajando!";
      elements.interactionDescription.textContent = `Tras ${Math.max(1, Math.floor(offlineSeconds / 60))} min fuera: ${parts.join(" · ")}.`;
      announce(`Progreso offline: ${parts.join(", ")}.`);
    }
  }

  let pendingSaveData = null;
  function loadGame() {
    let rawSave;
    try {
      rawSave = window.localStorage.getItem(getActiveSaveKey());
    } catch (error) {
      console.error("No se pudo acceder a la partida guardada.", error);
      saveErrorMessage = "El navegador no permite guardar el progreso.";
      return;
    }
    if (!rawSave) return;

    try {
      const saved = migrateSave(JSON.parse(rawSave));
      if (!saved) return;

      if (Number.isFinite(saved.money) && saved.money >= 0) state.money = saved.money;
      if (Array.isArray(saved.plots) && saved.plots.length >= 2) {
        state.plots = saved.plots.map((plot, index) => ({
          ...PLOT_SPOTS[index],
          crop: plot && validCrop(plot.crop) ? plot.crop : null
        }));
      }
      if (saved.player && Number.isFinite(saved.player.x) && Number.isFinite(saved.player.z)) {
        state.player = {
          x: saved.player.x,
          z: saved.player.z,
          angle: Number.isFinite(saved.player.angle) ? saved.player.angle : 0
        };
      }
      if (saved.inventory && typeof saved.inventory === "object") {
        state.inventory = Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [
          key,
          Number.isInteger(saved.inventory[key]) && saved.inventory[key] >= 0 ? saved.inventory[key] : 0
        ]));
      }
      if (Number.isInteger(saved.hens) && saved.hens >= 0) state.hens = saved.hens;
      if (Number.isInteger(saved.eggs) && saved.eggs >= 0) state.eggs = saved.eggs;
      if (Number.isInteger(saved.cows) && saved.cows >= 0) state.cows = saved.cows;
      if (Number.isInteger(saved.milk) && saved.milk >= 0) state.milk = saved.milk;
      if (Number.isInteger(saved.sheep) && saved.sheep >= 0) state.sheep = saved.sheep;
      if (Number.isInteger(saved.wool) && saved.wool >= 0) state.wool = saved.wool;
      Object.keys(ANIMALS).forEach(animal => restoreAnimalTimers(saved, animal));
      state.feed = restoreFeed(saved);

      const defBiz = createBusinessState();
      const sb = saved.businesses && typeof saved.businesses === "object" ? saved.businesses : {};
      state.businesses = {
        bakery: {
          stock: { ...defBiz.bakery.stock, ...(sb.bakery && sb.bakery.stock) },
          products: { ...defBiz.bakery.products, ...(sb.bakery && sb.bakery.products) },
          queue: Array.isArray(sb.bakery && sb.bakery.queue) ? sb.bakery.queue : [],
          sold: { ...defBiz.bakery.sold, ...(sb.bakery && sb.bakery.sold) }
        },
        restaurant: {
          stock: { ...defBiz.restaurant.stock, ...(sb.restaurant && sb.restaurant.stock) },
          products: { ...defBiz.restaurant.products, ...(sb.restaurant && sb.restaurant.products) },
          queue: Array.isArray(sb.restaurant && sb.restaurant.queue) ? sb.restaurant.queue : [],
          sold: sb.restaurant && Number.isInteger(sb.restaurant.sold) ? sb.restaurant.sold : 0
        },
        clothing: {
          stock: { ...defBiz.clothing.stock, ...(sb.clothing && sb.clothing.stock) },
          products: { ...defBiz.clothing.products, ...(sb.clothing && sb.clothing.products) },
          queue: Array.isArray(sb.clothing && sb.clothing.queue) ? sb.clothing.queue : [],
          sold: sb.clothing && Number.isInteger(sb.clothing.sold) ? sb.clothing.sold : 0
        },
        florist: {
          stock: { ...defBiz.florist.stock, ...(sb.florist && sb.florist.stock) },
          products: { ...defBiz.florist.products, ...(sb.florist && sb.florist.products) },
          queue: Array.isArray(sb.florist && sb.florist.queue) ? sb.florist.queue : [],
          sold: sb.florist && Number.isInteger(sb.florist.sold) ? sb.florist.sold : 0
        },
        burger: {
          products: { ...defBiz.burger.products, ...(sb.burger && sb.burger.products) },
          queue: Array.isArray(sb.burger && sb.burger.queue) ? sb.burger.queue : [],
          sold: sb.burger && Number.isInteger(sb.burger.sold) ? sb.burger.sold : 0
        },
        hotel: {
          products: { ...defBiz.hotel.products, ...(sb.hotel && sb.hotel.products) },
          queue: Array.isArray(sb.hotel && sb.hotel.queue) ? sb.hotel.queue : [],
          sold: sb.hotel && Number.isInteger(sb.hotel.sold) ? sb.hotel.sold : 0
        },
        helipad: {
          products: { ...defBiz.helipad.products, ...(sb.helipad && sb.helipad.products) },
          queue: Array.isArray(sb.helipad && sb.helipad.queue) ? sb.helipad.queue : [],
          sold: sb.helipad && Number.isInteger(sb.helipad.sold) ? sb.helipad.sold : 0
        },
        mill: {
          products: {},
          queue: Array.isArray(sb.mill && sb.mill.queue) ? sb.mill.queue.filter(item => item && ANIMALS[item.productKey]) : [],
          sold: 0
        }
      };
      Object.entries(state.businesses).forEach(([kind, business]) => {
        business.queue = business.queue.filter(item => item && Number.isFinite(item.remainingMs) && item.durationMs > 0);
        const bought = sb[kind] && sb[kind].extraSlots;
        business.extraSlots = Number.isInteger(bought) && bought > 0 ? Math.min(bought, 30) : 0;
        business.shelf = Array.isArray(sb[kind] && sb[kind].shelf) ? sb[kind].shelf : [];
      });
      state.businessTick = Number.isInteger(saved.businessTick) && saved.businessTick >= 0 ? saved.businessTick : 0;
      state.businessElapsed = Number.isFinite(saved.businessElapsed) && saved.businessElapsed >= 0 ? saved.businessElapsed % 2500 : 0;

      state.watering = Boolean(saved.watering);
      state.tractor = Boolean(saved.tractor);
      if (saved.buildings && typeof saved.buildings === "object") {
        Object.keys(state.buildings).forEach(key => { state.buildings[key] = Boolean(saved.buildings[key]); });
      }
      state.city = city.restore(saved.city);
      restoreLayout(saved.layout);
      if (saved.unlockedZones && typeof saved.unlockedZones === "object") {
        state.unlockedZones = {
          river: Boolean(saved.unlockedZones.river),
          mountain: Boolean(saved.unlockedZones.mountain),
          district: Boolean(saved.unlockedZones.district)
        };
      }
      if (saved.township && typeof saved.township === "object") {
        const defTs = createTownshipState();
        state.township = { ...defTs, ...saved.township };
      }
      settleExtraPlots(saved);
      if (saved.missions && typeof saved.missions === "object") {
        const defM = createMissionsState();
        state.missions = {
          harvest: { ...defM.harvest, ...(saved.missions.harvest || {}) },
          comandas: { ...defM.comandas, ...(saved.missions.comandas || {}) },
          mine: { ...defM.mine, ...(saved.missions.mine || {}) },
          transport: { ...defM.transport, ...(saved.missions.transport || {}) }
        };
      }
      const savedVehicle = saved.tractorVehicle;
      state.tractorVehicle = state.tractor
        ? (savedVehicle && Number.isFinite(savedVehicle.x) && Number.isFinite(savedVehicle.z)
          ? { ...createTractorVehicle(), ...savedVehicle, targetIndex: (savedVehicle.targetIndex || 0) % TRACTOR_ROUTE.length }
          : createTractorVehicle())
        : null;
      state.totalEarned = Number.isFinite(saved.totalEarned) && saved.totalEarned >= 0 ? saved.totalEarned : 0;
      state.nextMilestone = Number.isFinite(saved.nextMilestone) && saved.nextMilestone >= MILESTONE_STEP
        ? saved.nextMilestone
        : Math.max(MILESTONE_STEP, Math.ceil((state.totalEarned + 1) / MILESTONE_STEP) * MILESTONE_STEP);
      state.goldenSeeds = Number.isInteger(saved.goldenSeeds) && saved.goldenSeeds >= 0 ? saved.goldenSeeds : 0;
      if (state.money < 5 && state.hens === 0 && state.cows === 0 && state.sheep === 0 && inventoryCount() === 0 && state.eggs === 0 && state.milk === 0 && state.wool === 0 && state.plots.every(p => !p.crop)) {
        state.money = 500;
      }
      const savedLastTick = Number.isFinite(saved.lastTick) ? saved.lastTick : Date.now();
      state.lastTick = Date.now();
      pendingSaveData = {
        villageOrders: Array.isArray(saved.villageOrders) ? saved.villageOrders : null,
        trainCargo: Array.isArray(saved.trainCargo) ? saved.trainCargo : null,
        planeCargo: Array.isArray(saved.planeCargo) ? saved.planeCargo : null,
        trainShipmentType: typeof saved.trainShipmentType === "string" ? saved.trainShipmentType : "",
        planeShipmentType: typeof saved.planeShipmentType === "string" ? saved.planeShipmentType : ""
      };
      const offlineSeconds = Math.min(28800, Math.max(0, (state.lastTick - savedLastTick) / 1000));
      if (offlineSeconds >= 10) {
        simulateOfflineProgress(offlineSeconds);
      }
    } catch (error) {
      console.error("No se pudo recuperar la partida guardada.", error);
      saveErrorMessage = "No se pudo leer la partida guardada.";
    }
  }

  let saveTimerId = null;
  let cloudSyncTimerId = null;
  let cloudSyncInFlight = null;
  let queuedCloudJob = null;
  let lastCloudSyncAt = 0;
  const CLOUD_SYNC_MIN_INTERVAL_MS = 4000;

  function buildSavePayload() {
    const now = Date.now();
    return {
      version: 8,
      savedAt: now,
      money: state.money,
      plots: state.plots,
      player: state.player,
      inventory: state.inventory,
      hens: state.hens,
      henTimers: state.henTimers,
      eggs: state.eggs,
      cows: state.cows,
      cowTimers: state.cowTimers,
      milk: state.milk,
      sheep: state.sheep,
      sheepTimers: state.sheepTimers,
      wool: state.wool,
      feed: state.feed,
      businesses: state.businesses,
      businessTick: state.businessTick,
      businessElapsed: state.businessElapsed,
      watering: state.watering,
      tractor: state.tractor,
      tractorVehicle: state.tractorVehicle,
      buildings: state.buildings,
      city: state.city,
      unlockedZones: state.unlockedZones,
      layout: serializeLayout(),
      township: state.township,
      missions: state.missions,
      villageOrders,
      trainCargo,
      planeCargo,
      trainShipmentType: trainShipmentType.name,
      planeShipmentType: planeShipmentType.name,
      totalEarned: state.totalEarned,
      nextMilestone: state.nextMilestone,
      goldenSeeds: state.goldenSeeds,
      lastTick: state.lastTick
    };
  }

  async function pushSaveToSupabase(targetUserId, cleanPayload) {
    if (!supabaseClient || !targetUserId || cloudLoadFailedLock) return false;
    queuedCloudJob = { targetUserId, cleanPayload };
    if (cloudSyncInFlight) {
      return cloudSyncInFlight;
    }
    cloudSyncInFlight = (async () => {
      let allOk = true;
      while (queuedCloudJob) {
        const job = queuedCloudJob;
        queuedCloudJob = null;
        lastCloudSyncAt = Date.now();
        const { error } = await supabaseClient
          .from("game_saves")
          .upsert(
            { user_id: job.targetUserId, save_data: job.cleanPayload },
            { onConflict: "user_id" }
          );
        if (error) {
          allOk = false;
          console.error("No se pudo sincronizar la partida en Supabase.", error);
          if (elements.saveStatus) {
            const missingTable = error.code === "42P01" || error.code === "PGRST205";
            elements.saveStatus.textContent = missingTable
              ? "⚠️ Falta la tabla game_saves en Supabase (ejecuta supabase/schema.sql)."
              : `⚠️ Guardado local; error al subir a la nube (${error.message || "conexión"}).`;
          }
        } else {
          saveErrorMessage = "";
          if (elements.saveStatus && supabaseUser && supabaseUser.id === job.targetUserId) {
            const hhmm = new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
            elements.saveStatus.textContent = `☁️ Guardado en la nube (${hhmm}).`;
          }
        }
      }
      return allOk;
    })();
    try {
      return await cloudSyncInFlight;
    } finally {
      cloudSyncInFlight = null;
    }
  }

  async function flushSave(options = {}) {
    const forceCloud = Boolean(options && options.forceCloud);
    const allowDuringAuth = Boolean(options && options.allowDuringAuth);
    if (preserveUnreadableSave || skipNextUnloadSave) return false;
    if (authSyncInProgress && !allowDuringAuth) return false;
    if (saveTimerId) {
      window.clearTimeout(saveTimerId);
      saveTimerId = null;
    }
    try {
      const payload = buildSavePayload();
      const rawJson = JSON.stringify(payload);
      window.localStorage.setItem(getActiveSaveKey(), rawJson);
      saveErrorMessage = "";
      if (supabaseUser && supabaseClient) {
        if (cloudLoadFailedLock) {
          if (elements.saveStatus) {
            elements.saveStatus.textContent = "⚠️ Nube protegida: recarga para sincronizar sin sobrescribir.";
          }
          return false;
        }
        const targetUserId = supabaseUser.id;
        const cleanPayload = JSON.parse(rawJson);
        const elapsedSinceCloud = Date.now() - lastCloudSyncAt;
        if (forceCloud || elapsedSinceCloud >= CLOUD_SYNC_MIN_INTERVAL_MS) {
          if (cloudSyncTimerId) {
            window.clearTimeout(cloudSyncTimerId);
            cloudSyncTimerId = null;
          }
          return await pushSaveToSupabase(targetUserId, cleanPayload);
        }
        if (!cloudSyncTimerId) {
          const waitMs = Math.max(250, CLOUD_SYNC_MIN_INTERVAL_MS - elapsedSinceCloud);
          cloudSyncTimerId = window.setTimeout(() => {
            cloudSyncTimerId = null;
            if (!authSyncInProgress && supabaseUser && supabaseUser.id === targetUserId && !cloudLoadFailedLock) {
              const latestJson = JSON.stringify(buildSavePayload());
              window.localStorage.setItem(getSaveKeyForUser(targetUserId), latestJson);
              pushSaveToSupabase(targetUserId, JSON.parse(latestJson));
            }
          }, waitMs);
        }
        return true;
      }
      if (elements.saveStatus) {
        elements.saveStatus.textContent = "Progreso guardado en este dispositivo (inicia sesión para guardar en la nube).";
      }
      return true;
    } catch (error) {
      console.error("No se pudo guardar la partida.", error);
      saveErrorMessage = "No se pudo guardar. Revisa el almacenamiento del navegador.";
      if (elements.saveStatus) elements.saveStatus.textContent = saveErrorMessage;
      return false;
    }
  }

  function saveGame() {
    if (preserveUnreadableSave || skipNextUnloadSave || authSyncInProgress || saveTimerId) return;
    saveTimerId = window.setTimeout(() => {
      saveTimerId = null;
      flushSave();
    }, 900);
  }

  function showFloating(text, anchor, extraClass = "") {
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const gain = document.createElement("span");
    gain.className = extraClass ? `floating-gain ${extraClass}` : "floating-gain";
    gain.textContent = text;
    gain.style.left = `${rect.left + rect.width / 2}px`;
    gain.style.top = `${Math.max(12, rect.top + rect.height / 2)}px`;
    document.body.appendChild(gain);
    gain.addEventListener("animationend", () => gain.remove(), { once: true });
  }

  function flashDeductElement(el) {
    if (!el) return;
    el.classList.remove("deduct-flash");
    void el.offsetWidth;
    el.classList.add("deduct-flash");
    window.setTimeout(() => el.classList.remove("deduct-flash"), 550);
  }

  function announce(message) {
    elements.announcements.textContent = message;
  }

  // Cada 4 minutos el mercado paga más por dos productos y menos por otros dos.
  const MARKET_SLOT_MS = 240000;
  const marketSlot = () => Math.floor(Date.now() / MARKET_SLOT_MS);
  let marketTrendsCache = { sig: "", up: [], down: [] };
  function marketTrends() {
    const sig = `${marketSlot()}-${state.township.level}`;
    if (marketTrendsCache.sig === sig) return marketTrendsCache;
    const rank = key => {
      let hash = 2166136261 ^ marketSlot();
      for (const letter of key) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
      hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
      return (hash ^ (hash >>> 13)) >>> 0;
    };
    const keys = Object.keys(RESOURCE_VALUES).filter(key => key !== "carne" && isIngredientUnlocked(key)).sort((x, y) => rank(x) - rank(y));
    const count = keys.length >= 8 ? 2 : 1;
    marketTrendsCache = { sig, up: keys.slice(0, count), down: keys.slice(-count) };
    return marketTrendsCache;
  }
  const marketFactor = key => marketTrends().up.includes(key) ? 1.5 : marketTrends().down.includes(key) ? 0.7 : 1;
  const marketArrow = key => marketFactor(key) > 1 ? "📈" : marketFactor(key) < 1 ? "📉" : "";
  // Lo que se cobra al vender en el puesto, antes de las ventajas del pueblo.
  const marketValue = (key, qty) => Math.round(RESOURCE_VALUES[key] * marketFactor(key) * qty) * (state.tractor ? 2 : 1);
  // Unidades que ya tienen destino: pedidos de los vecinos y carga del tren.
  function reservedQty(key) {
    const orders = villageOrders.reduce((sum, order) => order.refreshUntil > 0 ? sum : sum + order.items
      .filter(item => item.source !== "product" && item.key === key)
      .reduce((total, item) => total + item.qty, 0), 0);
    const train = state.township.trainReturnsAt > 0 ? 0 : trainCargo
      .filter(item => item.key === key)
      .reduce((total, item) => total + item.qty, 0);
    return orders + train;
  }
  const spareQty = key => Math.max(0, state.inventory[key] - reservedQty(key));

  function saleValue(quantity = key => state.inventory[key]) {
    return Object.keys(RESOURCE_VALUES).reduce((total, key) => total + marketValue(key, quantity(key)), 0);
  }

  const cropGrowMs = key => CROPS[key].growMs / ((state.watering ? 2 : 1) *
    (activeEvent && activeEvent.kind === "rain" ? 2 : 1) * city.boost("crops") * (1 + state.township.ingots * 0.15));
  const formatSeconds = ms => {
    const seconds = Math.max(1, Math.round(ms / 1000));
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`;
  };

  function setUpgradeButton(button, purchased, cannotAfford, price, completed) {
    button.disabled = purchased || cannotAfford;
    button.classList.toggle("purchased", purchased);
    button.textContent = purchased ? completed : price;
  }

  function animalSummary(animal) {
    const { ready, eating, hungry, feed } = animalStatus(animal);
    return `${RESOURCE_ICONS[ANIMALS[animal].resource]} ${ready} listos · 😋 ${eating} comiendo · 🍽️ ${hungry} con hambre · 🌾 ${feed} sacos`;
  }

  function updateHud() {
    elements.money.textContent = euro(state.money);
    const milestoneBase = state.nextMilestone - MILESTONE_STEP;
    const milestoneProgress = Math.max(0, state.totalEarned - milestoneBase);
    const milestonePct = Math.min(100, (milestoneProgress / MILESTONE_STEP) * 100);
    elements.goal.textContent = `Premio: ${Math.floor(milestoneProgress).toLocaleString("es-ES")} / ${MILESTONE_STEP.toLocaleString("es-ES")} €`;
    elements.goalProgressLabel.textContent = `${Math.floor(milestoneProgress).toLocaleString("es-ES")} / ${MILESTONE_STEP.toLocaleString("es-ES")} €`;
    elements.goalProgress.style.width = `${milestonePct}%`;
    elements.plotCount.textContent = `${state.plots.length} ${state.plots.length === 1 ? "parcela" : "parcelas"}`;
    elements.plotPrice.textContent = euro(nextPlotPrice());
    elements.buyPlot.disabled = state.money < nextPlotPrice();
    elements.buyPlot.setAttribute("aria-label", `Comprar parcela por ${euro(nextPlotPrice())}`);
    elements.henCount.textContent = `${state.hens} ${state.hens === 1 ? "gallina" : "gallinas"}`;
    elements.eggCount.textContent = String(state.eggs);
    elements.eggStatus.textContent = state.hens === 0
      ? "Compra una gallina y dale de comer para tener huevos."
      : animalSummary("hen");
    elements.coopHensVisual.replaceChildren();
    const visibleHenIcons = Math.max(1, Math.min(state.hens, 10));
    for (let index = 0; index < visibleHenIcons; index += 1) {
      const henIcon = document.createElement("span");
      henIcon.textContent = state.hens > 0 ? "🐔" : "🐣";
      elements.coopHensVisual.appendChild(henIcon);
    }
    const cowCount = getBulkCount(180);
    const sheepCount = getBulkCount(130);
    const henCount = getBulkCount(30);
    const lvl = state.township.level;
    const cowLocked = lvl < ANIMAL_UNLOCK_LEVEL.cow;
    const sheepLocked = lvl < ANIMAL_UNLOCK_LEVEL.sheep;
    elements.cowCount.textContent = String(state.cows);
    elements.cowStatus.textContent = cowLocked
      ? `🔒 Se desbloquea al Nivel ${ANIMAL_UNLOCK_LEVEL.cow}.`
      : animalSummary("cow");
    elements.buyCow.textContent = cowLocked ? `🔒 Nv.${ANIMAL_UNLOCK_LEVEL.cow}` : (cowCount > 1 ? `${cowCount}x · ${euro(cowCount * 180)}` : "180 €");
    elements.buyCow.disabled = cowLocked;
    elements.buyCow.classList.toggle("short-money", !cowLocked && state.money < cowCount * 180);
    elements.buyCow.setAttribute("aria-label", cowLocked
      ? `Vacas desbloqueables al Nivel ${ANIMAL_UNLOCK_LEVEL.cow}`
      : `Comprar ${cowCount} ${cowCount === 1 ? "vaca" : "vacas"} por ${euro(cowCount * 180)}`);
    elements.sheepCount.textContent = String(state.sheep);
    elements.sheepStatus.textContent = sheepLocked
      ? `🔒 Se desbloquea al Nivel ${ANIMAL_UNLOCK_LEVEL.sheep}.`
      : animalSummary("sheep");
    elements.buySheep.textContent = sheepLocked ? `🔒 Nv.${ANIMAL_UNLOCK_LEVEL.sheep}` : (sheepCount > 1 ? `${sheepCount}x · ${euro(sheepCount * 130)}` : "130 €");
    elements.buySheep.disabled = sheepLocked;
    elements.buySheep.classList.toggle("short-money", !sheepLocked && state.money < sheepCount * 130);
    elements.buySheep.setAttribute("aria-label", sheepLocked
      ? `Ovejas desbloqueables al Nivel ${ANIMAL_UNLOCK_LEVEL.sheep}`
      : `Comprar ${sheepCount} ${sheepCount === 1 ? "oveja" : "ovejas"} por ${euro(sheepCount * 130)}`);
    const henShort = henCount * 30 - state.money;
    const henLabel = `<span aria-hidden="true">🐣</span> Comprar ${henCount} ${henCount === 1 ? "gallina" : "gallinas"} <strong>${henShort > 0 ? `Faltan ${euro(Math.ceil(henShort))}` : euro(henCount * 30)}</strong>`;
    // Solo se repinta si cambia: rehacerlo a mitad de un clic hacía que se perdiera.
    if (elements.buyHen.dataset.label !== henLabel) {
      elements.buyHen.dataset.label = henLabel;
      elements.buyHen.innerHTML = henLabel;
    }
    elements.buyHen.classList.toggle("short-money", henShort > 0);
    refreshSeedButtons();
    elements.goldenSeedsBadge.textContent = `${state.goldenSeeds} 🌱`;
    const pendingSeeds = Math.floor(state.totalEarned / MILESTONE_STEP);
    elements.prestigeButton.disabled = pendingSeeds < 1;
    elements.prestigeButton.textContent = pendingSeeds >= 1 ? `Renacer (+${pendingSeeds} 🌱)` : "Renacer";
    if (activeEvent) {
      const secs = Math.max(0, Math.ceil((activeEvent.endsAt - Date.now()) / 1000));
      elements.eventPill.hidden = false;
      elements.eventStatus.textContent = activeEvent.kind === "golden_hour"
        ? `Hora Dorada 2x (${secs}s)`
        : `Lluvia Fértil 2x (${secs}s)`;
    } else {
      elements.eventPill.hidden = true;
    }
    const bakery = state.businesses.bakery;
    const restaurant = state.businesses.restaurant;
    const clothing = state.businesses.clothing;
    const florist = state.businesses.florist;
    const bakerySold = (bakery.sold.pan || 0) + (bakery.sold.tartas || 0);
    elements.bakeryStatus.textContent = `Cola: ${bakery.queue.length}/${queueSlots("bakery")} · Entregados: ${bakerySold}`;
    elements.restaurantStatus.textContent = `Cola: ${restaurant.queue.length}/${queueSlots("restaurant")} · Entregados: ${restaurant.sold}`;
    elements.clothingStatus.textContent = `Cola: ${clothing.queue.length}/${queueSlots("clothing")} · Entregados: ${clothing.sold}`;
    elements.floristStatus.textContent = `Cola: ${florist.queue.length}/${queueSlots("florist")} · Entregados: ${florist.sold}`;
    renderBusinessProduction();
    renderOrders();
    const invNow = inventoryCount();
    const barnCap = state.township.barnCapacity || 150;
    elements.inventoryTotal.textContent = `Granero: ${invNow} / ${barnCap}`;
    if (elements.inventoryBreakdown) {
      const contents = Object.entries(state.inventory)
        .filter(([, amount]) => amount > 0)
        .map(([key, amount]) => `${RESOURCE_ICONS[key]} ${amount}`)
        .join(" · ");
      elements.inventoryBreakdown.textContent = contents ? `En el granero: ${contents}` : "Granero vacío";
    }
    if (elements.barnPill) elements.barnPill.classList.toggle("full", invNow >= barnCap);
    if (elements.barnCapLabel) elements.barnCapLabel.textContent = String(barnCap);
    if (elements.upgradeBarnBtn) {
      const barnMats = barnMaterialCost();
      elements.upgradeBarnBtn.textContent = formatMatCost(barnMats);
      elements.upgradeBarnBtn.disabled = !hasMaterials(barnMats);
    }
    const barnCashBtn = document.getElementById("buy-barn-btn");
    barnCashBtn.textContent = euro(barnCashPrice());
    barnCashBtn.disabled = state.money < barnCashPrice();
    document.querySelectorAll("[data-buy-material]").forEach(button => {
      const key = button.dataset.buyMaterial;
      const label = `+1 ${{ bricks: "🧱", glass: "🪟", tools: "🛠️" }[key]} · ${euro(MATERIAL_PRICES[key])}`;
      if (button.textContent !== label) button.textContent = label;
      button.disabled = state.money < MATERIAL_PRICES[key];
    });
    document.getElementById("tractor-label").hidden = !state.tractor;
    setUpgradeButton(elements.buyWatering, state.watering, state.money < WATERING_PRICE, euro(WATERING_PRICE), "Instalado");
    setUpgradeButton(elements.buyTractor, state.tractor, state.money < TRACTOR_PRICE, euro(TRACTOR_PRICE), "Comprado");
    const setBuildingBtn = (btn, built, def, doneText) => {
      if (!btn || !def) return;
      if (built) {
        setUpgradeButton(btn, true, false, "", doneText);
        return;
      }
      if (state.township.level < (def.unlockLevel || 1)) {
        btn.disabled = true;
        btn.classList.remove("purchased");
        btn.textContent = `🔒 Nv.${def.unlockLevel}`;
        return;
      }
      // Si faltan materiales, el precio ya los incluye.
      const missing = missingMaterials(def.materials);
      const label = hasMaterials(def.materials)
        ? `${euro(def.cost)} · ${formatMatCost(def.materials)}`
        : `${euro(fullCost(def))} · compra ${formatMatCost(missing)}`;
      const cannot = state.money < fullCost(def);
      btn.title = `${euro(def.cost)} y ${formatMatCost(def.materials)}${hasMaterials(def.materials) ? "" : ". Te faltan materiales: consíguelos con el tren o págalos ahora"}`;
      setUpgradeButton(btn, false, cannot, label, doneText);
    };
    setBuildingBtn(elements.buyLibrary, state.buildings.library, TOWN_BUILDINGS.library, "Construida");
    setBuildingBtn(elements.buyBurger, state.buildings.burger, TOWN_BUILDINGS.burger, "Construida");
    setBuildingBtn(elements.buyHotel, state.buildings.hotel, TOWN_BUILDINGS.hotel, "Construido");
    CIVIC.filter(key => key !== "library").forEach(key => setBuildingBtn(document.getElementById(`buy-${key}`), state.buildings[key], TOWN_BUILDINGS[key], "Construido"));
    setBuildingBtn(elements.buyHelipad, state.buildings.helipad, TOWN_BUILDINGS.helipad, "Construido");
    const uRiver = document.getElementById("unlock-river");
    const uMountain = document.getElementById("unlock-mountain");
    const uDistrict = document.getElementById("unlock-district");
    setBuildingBtn(uRiver, state.unlockedZones.river, UNLOCK_ZONES.river, "Desbloqueada");
    setBuildingBtn(uMountain, state.unlockedZones.mountain, UNLOCK_ZONES.mountain, "Desbloqueada");
    setBuildingBtn(uDistrict, state.unlockedZones.district, UNLOCK_ZONES.district, "Desbloqueada");
    updateTownshipHud();
    if (interiorKind) renderInteriorPanel();
    if (saveErrorMessage) elements.saveStatus.textContent = saveErrorMessage;
  }

  function addXp(points) {
    if (!Number.isFinite(points) || points <= 0) return;
    const gained = Math.floor(points);
    const ts = state.township;
    ts.xp += gained;
    if (elements.cityLevel) {
      const fx = document.createElement("div");
      fx.className = "harvest-fx xp-fx";
      fx.style.left = `${45 + (Math.random() * 12)}%`;
      fx.style.top = "14%";
      fx.textContent = `+${gained} XP ⭐`;
      const layer = document.getElementById("fx-layer");
      if (layer) {
        layer.appendChild(fx);
        window.setTimeout(() => fx.remove(), 900);
      }
    }
    while (ts.xp >= xpForLevel(ts.level)) {
      ts.xp -= xpForLevel(ts.level);
      ts.level += 1;
      ts.cash += 5;
      ts.picks += 3;
      state.money += ts.level * 250;
      playSfx("levelup");
      announce(`⭐ ¡Subiste a Nivel ${ts.level}! Nuevos cultivos/edificios desbloqueados, +5 Billetes y +3 picos.`);
    }
  }

  function withBonuses(amount) {
    const prestigeMult = 1 + state.goldenSeeds * 0.25;
    const eventMult = activeEvent && activeEvent.kind === "golden_hour" ? 2 : 1;
    const libraryMult = state.buildings.library ? 1.3 : 1;
    const houseMult = 1 + Math.max(0, state.township.houses - 1) * 0.1;
    const zoneMult = 1 + (state.unlockedZones.river ? 0.15 : 0) + (state.unlockedZones.mountain ? 0.2 : 0) + (state.unlockedZones.district ? 0.25 : 0);
    return Math.floor(amount * prestigeMult * eventMult * libraryMult * houseMult * zoneMult * city.boost("trade"));
  }

  function earnMoney(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const finalAmount = withBonuses(amount);
    state.money += finalAmount;
    state.totalEarned += finalAmount;
    playSfx("coin");
    addXp(Math.max(1, Math.floor(finalAmount / 25)));
    checkMilestoneRewards();
    return finalAmount;
  }

  function unlockZone(key) {
    const def = UNLOCK_ZONES[key];
    if (!def || state.unlockedZones[key]) return;
    if (state.township.level < (def.unlockLevel || 1) || state.money < fullCost(def)) return;
    payFor(def);
    state.unlockedZones[key] = true;
    playSfx("levelup");
    addXp(75);
    announce(`🗺️ ¡Has desbloqueado ${def.name}!`);
    updateHud();
    saveGame();
  }

  function buyBuilding(key) {
    const def = TOWN_BUILDINGS[key];
    if (!def || state.buildings[key]) return;
    const affordable = () => state.township.level >= (def.unlockLevel || 1) && state.money >= fullCost(def);
    if (!affordable()) return;
    startPlacement(key, () => {
      if (state.buildings[key] || !affordable()) return false;
      payForBuilding(key, def);
      return true;
    });
  }

  function payForBuilding(key, def) {
    payFor(def);
    state.buildings[key] = true;
    playSfx("levelup");
    addXp(90);
    announce(`🏗️ ¡Has construido ${def.name} en el pueblo!`);
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  function getBulkCount(unitCost) {
    const affordable = Math.floor(state.money / unitCost);
    if (bulkMode === "max") return Math.max(1, affordable);
    return Number.isInteger(bulkMode) && bulkMode > 0 ? bulkMode : 1;
  }

  function triggerPrestige() {
    if (state.totalEarned < MILESTONE_STEP) return;
    const earnedSeeds = Math.floor(state.totalEarned / MILESTONE_STEP);
    if (!window.confirm(`¿Renacer ahora? Reiniciarás la granja con 500 € y ganarás +${earnedSeeds} Semilla(s) Dorada(s) (+25% ingresos permanentes cada una).`)) return;
    state.goldenSeeds += earnedSeeds;
    state.money = 500;
    state.totalEarned = 0;
    state.nextMilestone = MILESTONE_STEP;
    state.plots = PLOT_SPOTS.slice(0, 2).map(spot => ({ ...spot, crop: null }));
    state.inventory = Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [key, 0]));
    state.hens = 0; state.henTimers = []; state.eggs = 0;
    state.cows = 0; state.cowTimers = []; state.milk = 0;
    state.sheep = 0; state.sheepTimers = []; state.wool = 0;
    state.feed = createFeedState();
    state.businesses = createBusinessState();
    state.watering = false;
    state.tractor = false; state.tractorVehicle = null;
    state.buildings = emptyBuildings();
    state.city = city.fresh();
    state.unlockedZones = { river: false, mountain: false, district: false };
    state.township = createTownshipState();
    updateHud();
    updateInteractionUI();
    saveGame();
    announce(`¡Renacimiento completado! Tienes ${state.goldenSeeds} Semillas Doradas.`);
  }

  const ORDER_KEYS = Object.keys(RESOURCE_VALUES).filter(k => k !== "carne");
  const ORDER_PRODUCT_META = {
    pan: { kind: "bakery", productKey: "pan", name: "pan", icon: "🥖", value: 95 },
    tartas: { kind: "bakery", productKey: "tartas", name: "tarta", icon: "🍰", value: 150 },
    platos: { kind: "restaurant", productKey: "platos", name: "plato", icon: "🍲", value: 170 },
    ropa: { kind: "clothing", productKey: "ropa", name: "prenda", icon: "🧵", value: 145 },
    ramos: { kind: "florist", productKey: "ramos", name: "ramo", icon: "💐", value: 135 }
  };

  function normalizeOrder(order) {
    if (!order || typeof order !== "object") return null;
    const items = Array.isArray(order.items) && order.items.length > 0
      ? order.items.map(item => ({
          key: item.key,
          qty: Number.isInteger(item.qty) && item.qty > 0 ? item.qty : 1,
          source: item.source === "product" ? "product" : "inventory",
          kind: item.kind || "",
          productKey: item.productKey || item.key
        }))
      : [{ key: order.key, qty: Number.isInteger(order.qty) && order.qty > 0 ? order.qty : 1, source: "inventory" }];
    return {
      ...order,
      items,
      reward: Number.isFinite(order.reward) && order.reward > 0 ? order.reward : 100,
      refreshUntil: Number.isFinite(order.refreshUntil) ? order.refreshUntil : 0,
      expiresAt: Number.isFinite(order.expiresAt)
        ? Math.min(order.expiresAt, Date.now() + PRODUCT_ORDER_DURATION_MS)
        : Date.now() + ORDER_DURATION_MS
    };
  }

  function orderItemValue(item) {
    if (item.source === "product") return ORDER_PRODUCT_META[item.key]?.value || 100;
    return RESOURCE_VALUES[item.key] || 20;
  }

  function orderItemName(item) {
    if (item.source === "product") return ORDER_PRODUCT_META[item.key]?.name || item.key;
    return RESOURCE_NAMES[item.key] || item.key;
  }

  function orderItemIcon(item) {
    if (item.source === "product") return ORDER_PRODUCT_META[item.key]?.icon || "📦";
    return RESOURCE_ICONS[item.key] || "📦";
  }

  function haveForOrderItem(item) {
    if (item.source === "product") {
      const kind = item.kind || ORDER_PRODUCT_META[item.key]?.kind;
      const productKey = item.productKey || ORDER_PRODUCT_META[item.key]?.productKey;
      return kind && productKey ? (state.businesses[kind]?.products[productKey] || 0) : 0;
    }
    return state.inventory[item.key] || 0;
  }

  function consumeOrderItem(item) {
    if (item.source === "product") {
      const kind = item.kind || ORDER_PRODUCT_META[item.key]?.kind;
      const productKey = item.productKey || ORDER_PRODUCT_META[item.key]?.productKey;
      if (kind && productKey) {
        shopShelf(kind);
        state.businesses[kind].products[productKey] -= item.qty;
        shopShelf(kind);
      }
      return;
    }
    state.inventory[item.key] -= item.qty;
  }

  function populationDemand() {
    return Math.max(0, state.township.houses - 1);
  }

  // Un ingrediente solo se puede pedir si el jugador ya puede producirlo.
  function isIngredientUnlocked(key) {
    if (CROPS[key]) return isCropUnlocked(key);
    const animal = { eggs: "hen", lana: "sheep", leche: "cow", carne: "cow", cow: "cow" }[key];
    return Boolean(animal) && state.township.level >= ANIMAL_UNLOCK_LEVEL[animal];
  }

  function canProduceOrderProduct(productKey) {
    const { kind } = ORDER_PRODUCT_META[productKey];
    return SHOP_RECIPES[kind].some(recipe =>
      state.township.level >= (recipe.unlockLevel || 1) &&
      productionProductKey(kind, recipe) === productKey &&
      Object.keys(recipe.items).every(isIngredientUnlocked)
    );
  }

  function createOrder() {
    const unlockedPool = ORDER_KEYS.filter(isIngredientUnlocked);
    const pool = unlockedPool.length ? unlockedPool : ["verduras", "eggs"];
    const customer = ORDER_CUSTOMERS[Math.floor(Math.random() * ORDER_CUSTOMERS.length)];
    const demand = populationDemand();
    const threeItemChance = state.township.level >= 3
      ? Math.min(0.75, 0.35 + demand * 0.08)
      : 0;
    const itemCount = Math.random() < threeItemChance ? 3 : 2;
    const resourceKeys = [...pool].sort(() => Math.random() - 0.5);
    const items = [];
    const includeProduct = state.township.level >= 2 && Math.random() < 0.35;
    if (includeProduct) {
      const productKeys = Object.keys(ORDER_PRODUCT_META).filter(canProduceOrderProduct);
      const key = productKeys[Math.floor(Math.random() * productKeys.length)];
      items.push({
        key,
        qty: 1,
        source: "product",
        kind: ORDER_PRODUCT_META[key].kind,
        productKey: ORDER_PRODUCT_META[key].productKey
      });
    }

    while (items.length < itemCount) {
      const key = resourceKeys.shift();
      if (!key) break;
      items.push({ key, qty: 2 + Math.floor(Math.random() * 3), source: "inventory" });
    }
    const baseReward = items.reduce((sum, item) => sum + item.qty * orderItemValue(item), 0);
    const reward = Math.floor(baseReward * 1.5 * (state.tractor ? 2 : 1) * (items.length === 3 ? 1.15 : 1));
    return { customer, items, reward, refreshUntil: 0, expiresAt: Date.now() + (includeProduct ? PRODUCT_ORDER_DURATION_MS : ORDER_DURATION_MS) };
  }
  const villageOrders = [createOrder(), createOrder(), createOrder()];
  let lastOrdersSig = "";

  function fulfillOrder(index) {
    const order = villageOrders[index];
    if (!order || order.refreshUntil > Date.now() || !order.items.every(item => haveForOrderItem(item) >= item.qty)) return;
    order.items.forEach(consumeOrderItem);
    const earned = earnMoney(order.reward);
    announce(`¡Pedido de ${order.customer} entregado! Ganaste ${euro(earned)}.`);
    villageOrders[index] = createOrder();
    lastOrdersSig = "";
    updateHud();
    updateInteractionUI();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
  }

  function trashOrder(index) {
    villageOrders[index] = { ...createOrder(), refreshUntil: Date.now() + 30000 };
    lastOrdersSig = "";
    updateHud();
    saveGame();
  }

  function renderOrders() {
    if (!elements.ordersList) return;
    const now = Date.now();
    villageOrders.forEach((order, index) => {
      if (order.expiresAt > 0 && order.expiresAt <= now) villageOrders[index] = createOrder();
    });
    const sig = villageOrders.map(o => {
      const wait = o.refreshUntil > now ? Math.ceil((o.refreshUntil - now) / 1000) : 0;
      const remaining = o.expiresAt > now ? Math.ceil((o.expiresAt - now) / 1000) : 0;
      const inventorySig = o.items.map(item => `${item.key}:${haveForOrderItem(item)}`).join(",");
      return `${o.customer}:${o.items.map(item => `${item.key}:${item.qty}`).join(",")}:${inventorySig}:${wait}:${remaining}`;
    }).join("|");
    if (sig === lastOrdersSig) return;
    lastOrdersSig = sig;
    elements.ordersList.replaceChildren();
    villageOrders.forEach((order, index) => {
      const card = document.createElement("article");
      if (order.refreshUntil > now) {
        const secs = Math.ceil((order.refreshUntil - now) / 1000);
        card.className = "order-card";
        card.innerHTML = `<div class="order-copy"><strong>⏳ Nuevo pedido en camino...</strong><span>Disponible en ${secs}s</span></div>`;
        elements.ordersList.appendChild(card);
        return;
      }
      const ready = order.items.every(item => haveForOrderItem(item) >= item.qty);
      card.className = `order-card${ready ? " ready" : ""}`;
      const copy = document.createElement("div");
      copy.className = "order-copy";
      const title = document.createElement("strong");
      title.textContent = `📋 ${order.customer}`;
      const sub = document.createElement("span");
      const seconds = Math.max(0, Math.ceil((order.expiresAt - now) / 1000));
      sub.textContent = `Tiempo ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} · Premio ${euro(withBonuses(order.reward))}`;
      const items = document.createElement("div");
      items.className = "order-item-list";
      order.items.forEach(item => {
        const chip = document.createElement("span");
        const have = haveForOrderItem(item);
        chip.className = have >= item.qty ? "ready" : "missing";
        chip.textContent = `${orderItemIcon(item)} ${item.qty} ${orderItemName(item)} · ${have}/${item.qty}`;
        items.appendChild(chip);
      });
      copy.append(title, sub, items);
      const actions = document.createElement("div");
      actions.className = "order-actions";
      const trashBtn = document.createElement("button");
      trashBtn.type = "button";
      trashBtn.className = "order-trash-btn";
      trashBtn.title = "Descartar pedido (30s espera)";
      trashBtn.textContent = "🗑️";
      trashBtn.addEventListener("click", () => trashOrder(index));
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "order-btn";
      btn.disabled = !ready;
      btn.textContent = ready ? "Entregar" : "Falta";
      btn.addEventListener("click", () => fulfillOrder(index));
      actions.append(trashBtn, btn);
      card.append(copy, actions);
      elements.ordersList.appendChild(card);
    });
  }

  let lastAutoInteractAt = 0;
  let autoOpenedZoneKey = null;
  let autoClosedZoneKey = null;
  let activePlantPlotIndex = null;

  function findNearbyConstructedShop() {
    let best = null;
    ["burger", "hotel", "helipad", ...CIVIC].forEach(key => {
      if (!state.buildings[key]) return;
      const b = TOWN_BUILDINGS[key];
      const d = Math.hypot(state.player.x - (b.x - 2.6), state.player.z - b.z);
      if (d <= 2.6 && (!best || d < best.d)) best = { kind: key, d };
    });
    return best;
  }

  function autoInteractNearby(now) {
    if (now - lastAutoInteractAt < 220) return;
    const target = findNearbyTarget();
    const extraShop = findNearbyConstructedShop();
    const nearbyZoneKey = extraShop
      ? extraShop.kind
      : (target && target.kind === "plot" ? `plot-${target.index}` : (target ? interiorForTarget(target.kind) || target.kind : null));
    if (nearbyZoneKey !== autoClosedZoneKey) autoClosedZoneKey = null;

    if (extraShop) {
      if (autoClosedZoneKey === extraShop.kind) return;
      if (openPopoverZoneId !== extraShop.kind) {
        openPopoverZoneId = extraShop.kind;
        activePlantPlotIndex = null;
        autoOpenedZoneKey = extraShop.kind;
        elements.zonePopover.hidden = false;
        renderZonePopover();
      }
      return;
    }

    const nearbyInterior = target && interiorForTarget(target.kind);
    if (nearbyInterior) {
      if (autoClosedZoneKey === nearbyInterior) return;
      if (openPopoverZoneId !== nearbyInterior) {
        openPopoverZoneId = nearbyInterior;
        activePlantPlotIndex = null;
        autoOpenedZoneKey = nearbyInterior;
        elements.zonePopover.hidden = false;
        renderZonePopover();
      }
      return;
    }

    if (target && target.kind === "plot") {
      if (autoClosedZoneKey === `plot-${target.index}`) return;
      const plot = state.plots[target.index];
      if (!plot.crop) {
        if (openPopoverZoneId !== "plant-plot" || activePlantPlotIndex !== target.index) {
          openPopoverZoneId = "plant-plot";
          activePlantPlotIndex = target.index;
          autoOpenedZoneKey = `plot-${target.index}`;
          elements.zonePopover.hidden = false;
          renderZonePopover();
        }
        return;
      } else if (now - plot.crop.plantedAt >= plot.crop.growMs) {
        lastAutoInteractAt = now;
        interact();
        return;
      }
    }

    if (target && target.kind === "market") {
      if (autoClosedZoneKey !== "market" && openPopoverZoneId !== "market") openMarket(true);
      return;
    }

    if (autoOpenedZoneKey) {
      openPopoverZoneId = null;
      activePlantPlotIndex = null;
      autoOpenedZoneKey = null;
      if (elements.zonePopover) elements.zonePopover.hidden = true;
    }

  }

  function updateEvents(now) {
    if (activeEvent && now >= activeEvent.endsAt) {
      activeEvent = null;
      nextEventAt = now + 45000 + Math.random() * 15000;
      announce("El evento temporal ha terminado.");
    } else if (!activeEvent && now >= nextEventAt) {
      const kind = Math.random() < 0.5 ? "golden_hour" : "rain";
      activeEvent = { kind, endsAt: now + 45000 };
      announce(kind === "golden_hour"
        ? "¡Hora Dorada! Todas las ventas valen el DOBLE durante 45 segundos."
        : "¡Lluvia Fértil! Los cultivos crecen el DOBLE de rápido durante 45 segundos.");
    }
  }

  function grantRandomMilestoneReward() {
    const pool = [
      () => {
        const spot = spotForIndex(state.plots.length);
        if (!spot) {
          state.hens += 5;
          return "¡5 gallinas nuevas!";
        }
        state.plots.push({ ...spot, crop: null });
        return "¡1 trozo de tierra nuevo!";
      },
      () => {
        state.hens += 10;
        return "¡10 gallinas nuevas!";
      },
      () => {
        state.cows += 2;
        return "¡2 vacas nuevas!";
      },
      () => {
        state.sheep += 3;
        return "¡3 ovejas nuevas!";
      },
      () => {
        state.money += 5000;
        return "¡Bono de 5.000 €!";
      },
      () => {
        state.inventory.rosas += 25;
        state.inventory.tomates += 25;
        return "¡25 rosas y 25 tomates de regalo!";
      }
    ];
    const rewardText = pool[Math.floor(Math.random() * pool.length)]();
    announce(`¡Recompensa por ganar ${MILESTONE_STEP.toLocaleString("es-ES")} €! Has recibido: ${rewardText}`);
    elements.interactionTitle.textContent = "🎁 ¡Recompensa desbloqueada!";
    elements.interactionDescription.textContent = `Has ganado ${MILESTONE_STEP.toLocaleString("es-ES")} € y recibes: ${rewardText}`;
  }

  function checkMilestoneRewards() {
    while (state.totalEarned >= state.nextMilestone) {
      state.nextMilestone += MILESTONE_STEP;
      grantRandomMilestoneReward();
    }
  }

  function addPlot() {
    const price = nextPlotPrice();
    if (state.money < price) return;
    const spot = spotForIndex(state.plots.length);
    if (!spot) {
      announce("No queda terreno libre. Mueve algún edificio para hacer sitio.");
      return;
    }
    state.money -= price;
    state.plots.push({ ...spot, crop: null });
    updateHud();
    saveGame();
  }

  function updateInteractionUI() {
    nearbyTarget = findNearbyTarget();
    showContextHint(nearbyTarget?.kind);
    let title = "¡Bienvenido a la granja!";
    let description = "Acércate a una parcela, al gallinero o al puesto de venta.";
    let action = "Interactuar";
    let enabled = false;

    if (nearbyTarget && nearbyTarget.kind === "plot") {
      const plot = nearbyTarget.plot;
      const number = nearbyTarget.index + 1;
      if (!plot.crop) {
        const crop = CROPS[selectedSeed];
        title = `Parcela ${number} · Tierra lista`;
        description = `Pulsa E para plantar ${crop.name.toLowerCase()} por ${euro(crop.cost)}.`;
        action = "Plantar";
        enabled = state.money >= crop.cost;
      } else {
        const crop = CROPS[plot.crop.type];
        const remaining = plot.crop.growMs - (Date.now() - plot.crop.plantedAt);
        if (remaining > 0) {
          title = `Parcela ${number} · ${crop.name} creciendo`;
          description = `Listo en ${formatSeconds(remaining)}.`;
          action = "Esperar";
        } else {
          title = `Parcela ${number} · ¡Cosecha lista!`;
          description = `Pulsa E para guardar ${crop.name.toLowerCase()} en tu mochila.`;
          action = "Recoger";
          enabled = true;
        }
      }
    } else if (nearbyTarget && nearbyTarget.kind === "market") {
      title = "Puesto de venta";
      if (inventoryCount() > 0) {
        const contents = Object.keys(RESOURCE_VALUES)
          .filter(key => state.inventory[key] > 0)
          .map(key => formatResourceCount(key, state.inventory[key]))
          .join(" · ");
        const buyerWaiting = visitors.some(visitor => visitor.phase === "comprando");
        description = `${buyerWaiting ? "Hay un cliente esperando. " : ""}Tienes ${contents}. Elige qué vender y qué guardar.`;
        action = "Abrir mercado";
        enabled = true;
      } else {
        description = "Tu granero está vacío. Recoge una cosecha y vuelve aquí.";
        action = "Sin productos";
      }
    } else if (nearbyTarget && ZONE_ANIMAL[interiorForTarget(nearbyTarget.kind)]) {
      const zone = interiorForTarget(nearbyTarget.kind);
      const animal = ZONE_ANIMAL[zone];
      const { ready, hungry, feed } = animalStatus(animal);
      title = interiorTitle(zone);
      description = `${animalSummary(animal)}.`;
      action = ready > 0 ? "Recoger" : hungry > 0 && feed > 0 ? "Dar de comer" : "Entrar";
      enabled = true;
    } else if (nearbyTarget && isCivic(nearbyTarget.kind)) {
      title = interiorTitle(nearbyTarget.kind);
      description = city.summary(nearbyTarget.kind);
      action = "Entrar";
      enabled = true;
    } else if (nearbyTarget && interiorForTarget(nearbyTarget.kind)) {
      const kind = nearbyTarget.kind;
      const craftable = craftableRecipes(kind).length;
      const done = kind === "mill" ? 0 : shopShelf(kind).length;
      title = interiorTitle(kind);
      description = `${craftable > 0 ? `Puedes fabricar ${craftable} ${craftable === 1 ? "producto" : "productos"} con lo que tienes.` : "Entra para ver qué ingredientes necesitas."}${done ? ` Hay ${done} en el mostrador.` : ""}`;
      action = "Entrar";
      enabled = true;
    }

    elements.sellCowButton.hidden = !nearbyTarget || nearbyTarget.kind !== "restaurant";
    elements.sellCowButton.disabled = state.cows === 0;
    if (elements.interactionTitle.textContent !== title) elements.interactionTitle.textContent = title;
    if (elements.interactionDescription.textContent !== description) elements.interactionDescription.textContent = description;
    if (elements.interactButton.disabled !== !enabled) elements.interactButton.disabled = !enabled;
    if (elements.interactButton.firstChild.textContent !== `${action} `) {
      elements.interactButton.firstChild.textContent = `${action} `;
    }
  }

  function distanceTo(x, z) {
    return Math.hypot(state.player.x - x, state.player.z - z);
  }

  function findNearbyTarget() {
    let closest = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    state.plots.forEach((plot, index) => {
      const distance = distanceTo(plot.x, plot.z);
      if (distance < 2.15 && distance < bestDistance) {
        closest = { kind: "plot", plot, index };
        bestDistance = distance;
      }
    });
    const marketDistance = distanceTo(MARKET.x, MARKET.z + 2);
    if (marketDistance < bestDistance && marketDistance < 2.8) {
      closest = { kind: "market" };
      bestDistance = marketDistance;
    }
    const coop = getCoopLayout();
    const coopDistance = distanceTo(coop.x, coop.front + 0.45);
    if (coopDistance < bestDistance && coopDistance < 2.5) {
      closest = { kind: "coop" };
      bestDistance = coopDistance;
    }
    const millDistance = distanceTo(FEED_MILL.x + 3, FEED_MILL.z);
    if (millDistance < bestDistance && millDistance < 2.5) {
      closest = { kind: "mill" };
      bestDistance = millDistance;
    }
    const cowDistance = distanceTo(COW_PEN.x, COW_PEN.z + 2.4);
    if (cowDistance < bestDistance && cowDistance < 2.5) {
      closest = { kind: "cowPen" };
      bestDistance = cowDistance;
    }
    const sheepDistance = distanceTo(SHEEP_PEN.x, SHEEP_PEN.z + 2.4);
    if (sheepDistance < bestDistance && sheepDistance < 2.5) {
      closest = { kind: "sheepPen" };
      bestDistance = sheepDistance;
    }
    Object.entries(CITY_SHOPS).forEach(([kind, shop]) => {
      const distance = distanceTo(shop.x - 2.3, shop.z);
      if (distance < bestDistance && distance < 2.8) {
        closest = { kind };
        bestDistance = distance;
      }
    });
    ["burger", "hotel", "helipad", ...CIVIC].forEach(kind => {
      if (!state.buildings[kind]) return;
      const b = TOWN_BUILDINGS[kind];
      const distance = distanceTo(b.x - 2.6, b.z);
      if (distance < bestDistance && distance < 2.8) {
        closest = { kind };
        bestDistance = distance;
      }
    });
    return closest;
  }

  // `quantity` dice cuántas unidades de cada producto se venden; por defecto, todas.
  function sellAtMarket(quantity = key => state.inventory[key]) {
    const value = saleValue(quantity);
    if (value <= 0) {
      announce("No tienes nada que vender. ¡Recoge una cosecha primero!");
      return false;
    }
    const before = inventoryCount();
    Object.keys(RESOURCE_VALUES).forEach(key => { state.inventory[key] -= quantity(key); });
    const sold = before - inventoryCount();
    const earned = earnMoney(value);
    const buyer = visitors.find(visitor => visitor.phase === "comprando");
    if (buyer) buyer.phase = "saliendo";
    showFloating(`+${euro(earned)}`, elements.interactButton);
    announce(`Vendiste ${sold} ${sold === 1 ? "producto" : "productos"}${buyer ? " a un cliente" : ""} y ganaste ${euro(earned)}.`);
    updateHud();
    updateInteractionUI();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
    return true;
  }

  function openMarket(automatic = false) {
    openPopoverZoneId = "market";
    activePlantPlotIndex = null;
    autoOpenedZoneKey = automatic ? "market" : null;
    elements.zonePopover.hidden = false;
    elements.zonePopoverBody.scrollTop = 0;
    renderZonePopover();
  }

  function marketBubbleHtml() {
    const total = inventoryCount();
    const hot = marketTrends().up.some(key => state.inventory[key] > 0);
    return `${hot ? "📈" : "💰"}${total > 0 ? `<span class="ts-count-pill">${total}</span>` : ""}`;
  }

  let lastMarketSlot = null;
  let lastMarketRender = 0;
  function updateMarket(now) {
    if (lastMarketSlot !== marketSlot()) {
      if (lastMarketSlot !== null) {
        const { up, down } = marketTrends();
        announce(`Precios nuevos en el mercado: sube ${up.map(key => RESOURCE_NAMES[key]).join(" y ")}; baja ${down.map(key => RESOURCE_NAMES[key]).join(" y ")}.`);
      }
      lastMarketSlot = marketSlot();
    }
    if (openPopoverZoneId === "market" && now - lastMarketRender > 1000) renderZonePopover();
  }

  function renderMarketPopover(addLine, addBtn) {
    lastMarketRender = Date.now();
    const { up, down } = marketTrends();
    const names = keys => keys.map(key => `${RESOURCE_ICONS[key]} ${RESOURCE_NAMES[key]}`).join(", ");
    const left = (marketSlot() + 1) * MARKET_SLOT_MS - Date.now();
    const cap = state.township.barnCapacity || 150;
    elements.zonePopoverTitle.textContent = "💰 Mercado";
    addLine(`🏠 Granero ${inventoryCount()}/${cap} · ${barnFreeSpace()} libres`, barnFreeSpace() > 0);
    const trends = makeNode("div", "market-trends");
    trends.append(
      makeNode("span", "up", `📈 +50 %: ${names(up)}`),
      makeNode("span", "down", `📉 −30 %: ${names(down)}`),
      makeNode("small", "", `Los precios cambian en ${left < 60000 ? "menos de 1 min" : `${Math.ceil(left / 60000)} min`}`)
    );
    elements.zonePopoverBody.append(trends);
    const stock = Object.keys(RESOURCE_VALUES).filter(key => state.inventory[key] > 0)
      .sort((x, y) => marketFactor(y) - marketFactor(x) || marketValue(y, state.inventory[y]) - marketValue(x, state.inventory[x]));
    stock.forEach(key => {
      const count = state.inventory[key];
      const row = makeNode("div", "market-row");
      const copy = makeNode("span", "market-row-copy");
      copy.append(
        makeNode("strong", "", `${RESOURCE_ICONS[key]} ${count} ${RESOURCE_NAMES[key]}`),
        makeNode("small", "", `${euro(withBonuses(marketValue(key, 1)))} c/u ${marketArrow(key)}`)
      );
      if (reservedQty(key) > 0) copy.append(makeNode("small", "market-wanted", `📋 te piden ${reservedQty(key)}`));
      const sell = (label, qty) => {
        const button = makeNode("button", "market-sell", label);
        button.type = "button";
        button.setAttribute("aria-label", `Vender ${qty} de ${RESOURCE_NAMES[key]}`);
        button.addEventListener("click", () => sellAtMarket(other => other === key ? Math.min(qty, state.inventory[key]) : 0));
        return button;
      };
      row.append(copy, sell("Vender 1", 1));
      if (count > 1) row.append(sell(`Todo ${euro(withBonuses(marketValue(key, count)))}`, count));
      elements.zonePopoverBody.append(row);
    });
    if (!stock.length) addLine("El granero está vacío. Recoge una cosecha y vuelve.");
    const spare = saleValue(spareQty);
    if (spare > 0 && spare < saleValue()) addBtn(`Vender lo que sobra · ${euro(withBonuses(spare))}`, false, () => sellAtMarket(spareQty), "action-button secondary-action");
    addBtn(`Vender todo · ${euro(withBonuses(saleValue()))}`, !stock.length, () => sellAtMarket());
  }

  function interact() {
    const target = findNearbyTarget();
    if (!target) {
      announce("Acércate a una parcela, al gallinero o al puesto.");
      return;
    }
    if (target.kind === "plot") {
      const plot = target.plot;
      if (!plot.crop) {
        const crop = CROPS[selectedSeed];
        if (state.money < crop.cost) {
          announce(`Te faltan ${euro(crop.cost - state.money)} para comprar esas semillas.`);
          return;
        }
        state.money -= crop.cost;
        plot.crop = {
          type: selectedSeed,
          plantedAt: Date.now(),
          growMs: cropGrowMs(selectedSeed)
        };
        announce(`Plantaste ${crop.name.toLowerCase()}. Cuando maduren, vuelve a recogerlas.`);
      } else {
        const crop = CROPS[plot.crop.type];
        if (Date.now() - plot.crop.plantedAt < plot.crop.growMs) {
          announce("Todavía están creciendo. ¡Vuelve en un momento!");
          return;
        }
        if (!storeInBarn(plot.crop.type, 1)) return;
        plot.crop = null;
        showFloating(`+1 ${crop.icon}`, elements.interactButton);
        announce(`Recogiste ${crop.name.toLowerCase()} en el granero.`);
      }
    } else if (interiorForTarget(target.kind)) {
      const zone = interiorForTarget(target.kind);
      if (!ZONE_ANIMAL[zone] || !attendAnimals(zone)) openInterior(zone);
      return;
    } else {
      openMarket(true);
      return;
    }
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  function selectSeed(type) {
    selectedSeed = type;
    Object.entries(elements.seedButtons).forEach(([seed, button]) => {
      const selected = seed === type;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    updateInteractionUI();
  }

  function sellCowForMeat() {
    const target = findNearbyTarget();
    if (!target || target.kind !== "restaurant" || state.cows < 1) return;
    removeCows(1);
    const portions = 4;
    state.businesses.restaurant.stock.carne += portions;
    const payment = Math.floor(portions * RESOURCE_VALUES.carne * 1.25 * (state.tractor ? 2 : 1));
    earnMoney(payment);
    showFloating(`+${euro(payment)}`, elements.sellCowButton);
    announce(`El restaurante recibió ${portions} raciones de carne de una vaca y te pagó ${euro(payment)}.`);
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  function canPay(cost, button) {
    if (state.money >= cost) return true;
    const text = `Te faltan ${euro(Math.ceil(cost - state.money))}`;
    announce(`${text} para esta compra.`);
    if (!interiorKind) showFloating(text, button, "deduct");
    return false;
  }

  function buyCow() {
    if (state.township.level < ANIMAL_UNLOCK_LEVEL.cow) return;
    const count = getBulkCount(180);
    const cost = count * 180;
    if (!canPay(cost, elements.buyCow)) return;
    state.money -= cost;
    state.cows += count;
    updateHud();
    saveGame();
    announce(`¡${count} ${count === 1 ? "vaca nueva" : "vacas nuevas"} en el establo!`);
  }

  function buySheep() {
    if (state.township.level < ANIMAL_UNLOCK_LEVEL.sheep) return;
    const count = getBulkCount(130);
    const cost = count * 130;
    if (!canPay(cost, elements.buySheep)) return;
    state.money -= cost;
    state.sheep += count;
    updateHud();
    saveGame();
    announce(`¡${count} ${count === 1 ? "oveja nueva" : "ovejas nuevas"} en la pradera!`);
  }

  function buyHen() {
    const count = getBulkCount(30);
    const cost = count * 30;
    if (!canPay(cost, elements.buyHen)) return;
    state.money -= cost;
    state.hens += count;
    updateHud();
    saveGame();
    announce(`¡${count === 1 ? "Llegó 1 gallina nueva" : `Llegaron ${count} gallinas nuevas`}! Ya están en el corral.`);
  }

  function buyUpgrade(type, cost) {
    if (state.money < cost || state[type]) return;
    state.money -= cost;
    state[type] = true;
    if (type === "watering") {
      state.plots.forEach(plot => {
        if (!plot.crop) return;
        const elapsed = Date.now() - plot.crop.plantedAt;
        const remaining = Math.max(0, plot.crop.growMs - elapsed);
        plot.crop.plantedAt = Date.now() - (plot.crop.growMs / 2 - remaining / 2);
        plot.crop.growMs /= 2;
      });
    }
    announce("¡Regador automático instalado! Tus cultivos crecerán el doble de rápido.");
    updateHud();
    saveGame();
  }

  function buyTractor() {
    if (state.money < TRACTOR_PRICE || state.tractor) return;
    state.money -= TRACTOR_PRICE;
    state.tractor = true;
    state.tractorVehicle = createTractorVehicle();
    updateHud();
    saveGame();
  }

  // Materiales del sombreador principal
  const MAT = { plain: 0, grass: 1, river: 2, sea: 3, mountain: 4, cloud: 5, glow: 6, dirt: 7, waterfall: 8, roof: 9, wall: 10, sign: 11, hide: 12, wool: 13, wood: 14, tile: 15 };
  const LIGHT_DIR = normalize([-0.45, 0.85, 0.5]);
  const SHADOW_HALF_SIZE = 44;
  const MAX_SHADOW_CASTERS = 4000;
  let currentMaterial = 0;
  let boundMesh = null;
  let shadow = null;
  let skyProgram = null;
  let slowFrameScore = 0;
  let lastRenderAt = 0;
  let nightLights = false;
  let signTexture = null;
  let recorder = null;
  let shadowless = false;
  const bakedModels = new Map();
  let plotBedsKey = "";
  const pitchedMatrix = new Float32Array(16);

  function linkProgram(vertexSource, fragmentSource) {
    const linked = gl.createProgram();
    gl.attachShader(linked, compileShader(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(linked, compileShader(gl.FRAGMENT_SHADER, fragmentSource));
    gl.bindAttribLocation(linked, 0, "aPosition");
    gl.bindAttribLocation(linked, 1, "aNormal");
    gl.linkProgram(linked);
    if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(linked) || "No se pudo iniciar el programa gráfico.");
    }
    return linked;
  }

  function initializeWebGL() {
    const context = elements.canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!context) throw new Error("WebGL no está disponible.");
    gl = context;
    const highp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    const hasHighp = Boolean(highp && highp.precision > 0);
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    const shadowSize = Math.min(isTouch ? 1024 : 2048, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const precision = `precision ${hasHighp ? "highp" : "mediump"} float;`;
    const vertexSource = `
      attribute vec3 aPosition;
      attribute vec3 aNormal;
      uniform mat4 uViewProjection;
      uniform mat4 uModel;
      uniform mat4 uShadowMatrix;
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec2 vScale;
      varying vec3 vShadow;
      varying float vDist;
      varying float vAo;
      void main() {
        vAo = length(aNormal);
        vec4 worldPos = uModel * vec4(aPosition, 1.0);
        gl_Position = uViewProjection * worldPos;
        vec3 scale2 = vec3(dot(uModel[0], uModel[0]), dot(uModel[1], uModel[1]), dot(uModel[2], uModel[2]));
        vNormal = normalize(mat3(uModel) * (aNormal / scale2));
        vWorld = worldPos.xyz;
        vLocal = aPosition;
        vScale = sqrt(scale2.xz);
        vShadow = (uShadowMatrix * vec4(worldPos.xyz + vNormal * 0.06, 1.0)).xyz * 0.5 + 0.5;
        vDist = gl_Position.w;
      }
    `;
    const fragmentSource = `
      ${precision}
      uniform vec3 uColor;
      uniform vec3 uFogColor;
      uniform vec3 uLightTint;
      uniform vec3 uEye;
      uniform float uSun;
      uniform float uTime;
      uniform float uMaterial;
      uniform float uShadowOn;
      uniform sampler2D uShadowMap;
      uniform sampler2D uSignMap;
      uniform vec3 uSign;
      uniform vec4 uRoom;
      uniform vec4 uWindows;
      uniform vec4 uFire;
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec2 vScale;
      varying vec3 vShadow;
      varying float vDist;
      varying float vAo;
      const vec3 SUN = vec3(${LIGHT_DIR.map(n => n.toFixed(5)).join(", ")});

      float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float shadowTap(vec2 uv) {
        float depth = dot(texture2D(uShadowMap, uv), vec4(1.0, 1.0 / 255.0, 1.0 / 65025.0, 1.0 / 16581375.0));
        return step(vShadow.z - 0.0016, depth);
      }
      float sunlight() {
        if (uShadowOn < 0.5) return 1.0;
        vec2 edge = min(vShadow.xy, 1.0 - vShadow.xy);
        float inside = smoothstep(0.0, 0.04, min(edge.x, edge.y));
        if (inside <= 0.0) return 1.0;
        float t = ${(1 / shadowSize).toFixed(8)};
        float sum = 0.0;
        ${isTouch
          ? "sum = (shadowTap(vShadow.xy + vec2(-t, -t) * 0.6) + shadowTap(vShadow.xy + vec2(t, -t) * 0.6) + shadowTap(vShadow.xy + vec2(-t, t) * 0.6) + shadowTap(vShadow.xy + vec2(t, t) * 0.6)) / 4.0;"
          : "for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) sum += shadowTap(vShadow.xy + vec2(float(x), float(y)) * t); sum /= 9.0;"}
        return mix(1.0, sum, inside);
      }
      // Luz de una lámpara: iluminación suave y brillo en superficies pulidas.
      vec3 lampLight(vec3 lamp, vec3 normal, vec3 color, float gloss) {
        vec3 ray = lamp - vWorld;
        float d2 = dot(ray, ray);
        ray /= sqrt(d2);
        float soft = (max(dot(normal, ray), 0.0) * 0.8 + 0.2) / (1.0 + d2 * 0.28);
        vec3 view = normalize(uEye - vWorld);
        float shine = pow(max(dot(normal, normalize(ray + view)), 0.0), 46.0) * gloss;
        return color * (soft + shine);
      }
      void main() {
        vec3 normal = normalize(vNormal);
        vec3 base = uColor;
        vec2 p = vWorld.xz;
        float far = smoothstep(45.0, 110.0, vDist);
        float shade = sunlight();
        vec3 lit;

        if (uMaterial > 4.5 && uMaterial < 5.5) {
          lit = base * mix(vec3(0.8, 0.86, 0.95), vec3(1.04), smoothstep(-0.7, 0.5, normal.y)) * uLightTint;
        } else if (uMaterial > 5.5 && uMaterial < 6.5) {
          lit = base;
        } else if (uMaterial > 10.5 && uMaterial < 11.5) {
          // Letrero: esquinas redondeadas y logotipo por las dos caras
          vec2 corner = max(abs(vLocal.xy) - 0.36, 0.0);
          if (length(corner) > 0.141) discard;
          vec2 uv = vec2(vLocal.x * (normal.z < -0.5 ? -1.0 : 1.0), vLocal.y) + 0.5;
          vec3 art = texture2D(uSignMap, (uSign.xy + clamp(uv, 0.01, 0.99)) * 0.2).rgb;
          float sunFace = 0.78 + 0.3 * max(dot(normal, SUN), 0.0) * (normal.y > 0.5 ? 1.0 : shade);
          lit = mix(art * sunFace * uLightTint, art, uSign.z);
        } else if (uMaterial > 1.5 && uMaterial < 3.5) {
          bool sea = uMaterial > 2.5;
          vec2 flow = sea ? vec2(uTime * 0.25, -uTime * 0.35) : vec2(0.0, -uTime * 1.1);
          vec2 q = p + flow;
          float w1 = noise(q * vec2(1.3, 0.8));
          float w2 = noise(q * vec2(2.9, 2.1) + 7.0 - flow * 0.6);
          float waves = w1 * 0.6 + w2 * 0.4;
          vec3 wn = normalize(vec3((w1 - 0.5) * 0.55, 1.0, (w2 - 0.5) * 0.55));
          vec3 view = normalize(uEye - vWorld);
          float shore = sea ? (vLocal.z + 0.5) * vScale.y : (0.5 - abs(vLocal.x)) * vScale.x;
          float depth = smoothstep(0.0, sea ? 9.0 : 1.2, shore);
          vec3 water = mix(base * 1.25 + vec3(0.1, 0.14, 0.04), base * 0.82, depth);
          water *= 0.88 + waves * 0.26;
          water = mix(water, uFogColor, 0.12 + 0.4 * pow(1.0 - max(dot(wn, view), 0.0), 3.0));
          water *= (0.72 + 0.28 * shade);
          float glint = pow(max(dot(wn, normalize(SUN + view)), 0.0), 90.0) * uSun * shade;
          float foamLine = (sea ? 0.55 : 0.2) + 0.3 * w2 + (sea ? 0.35 * sin(uTime * 0.9 + p.x * 0.25) : 0.0);
          float foam = (1.0 - smoothstep(foamLine - 0.18, foamLine + 0.08, shore)) * 0.75;
          foam = max(foam, smoothstep(0.74, 0.86, waves) * 0.35 * (1.0 - far));
          lit = mix(water, vec3(0.94, 0.98, 1.0), foam) * uLightTint + glint * vec3(0.55, 0.52, 0.42);
        } else {
          if (uMaterial > 14.5) {
            vec2 q = normal.y > 0.5 ? p * 1.55 : vec2((abs(normal.x) > 0.5 ? vWorld.z : vWorld.x) * 2.4, vWorld.y * 2.4);
            vec2 cell = floor(q);
            vec2 f = abs(fract(q) - 0.5);
            float checker = mod(cell.x + cell.y, 2.0);
            base *= (normal.y > 0.5 ? 0.86 + 0.2 * checker : 0.97) + hash(cell) * 0.05;
            base = mix(base, base * 0.72, smoothstep(0.465, 0.49, max(f.x, f.y)) * (1.0 - far));
          } else if (uMaterial > 13.5) {
            bool flat_ = normal.y > 0.5;
            float across = (flat_ ? vWorld.z : (abs(normal.x) > 0.5 ? vWorld.z : vWorld.x)) * 2.1;
            float along = flat_ ? vWorld.x : vWorld.y;
            float id = floor(across);
            float grain = noise(vec2(along * 1.6 + hash(vec2(id, 3.0)) * 40.0, across * 11.0));
            float fine = noise(vec2(along * 5.0, across * 34.0));
            base *= 0.8 + hash(vec2(id, 7.0)) * 0.14 + grain * 0.17 + fine * 0.07;
            base *= 1.0 - smoothstep(0.45, 0.5, abs(fract(across) - 0.5)) * 0.32 * (1.0 - far);
          } else if (uMaterial > 12.5) {
            base *= 0.8 + 0.36 * noise(vLocal.xy * 11.0 + vLocal.z * 9.0);
          } else if (uMaterial > 11.5) {
            float seed = fract(uColor.r * 97.0) * 23.0;
            float patches = noise(vLocal.xy * vec2(3.6, 3.2) + vec2(seed, abs(vLocal.z) * 1.6 + step(0.0, vLocal.z) * 5.0));
            base = mix(base, vec3(0.17, 0.14, 0.13), smoothstep(0.56, 0.6, patches));
          } else if (uMaterial > 9.5) {
            float plank = smoothstep(0.84, 0.95, fract(vWorld.y * 3.4)) * (1.0 - abs(normal.y)) * (1.0 - far);
            base *= 1.0 - plank * 0.13;
          } else if (uMaterial > 8.5) {
            float row = vWorld.y * 5.5;
            float column = (abs(normal.x) > abs(normal.z) ? vWorld.z : vWorld.x) * 2.4 + floor(row) * 0.5;
            float gap = smoothstep(0.7, 1.0, fract(row)) * 0.24 + smoothstep(0.88, 1.0, fract(column)) * 0.12;
            float tone = hash(vec2(floor(column), floor(row))) * 0.14;
            base *= 1.0 + (tone - gap) * (1.0 - far);
          } else if (uMaterial > 7.5) {
            float fall = noise(vec2(vWorld.x * 3.2, vWorld.y * 0.9 + uTime * 5.0));
            base = mix(base, vec3(0.95, 0.99, 1.0), smoothstep(0.35, 0.75, fall));
          } else if (uMaterial > 6.5) {
            float grain = noise(p * 1.4) * 0.6 + noise(p * 6.0) * 0.4 * (1.0 - far);
            base *= 0.88 + grain * 0.24;
          } else if (uMaterial > 3.5) {
            // Montaña: roca agrietada en lo empinado, pradera y bosque abajo, nieve donde se posa
            float flatness = normal.y;
            float h = vWorld.y;
            float near = 1.0 - smoothstep(55.0, 130.0, vDist);
            float across = vWorld.x * 0.86 - vWorld.z * 0.5;
            // Altura siguiendo la ladera: evita que la textura se estire donde hay poca pendiente
            float up = h - (vWorld.x * 0.5 + vWorld.z * 0.86) * 0.62;
            float broad = noise(p * 0.13);
            float crack = noise(vec2(across * 1.05, up * 0.6 + broad * 3.0));
            float layer = noise(vec2(across * 0.3, up * 1.3 + broad * 4.0));
            float grit = noise(vec2(across * 3.6, up * 3.2));
            float steep = 1.0 - smoothstep(0.62, 0.84, flatness + (grit - 0.5) * 0.1);
            normal = normalize(normal + vec3(crack - 0.5, (layer - 0.5) * 0.7, grit - 0.5) * (0.15 + 0.6 * steep) * (0.35 + 0.65 * near));
            vec3 rock = mix(vec3(0.56, 0.56, 0.58), vec3(0.7, 0.65, 0.58), broad * 0.7 + layer * 0.3);
            rock *= 0.8 + 0.28 * layer + 0.24 * (grit - 0.5);
            rock *= 1.0 - 0.26 * smoothstep(0.42, 0.12, crack);
            float turf = crack * 0.45 + grit * 0.55;
            vec3 meadow = mix(vec3(0.29, 0.5, 0.22), vec3(0.45, 0.58, 0.27), turf);
            meadow = mix(meadow, vec3(0.5, 0.5, 0.36), smoothstep(4.0, 10.0, h + turf * 3.0) * 0.75);
            float green = (1.0 - steep) * (1.0 - smoothstep(7.5, 12.0, h + (broad - 0.5) * 6.0));
            base = mix(rock, meadow, max(green, 1.0 - smoothstep(0.2, 1.6, h + (grit - 0.5))));
            float cold = smoothstep(8.5, 14.5, h + (broad - 0.5) * 7.0 + (grit - 0.5) * 2.0);
            float hold = smoothstep(0.4, 0.62, flatness + (crack - 0.5) * 0.24 + smoothstep(14.0, 24.0, h) * 0.2);
            base = mix(base, vec3(0.93, 0.96, 1.0), cold * hold);
            base *= vAo;
          } else if (uMaterial > 0.5) {
            float broad = noise(p * 0.11) * 0.6 + noise(p * 0.37 + 11.0) * 0.4;
            float blades = noise(p * vec2(5.5, 3.6)) * 0.6 + noise(p * vec2(13.0, 8.0)) * 0.4;
            base = mix(base * vec3(0.84, 0.92, 0.82), base * vec3(1.16, 1.06, 0.96), broad);
            base *= 1.0 + (blades - 0.5) * 0.26 * (1.0 - far);
            float cloudShade = smoothstep(0.55, 0.8, noise(p * 0.045 + vec2(uTime * 0.035, 0.0)));
            shade *= 1.0 - 0.28 * cloudShade;
          }
          if (uRoom.w > 0.5) {
            // Rincones y bases de los muebles más oscuros
            vec3 away = vec3(uRoom.x - abs(vWorld.x), vWorld.y, vWorld.z - uRoom.y);
            vec3 near = exp(-max(away, 0.0) * vec3(1.7, 2.6, 1.7)) * (1.0 - abs(normal));
            float corner = (1.0 - 0.4 * near.x) * (1.0 - 0.42 * near.y) * (1.0 - 0.36 * near.z);
            float polished = uMaterial > 13.5 ? 0.5 : 0.14;
            float face = max(dot(normal, SUN), 0.0) * shade * uSun;
            vec3 light = mix(vec3(0.42, 0.42, 0.43), vec3(0.52, 0.54, 0.58), normal.y * 0.5 + 0.5) + face * vec3(0.4, 0.37, 0.32);
            light *= corner;
            light += lampLight(vec3(-2.1, uRoom.z - 0.55, 0.9), normal, vec3(0.5, 0.45, 0.36), polished) * corner;
            light += lampLight(vec3(2.1, uRoom.z - 0.55, 0.9), normal, vec3(0.5, 0.45, 0.36), polished) * corner;
            light += lampLight(uFire.xyz, normal, vec3(1.0, 0.45, 0.14) * uFire.w, 0.2);
            // Sol que entra por la ventana y dibuja su marco en el suelo
            float travel = vWorld.z - uRoom.y;
            vec2 hit = vec2(vWorld.x - travel * 0.2, vWorld.y + travel * 0.4);
            float side = min(abs(hit.x - uWindows.x), abs(hit.x - uWindows.y));
            float up = abs(hit.y - uWindows.z);
            float blur = 0.03 + travel * 0.018;
            float pane = (1.0 - smoothstep(0.62 - blur, 0.62 + blur, side)) * (1.0 - smoothstep(0.47 - blur, 0.47 + blur, up));
            pane *= smoothstep(0.03, 0.03 + blur * 2.0, side) * smoothstep(0.03, 0.03 + blur * 2.0, up);
            light += vec3(1.0, 0.86, 0.6) * pane * uWindows.w * step(0.15, travel) * (normal.y * 0.7 + 0.3);
            lit = base * light * uLightTint;
            lit = mix(lit, lit * lit * (3.0 - 2.0 * min(lit, 1.0)), 0.16);
            lit = mix(vec3(dot(lit, vec3(0.3, 0.59, 0.11))), lit, 0.88);
          } else {
          float sun = max(dot(normal, SUN), 0.0) * shade * uSun;
          vec3 ambient = mix(vec3(0.5, 0.48, 0.45), vec3(0.58, 0.64, 0.72), normal.y * 0.5 + 0.5);
          lit = base * (ambient + sun * vec3(0.56, 0.52, 0.43)) * uLightTint;
          if (uMaterial > 14.5) {
            vec3 view = normalize(uEye - vWorld);
            lit += pow(max(dot(normal, normalize(SUN + view)), 0.0), 40.0) * 0.16 * shade;
          }
          }
        }
        float fog = clamp((vDist - 60.0) / 125.0, 0.0, 0.94);
        gl_FragColor = vec4(mix(lit, uFogColor, fog), 1.0);
      }
    `;
    program = linkProgram(vertexSource, fragmentSource);
    locations = { position: 0, normal: 1 };
    [
      ["viewProjection", "uViewProjection"], ["model", "uModel"], ["color", "uColor"],
      ["fogColor", "uFogColor"], ["lightTint", "uLightTint"], ["eye", "uEye"], ["sun", "uSun"],
      ["time", "uTime"], ["material", "uMaterial"], ["shadowOn", "uShadowOn"],
      ["signMap", "uSignMap"], ["sign", "uSign"], ["room", "uRoom"], ["windows", "uWindows"], ["fire", "uFire"],
      ["shadowMap", "uShadowMap"], ["shadowMatrix", "uShadowMatrix"]
    ].forEach(([key, name]) => { locations[key] = gl.getUniformLocation(program, name); });
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(0.66, 0.85, 0.94, 1);
    meshes = {
      box: createBoxMesh(),
      sphere: createSphereMesh(12, 16),
      bead: createSphereMesh(6, 9),
      cone: createConeMesh(6),
      hipRoof: createRoofMesh(0.24),
      gableRoof: createRoofMesh(0.5),
      pyramid: createRoofMesh(0),
      pine: createConeMesh(10),
      cylinder: createCylinderMesh(12, false),
      wheel: createCylinderMesh(22, true)
    };
    meshes.scenery = createScenery();
    const range = mountainRange(LIGHT_DIR);
    meshes.range = createMesh(range.vertices, range.normals, range.indices);
    meshes.range.source = null;
    const pines = mountainPines(260);
    meshes.rangePines = [
      { color: [0.11, 0.33, 0.2], mesh: mergeParts(pines.map(([x, y, z, s]) => [meshes.pine, x, y + 0.95 * s, z, 1.75 * s, 1.7 * s, 1.75 * s, x])) },
      { color: [0.16, 0.42, 0.24], mesh: mergeParts(pines.map(([x, y, z, s]) => [meshes.pine, x, y + 2.0 * s, z, 1.15 * s, 1.6 * s, 1.15 * s, z])) }
    ];
    bakedModels.clear();
    signTexture = createSignTexture();
    initializeSky();
    shadow = hasHighp ? createShadowMap(shadowSize) : null;
  }

  function initializeSky() {
    const linked = linkProgram(`
      attribute vec3 aPosition;
      varying float vHeight;
      void main() {
        vHeight = aPosition.y;
        gl_Position = vec4(aPosition.xy * 2.0, 0.0, 1.0);
      }
    `, `
      precision mediump float;
      uniform vec3 uHorizon;
      uniform vec3 uZenith;
      varying float vHeight;
      void main() {
        gl_FragColor = vec4(mix(uHorizon, uZenith, smoothstep(0.18, 0.55, vHeight)), 1.0);
      }
    `);
    skyProgram = {
      program: linked,
      horizon: gl.getUniformLocation(linked, "uHorizon"),
      zenith: gl.getUniformLocation(linked, "uZenith"),
      quad: createMesh([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2, 0, 2, 3])
    };
  }

  function drawSky(horizon, zenith) {
    gl.useProgram(skyProgram.program);
    gl.uniform3fv(skyProgram.horizon, horizon);
    gl.uniform3fv(skyProgram.zenith, zenith);
    gl.disable(gl.DEPTH_TEST);
    bindMesh(skyProgram.quad);
    gl.drawElements(gl.TRIANGLES, skyProgram.quad.count, gl.UNSIGNED_SHORT, 0);
    gl.enable(gl.DEPTH_TEST);
  }

  function createShadowMap(size) {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const depthBuffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) return null;
    const linked = linkProgram(`
      attribute vec3 aPosition;
      uniform mat4 uShadowMatrix;
      uniform mat4 uModel;
      void main() { gl_Position = uShadowMatrix * uModel * vec4(aPosition, 1.0); }
    `, `
      precision highp float;
      void main() {
        vec4 encoded = fract(gl_FragCoord.z * vec4(1.0, 255.0, 65025.0, 16581375.0));
        encoded -= encoded.yzww * vec4(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0, 0.0);
        gl_FragColor = encoded;
      }
    `);
    return {
      size, texture, framebuffer,
      program: linked,
      matrixLocation: gl.getUniformLocation(linked, "uShadowMatrix"),
      modelLocation: gl.getUniformLocation(linked, "uModel"),
      matrix: new Float32Array(16),
      casterMeshes: [],
      casterModels: new Float32Array(MAX_SHADOW_CASTERS * 16),
      frame: 0,
      ready: false
    };
  }

  // Dibuja el mapa de sombras con los objetos del fotograma anterior.
  function renderShadowMap(focusX, focusZ, halfSize = SHADOW_HALF_SIZE) {
    if (!shadow) return;
    const casterCount = shadow.casterMeshes.length;
    shadow.frame += 1;
    if (casterCount && (!shadow.ready || shadow.frame % 2 === 0)) {
      const step = 4;
      const cx = Math.round(focusX / step) * step;
      const cz = Math.round(focusZ / step) * step;
      const view = lookAtMatrix([cx + LIGHT_DIR[0] * 80, LIGHT_DIR[1] * 80, cz + LIGHT_DIR[2] * 80], [cx, 0, cz]);
      const ortho = new Float32Array(16);
      ortho[0] = 1 / halfSize;
      ortho[5] = 1 / halfSize;
      ortho[10] = -2 / 150;
      ortho[14] = -(155 + 5) / 150;
      ortho[15] = 1;
      shadow.matrix = multiplyMatrices(ortho, view);
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.framebuffer);
      gl.viewport(0, 0, shadow.size, shadow.size);
      gl.clearColor(1, 1, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(shadow.program);
      gl.uniformMatrix4fv(shadow.matrixLocation, false, shadow.matrix);
      for (let i = 0; i < casterCount; i += 1) {
        const mesh = shadow.casterMeshes[i];
        bindMesh(mesh);
        gl.uniformMatrix4fv(shadow.modelLocation, false, shadow.casterModels.subarray(i * 16, i * 16 + 16));
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, elements.canvas.width, elements.canvas.height);
      shadow.ready = true;
    }
    shadow.casterMeshes.length = 0;
  }

  // En equipos lentos se quitan las sombras para mantener la fluidez.
  function monitorFrameRate(now) {
    const delta = now - lastRenderAt;
    lastRenderAt = now;
    if (!shadow || now < 6000 || delta <= 0 || delta > 1000) return;
    slowFrameScore = Math.max(0, slowFrameScore + (delta > 38 ? delta / 38 : -1));
    if (slowFrameScore > 90) {
      gl.deleteFramebuffer(shadow.framebuffer);
      gl.deleteTexture(shadow.texture);
      shadow = null;
    }
  }

  function setMaterial(material) {
    currentMaterial = material;
    if (!recorder) gl.uniform1f(locations.material, material);
  }

  function compileShader(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || "No se pudo compilar el sombreado 3D.");
    }
    return shader;
  }

  function createMesh(vertices, normals, indices) {
    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    const normalBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(normals), gl.STATIC_DRAW);
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
    boundMesh = null;
    return { positionBuffer, normalBuffer, indexBuffer, count: indices.length, source: { vertices, normals, indices } };
  }

  function createBoxMesh() {
    const vertices = [];
    const normals = [];
    const indices = [];
    const faces = [
      [[0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5], [1, 0, 0]],
      [[-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5], [-0.5, -0.5, -0.5], [-1, 0, 0]],
      [[-0.5, 0.5, -0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [0, 1, 0]],
      [[-0.5, -0.5, 0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [0, -1, 0]],
      [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5], [0, 0, 1]],
      [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], [0, 0, -1]]
    ];
    faces.forEach((face, faceIndex) => {
      face.slice(0, 4).forEach(vertex => {
        vertices.push(...vertex);
        normals.push(...face[4]);
      });
      const start = faceIndex * 4;
      indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
    });
    return createMesh(vertices, normals, indices);
  }

  function createSphereMesh(rings, segments) {
    const vertices = [];
    const normals = [];
    const indices = [];
    for (let ring = 0; ring <= rings; ring += 1) {
      const theta = ring * Math.PI / rings;
      for (let segment = 0; segment <= segments; segment += 1) {
        const phi = segment * Math.PI * 2 / segments;
        const x = Math.sin(theta) * Math.cos(phi);
        const y = Math.cos(theta);
        const z = Math.sin(theta) * Math.sin(phi);
        vertices.push(x * 0.5, y * 0.5, z * 0.5);
        normals.push(x, y, z);
      }
    }
    for (let ring = 0; ring < rings; ring += 1) {
      for (let segment = 0; segment < segments; segment += 1) {
        const first = ring * (segments + 1) + segment;
        const second = first + segments + 1;
        indices.push(first, first + 1, second, second, first + 1, second + 1);
      }
    }
    return createMesh(vertices, normals, indices);
  }

  function createConeMesh(segments) {
    const vertices = [];
    const normals = [];
    const indices = [];
    for (let segment = 0; segment < segments; segment += 1) {
      const angleA = segment * Math.PI * 2 / segments;
      const angleB = (segment + 1) * Math.PI * 2 / segments;
      const ax = Math.cos(angleA) * 0.5;
      const az = Math.sin(angleA) * 0.5;
      const bx = Math.cos(angleB) * 0.5;
      const bz = Math.sin(angleB) * 0.5;
      const normal = [Math.cos((angleA + angleB) / 2) * 0.75, 0.5, Math.sin((angleA + angleB) / 2) * 0.75];
      const start = vertices.length / 3;
      vertices.push(ax, -0.5, az, bx, -0.5, bz, 0, 0.5, 0);
      normals.push(...normal, ...normal, ...normal);
      indices.push(start, start + 2, start + 1);
      const baseStart = vertices.length / 3;
      vertices.push(0, -0.5, 0, bx, -0.5, bz, ax, -0.5, az);
      normals.push(0, -1, 0, 0, -1, 0, 0, -1, 0);
      indices.push(baseStart, baseStart + 2, baseStart + 1);
    }
    return createMesh(vertices, normals, indices);
  }

  // Montaña de base circular (radio 0.5) y altura 1, con crestas irregulares.

  // Tejado de base cuadrada; ridge es la mitad del largo de la cumbrera.
  function createRoofMesh(ridge) {
    const a = [-0.5, -0.5, -0.5], b = [0.5, -0.5, -0.5], c = [0.5, -0.5, 0.5], d = [-0.5, -0.5, 0.5];
    const back = [0, 0.5, -ridge], front = [0, 0.5, ridge];
    const triangles = [[a, c, b], [a, d, c], [d, front, c], [b, back, a], [c, front, b], [front, back, b], [a, back, d], [back, front, d]];
    const vertices = [];
    const normals = [];
    const indices = [];
    triangles.forEach(points => {
      const [p, q, r] = points;
      let normal = cross([q[0] - p[0], q[1] - p[1], q[2] - p[2]], [r[0] - p[0], r[1] - p[1], r[2] - p[2]]);
      if (Math.hypot(...normal) < 0.0001) return;
      normal = normalize(normal);
      const center = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3 + 0.3, (p[2] + q[2] + r[2]) / 3];
      const outward = dot(normal, center) >= 0;
      const ordered = outward ? points : [p, r, q];
      if (!outward) normal = normal.map(n => -n);
      const start = vertices.length / 3;
      ordered.forEach(point => {
        vertices.push(...point);
        normals.push(...normal);
      });
      indices.push(start, start + 1, start + 2);
    });
    return createMesh(vertices, normals, indices);
  }

  // Cilindro vertical, o rueda con el eje en Z.
  function createCylinderMesh(segments, axisZ) {
    const vertices = [];
    const normals = [];
    const indices = [];
    const orient = ([px, py, pz]) => (axisZ ? [px, -pz, py] : [px, py, pz]);
    const add = (position, normal) => {
      vertices.push(...orient(position));
      normals.push(...orient(normal));
      return vertices.length / 3 - 1;
    };
    for (let segment = 0; segment < segments; segment += 1) {
      const from = segment * Math.PI * 2 / segments;
      const to = (segment + 1) * Math.PI * 2 / segments;
      const a = [Math.cos(from), 0, Math.sin(from)];
      const b = [Math.cos(to), 0, Math.sin(to)];
      const lowA = add([a[0] / 2, -0.5, a[2] / 2], a);
      const lowB = add([b[0] / 2, -0.5, b[2] / 2], b);
      const highA = add([a[0] / 2, 0.5, a[2] / 2], a);
      const highB = add([b[0] / 2, 0.5, b[2] / 2], b);
      indices.push(lowA, highA, lowB, highA, highB, lowB);
      [1, -1].forEach(side => {
        const center = add([0, side / 2, 0], [0, side, 0]);
        const first = add([a[0] / 2, side / 2, a[2] / 2], [0, side, 0]);
        const second = add([b[0] / 2, side / 2, b[2] / 2], [0, side, 0]);
        if (side > 0) indices.push(center, second, first);
        else indices.push(center, first, second);
      });
    }
    return createMesh(vertices, normals, indices);
  }

  // Une muchas piezas del mismo color en una sola malla para dibujarlas de una vez.
  function mergeParts(parts) {
    const vertices = [];
    const normals = [];
    const indices = [];
    parts.forEach(([mesh, x, y, z, sx, sy, sz, angle = 0]) => {
      const { vertices: v, normals: n, indices: idx } = mesh.source;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const start = vertices.length / 3;
      for (let i = 0; i < v.length; i += 3) {
        const px = v[i] * sx, pz = v[i + 2] * sz;
        vertices.push(px * c + pz * s + x, v[i + 1] * sy + y, -px * s + pz * c + z);
        const normal = normalize([n[i] / sx, n[i + 1] / sy, n[i + 2] / sz]);
        normals.push(normal[0] * c + normal[2] * s, normal[1], -normal[0] * s + normal[2] * c);
      }
      idx.forEach(i => indices.push(i + start));
    });
    return createMesh(vertices, normals, indices);
  }

  // Bosque, arbustos, flores y rocas decorativas fuera de las zonas de juego.
  function createScenery() {
    const leaf = createSphereMesh(6, 8);
    const pebble = createSphereMesh(4, 6);
    const buildGroup = (seed, zones) => {
      let value = seed;
      const random = () => {
        value = (value * 16807) % 2147483647;
        return value / 2147483647;
      };
      const layers = new Map();
      const add = (color, ...part) => {
        const key = color.join(",");
        if (!layers.has(key)) layers.set(key, { color, parts: [] });
        layers.get(key).parts.push(part);
      };
      zones.forEach(({ x0, x1, z0, z1, trees = 0, bushes = 0, flowers = 0, rocks = 0 }) => {
        const spot = () => [x0 + random() * (x1 - x0), z0 + random() * (z1 - z0)];
        for (let i = 0; i < trees; i += 1) {
          const [x, z] = spot();
          const s = 0.95 + random() * 0.65;
          const turn = random() * 3;
          add([0.42, 0.27, 0.16], meshes.cylinder, x, 0.45 * s, z, 0.26 * s, 1.1 * s, 0.26 * s);
          if (random() < 0.62) {
            add([0.13, 0.42, 0.24], meshes.pine, x, 1.2 * s, z, 1.7 * s, 1.3 * s, 1.7 * s, turn);
            add([0.17, 0.5, 0.27], meshes.pine, x, 1.95 * s, z, 1.3 * s, 1.15 * s, 1.3 * s, turn + 0.4);
            add([0.22, 0.58, 0.3], meshes.pine, x, 2.65 * s, z, 0.88 * s, 1.05 * s, 0.88 * s, turn + 0.8);
          } else {
            add([0.22, 0.54, 0.24], leaf, x, 1.55 * s, z, 1.5 * s, 1.35 * s, 1.5 * s, turn);
            add([0.32, 0.65, 0.28], leaf, x - 0.35 * s, 1.95 * s, z + 0.2 * s, 1.0 * s, 0.9 * s, 1.0 * s, turn);
          }
        }
        for (let i = 0; i < bushes; i += 1) {
          const [x, z] = spot();
          const s = 0.6 + random() * 0.5;
          add([0.32, 0.65, 0.28], leaf, x, 0.18 * s, z, 1.0 * s, 0.75 * s, 0.9 * s);
          add([0.22, 0.54, 0.24], leaf, x + 0.42 * s, 0.12 * s, z + 0.12 * s, 0.7 * s, 0.55 * s, 0.7 * s);
        }
        for (let i = 0; i < flowers; i += 1) {
          const [x, z] = spot();
          const petal = [[0.98, 0.82, 0.25], [0.96, 0.96, 0.98], [0.94, 0.45, 0.62], [0.62, 0.5, 0.9]][Math.floor(random() * 4)];
          for (let k = 0; k < 4; k += 1) {
            add(petal, pebble, x + (random() - 0.5) * 1.1, 0.06 + random() * 0.08, z + (random() - 0.5) * 1.1, 0.2, 0.14, 0.2);
          }
        }
        for (let i = 0; i < rocks; i += 1) {
          const [x, z] = spot();
          const s = 0.3 + random() * 0.4;
          add([0.6, 0.6, 0.58], pebble, x, 0, z, 1.1 * s, 0.75 * s, 0.9 * s, random() * 3);
        }
      });
      return [...layers.values()].map(layer => ({ color: layer.color, mesh: mergeParts(layer.parts) }));
    };
    return {
      north: buildGroup(41, [
        { x0: -52, x1: -36, z0: -25, z1: -20, trees: 13, bushes: 4 },
        { x0: -19, x1: -14.5, z0: -25, z1: -22, trees: 4, bushes: 2 },
        { x0: -7, x1: 14, z0: -24.5, z1: -21, trees: 15, bushes: 6, rocks: 4 },
        { x0: 26, x1: 64, z0: -25, z1: -20.5, trees: 26, bushes: 8, rocks: 5 }
      ]),
      fixed: buildGroup(97, [
        { x0: -52, x1: -36, z0: 18, z1: 38, trees: 20, bushes: 8, flowers: 14, rocks: 4 },
        { x0: -48, x1: -36, z0: -13, z1: 15, trees: 7, bushes: 6, flowers: 9 },
        { x0: -31, x1: -17, z0: 31, z1: 38.5, trees: 5, bushes: 5, flowers: 12, rocks: 3 },
        { x0: 22, x1: 70, z0: 36, z1: 39.5, bushes: 9, flowers: 22, rocks: 4 },
        { x0: 74, x1: 88, z0: -17, z1: 38, trees: 34, bushes: 12 },
        { x0: -13.2, x1: -12.7, z0: -11, z1: -1.8, rocks: 5 },
        { x0: -9.2, x1: -8.7, z0: -11, z1: -1.8, rocks: 5, flowers: 3 },
        { x0: -9.2, x1: -8.5, z0: 2.8, z1: 13.5, rocks: 6, flowers: 4 },
        { x0: -13.2, x1: -12.7, z0: 19, z1: 40, rocks: 9 },
        { x0: 16.2, x1: 19.8, z0: 3.5, z1: 13.8, bushes: 4, flowers: 9 },
        { x0: 16.2, x1: 19.8, z0: -14.5, z1: -7, bushes: 4, flowers: 9 }
      ])
    };
  }

  function multiplyMatrices(a, b) {
    const out = new Float32Array(16);
    for (let column = 0; column < 4; column += 1) {
      for (let row = 0; row < 4; row += 1) {
        out[column * 4 + row] =
          a[row] * b[column * 4] +
          a[4 + row] * b[column * 4 + 1] +
          a[8 + row] * b[column * 4 + 2] +
          a[12 + row] * b[column * 4 + 3];
      }
    }
    return out;
  }

  function perspectiveMatrix(fieldOfView, aspect, near, far) {
    const f = 1 / Math.tan(fieldOfView / 2);
    const out = new Float32Array(16);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[14] = 2 * far * near / (near - far);
    return out;
  }

  function normalize(vector) {
    const length = Math.hypot(vector[0], vector[1], vector[2]) || 1;
    return [vector[0] / length, vector[1] / length, vector[2] / length];
  }

  function cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function lookAtMatrix(eye, center) {
    const zAxis = normalize([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
    const xAxis = normalize(cross([0, 1, 0], zAxis));
    const yAxis = cross(zAxis, xAxis);
    const out = new Float32Array(16);
    out[0] = xAxis[0]; out[1] = yAxis[0]; out[2] = zAxis[0]; out[3] = 0;
    out[4] = xAxis[1]; out[5] = yAxis[1]; out[6] = zAxis[1]; out[7] = 0;
    out[8] = xAxis[2]; out[9] = yAxis[2]; out[10] = zAxis[2]; out[11] = 0;
    out[12] = -dot(xAxis, eye);
    out[13] = -dot(yAxis, eye);
    out[14] = -dot(zAxis, eye);
    out[15] = 1;
    return out;
  }

  function modelMatrix(x, y, z, sx, sy, sz, angle) {
    const cosine = Math.cos(angle || 0);
    const sine = Math.sin(angle || 0);
    return new Float32Array([
      cosine * sx, 0, -sine * sx, 0,
      0, sy, 0, 0,
      sine * sz, 0, cosine * sz, 0,
      x, y, z, 1
    ]);
  }

  function bindMesh(mesh) {
    if (boundMesh === mesh) return;
    boundMesh = mesh;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.positionBuffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.normalBuffer);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indexBuffer);
  }

  let groundLift = 0;

  // En el mapa, las bolitas (flores, ojos, frutos) se ven tan pequeñas que basta una esfera sencilla
  const lighter = (mesh, sx, sy, sz) => (mesh === meshes.sphere && !interiorKind && Math.max(sx, sy, sz) < 0.36 ? meshes.bead : mesh);

  function drawMesh(mesh, x, y, z, sx, sy, sz, color, angle) {
    if (!gl || !mesh) return;
    mesh = lighter(mesh, sx, sy, sz);
    if (recorder) {
      recorder.push({ part: [mesh, x, y, z, sx, sy, sz, angle || 0], color, material: currentMaterial, tall: y + sy * 0.5 > 0.14 });
      return;
    }
    drawModel(mesh, writeModelMatrix(x, y + groundLift, z, sx, sy, sz, angle || 0), color, y + sy * 0.5 > 0.14);
  }

  function drawModel(mesh, model, color, tall) {
    bindMesh(mesh);
    gl.uniformMatrix4fv(locations.model, false, model);
    gl.uniform3fv(locations.color, color);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    // Los objetos planos pegados al suelo no proyectan sombra.
    const casts = currentMaterial === MAT.plain || currentMaterial >= MAT.roof;
    if (shadow && casts && tall && !shadowless && shadow.casterMeshes.length < MAX_SHADOW_CASTERS) {
      shadow.casterModels.set(model, shadow.casterMeshes.length * 16);
      shadow.casterMeshes.push(mesh);
    }
  }

  // Dibuja algo fijo. La primera vez une sus piezas por color; después cuesta muy poco.
  function drawBaked(key, x, z, build, angle = 0, scale = 1) {
    let layers = bakedModels.get(key);
    const previous = currentMaterial;
    if (!layers) {
      recorder = [];
      currentMaterial = MAT.plain;
      const parts = recorder;
      try {
        build();
      } finally {
        recorder = null;
      }
      const groups = new Map();
      parts.forEach(({ part, color, material, tall }) => {
        const base = `${color.join(",")}|${material}|${tall}`;
        let group = groups.get(base);
        const size = part[0].source.vertices.length / 3;
        if (!group || group.size + size > 60000) {
          if (group) groups.set(`${base}|${groups.size}`, group);
          group = { color, material, tall, size: 0, parts: [] };
          groups.set(base, group);
        }
        group.size += size;
        group.parts.push(part);
      });
      layers = [...groups.values()].map(group => {
        const mesh = mergeParts(group.parts);
        mesh.source = null;
        return { mesh, color: group.color, material: group.material, tall: group.tall };
      });
      bakedModels.set(key, layers);
    }
    layers.forEach(layer => {
      setMaterial(layer.material);
      drawModel(layer.mesh, writeModelMatrix(x, groundLift, z, scale, scale, scale, angle), layer.color, layer.tall);
    });
    setMaterial(previous);
  }

  const SIGN_CELLS = {
    bakery: 0, restaurant: 1, clothing: 2, florist: 3,
    burger: 4, hotel: 5, library: 6, helipad: 7,
    hen: 8, cow: 9, sheep: 10, market: 11,
    train: 12, mine: 13, mill: 14,
    school: 15, hospital: 16, fire: 17, townhall: 18, cinema: 19
  };

  // Dibuja todos los letreros en una sola textura de 5 x 5 casillas.
  function createSignTexture() {
    const size = window.matchMedia("(pointer: coarse)").matches ? 1024 : 2048;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const ellipse = (x, y, rx, ry, color, turn = 0) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2);
      ctx.fill();
    };
    const rect = (x, y, w, h, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    const shape = (color, points) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    };
    const line = (color, width, points) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    };
    const face = (skin, muzzle) => {
      ellipse(50, 42, 19, 23, skin);
      ellipse(50, 55, 14, 10, muzzle);
      [43, 57].forEach(x => ellipse(x, 38, 2.8, 3.6, "#1d1a18"));
      [45, 55].forEach(x => ellipse(x, 55, 1.8, 2.4, "#6b4038"));
    };
    const signs = {
      bakery: ["PANADERÍA", "#b4532a", () => {
        ellipse(50, 66, 34, 5, "#f3e3c8");
        rect(22, 47, 56, 18, "#f6c98b");
        rect(22, 53, 56, 4, "#e2557a");
        rect(30, 31, 40, 17, "#fbe3bd");
        rect(22, 45, 56, 5, "#fff6ec");
        rect(30, 29, 40, 5, "#ff9bb5");
        [26, 34, 42, 50, 58, 66, 74].forEach(x => ellipse(x, 50, 4, 4.5, "#fff6ec"));
        [34, 42, 50, 58, 66].forEach(x => ellipse(x, 34, 4, 4.5, "#ff9bb5"));
        ellipse(50, 23, 6, 6, "#d7263d");
        line("#4d8a3a", 1.8, [[50, 18], [54, 11]]);
      }],
      restaurant: ["RESTAURANTE", "#9c2f26", () => {
        ellipse(50, 42, 23, 23, "#ffffff");
        ellipse(50, 42, 16, 16, "#f1e7da");
        ellipse(46, 43, 8, 6, "#d9622b", 0.4);
        ellipse(56, 39, 5, 5, "#5fa845");
        ellipse(54, 48, 4, 4, "#e53b34");
        line("#ffe9b8", 3.4, [[17, 34], [17, 66]]);
        [12.5, 17, 21.5].forEach(x => line("#ffe9b8", 2, [[x, 18], [x, 31]]));
        line("#ffe9b8", 2.4, [[12.5, 32], [21.5, 32]]);
        line("#ffe9b8", 3.4, [[83, 40], [83, 66]]);
        ellipse(83, 29, 4.4, 12, "#ffe9b8");
      }],
      clothing: ["MODA", "#5d3b8c", () => {
        shape("#ffd166", [[36, 20], [20, 31], [27, 43], [34, 39], [34, 67], [66, 67], [66, 39], [73, 43], [80, 31], [64, 20]]);
        ellipse(50, 20, 10, 7, "#5d3b8c");
        [46, 54].forEach(y => rect(34, y, 32, 4, "#ef476f"));
        line("#ffffff", 2, [[50, 9], [50, 13]]);
      }],
      florist: ["FLORISTERÍA", "#2f7d4f", () => {
        line("#a6e08a", 4, [[50, 44], [50, 73]]);
        ellipse(41, 64, 9, 4, "#a6e08a", 0.5);
        ellipse(59, 60, 9, 4, "#a6e08a", -0.5);
        for (let i = 0; i < 8; i += 1) {
          const angle = i * Math.PI / 4;
          ellipse(50 + Math.cos(angle) * 15, 35 + Math.sin(angle) * 15, 11, 7, i % 2 ? "#ff7aa8" : "#ff9dc0", angle);
        }
        ellipse(50, 35, 8.5, 8.5, "#ffd23f");
      }],
      burger: ["BURGER", "#d1342c", () => {
        ctx.fillStyle = "#f0a23e";
        ctx.beginPath();
        ctx.ellipse(50, 38, 28, 22, 0, Math.PI, 0);
        ctx.fill();
        [[38, 27], [50, 22], [62, 27], [45, 32], [57, 32]].forEach(([x, y]) => ellipse(x, y, 2, 1.3, "#fff1cc"));
        line("#63b548", 6, [[24, 43], [34, 40], [44, 44], [54, 40], [64, 44], [76, 41]]);
        rect(23, 46, 54, 8, "#6b3a20");
        shape("#ffd23f", [[25, 45], [75, 45], [60, 53], [52, 46]]);
        rect(24, 56, 52, 9, "#f0a23e");
      }],
      hotel: ["HOTEL", "#1d5f63", () => {
        [32, 50, 68].forEach(x => {
          const star = [];
          for (let i = 0; i < 10; i += 1) {
            const radius = i % 2 ? 3 : 7;
            const angle = i * Math.PI / 5 - Math.PI / 2;
            star.push([x + Math.cos(angle) * radius, 19 + Math.sin(angle) * radius]);
          }
          shape("#ffd23f", star);
        });
        rect(20, 34, 5, 34, "#ffe9c9");
        rect(75, 48, 5, 20, "#ffe9c9");
        rect(24, 52, 52, 9, "#ffffff");
        ellipse(35, 48, 9, 5, "#ffffff");
        rect(44, 45, 32, 11, "#ff8c61");
      }],
      library: ["BIBLIOTECA", "#33507c", () => {
        shape("#e0b35a", [[17, 28], [50, 35], [83, 28], [83, 65], [50, 71], [17, 65]]);
        shape("#fffaf0", [[20, 24], [49, 32], [49, 67], [20, 60]]);
        shape("#f3ead8", [[80, 24], [51, 32], [51, 67], [80, 60]]);
        [34, 41, 48].forEach(y => {
          line("#9aa7ba", 1.6, [[25, y], [44, y + 5]]);
          line("#9aa7ba", 1.6, [[75, y], [56, y + 5]]);
        });
      }],
      helipad: ["HELIPUERTO", "#2b3f57", () => {
        ellipse(50, 42, 27, 27, "#ffd23f");
        ellipse(50, 42, 22, 22, "#2b3f57");
        rect(38, 28, 6, 28, "#ffffff");
        rect(56, 28, 6, 28, "#ffffff");
        rect(42, 39, 16, 6, "#ffffff");
      }],
      hen: ["GALLINAS", "#c9792b", () => {
        ellipse(46, 48, 22, 17, "#fffaf0");
        shape("#fffaf0", [[28, 44], [15, 24], [38, 36]]);
        ellipse(65, 31, 10, 11, "#fffaf0");
        [59, 65, 71].forEach(x => ellipse(x, 19, 3.6, 4.6, "#d7263d"));
        shape("#f4a024", [[74, 29], [84, 33], [74, 36]]);
        ellipse(74, 41, 2.8, 4.4, "#d7263d");
        ellipse(67, 29, 1.9, 2.3, "#1d1a18");
        ellipse(43, 49, 11, 7, "#ecdcbf");
        [42, 51].forEach(x => line("#f4a024", 2.6, [[x, 64], [x, 72]]));
      }],
      cow: ["VACAS", "#3f7d3a", () => {
        ellipse(26, 32, 10, 5.5, "#3a302c", 0.4);
        ellipse(74, 32, 10, 5.5, "#3a302c", -0.4);
        [[36, 1], [64, -1]].forEach(([x, d]) => shape("#f2e2b8", [[x - 4, 23], [x + 4, 23], [x - d * 5, 10]]));
        face("#ffffff", "#f3a9a4");
        ellipse(41, 35, 7, 10, "#3a302c", 0.3);
        ellipse(42, 38, 2.4, 3, "#ffffff");
        ellipse(42, 38, 1.4, 2, "#1d1a18");
      }],
      sheep: ["OVEJAS", "#3d78a8", () => {
        for (let i = 0; i < 11; i += 1) {
          const angle = i * Math.PI * 2 / 11;
          ellipse(50 + Math.cos(angle) * 21, 40 + Math.sin(angle) * 19, 10, 10, "#ffffff");
        }
        ellipse(50, 40, 21, 19, "#ffffff");
        ellipse(32, 41, 8, 4, "#4a403c", 0.4);
        ellipse(68, 41, 8, 4, "#4a403c", -0.4);
        ellipse(50, 45, 13, 17, "#4a403c");
        ellipse(50, 28, 13, 8, "#ffffff");
        [45, 55].forEach(x => {
          ellipse(x, 42, 3, 3.6, "#ffffff");
          ellipse(x, 42.6, 1.6, 2.2, "#1d1a18");
        });
        ellipse(50, 55, 4, 2.4, "#e59a96");
      }],
      market: ["MERCADO", "#b8322c", () => {
        ellipse(36, 38, 11, 11, "#e53b34");
        ellipse(52, 33, 12, 12, "#f59a23");
        ellipse(66, 39, 10, 10, "#7bbf4a");
        line("#4d8a3a", 2.4, [[52, 22], [57, 14]]);
        shape("#d9a55b", [[18, 44], [82, 44], [74, 70], [26, 70]]);
        [51, 58, 65].forEach(y => line("#a9743a", 2, [[22, y], [78, y]]));
      }],
      train: ["ESTACIÓN", "#7a2a22", () => {
        rect(24, 34, 36, 22, "#3d8ad8");
        rect(56, 20, 20, 36, "#2d6cb3");
        rect(60, 25, 12, 12, "#d9f1ff");
        rect(29, 20, 8, 15, "#2b2f36");
        rect(53, 16, 26, 5, "#f2b632");
        [33, 49, 67].forEach(x => {
          ellipse(x, 60, 8, 8, "#2b2f36");
          ellipse(x, 60, 3.4, 3.4, "#f2b632");
        });
        ellipse(32, 14, 5, 4, "#ffffff");
        ellipse(41, 10, 6, 5, "#ffffff");
      }],
      mill: ["PIENSO", "#4d6b2f", () => {
        shape("#e8cf9c", [[30, 26], [70, 26], [77, 68], [23, 68]]);
        shape("#f4e2b8", [[33, 14], [67, 14], [62, 27], [38, 27]]);
        rect(35, 24, 30, 5, "#a4552f");
        line("#7a9a3c", 2.6, [[50, 64], [50, 38]]);
        [40, 47, 54].forEach(y => {
          ellipse(44, y, 6, 3, "#e0a526", 0.6);
          ellipse(56, y, 6, 3, "#e0a526", -0.6);
        });
        ellipse(50, 35, 3.4, 6, "#e0a526");
      }],
      school: ["COLEGIO", "#c2722a", () => {
        shape("#2f5d43", [[18, 16], [82, 16], [82, 58], [18, 58]]);
        ctx.strokeStyle = "#f4dcae"; ctx.lineWidth = 4; ctx.strokeRect(18, 16, 64, 42);
        ctx.fillStyle = "#ffffff"; ctx.font = "900 21px 'Trebuchet MS', Arial"; ctx.textAlign = "center"; ctx.fillText("ABC", 50, 44);
        ellipse(70, 62, 8, 8, "#e23d3d"); line("#4d8a3a", 2.4, [[70, 55], [73, 49]]);
        shape("#ffd23f", [[22, 62], [48, 62], [54, 65], [48, 68], [22, 68]]);
      }],
      hospital: ["HOSPITAL", "#2b7fae", () => {
        ellipse(50, 41, 28, 28, "#ffffff");
        rect(43, 21, 14, 40, "#e0383e");
        rect(30, 34, 40, 14, "#e0383e");
      }],
      fire: ["BOMBEROS", "#a8231f", () => {
        rect(16, 32, 68, 24, "#ef4136"); rect(62, 22, 22, 34, "#ef4136"); rect(67, 26, 13, 12, "#d9f1ff");
        rect(16, 44, 68, 4, "#fff3d6"); line("#f2f2f2", 3, [[18, 26], [58, 26]]); line("#f2f2f2", 3, [[18, 20], [58, 20]]);
        [24, 34, 44, 54].forEach(x => line("#f2f2f2", 2.4, [[x, 20], [x, 26]]));
        rect(70, 16, 8, 6, "#58b7ff");
        [30, 70].forEach(x => { ellipse(x, 58, 9, 9, "#23262d"); ellipse(x, 58, 4, 4, "#d5dade"); });
      }],
      townhall: ["AYUNTAMIENTO", "#5a3f86", () => {
        shape("#ffe9b8", [[50, 12], [82, 32], [18, 32]]);
        rect(20, 34, 60, 5, "#ffe9b8");
        [24, 37, 56, 69].forEach(x => rect(x, 40, 7, 20, "#fff8e6"));
        rect(18, 61, 64, 7, "#ffe9b8");
        ellipse(50, 25, 4.4, 4.4, "#5a3f86");
      }],
      cinema: ["CINE", "#23233a", () => {
        rect(20, 34, 60, 34, "#f7f3ea");
        ctx.save(); ctx.translate(20, 32); ctx.rotate(-0.16); rect(0, -11, 61, 11, "#f7f3ea");
        [4, 20, 36, 52].forEach(x => shape("#23233a", [[x, -11], [x + 8, -11], [x + 3, 0], [x - 5, 0]])); ctx.restore();
        shape("#e23d3d", [[43, 40], [43, 62], [62, 51]]);
      }],
      mine: ["MINA", "#4b4038", () => {
        line("#c08a4e", 6, [[34, 68], [62, 26]]);
        ctx.strokeStyle = "#dfe5ea";
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.arc(45, 50, 34, -1.45, -0.15);
        ctx.stroke();
        shape("#ffd23f", [[62, 58], [70, 52], [79, 58], [76, 69], [65, 69]]);
        shape("#6fd3ef", [[18, 58], [25, 50], [32, 57], [25, 70]]);
      }]
    };
    const cell = size / 5;
    Object.entries(signs).forEach(([key, [name, color, drawLogo]]) => {
      const index = SIGN_CELLS[key];
      ctx.save();
      ctx.translate((index % 5) * cell, Math.floor(index / 5) * cell);
      ctx.scale(cell / 100, cell / 100);
      rect(0, 0, 100, 100, "#fff3d6");
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(18, 5);
      ctx.arcTo(95, 5, 95, 95, 12);
      ctx.arcTo(95, 95, 5, 95, 12);
      ctx.arcTo(5, 95, 5, 5, 12);
      ctx.arcTo(5, 5, 95, 5, 12);
      ctx.closePath();
      ctx.fill();
      drawLogo();
      ctx.fillStyle = "#fff8e6";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "900 15px 'Trebuchet MS', Arial, sans-serif";
      const scale = Math.min(1.15, 82 / ctx.measureText(name).width);
      ctx.translate(50, 84);
      ctx.scale(scale, Math.min(1.15, scale * 1.25));
      ctx.fillText(name, 0, 0);
      ctx.restore();
    });
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  function drawSign(key, x, y, z, size, angle = -0.2, post = false) {
    const index = SIGN_CELLS[key];
    if (post) {
      drawMesh(meshes.cylinder, x, y / 2, z, 0.13, y, 0.13, [0.45, 0.28, 0.17]);
      drawSphere(x, y + size / 2 + 0.06, z, 0.18, 0.18, 0.18, [0.96, 0.8, 0.35]);
    }
    setMaterial(MAT.sign);
    gl.uniform3f(locations.sign, index % 5, 4 - Math.floor(index / 5), nightLights ? 0.85 : 0);
    drawBox(x + Math.sin(angle) * 0.09, y, z + Math.cos(angle) * 0.09, size, size, 0.1, [1, 1, 1], angle);
    setMaterial(MAT.plain);
  }

  function drawSmoke(x, y, z, now, amount = 4, scale = 1) {
    setMaterial(MAT.cloud);
    for (let i = 0; i < amount; i += 1) {
      const life = (now / 3200 + i / amount) % 1;
      const size = (0.22 + life * 0.5) * (1 - Math.pow(life, 5)) * scale;
      drawSphere(x + (Math.sin(life * 5 + i) * 0.16 + life * 0.35) * scale, y + life * 1.9 * scale, z, size, size * 0.9, size, [0.93, 0.93, 0.95]);
    }
    setMaterial(MAT.plain);
  }

  // Piezas de un animal: x local hacia delante, con cabeceo opcional.
  function createCreature(x, z, yaw, scale = 1) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const part = (mesh, lx, ly, lz, sx, sh, sz, color, pitch = 0) => {
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      const m = pitchedMatrix;
      const wx = sx * scale, wh = sh * scale, wz = sz * scale;
      m[0] = wx * cp * cy; m[1] = wx * sp; m[2] = -wx * cp * sy; m[3] = 0;
      m[4] = -wh * sp * cy; m[5] = wh * cp; m[6] = wh * sp * sy; m[7] = 0;
      m[8] = wz * sy; m[9] = 0; m[10] = wz * cy; m[11] = 0;
      m[12] = x + (lx * cy + lz * sy) * scale;
      m[13] = ly * scale;
      m[14] = z + (-lx * sy + lz * cy) * scale;
      m[15] = 1;
      drawModel(lighter(mesh, wx, wh, wz), m, color, true);
    };
    const limb = (x0, y0, x1, y1, lz, width, color) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      part(meshes.cylinder, (x0 + x1) / 2, (y0 + y1) / 2, lz, width, Math.hypot(dx, dy), width, color, Math.atan2(-dx, dy));
    };
    return { part, limb };
  }

  // Comportamiento: girarse, caminar a otro punto y pararse a comer.
  function animalPose(id, now, period, rangeX, rangeZ) {
    const random = (a, b) => {
      const value = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
      return value - Math.floor(value);
    };
    const smooth = value => {
      const t = Math.max(0, Math.min(1, value));
      return t * t * (3 - 2 * t);
    };
    const time = now / 1000 / period + random(id, 1) * 40 + 2;
    const step = Math.floor(time);
    const f = time - step;
    const point = k => [(random(id, k) - 0.5) * 2 * rangeX, (random(id + 0.5, k) - 0.5) * 2 * rangeZ];
    const heading = (from, to) => Math.atan2(-(to[1] - from[1]), to[0] - from[0]);
    const a = point(step);
    const b = point(step + 1);
    const previous = heading(point(step - 1), a);
    let turn = heading(a, b) - previous;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    const progress = smooth((f - 0.1) / 0.36);
    return {
      x: a[0] + (b[0] - a[0]) * progress,
      z: a[1] + (b[1] - a[1]) * progress,
      angle: previous + turn * smooth(f / 0.14),
      walk: f > 0.02 && f < 0.46 ? Math.sin(Math.PI * (f - 0.02) / 0.44) : 0,
      graze: smooth((f - 0.52) / 0.07) * (1 - smooth((f - 0.92) / 0.07))
    };
  }

  // Pieza que gira alrededor de un eje horizontal, como un aspa.
  function drawRolled(mesh, x, y, z, sx, sy, sz, color, roll, offset = 0) {
    const c = Math.cos(roll);
    const s = Math.sin(roll);
    drawModel(mesh, new Float32Array([
      c * sx, s * sx, 0, 0,
      -s * sy, c * sy, 0, 0,
      0, 0, sz, 0,
      x - s * offset, y + c * offset, z, 1
    ]), color, true);
  }

  function drawGlass(x, y, z, sx, sy, sz) {
    if (nightLights) {
      setMaterial(MAT.glow);
      drawBox(x, y, z, sx, sy, sz, [1, 0.84, 0.46]);
      setMaterial(MAT.plain);
    } else {
      drawBox(x, y, z, sx, sy, sz, [0.5, 0.77, 0.88]);
    }
  }

  function drawWindow(x, y, z, width, height, side, frame = [0.98, 0.97, 0.93]) {
    if (side === "west") {
      drawBox(x, y, z, 0.1, height + 0.16, width + 0.16, frame);
      drawGlass(x - 0.04, y, z, 0.08, height, width);
      drawBox(x - 0.07, y, z, 0.05, height, 0.05, frame);
      drawBox(x - 0.09, y - height / 2 - 0.09, z, 0.2, 0.07, width + 0.26, frame);
    } else {
      drawBox(x, y, z, width + 0.16, height + 0.16, 0.1, frame);
      drawGlass(x, y, z + 0.04, width, height, 0.08);
      drawBox(x, y, z + 0.07, 0.05, height, 0.05, frame);
      drawBox(x, y - height / 2 - 0.09, z + 0.09, width + 0.26, 0.07, 0.2, frame);
    }
  }

  // Cuerpo común de los edificios: zócalo, paredes, alero, tejado y chimenea.
  function drawBuildingShell(x, z, width, height, depth, wall, roof, roofHeight, roofMesh = meshes.hipRoof, chimney = true) {
    drawBox(x, 0.08, z, width + 0.16, 0.34, depth + 0.16, [0.62, 0.59, 0.55]);
    setMaterial(MAT.wall);
    drawBox(x, height / 2, z, width, height, depth, wall);
    setMaterial(MAT.plain);
    drawBox(x, height + 0.02, z, width + 0.42, 0.1, depth + 0.42, [0.97, 0.95, 0.9]);
    if (chimney) {
      drawBox(x + width * 0.24, height + roofHeight * 0.72, z - depth * 0.2, 0.36, roofHeight * 0.95, 0.36, [0.66, 0.38, 0.3]);
      drawBox(x + width * 0.24, height + roofHeight * 1.2, z - depth * 0.2, 0.46, 0.09, 0.46, [0.5, 0.3, 0.25]);
    }
    setMaterial(MAT.roof);
    drawMesh(roofMesh, x, height + 0.07 + roofHeight / 2, z, width + 0.6, roofHeight, depth + 0.6, roof);
    setMaterial(MAT.plain);
  }

  function drawDoor(x, z, color, height = 1.1) {
    drawBox(x, height / 2 + 0.1, z, 0.1, height + 0.14, 0.78, [0.98, 0.97, 0.93]);
    drawBox(x - 0.04, height / 2 + 0.08, z, 0.1, height, 0.62, color);
    drawSphere(x - 0.11, height / 2 + 0.06, z + 0.2, 0.08, 0.08, 0.08, [0.96, 0.8, 0.3]);
    drawBox(x - 0.3, 0.05, z, 0.5, 0.14, 0.95, [0.72, 0.69, 0.64]);
  }

  // Toldo de rayas sobre la fachada de las tiendas
  function drawAwning(x, y, z, length, color) {
    const stripes = 7;
    const width = length / stripes;
    for (let i = 0; i < stripes; i += 1) {
      const stripeZ = z - length / 2 + width * (i + 0.5);
      const stripe = i % 2 ? [0.99, 0.97, 0.93] : color;
      drawBox(x, y, stripeZ, 0.72, 0.09, width, stripe);
      drawBox(x - 0.36, y - 0.1, stripeZ, 0.06, 0.2, width, stripe);
    }
  }

  function drawFlowerBox(x, y, z, length, side) {
    const west = side === "west";
    drawBox(x, y, z, west ? 0.24 : length, 0.17, west ? length : 0.24, [0.55, 0.34, 0.2]);
    [[0.92, 0.28, 0.4], [0.99, 0.82, 0.25], [0.95, 0.55, 0.75]].forEach((color, i) => {
      const offset = (i - 1) * length * 0.32;
      drawSphere(x + (west ? 0 : offset), y + 0.15, z + (west ? offset : 0), 0.24, 0.22, 0.24, color);
    });
  }

  // Persona con cara, pelo y brazos; mira hacia el ángulo indicado.
  function drawPerson(x, z, angle, look, stride = 0, wave = 0) {
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const part = (mesh, lx, ly, lz, sx, sy, sz, color) => {
      drawMesh(mesh, x + lx * cosine + lz * sine, ly, z - lx * sine + lz * cosine, sx, sy, sz, color, angle);
    };
    const skin = look.skin || [0.95, 0.74, 0.57];
    const swing = stride * 0.18;
    const bob = Math.abs(stride) * 0.04 + (look.bob || 0);
    [-1, 1].forEach(side => {
      const step = swing * side;
      part(meshes.cylinder, side * 0.14, 0.28, step, 0.2, 0.5, 0.2, look.pants);
      part(meshes.sphere, side * 0.14, 0.07, step + 0.06, 0.2, 0.16, 0.34, [0.3, 0.2, 0.15]);
      const raised = side < 0 ? wave : 0;
      part(meshes.cylinder, side * 0.33, 0.87 + bob + raised, -step * 0.9, 0.15, 0.48, 0.15, look.shirt);
      part(meshes.sphere, side * 0.33, 0.61 + bob + raised * 1.6, -step, 0.16, 0.16, 0.16, skin);
    });
    part(meshes.cylinder, 0, 0.84 + bob, 0, 0.52, 0.66, 0.36, look.shirt);
    part(meshes.sphere, 0, 1.15 + bob, 0, 0.54, 0.24, 0.37, look.shirt);
    if (look.apron) part(meshes.box, 0, 0.76 + bob, 0.17, 0.34, 0.5, 0.05, look.apron);
    part(meshes.sphere, 0, 1.45 + bob, 0, 0.47, 0.5, 0.45, skin);
    part(meshes.sphere, 0, 1.53 + bob, -0.06, 0.51, 0.46, 0.44, look.hair);
    part(meshes.sphere, -0.1, 1.47 + bob, 0.2, 0.07, 0.09, 0.06, [0.13, 0.11, 0.1]);
    part(meshes.sphere, 0.1, 1.47 + bob, 0.2, 0.07, 0.09, 0.06, [0.13, 0.11, 0.1]);
    part(meshes.sphere, 0, 1.4 + bob, 0.23, 0.07, 0.07, 0.07, [0.9, 0.6, 0.45]);
    if (look.hat) {
      part(meshes.cylinder, 0, 1.68 + bob, 0, 0.62, 0.06, 0.62, look.hat);
      part(meshes.cylinder, 0, 1.79 + bob, 0, 0.4, 0.2, 0.4, look.hat);
    }
  }

  function drawShadow(x, z, rx, rz) {
    if (shadow) return;
    drawMesh(meshes.sphere, x + 0.18, -0.07, z - 0.12, rx, 0.03, rz, [0.19, 0.36, 0.17]);
  }

  function drawBox(x, y, z, sx, sy, sz, color, angle) {
    drawMesh(meshes.box, x, y, z, sx, sy, sz, color, angle);
  }

  function drawSphere(x, y, z, sx, sy, sz, color) {
    drawMesh(meshes.sphere, x, y, z, sx, sy, sz, color);
  }

  function drawCone(x, y, z, sx, sy, sz, color) {
    drawMesh(meshes.cone, x, y, z, sx, sy, sz, color);
  }

  function drawTree(x, z, size) {
    drawShadow(x, z, 1.35 * size, 1.15 * size);
    const turn = x * 0.7 + z;
    drawMesh(meshes.cylinder, x, 0.55 * size, z, 0.3 * size, 1.2 * size, 0.3 * size, [0.43, 0.27, 0.14]);
    drawSphere(x, 1.5 * size, z, 1.45 * size, 1.25 * size, 1.4 * size, [0.2, 0.55, 0.24]);
    [[0, 0.95, 0.44], [2.1, 0.88, 0.46], [4.2, 0.92, 0.42]].forEach(([offset, scale, distance], i) => {
      const angle = turn + offset;
      drawSphere(x + Math.cos(angle) * distance * size, (1.4 + i * 0.16) * size, z + Math.sin(angle) * distance * size,
        scale * size, scale * 0.88 * size, scale * size, i % 2 ? [0.25, 0.62, 0.26] : [0.29, 0.67, 0.28]);
    });
    drawSphere(x - 0.12 * size, 2.05 * size, z + 0.1 * size, 0.9 * size, 0.72 * size, 0.86 * size, [0.36, 0.73, 0.32]);
  }

  function drawChicken(x, z, pose, id, now) {
    const { part, limb } = createCreature(x, z, pose.angle, 0.92);
    const feathers = [[0.98, 0.96, 0.9], [0.76, 0.44, 0.24], [0.93, 0.8, 0.58]][id % 3];
    const wing = [[0.9, 0.86, 0.76], [0.56, 0.3, 0.17], [0.8, 0.62, 0.38]][id % 3];
    const step = Math.sin(now / 85 + id) * pose.walk;
    const peck = pose.graze * (0.35 + 0.65 * Math.abs(Math.sin(now / 170 + id * 2)));
    const flap = Math.max(0, Math.sin(now / 1900 + id * 1.7) - 0.93) * 14 * Math.abs(Math.sin(now / 55));
    [-1, 1].forEach(side => {
      limb(0, 0.3, step * side * 0.1, 0.04, side * 0.1, 0.045, [0.95, 0.62, 0.18]);
      part(meshes.box, step * side * 0.1 + 0.04, 0.03, side * 0.1, 0.17, 0.03, 0.11, [0.95, 0.62, 0.18]);
    });
    setMaterial(MAT.wool);
    part(meshes.sphere, 0, 0.45, 0, 0.62, 0.46, 0.44, feathers, 0.18 - peck * 0.35);
    part(meshes.sphere, 0.17, 0.46, 0, 0.34, 0.4, 0.36, feathers);
    [-0.3, 0, 0.3].forEach((spread, i) => {
      part(meshes.sphere, -0.32, 0.62 + (i === 1 ? 0.05 : 0), spread * 0.3, 0.14, 0.4, 0.1, wing, 0.62);
    });
    [-1, 1].forEach(side => part(meshes.sphere, -0.03, 0.48 + flap * 0.12, side * (0.21 + flap * 0.1), 0.42, 0.28, 0.09 + flap * 0.16, wing, 0.12));
    const hx = 0.3 + peck * 0.12;
    const hy = 0.84 - peck * 0.62;
    limb(0.18, 0.52, hx, hy, 0, 0.17, feathers);
    part(meshes.sphere, hx, hy, 0, 0.23, 0.23, 0.21, feathers);
    setMaterial(MAT.plain);
    part(meshes.pine, hx + 0.15, hy - 0.02, 0, 0.09, 0.15, 0.09, [0.97, 0.66, 0.16], -Math.PI / 2 - peck * 0.7);
    [[-0.07, 0.1], [0, 0.13], [0.07, 0.11]].forEach(([dx, dy]) => part(meshes.sphere, hx + dx, hy + dy, 0, 0.09, 0.11, 0.05, [0.87, 0.16, 0.15]));
    part(meshes.sphere, hx + 0.1, hy - 0.11, 0, 0.06, 0.1, 0.05, [0.87, 0.16, 0.15]);
    [-1, 1].forEach(side => part(meshes.sphere, hx + 0.06, hy + 0.03, side * 0.095, 0.045, 0.05, 0.03, [0.08, 0.07, 0.06]));
  }

  function drawChick(x, z, angle, id, now) {
    const { part } = createCreature(x, z, angle, 0.85);
    const hop = Math.abs(Math.sin(now / 130 + id * 2)) * 0.05;
    setMaterial(MAT.wool);
    part(meshes.sphere, 0, 0.16 + hop, 0, 0.26, 0.22, 0.22, [1, 0.86, 0.3]);
    part(meshes.sphere, 0.1, 0.3 + hop, 0, 0.17, 0.17, 0.16, [1, 0.88, 0.36]);
    setMaterial(MAT.plain);
    part(meshes.pine, 0.2, 0.29 + hop, 0, 0.05, 0.08, 0.05, [0.96, 0.55, 0.15], -Math.PI / 2);
    [-1, 1].forEach(side => part(meshes.sphere, 0.15, 0.33 + hop, side * 0.06, 0.03, 0.035, 0.02, [0.08, 0.07, 0.06]));
  }

  const MAX_VISIBLE_LIVESTOCK = 10;
  const MAX_VISIBLE_HENS = 14;

  function getAnimalPenLayout(anchor, count) {
    const visible = Math.min(MAX_VISIBLE_LIVESTOCK, Math.max(1, count));
    const frontColumns = Math.ceil(visible / 2);
    const backColumns = Math.floor(visible / 2);
    const width = Math.max(6.4, 3.3 + (frontColumns - 1) * 2.2, 5.7 + (backColumns - 1) * 2.2);
    const right = anchor.x + 2.5;
    return {
      left: right - width,
      right,
      width,
      back: anchor.z - 3.6,
      front: anchor.z + 2.1,
      depth: 5.7
    };
  }

  function drawCow(x, z, pose, id, now) {
    const { part, limb } = createCreature(x, z, pose.angle, 0.84);
    const brown = id % 4 === 2;
    const coat = brown ? [0.68, 0.42, 0.25] : [0.96 + (id % 5) * 0.007, 0.95, 0.92];
    const skin = brown ? MAT.wool : MAT.hide;
    const breathe = Math.sin(now / 700 + id) * 0.012;
    const stride = Math.sin(now / 210 + id * 2) * pose.walk * 0.24;
    [[0.5, 1], [0.5, -1], [-0.55, -1], [-0.55, 1]].forEach(([lx, side], i) => {
      const swing = (i % 2 ? -1 : 1) * (i > 1 ? -1 : 1) * stride;
      const lift = Math.max(0, swing) * 0.25;
      limb(lx, 0.85, lx + swing * 0.5, 0.42 + lift, side * 0.23, 0.2, coat);
      limb(lx + swing * 0.5, 0.45 + lift, lx + swing, 0.1 + lift, side * 0.23, 0.14, coat);
      part(meshes.cylinder, lx + swing, 0.06 + lift, side * 0.23, 0.18, 0.12, 0.18, [0.2, 0.16, 0.14]);
    });
    setMaterial(skin);
    part(meshes.sphere, 0, 1.0 + breathe, 0, 1.62, 0.84, 0.8 + breathe * 2, coat);
    part(meshes.sphere, -0.48, 1.05, 0, 0.72, 0.78, 0.74, coat);
    part(meshes.sphere, 0.48, 1.05, 0, 0.7, 0.82, 0.7, coat);
    const chew = Math.sin(now / 150 + id) * 0.018 * (pose.walk > 0 ? 0 : 1);
    const headX = 1.08 + pose.graze * 0.1;
    const headY = 1.42 - pose.graze * 1.08 + Math.sin(now / 900 + id) * 0.03;
    const tilt = -0.42 - pose.graze * 0.65;
    limb(0.52, 1.14, headX - 0.1, headY, 0, 0.36, coat);
    part(meshes.sphere, headX, headY, 0, 0.54, 0.36, 0.35, coat, tilt);
    setMaterial(MAT.plain);
    const along = (distance, up) => [headX + Math.cos(tilt) * distance - Math.sin(tilt) * up, headY + Math.sin(tilt) * distance + Math.cos(tilt) * up];
    const [mx, my] = along(0.23, -0.03);
    part(meshes.sphere, mx, my + chew, 0, 0.26, 0.24, 0.29, [0.94, 0.7, 0.66], tilt);
    [-1, 1].forEach(side => {
      const [nx, ny] = along(0.34, 0);
      part(meshes.sphere, nx, ny + chew, side * 0.07, 0.04, 0.05, 0.04, [0.45, 0.24, 0.22]);
      const [ex, ey] = along(0.07, 0.08);
      part(meshes.sphere, ex, ey, side * 0.155, 0.08, 0.09, 0.05, [0.07, 0.06, 0.06]);
      const [earX, earY] = along(-0.14, 0.08 + Math.sin(now / 420 + id + side) * 0.02);
      part(meshes.sphere, earX, earY, side * 0.27, 0.13, 0.12, 0.26, brown ? [0.55, 0.32, 0.18] : [0.24, 0.2, 0.18]);
      const [hornX, hornY] = along(-0.12, 0.22);
      part(meshes.pine, hornX, hornY, side * 0.12, 0.08, 0.2, 0.08, [0.93, 0.87, 0.7]);
    });
    part(meshes.sphere, -0.36, 0.62, 0, 0.38, 0.26, 0.34, [0.95, 0.7, 0.67]);
    const tail = Math.sin(now / 380 + id * 1.4) * 0.16;
    limb(-0.8, 1.25, -0.93 + tail * 0.4, 0.62, 0, 0.055, coat);
    part(meshes.sphere, -0.94 + tail * 0.5, 0.55, tail * 0.6, 0.12, 0.24, 0.12, [0.2, 0.16, 0.14]);
    if (id === 0) {
      part(meshes.cylinder, 0.8 + pose.graze * 0.1, 0.98 - pose.graze * 0.4, 0, 0.14, 0.17, 0.14, [0.95, 0.76, 0.25]);
    }
  }

  function drawSheep(x, z, pose, id, now) {
    const { part, limb } = createCreature(x, z, pose.angle, 0.9);
    const fleece = id % 5 === 3 ? [0.42, 0.36, 0.33] : [0.98, 0.96, 0.9];
    const dark = [0.27, 0.23, 0.21];
    const stride = Math.sin(now / 170 + id * 2) * pose.walk * 0.18;
    [[0.3, 1], [0.3, -1], [-0.34, -1], [-0.34, 1]].forEach(([lx, side], i) => {
      const swing = (i % 2 ? -1 : 1) * (i > 1 ? -1 : 1) * stride;
      limb(lx, 0.5, lx + swing, 0.06, side * 0.19, 0.11, dark);
    });
    setMaterial(MAT.wool);
    const breathe = Math.sin(now / 620 + id) * 0.015;
    part(meshes.sphere, 0, 0.8, 0, 1.12, 0.78 + breathe, 0.8 + breathe, fleece);
    [[-0.38, 0.9, 0.16], [-0.38, 0.88, -0.18], [-0.05, 1.06, 0.12], [0.02, 1.04, -0.16], [0.32, 0.95, 0.17], [0.32, 0.93, -0.17],
      [-0.2, 0.74, 0.3], [0.18, 0.74, 0.31], [-0.2, 0.74, -0.3], [0.18, 0.74, -0.31]].forEach(([lx, ly, lz]) => {
      part(meshes.sphere, lx, ly, lz, 0.44, 0.4, 0.4, fleece);
    });
    part(meshes.sphere, -0.6, 0.84, Math.sin(now / 160 + id) * 0.03, 0.2, 0.22, 0.18, fleece);
    const headX = 0.72 + pose.graze * 0.04;
    const headY = 1.06 - pose.graze * 0.78 + Math.sin(now / 800 + id) * 0.02;
    const tilt = -0.5 - pose.graze * 0.55;
    limb(0.36, 0.86, headX - 0.08, headY, 0, 0.3, fleece);
    part(meshes.sphere, headX - 0.1, headY + 0.14, 0, 0.3, 0.24, 0.3, fleece);
    setMaterial(MAT.plain);
    part(meshes.sphere, headX, headY, 0, 0.42, 0.26, 0.25, dark, tilt);
    const along = (distance, up) => [headX + Math.cos(tilt) * distance - Math.sin(tilt) * up, headY + Math.sin(tilt) * distance + Math.cos(tilt) * up];
    [-1, 1].forEach(side => {
      const [ex, ey] = along(0.06, 0.06);
      part(meshes.sphere, ex, ey, side * 0.105, 0.08, 0.085, 0.05, [0.98, 0.97, 0.92]);
      part(meshes.sphere, ex + 0.015, ey, side * 0.125, 0.045, 0.05, 0.03, [0.05, 0.05, 0.05]);
      const [earX, earY] = along(-0.12, 0.04);
      part(meshes.sphere, earX, earY + Math.sin(now / 390 + id * side) * 0.015, side * 0.21, 0.12, 0.08, 0.22, dark);
    });
    const [nx, ny] = along(0.2, 0);
    part(meshes.sphere, nx, ny, 0, 0.06, 0.06, 0.09, [0.85, 0.55, 0.53]);
  }

  // Valla de madera con postes redondos y una puerta abierta en el frente.
  function drawFence(layout, gateCenter, gateHalf) {
    const wood = [0.68, 0.49, 0.3];
    const light = [0.86, 0.66, 0.43];
    setMaterial(MAT.wood);
    const post = (x, z) => {
      drawMesh(meshes.cylinder, x, 0.4, z, 0.16, 0.9, 0.16, wood);
      drawSphere(x, 0.86, z, 0.19, 0.12, 0.19, light);
    };
    const run = (x0, z0, x1, z1) => {
      const length = Math.hypot(x1 - x0, z1 - z0);
      if (length < 0.1) return;
      const count = Math.max(1, Math.round(length / 1.15));
      for (let i = 0; i <= count; i += 1) post(x0 + (x1 - x0) * i / count, z0 + (z1 - z0) * i / count);
      [0.26, 0.48, 0.7].forEach(y => {
        const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
        drawBox((x0 + x1) / 2, y, (z0 + z1) / 2, alongX ? length : 0.06, 0.1, alongX ? 0.06 : length, light);
      });
    };
    const { left, right, back, front } = layout;
    run(left, back, right, back);
    run(left, back, left, front);
    run(right, back, right, front);
    run(left, front, gateCenter - gateHalf, front);
    run(gateCenter + gateHalf, front, right, front);
    [0.26, 0.48, 0.7].forEach(y => drawBox(gateCenter - gateHalf - 0.05, y, front + 0.42, 0.06, 0.1, 0.84, light));
    post(gateCenter - gateHalf - 0.05, front + 0.84);
    setMaterial(MAT.plain);
  }

  function drawGrassTufts(layout, seed, amount) {
    let value = seed;
    const random = () => {
      value = (value * 16807) % 2147483647;
      return value / 2147483647;
    };
    for (let i = 0; i < amount; i += 1) {
      const x = layout.left + 0.4 + random() * (layout.width - 0.8);
      const z = layout.back + 0.4 + random() * (layout.depth - 0.8);
      const color = i % 2 ? [0.36, 0.64, 0.26] : [0.46, 0.72, 0.3];
      [-0.07, 0, 0.07].forEach((offset, k) => {
        drawMesh(meshes.pine, x + offset, 0.07 + (k === 1 ? 0.04 : 0), z + offset * 0.6, 0.07, 0.24 + random() * 0.12, 0.07, color);
      });
    }
  }

  function drawHayBale(x, z) {
    drawMesh(meshes.wheel, x, 0.42, z, 0.9, 0.9, 0.8, [0.9, 0.74, 0.34]);
    [0.42, -0.42].forEach(dz => {
      drawMesh(meshes.wheel, x, 0.42, z + dz * 0.96, 0.62, 0.62, 0.03, [0.78, 0.6, 0.24]);
      drawMesh(meshes.wheel, x, 0.42, z + dz * 0.98, 0.3, 0.3, 0.04, [0.92, 0.78, 0.42]);
    });
  }

  function drawTrough(x, z, fill) {
    drawBox(x, 0.2, z, 1.5, 0.3, 0.56, [0.5, 0.35, 0.22]);
    drawBox(x, 0.34, z, 1.34, 0.05, 0.42, fill);
    [-0.68, 0.68].forEach(dx => drawBox(x + dx, 0.24, z, 0.12, 0.42, 0.64, [0.4, 0.27, 0.17]));
  }

  function drawAnimalPen(anchor, count, animalType, now) {
    const layout = getAnimalPenLayout(anchor, count);
    const isCow = animalType === "cow";
    const local = {
      ...layout,
      left: layout.left - anchor.x,
      right: layout.right - anchor.x,
      back: layout.back - anchor.z,
      front: layout.front - anchor.z
    };
    drawBaked(`pen-${animalType}-${layout.width.toFixed(1)}`, anchor.x, anchor.z, () => {
      const centerX = (local.left + local.right) / 2;
      const centerZ = (local.back + local.front) / 2;
      setMaterial(isCow ? MAT.dirt : MAT.grass);
      drawBox(centerX, -0.06, centerZ, local.width, 0.08, local.depth, isCow ? [0.62, 0.5, 0.33] : [0.45, 0.66, 0.3]);
      if (isCow) {
        setMaterial(MAT.grass);
        drawSphere(centerX - 0.9, -0.03, 0.5, local.width * 0.66, 0.07, 2.9, [0.42, 0.63, 0.29]);
        setMaterial(MAT.dirt);
        drawSphere(0.2, -0.01, 1.7, 1.7, 0.06, 0.9, [0.4, 0.3, 0.2]);
      } else {
        setMaterial(MAT.dirt);
        drawSphere(0.1, -0.03, 1.6, 1.9, 0.07, 1.1, [0.68, 0.56, 0.37]);
      }
      setMaterial(MAT.plain);
      drawFence(local, 0, 0.8);
      drawGrassTufts(local, isCow ? 31 : 77, isCow ? 18 : 30);
      drawTrough(local.left + 1.2, local.back + 0.55, isCow ? [0.36, 0.66, 0.86] : [0.9, 0.76, 0.38]);
      if (isCow) {
        // Establo rojo con puerta en aspa y ventana de pajar
        drawBuildingShell(1.15, -2.3, 2.3, 1.75, 2.1, [0.76, 0.22, 0.17], [0.4, 0.3, 0.28], 1.25, meshes.gableRoof, false);
        drawBox(1.15, 0.72, -1.23, 1.22, 1.36, 0.08, [0.98, 0.96, 0.9]);
        drawBox(1.15, 0.7, -1.2, 1.06, 1.22, 0.08, [0.62, 0.17, 0.14]);
        drawBox(1.15, 0.7, -1.15, 0.07, 1.22, 0.05, [0.98, 0.96, 0.9]);
        [0.14, 0.7, 1.26].forEach(y => drawBox(1.15, y, -1.15, 1.06, 0.08, 0.05, [0.98, 0.96, 0.9]));
        drawBox(1.15, 2.15, -0.98, 0.62, 0.52, 0.1, [0.98, 0.96, 0.9]);
        drawBox(1.15, 2.13, -0.94, 0.46, 0.38, 0.1, [0.9, 0.74, 0.34]);
        drawHayBale(-0.75, -3.0);
        // Lechera
        drawMesh(meshes.cylinder, 2.05, 0.28, -0.75, 0.32, 0.5, 0.32, [0.78, 0.81, 0.85]);
        drawMesh(meshes.cylinder, 2.05, 0.6, -0.75, 0.2, 0.18, 0.2, [0.7, 0.73, 0.78]);
      } else {
        // Refugio abierto con paja
        setMaterial(MAT.wall);
        drawBox(1.15, 0.75, -3.25, 2.3, 1.5, 0.12, [0.83, 0.7, 0.48]);
        drawBox(2.24, 0.75, -2.3, 0.12, 1.5, 1.9, [0.83, 0.7, 0.48]);
        drawBox(0.06, 0.75, -2.75, 0.12, 1.5, 1.0, [0.83, 0.7, 0.48]);
        setMaterial(MAT.plain);
        [0.08, 2.22].forEach(px => drawMesh(meshes.cylinder, px, 0.75, -1.35, 0.15, 1.5, 0.15, [0.58, 0.4, 0.25]));
        drawBox(1.15, 0.05, -2.3, 2.1, 0.14, 1.8, [0.92, 0.78, 0.42]);
        setMaterial(MAT.roof);
        drawMesh(meshes.gableRoof, 1.15, 1.95, -2.3, 2.8, 0.95, 2.5, [0.35, 0.55, 0.42]);
        setMaterial(MAT.plain);
        drawHayBale(-0.75, -3.0);
        // Cesto con ovillos de lana
        drawMesh(meshes.cylinder, 1.95, 0.18, -0.7, 0.55, 0.36, 0.55, [0.66, 0.46, 0.27]);
        [[-0.1, 0.05, [0.96, 0.94, 0.9]], [0.12, 0.06, [0.55, 0.72, 0.9]], [0, -0.13, [0.95, 0.66, 0.72]]]
          .forEach(([dx, dz, color]) => drawSphere(1.95 + dx, 0.42, -0.7 + dz, 0.28, 0.26, 0.28, color));
      }
    });
    drawSign(animalType, layout.right + 0.25, 1.35, layout.front + 0.25, 1.15, -0.2, true);
    const total = Math.min(MAX_VISIBLE_LIVESTOCK, isCow ? state.cows : state.sheep);
    for (let index = 0; index < total; index += 1) {
      const column = Math.floor(index / 2);
      const back = index % 2 === 1;
      const id = index + (isCow ? 0 : 50);
      const pose = animalPose(id, now, isCow ? 11 : 8.5, 0.34, back ? 0.5 : 0.45);
      const x = layout.right - (back ? 4.2 : 1.5) - column * 2.2 + pose.x;
      const z = anchor.z + (back ? -1.55 : 0.7) + pose.z;
      if (!onScreen(x, z)) continue;
      if (isCow) drawCow(x, z, pose, id, now);
      else drawSheep(x, z, pose, index, now);
    }
  }

  // Añade al modelo que se está preparando las piezas esculpidas en js/models.js.
  const buildFigure = parts => parts.forEach(({ geometry, color, y = 0 }) => drawMesh({ source: geometry }, 0, y, 0, 1, 1, 1, color));

  function drawShopkeeper(x, z, kind, now, phase) {
    if (!onScreen(x, z)) return;
    // Cada pocos segundos saluda a quien pasa
    const cycle = (now / 1000 + phase * 2) % 6;
    const frame = cycle < 2.4 ? Math.floor(cycle * 10) : 0;
    const lite = { lite: true, rest: "stand" };
    const angle = -Math.PI / 2 + 0.55 + Math.sin(now / 1900 + phase) * 0.08;
    drawBaked(`keeper-${kind}`, x, z, () => buildFigure([...bodyParts(KEEPERS[kind], lite), ...headParts(KEEPERS[kind], lite)]), angle);
    drawBaked(`keeper-arms-${kind}-${frame}`, x, z, () => buildFigure(poseParts(KEEPERS[kind], "greet", frame / 24, lite)), angle);
  }

  // Dependiente visto dentro de su tienda: respira, parpadea, mira alrededor, trabaja y saluda.
  function drawKeeperInside(kind, now, busy) {
    const look = KEEPERS[kind];
    const x = 1 + Math.sin(now / 3400) * 0.1;
    const size = 1.2;
    const z = 0.85;
    const angle = Math.sin(now / 3400) * 0.08;
    const cycle = (now / 1000) % 9;
    const greeting = !busy && cycle < 2.6;
    const blink = now % 3900 < 130;
    const frame = busy ? Math.floor(now / 55) % 24 : greeting ? Math.floor(cycle / 2.6 * 48) : 0;
    const pose = busy ? "work" : "greet";
    const gaze = busy ? Math.sin(now / 2100) * 0.12 : Math.sin(now / 1900) * 0.3 * (greeting ? 0.2 : 1);
    // Se agranda desde la altura del mostrador, para que las manos sigan apoyadas
    groundLift = 1.05 * (1 - size) + Math.sin(now / 900) * 0.004;
    drawBaked(`inside-body-${kind}`, x, z, () => buildFigure(bodyParts(look)), angle, size);
    drawBaked(`inside-head-${kind}-${blink}`, x, z, () => buildFigure(headParts(look, { blink })), angle + gaze, size);
    drawBaked(`inside-arms-${kind}-${pose}-${frame}`, x, z, () => buildFigure(poseParts(look, pose, frame / (busy ? 24 : 48))), angle, size);
    groundLift = 0;
  }

  function drawAwningSouth(x, y, z, length, color) {
    const stripes = Math.max(3, Math.round(length / 0.42));
    const width = length / stripes;
    for (let i = 0; i < stripes; i += 1) {
      const stripeX = x - length / 2 + width * (i + 0.5);
      const stripe = i % 2 ? [0.99, 0.97, 0.93] : color;
      drawBox(stripeX, y, z, width, 0.09, 0.66, stripe);
      drawBox(stripeX, y - 0.1, z + 0.33, width, 0.2, 0.06, stripe);
    }
  }

  function drawFlower(x, y, z, size, color) {
    drawBox(x, y / 2, z, 0.05, y, 0.05, [0.3, 0.58, 0.26]);
    for (let i = 0; i < 5; i += 1) {
      const angle = i * Math.PI * 2 / 5;
      drawSphere(x + Math.cos(angle) * size * 0.5, y, z + Math.sin(angle) * size * 0.5, size * 0.62, size * 0.36, size * 0.62, color);
    }
    drawSphere(x, y + size * 0.14, z, size * 0.5, size * 0.4, size * 0.5, [0.99, 0.82, 0.25]);
  }

  function drawFlatRoof(width, height, depth, wall, trim) {
    drawBox(0, height + 0.05, 0, width + 0.3, 0.14, depth + 0.3, trim);
    drawBox(0, height + 0.14, 0, width - 0.1, 0.06, depth - 0.1, [0.72, 0.7, 0.68]);
    [-1, 1].forEach(side => {
      drawBox(0, height + 0.26, side * (depth / 2 + 0.05), width + 0.3, 0.34, 0.14, wall);
      drawBox(side * (width / 2 + 0.05), height + 0.26, 0, 0.14, 0.34, depth + 0.3, wall);
      drawBox(0, height + 0.45, side * (depth / 2 + 0.05), width + 0.4, 0.07, 0.24, trim);
      drawBox(side * (width / 2 + 0.05), height + 0.45, 0, 0.24, 0.07, depth + 0.4, trim);
    });
  }

  function drawShopCounter(color) {
    drawBox(-2.35, 0.42, -0.85, 0.6, 0.84, 1.2, color);
    drawBox(-2.35, 0.87, -0.85, 0.72, 0.08, 1.32, [0.93, 0.85, 0.7]);
  }

  // Cada tienda tiene su propia arquitectura; todo está centrado en (0, 0).
  const SHOP_BUILDERS = {
    bakery() {
      const brick = [0.72, 0.38, 0.26];
      drawBuildingShell(0, 0, 3.8, 1.9, 3.2, [0.99, 0.88, 0.68], [0.6, 0.32, 0.2], 1.5, meshes.gableRoof, false);
      drawBox(0, 0.3, 0, 3.9, 0.5, 3.3, brick);
      // Horno de ladrillo con su chimenea
      setMaterial(MAT.wall);
      drawBox(1.95, 1.0, -0.6, 0.9, 2.0, 1.4, brick);
      drawBox(1.95, 2.6, -0.6, 0.62, 2.3, 0.7, brick);
      setMaterial(MAT.plain);
      drawBox(1.95, 3.78, -0.6, 0.8, 0.14, 0.88, [0.5, 0.27, 0.2]);
      drawDoor(-1.92, 0, [0.5, 0.28, 0.16]);
      drawWindow(-1.92, 1.05, 1.0, 0.6, 0.66, "west");
      drawAwning(-2.22, 1.62, 0, 3.0, [0.9, 0.52, 0.2]);
      // Escaparate con pasteles
      drawWindow(0, 1.08, 1.62, 2.5, 0.84, "south");
      drawBox(0, 0.6, 1.86, 2.7, 0.1, 0.5, [0.55, 0.35, 0.2]);
      [[-0.95, [0.99, 0.74, 0.8]], [0, [0.55, 0.32, 0.2]], [0.95, [0.99, 0.94, 0.8]]].forEach(([dx, cream]) => {
        drawMesh(meshes.cylinder, dx, 0.74, 1.9, 0.44, 0.2, 0.44, [0.95, 0.77, 0.5]);
        drawMesh(meshes.cylinder, dx, 0.87, 1.9, 0.47, 0.08, 0.47, cream);
        drawSphere(dx, 0.96, 1.9, 0.13, 0.13, 0.13, [0.87, 0.16, 0.2]);
      });
      [-0.48, 0.48].forEach(dx => [0, 0.14].forEach(dy => drawSphere(dx, 0.71 + dy, 1.9, 0.42, 0.18, 0.22, [0.84, 0.55, 0.25])));
      drawAwningSouth(0, 1.68, 1.95, 2.9, [0.9, 0.52, 0.2]);
      drawShopCounter([0.72, 0.45, 0.25]);
      [-0.3, 0, 0.3].forEach(dz => drawSphere(-2.35, 0.99, -0.85 + dz, 0.4, 0.2, 0.24, [0.84, 0.55, 0.25]));
      // Tarta gigante en el tejado
      const y = 3.15;
      drawMesh(meshes.cylinder, 0, y - 0.12, -0.35, 1.9, 0.1, 1.9, [0.97, 0.97, 0.98]);
      drawMesh(meshes.cylinder, 0, y + 0.16, -0.35, 1.6, 0.48, 1.6, [0.97, 0.8, 0.52]);
      drawMesh(meshes.cylinder, 0, y + 0.16, -0.35, 1.63, 0.1, 1.63, [0.88, 0.3, 0.42]);
      drawMesh(meshes.cylinder, 0, y + 0.44, -0.35, 1.66, 0.12, 1.66, [1, 0.96, 0.92]);
      drawMesh(meshes.cylinder, 0, y + 0.7, -0.35, 1.05, 0.42, 1.05, [0.97, 0.8, 0.52]);
      drawMesh(meshes.cylinder, 0, y + 0.94, -0.35, 1.1, 0.12, 1.1, [1, 0.66, 0.76]);
      for (let i = 0; i < 10; i += 1) {
        const angle = i * Math.PI / 5;
        drawSphere(Math.cos(angle) * 0.78, y + 0.36, -0.35 + Math.sin(angle) * 0.78, 0.26, 0.3, 0.26, [1, 0.96, 0.92]);
        if (i % 2) drawSphere(Math.cos(angle) * 0.5, y + 0.86, -0.35 + Math.sin(angle) * 0.5, 0.22, 0.28, 0.22, [1, 0.66, 0.76]);
      }
      drawSphere(0, y + 1.14, -0.35, 0.34, 0.34, 0.34, [0.87, 0.12, 0.2]);
    },
    restaurant() {
      const wall = [0.93, 0.62, 0.43];
      const trim = [0.99, 0.94, 0.84];
      drawBox(0, 0.08, 0, 3.96, 0.34, 3.36, [0.55, 0.5, 0.47]);
      drawBox(0, 1.45, 0, 3.8, 2.9, 3.2, wall);
      drawBox(0, 1.55, 0, 3.9, 0.12, 3.3, trim);
      drawFlatRoof(3.8, 2.9, 3.2, wall, trim);
      drawDoor(-1.92, 0, [0.35, 0.2, 0.14], 1.2);
      drawWindow(-1.92, 0.95, 1.02, 0.6, 0.7, "west");
      [-0.95, 0, 0.95].forEach(dz => drawWindow(-1.92, 2.2, dz, 0.5, 0.75, "west"));
      [-1.15, 0, 1.15].forEach(dx => drawWindow(dx, 0.95, 1.62, 0.75, 0.9, "south"));
      drawAwning(-2.22, 1.58, 0, 3.0, [0.78, 0.18, 0.16]);
      drawAwningSouth(0, 1.6, 1.95, 3.6, [0.78, 0.18, 0.16]);
      drawShopCounter([0.42, 0.24, 0.17]);
      drawMesh(meshes.cylinder, -2.35, 0.99, -0.85, 0.42, 0.16, 0.42, [0.9, 0.9, 0.92]);
      drawSphere(-2.35, 1.06, -0.85, 0.34, 0.14, 0.34, [0.86, 0.42, 0.2]);
      // Terraza con mesas y sombrillas
      drawBox(0.1, -0.01, 3.0, 3.9, 0.1, 2.0, [0.72, 0.5, 0.33]);
      [[-0.95, [0.86, 0.2, 0.17]], [1.1, [0.99, 0.94, 0.84]]].forEach(([dx, color]) => {
        drawMesh(meshes.cylinder, dx, 0.3, 3.05, 0.1, 0.6, 0.1, [0.45, 0.3, 0.2]);
        drawMesh(meshes.cylinder, dx, 0.6, 3.05, 0.95, 0.07, 0.95, [0.99, 0.97, 0.93]);
        drawMesh(meshes.cylinder, dx, 1.1, 3.05, 0.06, 1.1, 0.06, [0.5, 0.35, 0.24]);
        drawMesh(meshes.pine, dx, 1.72, 3.05, 1.7, 0.42, 1.7, color);
        drawSphere(dx - 0.24, 0.68, 3.2, 0.26, 0.1, 0.26, [0.95, 0.68, 0.3]);
        drawSphere(dx + 0.22, 0.7, 2.95, 0.16, 0.18, 0.16, [0.75, 0.2, 0.28]);
        [-0.72, 0.72].forEach(cx => {
          drawBox(dx + cx, 0.3, 3.05, 0.36, 0.07, 0.4, [0.55, 0.36, 0.22]);
          drawBox(dx + cx, 0.14, 3.05, 0.26, 0.28, 0.3, [0.42, 0.27, 0.17]);
          drawBox(dx + cx * 1.24, 0.55, 3.05, 0.06, 0.5, 0.4, [0.55, 0.36, 0.22]);
        });
      });
      // Gorro de cocinero gigante
      drawMesh(meshes.cylinder, 0, 3.4, -0.35, 1.25, 0.75, 1.25, [0.99, 0.99, 0.99]);
      drawMesh(meshes.cylinder, 0, 3.18, -0.35, 1.32, 0.16, 1.32, [0.84, 0.2, 0.17]);
      for (let i = 0; i < 6; i += 1) {
        const angle = i * Math.PI / 3;
        drawSphere(Math.cos(angle) * 0.45, 3.95, -0.35 + Math.sin(angle) * 0.45, 0.9, 0.75, 0.9, [0.99, 0.99, 0.99]);
      }
      drawSphere(0, 4.15, -0.35, 1.05, 0.75, 1.05, [0.99, 0.99, 0.99]);
    },
    clothing() {
      const wall = [0.64, 0.5, 0.82];
      const trim = [0.99, 0.97, 1];
      drawBox(0, 0.08, 0, 3.96, 0.34, 3.36, [0.38, 0.33, 0.45]);
      drawBox(0, 1.25, 0, 3.8, 2.5, 3.2, wall);
      drawFlatRoof(3.8, 2.5, 3.2, [0.5, 0.36, 0.7], trim);
      drawDoor(-1.92, 0, [0.3, 0.2, 0.45], 1.25);
      drawWindow(-1.92, 1.1, 1.0, 0.7, 1.2, "west");
      drawAwning(-2.22, 1.72, 0, 3.0, [0.48, 0.32, 0.72]);
      // Escaparates grandes con maniquíes delante
      [-0.95, 0.95].forEach(dx => drawWindow(dx, 1.08, 1.62, 1.55, 1.5, "south", trim));
      drawBox(0, 0.05, 2.15, 3.7, 0.16, 0.95, [0.9, 0.86, 0.95]);
      const mannequin = (dx, dress, skirt) => {
        drawMesh(meshes.cylinder, dx, 0.18, 2.15, 0.42, 0.08, 0.42, [0.3, 0.27, 0.35]);
        drawMesh(meshes.cylinder, dx, 0.45, 2.15, 0.07, 0.5, 0.07, [0.3, 0.27, 0.35]);
        if (skirt) drawMesh(meshes.pine, dx, 0.82, 2.15, 0.78, 0.75, 0.6, dress);
        else drawMesh(meshes.cylinder, dx, 0.72, 2.15, 0.36, 0.5, 0.28, [0.25, 0.32, 0.5]);
        drawMesh(meshes.cylinder, dx, 1.15, 2.15, 0.38, 0.5, 0.26, dress);
        drawSphere(dx, 1.38, 2.15, 0.46, 0.18, 0.28, dress);
        drawSphere(dx, 1.62, 2.15, 0.24, 0.3, 0.24, [0.96, 0.88, 0.8]);
      };
      mannequin(-1.2, [0.95, 0.35, 0.5], true);
      mannequin(-0.2, [0.98, 0.78, 0.26], false);
      mannequin(0.9, [0.26, 0.68, 0.72], true);
      drawShopCounter([0.42, 0.3, 0.58]);
      [[-0.3, [0.4, 0.6, 0.88]], [0, [0.95, 0.75, 0.35]], [0.3, [0.85, 0.42, 0.55]]]
        .forEach(([dz, color]) => drawBox(-2.35, 0.98, -0.85 + dz, 0.42, 0.16, 0.24, color));
      // Carrete de hilo gigante con su aguja
      drawMesh(meshes.cylinder, -0.1, 2.85, -0.35, 1.5, 0.16, 1.5, [0.85, 0.64, 0.4]);
      for (let i = 0; i < 6; i += 1) {
        drawMesh(meshes.cylinder, -0.1, 3.0 + i * 0.16, -0.35, 1.12 + (i % 2) * 0.06, 0.16, 1.12 + (i % 2) * 0.06, i % 2 ? [0.95, 0.38, 0.55] : [0.86, 0.28, 0.46]);
      }
      drawMesh(meshes.cylinder, -0.1, 4.02, -0.35, 1.5, 0.16, 1.5, [0.85, 0.64, 0.4]);
      drawMesh(meshes.cylinder, 1.05, 3.5, -0.35, 0.09, 1.7, 0.09, [0.85, 0.88, 0.93]);
      drawSphere(1.05, 4.4, -0.35, 0.18, 0.4, 0.12, [0.85, 0.88, 0.93]);
    },
    florist() {
      const frame = [0.98, 0.98, 0.96];
      const pane = nightLights ? [1, 0.88, 0.58] : [0.66, 0.89, 0.86];
      // Invernadero de cristal
      drawBox(0, 0.28, 0, 3.9, 0.6, 3.3, [0.82, 0.62, 0.5]);
      setMaterial(nightLights ? MAT.glow : MAT.plain);
      drawBox(0, 1.2, 0, 3.7, 1.4, 3.1, pane);
      setMaterial(MAT.plain);
      [-1.9, -0.95, 0, 0.95, 1.9].forEach(dx => [-1.6, 1.6].forEach(dz => drawBox(dx, 1.2, dz, 0.1, 1.4, 0.1, frame)));
      [-1.6, -0.55, 0.55, 1.6].forEach(dz => [-1.9, 1.9].forEach(dx => drawBox(dx, 1.2, dz, 0.1, 1.4, 0.1, frame)));
      [0.6, 1.25, 1.92].forEach(y => {
        [-1.6, 1.6].forEach(dz => drawBox(0, y, dz, 3.9, 0.08, 0.12, frame));
        [-1.9, 1.9].forEach(dx => drawBox(dx, y, 0, 0.12, 0.08, 3.3, frame));
      });
      drawMesh(meshes.hipRoof, 0, 2.5, 0, 4.1, 1.1, 3.5, [0.56, 0.84, 0.8]);
      drawBox(0, 3.05, 0, 0.12, 0.1, 1.8, frame);
      drawDoor(-1.95, 0, [0.35, 0.65, 0.45], 1.2);
      drawAwning(-2.25, 1.66, 0, 2.6, [0.94, 0.42, 0.62]);
      drawShopCounter([0.5, 0.68, 0.42]);
      drawFlowerBox(-2.35, 0.98, -0.85, 1.05, "west");
      // Jardineras escalonadas llenas de flores
      const petals = [[0.93, 0.25, 0.4], [0.99, 0.8, 0.2], [0.98, 0.6, 0.78], [0.62, 0.42, 0.9], [0.99, 0.98, 0.96], [0.98, 0.5, 0.2]];
      [[2.0, 0.3], [2.55, 0.12]].forEach(([dz, height], row) => {
        drawBox(0, height / 2, dz, 3.8, height + 0.1, 0.5, [0.6, 0.4, 0.26]);
        for (let i = 0; i < 9; i += 1) {
          drawFlower(-1.7 + i * 0.425, height + 0.3 + ((i + row) % 2) * 0.1, dz, 0.24, petals[(i + row * 2) % petals.length]);
        }
      });
      [[-2.35, 1.75], [2.2, 1.9]].forEach(([dx, dz], i) => {
        drawMesh(meshes.cylinder, dx, 0.22, dz, 0.5, 0.44, 0.5, [0.8, 0.43, 0.3]);
        drawSphere(dx, 0.68, dz, 0.75, 0.7, 0.75, [0.27, 0.6, 0.3]);
        [0, 1.6, 3.1, 4.6].forEach(angle => drawSphere(dx + Math.cos(angle) * 0.3, 0.78, dz + Math.sin(angle) * 0.3, 0.18, 0.18, 0.18, petals[i * 2]));
      });
    }
  };

  function drawTownShop(kind, now = 0) {
    const shop = CITY_SHOPS[kind];
    const { phase, signY } = {
      bakery: { phase: 0, signY: 2.75 },
      restaurant: { phase: 1.5, signY: 2.65 },
      clothing: { phase: 3.1, signY: 2.75 },
      florist: { phase: 4.4, signY: 2.6 }
    }[kind];
    const { x, z } = shop;
    drawShadow(x, z, 4.3, 3.6);
    drawBaked(`shop-${kind}-${nightLights}`, x, z, SHOP_BUILDERS[kind]);
    drawShopkeeper(x - 2.25, z + 0.55, kind, now, phase);
    drawSign(kind, x - 0.1, signY, z + 1.98, 1.7, -0.16 + Math.sin(now / 1500 + phase) * 0.02);
    if (kind === "bakery") {
      drawSmoke(x + 1.95, 3.9, z - 0.6, now);
    } else if (kind === "restaurant") {
      drawSmoke(x + 1.3, 3.3, z - 1.1, now, 3);
    } else if (kind === "florist") {
      // Flor gigante que gira despacio
      const spin = now / 2600;
      const y = 3.95;
      drawMesh(meshes.cylinder, x, 3.3, z - 0.35, 0.16, 1.0, 0.16, [0.33, 0.65, 0.3]);
      drawSphere(x + 0.32, 3.35, z - 0.35, 0.6, 0.16, 0.3, [0.4, 0.74, 0.35]);
      for (let i = 0; i < 8; i += 1) {
        const angle = spin + i * Math.PI / 4;
        drawSphere(x + Math.cos(angle) * 0.55, y + Math.sin(angle) * 0.55, z - 0.3, 0.58, 0.58, 0.24, i % 2 ? [0.98, 0.45, 0.65] : [1, 0.62, 0.77]);
      }
      drawSphere(x, y, z - 0.22, 0.62, 0.62, 0.34, [1, 0.82, 0.22]);
      // Mariposas
      for (let i = 0; i < 3; i += 1) {
        const t = now / 1100 + i * 2.1;
        const bx = x + Math.sin(t * 0.7) * 1.7;
        const by = 1.25 + Math.sin(t * 1.9) * 0.3;
        const bz = z + 2.4 + Math.cos(t * 0.9) * 0.5;
        const flap = 0.08 + Math.abs(Math.sin(now / 70 + i)) * 0.16;
        const color = [[0.98, 0.7, 0.2], [0.4, 0.65, 0.98], [0.98, 0.5, 0.75]][i];
        [-1, 1].forEach(side => drawSphere(bx + side * flap * 0.6, by, bz, flap, 0.2, 0.14, color));
      }
    }
  }

  function drawMarket(now = 0) {
    const { x, z } = MARKET;
    drawBox(x, -0.02, z, 2.9, 0.16, 2.2, [0.78, 0.58, 0.32]);
    drawBox(x, 0.7, z, 2.25, 0.22, 1.05, [0.55, 0.32, 0.16]);
    [-1, 1].forEach(dx => [-0.72, 0.72].forEach(dz => {
      drawBox(x + dx, 1.05, z + dz, 0.12, 2.0, 0.12, [0.7, 0.43, 0.2]);
    }));
    setMaterial(MAT.roof);
    drawMesh(meshes.pyramid, x, 2.5, z, 3.1, 0.95, 2.6, [0.91, 0.31, 0.29]);
    setMaterial(MAT.plain);
    drawBox(x, 2.02, z, 2.9, 0.09, 2.4, [0.99, 0.95, 0.86]);
    drawBox(x, 0.98, z - 0.82, 0.72, 0.4, 0.42, [0.96, 0.73, 0.2]);
    drawSphere(x - 0.58, 0.93, z - 0.4, 0.36, 0.34, 0.36, CROPS.verduras.color);
    drawSphere(x + 0.53, 0.95, z - 0.4, 0.35, 0.32, 0.35, CROPS.rosas.color);
    drawShopkeeper(x, z - 0.55, "mill", now, 0.7);
    drawSign("market", x, 2.55, z + 1.25, 1.15, -0.16);
  }

  function drawCoop(now) {
    const coop = getCoopLayout();
    const local = {
      ...coop,
      left: coop.left - coop.x,
      right: coop.right - coop.x,
      back: coop.back - coop.z,
      front: coop.front - coop.z
    };
    drawBaked(`coop-${coop.width.toFixed(1)}-${nightLights}`, coop.x, coop.z, () => {
      const centerX = (local.left + local.right) / 2;
      setMaterial(MAT.dirt);
      drawBox(centerX, -0.07, (local.back + local.front) / 2, local.width, 0.08, local.depth, [0.76, 0.62, 0.4]);
      setMaterial(MAT.plain);
      drawFence(local, 0, 0.7);
      drawGrassTufts(local, 53, 12);
      // Gallinero elevado sobre patas, con rampa y ponederos
      [-1.3, 1.3].forEach(dx => [-1.0, 1.0].forEach(dz => drawMesh(meshes.cylinder, dx, 0.25, dz, 0.18, 0.6, 0.18, [0.5, 0.34, 0.21])));
      setMaterial(MAT.wall);
      drawBox(0, 1.15, 0, 3.0, 1.25, 2.4, [0.95, 0.78, 0.42]);
      drawBox(-1.82, 0.95, 0, 0.7, 0.6, 1.8, [0.86, 0.5, 0.28]);
      setMaterial(MAT.plain);
      drawBox(-1.86, 1.28, 0, 0.84, 0.08, 1.95, [0.7, 0.28, 0.22]);
      drawBox(0, 1.8, 0, 3.4, 0.1, 2.8, [0.99, 0.96, 0.9]);
      setMaterial(MAT.roof);
      drawMesh(meshes.gableRoof, 0, 2.35, 0, 3.6, 1.05, 3.0, [0.75, 0.27, 0.21]);
      setMaterial(MAT.plain);
      drawBox(0, 1.0, 1.22, 0.78, 0.9, 0.08, [0.99, 0.96, 0.9]);
      drawBox(0, 0.97, 1.25, 0.6, 0.76, 0.08, [0.24, 0.16, 0.12]);
      [-0.98, 0.98].forEach(dx => drawWindow(dx, 1.2, 1.22, 0.48, 0.46, "south"));
      for (let i = 0; i < 7; i += 1) {
        drawBox(0, 0.52 - i * 0.075, 1.36 + i * 0.13, 0.62, 0.06, 0.15, i % 2 ? [0.62, 0.43, 0.26] : [0.74, 0.54, 0.34]);
      }
      // Comedero y bebedero
      drawTrough(local.left + 1.1, local.back + 0.5, [0.95, 0.8, 0.36]);
      drawMesh(meshes.cylinder, local.right - 0.5, 0.05, local.back + 0.5, 0.6, 0.1, 0.6, [0.86, 0.26, 0.22]);
      drawMesh(meshes.cylinder, local.right - 0.5, 0.28, local.back + 0.5, 0.36, 0.4, 0.36, [0.75, 0.88, 0.95]);
      // Nido para los huevos
      drawMesh(meshes.cylinder, -1.35, 0.06, local.front - 0.55, 1.0, 0.16, 0.8, [0.85, 0.68, 0.3]);
      drawMesh(meshes.cylinder, -1.35, 0.12, local.front - 0.55, 0.78, 0.08, 0.6, [0.94, 0.8, 0.44]);
    });
    // Veleta
    const vane = Math.sin(now / 1700) * 0.9;
    drawMesh(meshes.cylinder, coop.x, 3.15, coop.z + 0.9, 0.05, 0.6, 0.05, [0.25, 0.25, 0.28]);
    drawBox(coop.x, 3.4, coop.z + 0.9, 0.75, 0.06, 0.05, [0.25, 0.25, 0.28], vane);
    drawSign("hen", coop.right + 0.25, 1.3, coop.front + 0.25, 1.1, -0.2, true);

    const visible = Math.min(MAX_VISIBLE_HENS, state.hens);
    for (let index = 0; index < visible; index += 1) {
      const pose = animalPose(index + 100, now, 5.5, 0.36, 0.36);
      const column = Math.floor(index / 3);
      const x = coop.right - 0.95 - column * 1.0 + pose.x;
      const z = coop.back + 0.75 + (index % 3) * 0.78 + pose.z;
      if (!onScreen(x, z)) continue;
      drawChicken(x, z, pose, index, now);
      if (index < 2) {
        for (let chick = 0; chick < 2; chick += 1) {
          const orbit = now / 2600 + index * 2 + chick * 2.4;
          drawChick(x + Math.cos(orbit) * 0.42, z + Math.sin(orbit) * 0.3, -orbit - Math.PI / 2, index * 2 + chick, now);
        }
      }
    }
    for (let index = 0; index < Math.min(state.eggs, 8); index += 1) {
      const angle = index * 2.4;
      const radius = 0.07 * Math.sqrt(index) * 1.4;
      drawSphere(coop.x - 1.35 + Math.cos(angle) * radius * 1.2, 0.24, coop.front - 0.55 + Math.sin(angle) * radius,
        0.15, 0.19, 0.15, index % 3 ? [0.99, 0.94, 0.84] : [0.87, 0.66, 0.46]);
    }
  }

  function drawPineTree(x, z, s = 1) {
    drawMesh(meshes.cylinder, x, 0.4 * s, z, 0.28 * s, 0.95 * s, 0.28 * s, [0.42, 0.26, 0.14]);
    [[1.1, 1.8, 1.1, [0.12, 0.41, 0.22]], [1.65, 1.48, 1.05, [0.15, 0.48, 0.25]],
      [2.2, 1.14, 0.98, [0.18, 0.54, 0.27]], [2.75, 0.78, 0.9, [0.23, 0.61, 0.31]]].forEach(([y, width, height, color], i) => {
      drawMesh(meshes.pine, x, y * s, z, width * s, height * s, width * s, color, x + i * 0.5);
    });
  }

  function drawCherryTree(x, z, s = 1) {
    drawMesh(meshes.cylinder, x, 0.55 * s, z, 0.28 * s, 1.2 * s, 0.28 * s, [0.38, 0.23, 0.16]);
    drawSphere(x, 1.5 * s, z, 1.5 * s, 1.2 * s, 1.45 * s, [0.94, 0.48, 0.67]);
    drawSphere(x - 0.45 * s, 1.42 * s, z + 0.3 * s, 0.95 * s, 0.85 * s, 0.95 * s, [0.98, 0.62, 0.78]);
    drawSphere(x + 0.46 * s, 1.5 * s, z - 0.1 * s, 0.95 * s, 0.85 * s, 0.95 * s, [0.93, 0.42, 0.63]);
    drawSphere(x, 2.0 * s, z + 0.05 * s, 0.95 * s, 0.75 * s, 0.9 * s, [0.99, 0.72, 0.84]);
    [[0.6, 0.5], [-0.7, 0.2], [0.2, -0.7], [-0.3, 0.8]].forEach(([dx, dz]) => {
      drawSphere(x + dx * s, -0.07, z + dz * s, 0.3, 0.05, 0.26, [0.98, 0.72, 0.84]);
    });
  }

  function drawPickupTruck(x, z, bodyColor, cargoColor, dir = 1) {
    drawBox(x, 0.38, z, 2.3, 0.48, 1.15, bodyColor);
    drawBox(x + dir * 0.48, 0.8, z, 1.0, 0.52, 1.08, bodyColor);
    drawBox(x + dir * 0.52, 0.82, z, 1.04, 0.34, 1.12, [0.62, 0.84, 0.96]);
    drawBox(x - dir * 0.55, 0.68, z, 1.05, 0.32, 0.96, cargoColor);
    [-0.72, 0.72].forEach(dx => [-0.58, 0.58].forEach(dz => {
      drawMesh(meshes.wheel, x + dx, 0.2, z + dz, 0.46, 0.46, 0.2, [0.16, 0.17, 0.19]);
      drawMesh(meshes.wheel, x + dx, 0.2, z + dz * 1.06, 0.2, 0.2, 0.18, [0.82, 0.83, 0.85]);
    }));
  }

  function releaseBaked(key) {
    (bakedModels.get(key) || []).forEach(({ mesh }) => {
      gl.deleteBuffer(mesh.positionBuffer);
      gl.deleteBuffer(mesh.normalBuffer);
      gl.deleteBuffer(mesh.indexBuffer);
    });
    bakedModels.delete(key);
    boundMesh = null;
  }

  // La tierra de todas las parcelas se une en una sola pieza; se rehace al comprar o mover alguna.
  // ¿Se ve ese punto del suelo, con algo de margen?
  let currentView = null;
  function onScreen(x, z) {
    if (!currentView) return true;
    const m = currentView;
    const w = m[3] * x + m[11] * z + m[15];
    return w > 0 && Math.abs(m[0] * x + m[8] * z + m[12]) < w * 1.12 && Math.abs(m[1] * x + m[9] * z + m[13]) < w * 1.15;
  }

  // Como drawBaked, pero al cambiar la versión libera el modelo anterior.
  const versionedModels = new Map();
  function drawVersioned(name, version, build) {
    const key = `${name}-${version}`;
    const previous = versionedModels.get(name);
    if (previous && previous !== key) releaseBaked(previous);
    versionedModels.set(name, key);
    drawBaked(key, 0, 0, build);
  }

  function drawPlotBeds() {
    const key = `beds-${state.plots.map(plot => `${plot.x},${plot.z},${plot.zone}`).join(";")}`;
    if (key !== plotBedsKey) {
      releaseBaked(plotBedsKey);
      plotBedsKey = key;
    }
    drawBaked(key, 0, 0, () => state.plots.forEach(plot => {
      const isFlowerZone = plot.zone === "flower";
      drawBox(plot.x, -0.02, plot.z, 2.8, 0.2, 2.45, isFlowerZone ? [0.58, 0.36, 0.26] : [0.43, 0.28, 0.16]);
      drawBox(plot.x, 0.09, plot.z, 2.56, 0.05, 2.22, isFlowerZone ? [0.48, 0.3, 0.2] : [0.5, 0.33, 0.18]);
    }));
  }

  function drawPlot(plot, index, now) {
    const nearby = nearbyTarget && nearbyTarget.kind === "plot" && nearbyTarget.index === index;
    const dockOpen = floatingDockActive && !plot.crop;
    if (nearby || dockOpen) {
      drawBox(plot.x, 0.06, plot.z, 2.96, 0.05, 2.62, [0.36, 0.94, 0.32]);
    }
    if (!plot.crop) {
      [-0.75, -0.25, 0.25, 0.75].forEach(dz => {
        drawBox(plot.x, 0.13, plot.z + dz, 2.32, 0.06, 0.24, [0.37, 0.23, 0.12]);
      });
      return;
    }

    const cropType = plot.crop.type;
    const stage = Math.max(0, Math.min(14, Math.floor((now - plot.crop.plantedAt) / plot.crop.growMs * 14)));
    drawBaked(stage < 14 ? `plants-${stage}` : `ripe-${cropType}`, plot.x, plot.z, () => {
      drawPlants({ x: 0, z: 0, crop: { type: cropType } }, stage / 14);
    });
  }

  function drawPlants(plot, progress) {
    const crop = CROPS[plot.crop.type];
    if (progress >= 1 && (plot.crop.type === "cereales" || plot.crop.type === "maiz")) {
      drawBox(plot.x, 0.36, plot.z, 2.38, 0.52, 2.04, [0.96, 0.78, 0.16]);
    } else if (progress >= 1) {
      drawBox(plot.x, 0.22, plot.z, 2.36, 0.24, 2.02, [0.28, 0.64, 0.24]);
    }
    const plantPositions = [
      [-0.85, -0.55], [0, -0.55], [0.85, -0.55],
      [-0.85, 0.55], [0, 0.55], [0.85, 0.55]
    ];
    plantPositions.forEach(([dx, dz], plantIndex) => {
      const height = 0.2 + progress * 0.58;
      const px = plot.x + dx;
      const pz = plot.z + dz;
      drawBox(px, 0.16 + height / 2, pz, 0.09, height, 0.09, [0.29, 0.56, 0.24]);
      drawSphere(px - 0.16, 0.28 + height * 0.48, pz, 0.3, 0.12, 0.18, [0.38, 0.68, 0.28]);
      drawSphere(px + 0.15, 0.32 + height * 0.62, pz, 0.29, 0.12, 0.18, [0.45, 0.73, 0.31]);
      if (progress >= 1) {
        const fruitY = 0.24 + height + (plantIndex % 2) * 0.11;
        if (plot.crop.type === "cereales") {
          drawBox(px, fruitY + 0.16, pz, 0.08, 0.48, 0.08, crop.color);
          drawSphere(px + 0.1, fruitY + 0.32, pz, 0.14, 0.32, 0.14, crop.color);
        } else if (plot.crop.type === "maiz") {
          drawSphere(px, fruitY, pz, 0.28, 0.5, 0.27, crop.color);
        } else if (plot.crop.type === "lechugas") {
          drawSphere(px, fruitY, pz, 0.56, 0.25, 0.54, crop.color);
          drawSphere(px, fruitY + 0.12, pz, 0.34, 0.24, 0.34, [0.56, 0.78, 0.35]);
        } else {
          drawSphere(px, fruitY, pz, 0.34, 0.35, 0.34, crop.color);
        }
        if (plot.crop.type === "rosas" || plot.crop.type === "claveles" || plot.crop.type === "tulipanes" || plot.crop.type === "orquideas" || plot.crop.type === "lirios" || plot.crop.type === "amapolas") {
          drawSphere(px - 0.1, fruitY + 0.12, pz, 0.16, 0.17, 0.16, [1, 0.55, 0.7]);
        } else if (plot.crop.type === "girasoles" || plot.crop.type === "margaritas") {
          drawSphere(px, fruitY + 0.05, pz, 0.2, 0.2, 0.2, plot.crop.type === "margaritas" ? [0.98, 0.8, 0.15] : [0.35, 0.22, 0.1]);
        } else if (plot.crop.type === "lavanda") {
          drawBox(px, fruitY + 0.1, pz, 0.14, 0.38, 0.14, [0.68, 0.48, 0.94]);
        }
      }
    });
  }

  function drawPlayer(now, moving) {
    const px = state.player.x;
    const pz = state.player.z;
    const angle = Number.isFinite(state.player.angle) ? state.player.angle : 0;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const stride = moving ? Math.sin(now / 85) : 0;
    const swing = stride * 0.22;
    const liftL = Math.max(0, stride) * 0.14;
    const liftR = Math.max(0, -stride) * 0.14;
    const bob = moving ? Math.abs(stride) * 0.05 : 0;

    const drawPart = (mesh, lx, ly, lz, sx, sy, sz, color) => {
      const wx = px + lx * cosine + lz * sine;
      const wz = pz - lx * sine + lz * cosine;
      drawMesh(mesh, wx, ly, wz, sx, sy, sz, color, angle);
    };

    // Ground shadow
    drawPart(meshes.sphere, 0, -0.12, 0, 0.92, 0.07, 0.72, [0.25, 0.47, 0.24]);

    // Legs & boots with forward/backward walking stride
    drawPart(meshes.box, -0.18, 0.24 + liftL, swing, 0.18, 0.46, 0.2, [0.25, 0.42, 0.68]);
    drawPart(meshes.box, -0.18, 0.07 + liftL, swing + 0.05, 0.19, 0.14, 0.28, [0.45, 0.27, 0.16]);
    drawPart(meshes.box, 0.18, 0.24 + liftR, -swing, 0.18, 0.46, 0.2, [0.25, 0.42, 0.68]);
    drawPart(meshes.box, 0.18, 0.07 + liftR, -swing + 0.05, 0.19, 0.14, 0.28, [0.45, 0.27, 0.16]);

    // Shirt torso + front denim overalls bib & buttons (clearly distinguishes front vs back!)
    drawPart(meshes.cylinder, 0, 0.84 + bob, 0, 0.62, 0.78, 0.44, [0.24, 0.59, 0.34]);
    drawPart(meshes.sphere, 0, 1.2 + bob, 0, 0.64, 0.26, 0.45, [0.24, 0.59, 0.34]);
    drawPart(meshes.box, 0, 0.76 + bob, 0.19, 0.44, 0.56, 0.06, [0.26, 0.46, 0.74]);
    drawPart(meshes.box, -0.14, 1.1 + bob, 0.18, 0.08, 0.22, 0.06, [0.26, 0.46, 0.74]);
    drawPart(meshes.box, 0.14, 1.1 + bob, 0.18, 0.08, 0.22, 0.06, [0.26, 0.46, 0.74]);
    drawPart(meshes.sphere, -0.14, 1.02 + bob, 0.22, 0.06, 0.06, 0.04, [0.96, 0.78, 0.22]);
    drawPart(meshes.sphere, 0.14, 1.02 + bob, 0.22, 0.06, 0.06, 0.04, [0.96, 0.78, 0.22]);

    // Arms & hands swinging opposite to legs
    drawPart(meshes.box, -0.4, 0.88 + bob, -swing * 0.85, 0.19, 0.56, 0.21, [0.24, 0.59, 0.34]);
    drawPart(meshes.sphere, -0.4, 0.57 + bob, -swing * 0.95, 0.16, 0.16, 0.16, [0.94, 0.7, 0.51]);
    drawPart(meshes.box, 0.4, 0.88 + bob, swing * 0.85, 0.19, 0.56, 0.21, [0.24, 0.59, 0.34]);
    drawPart(meshes.sphere, 0.4, 0.57 + bob, swing * 0.95, 0.16, 0.16, 0.16, [0.94, 0.7, 0.51]);

    // Head, back hair, eyes, rosy nose & straw farmer hat (slightly tilted back so face shows clearly)
    drawPart(meshes.sphere, 0, 1.52 + bob, 0, 0.53, 0.56, 0.5, [0.94, 0.7, 0.51]);
    drawPart(meshes.sphere, 0, 1.54 + bob, -0.12, 0.5, 0.42, 0.34, [0.42, 0.25, 0.13]);
    drawPart(meshes.sphere, -0.13, 1.55 + bob, 0.23, 0.075, 0.08, 0.06, [0.16, 0.14, 0.12]);
    drawPart(meshes.sphere, 0.13, 1.55 + bob, 0.23, 0.075, 0.08, 0.06, [0.16, 0.14, 0.12]);
    drawPart(meshes.sphere, 0, 1.44 + bob, 0.27, 0.09, 0.08, 0.09, [0.88, 0.48, 0.34]);
    drawPart(meshes.cylinder, 0, 1.76 + bob, -0.02, 0.98, 0.06, 0.94, [0.95, 0.77, 0.34]);
    drawPart(meshes.cylinder, 0, 1.83 + bob, -0.02, 0.58, 0.1, 0.56, [0.78, 0.24, 0.2]);
    drawPart(meshes.sphere, 0, 1.9 + bob, -0.02, 0.54, 0.42, 0.52, [0.93, 0.72, 0.28]);

    // Wooden harvest basket on back + stacked inventory items
    drawPart(meshes.box, 0, 0.8 + bob, -0.26, 0.44, 0.44, 0.18, [0.62, 0.41, 0.22]);
    const stackItems = [];
    Object.entries(state.inventory).forEach(([key, amount]) => {
      const color = CROPS[key] ? CROPS[key].color
        : key === "eggs" ? [0.98, 0.95, 0.85]
          : key === "leche" ? [0.92, 0.96, 1]
            : key === "lana" ? [0.96, 0.92, 0.95]
              : [0.84, 0.32, 0.32];
      for (let i = 0; i < Math.min(amount, 3) && stackItems.length < 10; i += 1) {
        stackItems.push(color);
      }
    });
    stackItems.forEach((color, idx) => {
      drawPart(meshes.box, 0, 0.78 + bob + idx * 0.19, -0.35, 0.42, 0.16, 0.26, color);
    });
  }

  function drawCustomer(visitor, now) {
    if (!onScreen(visitor.x, visitor.z)) return;
    const colors = CUSTOMER_COLORS[visitor.appearance];
    const dx = visitor.x - (visitor.lastX ?? visitor.x);
    const dz = visitor.z - (visitor.lastZ ?? visitor.z);
    visitor.lastX = visitor.x;
    visitor.lastZ = visitor.z;
    if (Math.hypot(dx, dz) > 0.002) visitor.facing = Math.atan2(dx, dz);
    const facing = visitor.facing || 0;
    const stride = visitor.moving ? Math.sin(now / 100 + visitor.appearance) : 0;
    const hairColors = [[0.45, 0.29, 0.18], [0.2, 0.17, 0.15], [0.72, 0.5, 0.25], [0.55, 0.25, 0.14]];
    const frame = Math.round(stride * 2);
    drawBaked(`customer-${visitor.appearance}-${frame}`, visitor.x, visitor.z, () => drawPerson(0, 0, 0, {
      shirt: colors.shirt,
      pants: colors.pants,
      hair: hairColors[visitor.appearance % hairColors.length]
    }, frame / 2), facing);
    const bagX = visitor.x + Math.cos(facing) * 0.46;
    const bagZ = visitor.z - Math.sin(facing) * 0.46;
    drawMesh(meshes.cylinder, bagX, 0.46, bagZ, 0.32, 0.26, 0.32, [0.8, 0.56, 0.27]);
    if (visitor.phase === "comprando") {
      drawSphere(bagX, 0.62, bagZ, 0.2, 0.18, 0.2, [0.97, 0.45, 0.25]);
    }
  }

  function drawTractorComponent(mesh, localX, localY, localZ, sx, sy, sz, color, angle) {
    const vehicle = state.tractorVehicle;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const x = vehicle.x + localX * cosine + localZ * sine;
    const z = vehicle.z - localX * sine + localZ * cosine;
    drawMesh(mesh, x, localY, z, sx, sy, sz, color, angle);
  }

  function drawTractor() {
    const vehicle = state.tractorVehicle;
    if (!vehicle) return;
    const angle = vehicle.angle;
    drawSphere(vehicle.x, -0.11, vehicle.z, 2.5, 0.06, 1.65, [0.25, 0.44, 0.21]);
    [-0.8, 0.8].forEach(localX => [-0.63, 0.63].forEach(localZ => {
      drawTractorComponent(meshes.wheel, localX, 0.4, localZ, localX < 0 ? 1.0 : 0.72, localX < 0 ? 1.0 : 0.72, 0.3, [0.13, 0.15, 0.13], angle);
      drawTractorComponent(meshes.wheel, localX, 0.4, localZ + Math.sign(localZ) * 0.04, localX < 0 ? 0.52 : 0.36, localX < 0 ? 0.52 : 0.36, 0.28, [0.88, 0.32, 0.22], angle);
    }));
    drawTractorComponent(meshes.box, 0, 0.75, 0, 2.0, 0.42, 1.12, [0.96, 0.68, 0.12], angle);
    drawTractorComponent(meshes.box, 0.55, 1.03, 0, 0.92, 0.48, 0.98, [1, 0.77, 0.18], angle);
    drawTractorComponent(meshes.box, -0.52, 1.23, 0, 0.84, 0.96, 0.92, [0.9, 0.61, 0.08], angle);
    drawTractorComponent(meshes.box, -0.52, 1.28, 0.48, 0.64, 0.57, 0.05, [0.48, 0.75, 0.8], angle);
    drawTractorComponent(meshes.box, -0.52, 1.28, -0.48, 0.64, 0.57, 0.05, [0.48, 0.75, 0.8], angle);
    drawTractorComponent(meshes.box, -0.55, 1.78, 0, 1.12, 0.13, 1.14, [1, 0.79, 0.2], angle);
    drawTractorComponent(meshes.box, 0.98, 1.12, -0.38, 0.12, 0.55, 0.12, [0.31, 0.31, 0.26], angle);
    drawTractorComponent(meshes.sphere, -0.48, 1.35, 0.05, 0.3, 0.32, 0.3, [0.93, 0.69, 0.49], angle);
  }

  function moveAgent(agent, target, deltaSeconds, speed) {
    const dx = target.x - agent.x;
    const dz = target.z - agent.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.08) {
      agent.moving = false;
      return 0;
    }
    const step = Math.min(distance, speed * deltaSeconds);
    agent.x += dx / distance * step;
    agent.z += dz / distance * step;
    agent.moving = true;
    return Math.atan2(-dz, dx);
  }

  function createVisitor() {
    return {
      x: 26,
      z: -1.7,
      phase: "llegando",
      waitUntil: 0,
      moving: true,
      appearance: Math.floor(Math.random() * CUSTOMER_COLORS.length)
    };
  }

  function createTownVisitor() {
    const shopKeys = Object.keys(CITY_SHOPS);
    const targetShop = shopKeys[Math.floor(Math.random() * shopKeys.length)];
    const shop = CITY_SHOPS[targetShop];
    const street = nearestStreet(shop.x - 2.3);
    const from = shop.z + (Math.random() < 0.5 ? -1 : 1) * (7 + Math.random() * 6);
    return {
      x: street + 0.75,
      z: Math.max(-13, Math.min(34, from)),
      // De la calle a la puerta y vuelta
      route: [{ x: street + 0.75, z: shop.z }, { x: shop.x - 2.3, z: shop.z }],
      targetShop,
      phase: "llegando",
      waitUntil: 0,
      moving: true,
      appearance: Math.floor(Math.random() * CUSTOMER_COLORS.length)
    };
  }

  function updateTownVisitors(deltaSeconds) {
    const now = Date.now();
    const maxTownVisitors = Math.min(7, 4 + populationDemand());
    if (now >= nextTownVisitorAt && townVisitors.length < maxTownVisitors) {
      townVisitors.push(createTownVisitor());
      nextTownVisitorAt = now + Math.max(4500, 8500 - populationDemand() * 700) + Math.random() * 3000;
    }
    townVisitors.forEach(visitor => {
      if (visitor.phase === "comprando") {
        if (now >= visitor.waitUntil) {
          const shop = CITY_SHOPS[visitor.targetShop];
          visitor.phase = "saliendo";
          visitor.route = [{ x: nearestStreet(shop.x - 2.3) + 0.75, z: shop.z }, { x: nearestStreet(shop.x - 2.3) + 0.75, z: shop.z > 10 ? 2 : 14 }];
        }
        return;
      }
      const target = visitor.route[0];
      if (!target) return;
      moveAgent(visitor, target, deltaSeconds, 2.1);
      if (Math.hypot(visitor.x - target.x, visitor.z - target.z) > 0.2) return;
      visitor.route.shift();
      if (!visitor.route.length && visitor.phase === "llegando") {
        visitor.phase = "comprando";
        visitor.moving = false;
        visitor.waitUntil = now + 5000 + Math.random() * 2500;
      }
    });
    for (let index = townVisitors.length - 1; index >= 0; index -= 1) {
      if (townVisitors[index].phase === "saliendo" && !townVisitors[index].route.length) {
        townVisitors.splice(index, 1);
      }
    }
  }

  // --- Vida del valle: calles, puentes, barca, patos y vecinos ---
  function nearestStreet(x) {
    if (x < RIVER_X) return WEST_ROAD_X;
    return STREETS_X.reduce((best, street) => (Math.abs(street - x) < Math.abs(best - x) ? street : best));
  }

  // Los puentes son arcos: así la barca pasa por debajo y la gente sube y baja.
  function bridgeArch(x) {
    const d = Math.abs(x - RIVER_X) / BRIDGE_HALF;
    return d >= 1 ? 0 : 1.05 * (1 + Math.cos(d * Math.PI)) / 2;
  }

  function groundHeight(x, z) {
    return BRIDGES.some(bridge => Math.abs(z - bridge.z) < bridge.width / 2) ? bridgeArch(x) : 0;
  }

  function drawBridge(bridge) {
    drawBaked(`bridge-${bridge.z}`, RIVER_X, bridge.z, () => {
      const deck = [0.72, 0.52, 0.32];
      const rail = bridge.red ? [0.84, 0.19, 0.16] : [0.5, 0.33, 0.19];
      const edge = bridge.width / 2;
      const planks = 26;
      const step = BRIDGE_HALF * 2 / planks;
      setMaterial(MAT.wood);
      for (let i = 0; i < planks; i += 1) {
        const x = -BRIDGE_HALF + (i + 0.5) * step;
        const y = bridgeArch(RIVER_X + x);
        drawBox(x, y - 0.05, 0, step * 0.94, 0.13, bridge.width, i % 2 ? deck : [0.66, 0.47, 0.28]);
        [-edge, edge].forEach(z => {
          drawBox(x, y - 0.13, z, step * 1.05, 0.24, 0.14, rail);
          drawBox(x, y + 0.62, z, step * 1.05, 0.1, 0.1, rail);
          if (i % 4 === 1) drawBox(x, y + 0.28, z, 0.11, 0.7, 0.11, rail);
        });
      }
      if (bridge.red) {
        [-1.95, 1.95].forEach(x => {
          const y = bridgeArch(RIVER_X + x);
          [-edge, edge].forEach(z => drawBox(x, y + 1.35, z, 0.26, 2.9, 0.26, rail));
          drawBox(x, y + 2.55, 0, 0.2, 0.2, bridge.width, rail);
          drawBox(x, y + 2.85, 0, 0.3, 0.12, bridge.width + 0.7, rail);
        });
      }
      setMaterial(MAT.plain);
    });
  }

  function drawStreets() {
    setMaterial(MAT.dirt);
    drawBox(3.5, -0.09, 0, 39, 0.08, 4.2, [0.79, 0.68, 0.45]);
    drawBox(4.5, -0.09, LANE_Z, 37, 0.08, 2.6, [0.79, 0.68, 0.45]);
    drawBox(WEST_ROAD_X, -0.095, 8, 2.0, 0.08, 43, [0.79, 0.68, 0.45]);
    drawBox(-7.4, -0.1, -12, 2.6, 0.08, 1.8, [0.79, 0.68, 0.45]);
    // Camino desde cada edificio del oeste o del pueblo hasta su calle
    Object.keys(MOVABLE).filter(isOnMap).forEach(id => {
      const { x, z } = MOVABLE[id];
      const street = nearestStreet(x - 2);
      const reach = Math.abs(street - x);
      if (reach < 14 && (x < RIVER_X) === (street < RIVER_X)) {
        drawBox((x + street) / 2, -0.105, z, reach, 0.08, 1.5, [0.79, 0.68, 0.45]);
      }
    });
    const paving = [0.76, 0.72, 0.64];
    drawBox(41, -0.085, 0, 37, 0.08, 4.2, paving);
    drawBox(41, -0.088, LANE_Z, 37, 0.08, 2.6, paving);
    STREETS_X.forEach(x => drawBox(x, -0.092, 10.5, 2.8, 0.08, 49, paving));
    [...Object.keys(CITY_SHOPS), ...CIVIC, "burger", "hotel"].filter(isOnMap).forEach(id => {
      drawBox(MOVABLE[id].x - 0.4, -0.1, MOVABLE[id].z + 0.1, 6.2, 0.1, 5.0, [0.84, 0.78, 0.68]);
    });
    setMaterial(MAT.plain);
  }

  // Árboles, farolas y bancos. Un árbol se quita si se coloca un edificio encima.
  function drawTownGreenery() {
    drawVersioned("greenery", `${Boolean(shadow)}-${layoutVersion}`, () => {
      const areas = placedItems().map(id => itemArea(id));
      const free = ([x, z]) => !areas.some(area => x > area.left - 0.8 && x < area.right + 0.8 && z > area.back - 0.8 && z < area.front + 0.8);
      [[-34, -18, 1.0], [-17, 8, 0.8], [-15.6, -21, 0.9], [-27, 20.5, 0.9], [18, 11.5, 0.8], [33, -14, 0.9], [61.5, -9, 1.1], [62.5, 6, 1.0], [32.2, 31, 1.0], [54, 31, 1.1]]
        .filter(free).forEach(([x, z, size]) => drawTree(x, z, size));
      [[-16.2, -19.4, 1.15], [-37, -14, 1.25], [-38, 4, 1.2], [17.5, -14.5, 1.1], [44, -14, 1.1], [66, 14, 1.25], [64, 28, 1.2], [68, -3, 1.1], [38, 32.5, 1.1]]
        .filter(free).forEach(([x, z, size]) => drawPineTree(x, z, size));
      [[17.3, 5.2, 0.9], [25.6, 3.4, 0.9], [37.2, 3.4, 0.9], [48.8, 3.4, 0.9], [25.6, 13.6, 0.9], [37.2, 13.6, 0.9], [48.8, 13.8, 0.85], [43.4, -3.5, 0.9], [32, -3.4, 0.9], [26, 31.5, 1.0], [43, 30.5, 1.0]]
        .filter(free).forEach(([x, z, size]) => drawCherryTree(x, z, size));
      STREETS_X.forEach(x => [-6, 4.4, 12, 20.5, 29].forEach(z => {
        drawBox(x + 1.6, 0.95, z, 0.12, 1.9, 0.12, [0.22, 0.25, 0.28]);
        setMaterial(MAT.glow);
        drawSphere(x + 1.6, 1.98, z, 0.34, 0.34, 0.34, [0.99, 0.92, 0.56]);
        setMaterial(MAT.plain);
      }));
      STREETS_X.forEach(x => [-3.6, 13].forEach(z => {
        setMaterial(MAT.wood);
        drawBox(x - 1.65, 0.36, z, 0.5, 0.09, 1.6, [0.7, 0.46, 0.27]);
        drawBox(x - 1.88, 0.66, z, 0.08, 0.42, 1.6, [0.7, 0.46, 0.27]);
        setMaterial(MAT.plain);
        [-0.6, 0.6].forEach(dz => drawBox(x - 1.65, 0.15, z + dz, 0.42, 0.34, 0.09, [0.28, 0.3, 0.33]));
      }));
    });
  }

  // La barca baja el río hasta el mar, da la vuelta y regresa. Pliega la vela en los puentes.
  function drawBoat(now, seaZ) {
    const from = -15;
    const to = seaZ + 8;
    const run = 46000;
    const turn = 4500;
    const time = now % (2 * (run + turn));
    const back = time >= run + turn;
    const leg = time - (back ? run + turn : 0);
    const progress = Math.min(1, leg / run);
    const spin = Math.max(0, (leg - run) / turn);
    const z = back ? to + (from - to) * progress : from + (to - from) * progress;
    const angle = (back ? Math.PI : 0) + spin * spin * (3 - 2 * spin) * Math.PI;
    const gap = Math.min(...BRIDGES.map(bridge => Math.abs(z - bridge.z) - bridge.width / 2));
    const sail = Math.max(0.12, Math.min(1, (gap - 1.4) / 2.6));
    groundLift = Math.sin(now / 620) * 0.03;
    drawBaked("boat", RIVER_X, z, () => {
      drawSphere(0, 0.12, 0, 1.0, 0.62, 2.7, [0.62, 0.36, 0.19]);
      drawBox(0, 0.3, 0, 0.92, 0.16, 1.7, [0.93, 0.89, 0.8]);
      setMaterial(MAT.wood);
      drawBox(0, 0.36, 0, 0.78, 0.1, 1.56, [0.74, 0.52, 0.32]);
      drawBox(-0.12, 0.54, -0.52, 0.36, 0.3, 0.36, [0.8, 0.6, 0.36]);
      setMaterial(MAT.plain);
      [[-0.2, -0.6], [-0.05, -0.46], [-0.2, -0.42]].forEach(([dx, dz]) => drawSphere(dx, 0.71, dz, 0.18, 0.16, 0.18, [0.92, 0.42, 0.2]));
    }, angle);
    const mast = 1.5 * sail;
    const ahead = 0.25;
    const mx = RIVER_X + Math.sin(angle) * ahead;
    const mz = z + Math.cos(angle) * ahead;
    drawMesh(meshes.cylinder, mx, 0.4 + mast / 2, mz, 0.09, mast, 0.09, [0.48, 0.31, 0.18]);
    drawMesh(meshes.cone, mx, 0.62 + 1.15 * sail / 2, mz, 0.1, 1.15 * sail, 1.15, [0.98, 0.97, 0.93], angle);
    groundLift = 0;
  }

  function drawDuck(x, z, angle, kind, scale, now, id) {
    if (!onScreen(x, z)) return;
    groundLift = -0.04 + Math.sin(now / 420 + id * 1.3) * 0.015;
    drawBaked(`duck-${kind}`, x, z, () => {
      const { body, head, wing } = {
        drake: { body: [0.86, 0.85, 0.82], head: [0.1, 0.46, 0.3], wing: [0.55, 0.45, 0.38] },
        mother: { body: [0.98, 0.98, 0.95], head: [0.98, 0.98, 0.95], wing: [0.88, 0.9, 0.92] },
        duckling: { body: [0.99, 0.84, 0.26], head: [0.99, 0.84, 0.26], wing: [0.94, 0.72, 0.18] }
      }[kind];
      drawSphere(0, 0.14, 0, 0.44, 0.34, 0.7, body);
      drawSphere(0, 0.27, -0.33, 0.2, 0.18, 0.28, body);
      [-1, 1].forEach(side => drawSphere(side * 0.2, 0.2, -0.04, 0.12, 0.22, 0.46, wing));
      drawSphere(0, 0.34, 0.24, 0.18, 0.4, 0.2, kind === "drake" ? [0.98, 0.98, 0.96] : body);
      drawSphere(0, 0.54, 0.28, 0.27, 0.26, 0.29, head);
      drawBox(0, 0.51, 0.46, 0.15, 0.05, 0.18, [0.97, 0.58, 0.14]);
      if (kind !== "duckling") [-1, 1].forEach(side => drawSphere(side * 0.11, 0.58, 0.36, 0.045, 0.05, 0.045, [0.08, 0.07, 0.06]));
    }, angle, scale);
    groundLift = 0;
  }

  // Familias de patos dando vueltas despacio, cada una en su orilla para dejar pasar la barca.
  function drawDucks(now) {
    [[-6.5, 1, 4, 2.6], [7.5, -1, 5, 3.4], [22, 1, 3, 2.8], [31, -1, 5, 3.6]].forEach(([z, side, ducklings, range], family) => {
      const swim = index => {
        const t = now / 7000 + family * 1.9 - index * (index ? 0.17 : 0) - (index ? 0.1 : 0);
        return {
          x: RIVER_X + side * 1.02 + Math.cos(t) * 0.2,
          z: z + Math.sin(t) * range,
          angle: Math.atan2(-Math.sin(t) * 0.2, Math.cos(t) * range)
        };
      };
      for (let index = 0; index <= ducklings; index += 1) {
        const { x, z: dz, angle } = swim(index);
        drawDuck(x, dz, angle, index ? "duckling" : "mother", index ? 0.55 : 1, now, family * 7 + index);
      }
      if (family % 2) {
        const { x, z: dz, angle } = swim(-2.4);
        drawDuck(x, dz, angle, "drake", 1.05, now, family * 7 + 6);
      }
    });
  }

  // Vecinos que pasean por las calles
  const CITIZEN_LOOKS = [
    { shirt: [0.93, 0.5, 0.3], pants: [0.25, 0.36, 0.55], hair: [0.3, 0.2, 0.14] },
    { shirt: [0.35, 0.62, 0.85], pants: [0.45, 0.36, 0.28], hair: [0.75, 0.55, 0.28] },
    { shirt: [0.95, 0.78, 0.3], pants: [0.3, 0.32, 0.38], hair: [0.18, 0.15, 0.13], skin: [0.62, 0.42, 0.3] },
    { shirt: [0.62, 0.42, 0.75], pants: [0.62, 0.42, 0.75], hair: [0.55, 0.26, 0.15] },
    { shirt: [0.4, 0.7, 0.45], pants: [0.28, 0.3, 0.36], hair: [0.86, 0.84, 0.8], hat: [0.9, 0.8, 0.55] },
    { shirt: [0.92, 0.45, 0.58], pants: [0.95, 0.93, 0.88], hair: [0.24, 0.17, 0.13], skin: [0.8, 0.58, 0.42] },
    { shirt: [0.95, 0.95, 0.92], pants: [0.75, 0.3, 0.28], hair: [0.35, 0.22, 0.14], hat: [0.8, 0.28, 0.24] }
  ];
  const WALK_NODES = (() => {
    const nodes = [];
    const at = (x, z) => {
      let node = nodes.find(other => other.x === x && other.z === z);
      if (!node) nodes.push(node = { x, z, next: [] });
      return node;
    };
    const chain = points => points.slice(1).forEach((point, index) => {
      const a = at(...points[index]);
      const b = at(...point);
      a.next.push(b);
      b.next.push(a);
    });
    [0, LANE_Z].forEach(z => chain([WEST_ROAD_X, ...STREETS_X].map(x => [x, z])));
    STREETS_X.forEach(x => chain([-13, 0, LANE_Z, 34].map(z => [x, z])));
    chain([-12, 0, LANE_Z, 28].map(z => [WEST_ROAD_X, z]));
    return nodes;
  })();
  const citizens = [];

  // Cada vecino va siempre por la misma acera, así camina paralelo a la calle.
  function walkTarget(citizen, node) {
    return { x: node.x + citizen.side * 0.8, z: node.z + citizen.lane * (node.z === 0 ? 1.75 : 0.9) };
  }

  function updateCitizens(deltaSeconds) {
    const wanted = Math.round(Math.min(26, 12 + state.township.houses) * (nightLights ? 0.4 : 1) * (window.innerWidth < 700 ? 0.65 : 1));
    if (citizens.length > wanted) citizens.pop();
    while (citizens.length < wanted) {
      const index = citizens.length;
      // La mayoría aparece por el pueblo
      const pool = index % 5 ? WALK_NODES.filter(node => node.x > 0) : WALK_NODES;
      const node = pool[Math.floor(Math.random() * pool.length)];
      const citizen = {
        look: index % CITIZEN_LOOKS.length, kid: index % 6 === 4, dog: index % 6 === 2,
        side: Math.random() < 0.5 ? -1 : 1, lane: Math.random() < 0.5 ? -1 : 1,
        speed: 1.05 + Math.random() * 0.6, wait: 0, angle: 0, phase: Math.random() * 6, from: node
      };
      citizen.to = node.next[Math.floor(Math.random() * node.next.length)];
      const a = walkTarget(citizen, node);
      const b = walkTarget(citizen, citizen.to);
      const along = Math.random();
      citizen.x = a.x + (b.x - a.x) * along;
      citizen.z = a.z + (b.z - a.z) * along;
      citizens.push(citizen);
    }
    citizens.forEach(citizen => {
      if (citizen.wait > 0) {
        citizen.wait -= deltaSeconds;
        citizen.moving = false;
        return;
      }
      const target = walkTarget(citizen, citizen.to);
      const heading = Math.atan2(target.x - citizen.x, target.z - citizen.z);
      moveAgent(citizen, target, deltaSeconds, citizen.speed);
      const turn = Math.atan2(Math.sin(heading - citizen.angle), Math.cos(heading - citizen.angle));
      citizen.angle += turn * Math.min(1, deltaSeconds * 8);
      if (Math.hypot(target.x - citizen.x, target.z - citizen.z) > 0.1) return;
      const options = citizen.to.next.filter(node => node !== citizen.from);
      const next = options.length ? options : citizen.to.next;
      citizen.from = citizen.to;
      citizen.to = next[Math.floor(Math.random() * next.length)];
      if (Math.random() < 0.3) citizen.wait = 1.5 + Math.random() * 3.5;
    });
  }

  function drawCitizens(now) {
    citizens.forEach(citizen => {
      if (!onScreen(citizen.x, citizen.z)) return;
      const frame = citizen.moving ? Math.round(Math.sin(now / 115 + citizen.phase) * 2) : 0;
      groundLift = groundHeight(citizen.x, citizen.z);
      drawBaked(`citizen-${citizen.look}-${frame}`, citizen.x, citizen.z,
        () => drawPerson(0, 0, 0, CITIZEN_LOOKS[citizen.look], frame / 2), citizen.angle, citizen.kid ? 0.68 : 1);
      if (citizen.dog) {
        const dogX = citizen.x + Math.sin(citizen.angle + 0.75) * 0.95;
        const dogZ = citizen.z + Math.cos(citizen.angle + 0.75) * 0.95;
        drawBaked(`dog-${frame}`, dogX, dogZ, () => {
          const fur = [0.76, 0.52, 0.3];
          drawSphere(0, 0.34, 0, 0.27, 0.29, 0.6, fur);
          drawSphere(0, 0.52, 0.32, 0.25, 0.25, 0.28, fur);
          drawSphere(0, 0.47, 0.47, 0.13, 0.12, 0.18, [0.95, 0.88, 0.76]);
          drawSphere(0, 0.5, 0.55, 0.06, 0.05, 0.05, [0.1, 0.08, 0.07]);
          [-1, 1].forEach(side => {
            drawSphere(side * 0.12, 0.6, 0.28, 0.08, 0.2, 0.12, [0.48, 0.3, 0.17]);
            drawBox(side * 0.09, 0.13, 0.19 + side * frame * 0.04, 0.08, 0.27, 0.08, fur);
            drawBox(side * 0.09, 0.13, -0.19 - side * frame * 0.04, 0.08, 0.27, 0.08, fur);
          });
          drawBox(0, 0.52, -0.32, 0.06, 0.26, 0.06, fur);
        }, citizen.angle);
      }
    });
    groundLift = 0;
  }

  function updateVisitors(deltaSeconds) {
    const now = Date.now();
    const maxMarketVisitors = Math.min(4, 2 + Math.floor(populationDemand() / 2));
    if (now >= nextVisitorAt && visitors.length < maxMarketVisitors) {
      visitors.push(createVisitor());
      nextVisitorAt = now + Math.max(6000, 12000 - populationDemand() * 900) + Math.random() * 3000;
    }
    visitors.forEach((visitor, index) => {
      if (visitor.phase === "llegando") {
        const target = { x: MARKET.x - 0.9 + index * 0.8, z: MARKET.z + 1.7 };
        moveAgent(visitor, target, deltaSeconds, 2.5);
        if (Math.hypot(visitor.x - target.x, visitor.z - target.z) < 0.35) {
          visitor.phase = "comprando";
          visitor.waitUntil = now + 8000;
        }
      } else if (visitor.phase === "comprando" && now >= visitor.waitUntil) {
        visitor.phase = "saliendo";
      } else if (visitor.phase === "saliendo") {
        moveAgent(visitor, { x: 27, z: 1.7 }, deltaSeconds, 2.6);
      }
    });
    for (let index = visitors.length - 1; index >= 0; index -= 1) {
      if (visitors[index].phase === "saliendo" && visitors[index].x >= 26) {
        visitors.splice(index, 1);
      }
    }
    const buyers = visitors.filter(visitor => visitor.phase === "comprando").length +
      townVisitors.filter(visitor => visitor.phase === "comprando").length;
    const totalVisitors = visitors.length + townVisitors.length;
    const visitorText = buyers
      ? `${buyers} ${buyers === 1 ? "cliente comprando" : "clientes comprando"} 🛍️`
      : totalVisitors ? "Clientes en camino 🛍️" : "";
    elements.visitorLabel.hidden = !visitorText;
    if (visitorText && elements.visitorLabel.textContent !== visitorText) {
      elements.visitorLabel.textContent = visitorText;
    }
  }

  function updateTractor(deltaSeconds) {
    const vehicle = state.tractorVehicle;
    if (!state.tractor || !vehicle) return false;
    const now = Date.now();
    const readyPlot = barnFreeSpace() > 0
      ? state.plots.find(p => p.crop && now - p.crop.plantedAt >= p.crop.growMs)
      : null;
    const emptyPlot = !readyPlot && barnFreeSpace() > 0 && state.money >= CROPS[selectedSeed].cost
      ? state.plots.find(p => !p.crop)
      : null;
    const targetPlot = readyPlot || emptyPlot;

    if (targetPlot) {
      const target = { x: targetPlot.x, z: targetPlot.z };
      const distance = Math.hypot(target.x - vehicle.x, target.z - vehicle.z);
      if (distance < 0.75) {
        if (readyPlot && readyPlot.crop) {
          if (storeInBarn(readyPlot.crop.type, 1)) {
            readyPlot.crop = null;
            bumpMission("harvest", 1);
            updateHud();
            saveGame();
          }
        } else if (emptyPlot && !emptyPlot.crop && state.money >= CROPS[selectedSeed].cost) {
          const crop = CROPS[selectedSeed];
          state.money -= crop.cost;
          emptyPlot.crop = {
            type: selectedSeed,
            plantedAt: now,
            growMs: cropGrowMs(selectedSeed)
          };
          updateHud();
          saveGame();
        }
        return false;
      }
      vehicle.angle = moveAgent(vehicle, target, deltaSeconds, 3.8);
      return true;
    }

    const target = TRACTOR_ROUTE[vehicle.targetIndex];
    const distance = Math.hypot(target.x - vehicle.x, target.z - vehicle.z);
    if (distance < 0.15) {
      vehicle.targetIndex = (vehicle.targetIndex + 1) % TRACTOR_ROUTE.length;
      return false;
    }
    vehicle.angle = moveAgent(vehicle, target, deltaSeconds, 3.4);
    return true;
  }

  function processBusinessQueues(elapsed) {
    let changed = false;
    Object.entries(state.businesses).forEach(([kind, business]) => {
      if (!Array.isArray(business.queue)) business.queue = [];
      // El tiempo que sobra de un producto se aprovecha en el siguiente de la cola.
      let left = elapsed;
      while (business.queue.length > 0) {
        const spent = Math.min(left, business.queue[0].remainingMs);
        business.queue[0].remainingMs -= spent;
        left -= spent;
        if (business.queue[0].remainingMs > 0) break;
        const finished = business.queue.shift();
        if (kind === "mill") {
          state.feed[finished.productKey] += finished.yields || 6;
        } else {
          const shelf = shopShelf(kind);
          business.products[finished.productKey] = (business.products[finished.productKey] || 0) + 1;
          shelf.push(finished.name);
        }
        changed = true;
      }
    });
    return changed;
  }

  function drawConstructionSite(x, z, w = 4.6, d = 4.2) {
    drawBox(x, -0.05, z, w, 0.08, d, [0.76, 0.67, 0.48]);
    const post = [0.64, 0.42, 0.22];
    [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]].forEach(([dx, dz]) => {
      drawBox(x + dx, 0.35, z + dz, 0.16, 0.7, 0.16, post);
    });
    drawBox(x, 0.48, z - d / 2, w, 0.1, 0.1, [0.95, 0.78, 0.22]);
    drawBox(x, 0.48, z + d / 2, w, 0.1, 0.1, [0.95, 0.78, 0.22]);
  }

  function drawLandscape(now) {
    // Pinares en las faldas de la cordillera
    shadowless = true;
    meshes.rangePines.forEach(layer => drawMesh(layer.mesh, 0, 0, 0, 1, 1, 1, layer.color));
    shadowless = false;

    // Río animado con orillas de arena, desde la cascada hasta el mar
    const seaZ = SEA_Z;
    const riverStart = -34;
    const riverEnd = seaZ - 1.6;
    const riverCenter = (riverStart + riverEnd) / 2;
    setMaterial(MAT.dirt);
    drawBox(-11, -0.13, riverCenter, 4.1, 0.08, riverEnd - riverStart, [0.8, 0.72, 0.5]);
    drawBox(0, -0.16, seaZ - 2.2, 520, 0.08, 2.4, [0.88, 0.79, 0.56]);
    setMaterial(MAT.river);
    drawBox(-11, -0.1, riverCenter, 3.2, 0.08, riverEnd - riverStart, [0.16, 0.54, 0.8]);
    // Cascada escalonada apoyada en la ladera
    const waterfallZ = -24.8;
    setMaterial(MAT.waterfall);
    [[1.3, 2.8, 0], [3.7, 2.4, -1.5], [5.8, 2.2, -2.9]].forEach(([wy, height, dz], index) => {
      drawBox(-11, wy, waterfallZ + dz - 1.4, 2.5 - index * 0.35, height, 3.2, [0.42, 0.76, 0.94]);
    });
    setMaterial(MAT.cloud);
    for (let i = 0; i < 5; i += 1) {
      const puff = 0.9 + Math.sin(now / 260 + i * 1.7) * 0.18;
      drawSphere(-12.2 + i * 0.6, 0.08, waterfallZ + 0.4 + (i % 2) * 0.35, puff, 0.5 * puff, puff, [0.95, 0.99, 1]);
    }
    setMaterial(MAT.plain);

    BRIDGES.forEach(drawBridge);
    setMaterial(MAT.plain);
    // Animated Red & Blue Pickup Trucks driving along the main avenue
    const truckT = ((now / 170) % 126) - 63;
    drawPickupTruck(-6 + Math.abs(truckT), -0.75, [0.88, 0.22, 0.18], [0.96, 0.78, 0.18], truckT >= 0 ? 1 : -1);
    const blueT = (((now / 200) + 50) % 126) - 63;
    drawPickupTruck(-6 + Math.abs(blueT), 0.75, [0.18, 0.48, 0.88], [0.96, 0.52, 0.14], blueT >= 0 ? 1 : -1);

    // Southern Sea Harbor with wooden pier & 3 colorful sailboats (Green, Orange, Purple!)
    setMaterial(MAT.sea);
    drawBox(0, -0.14, seaZ + 98, 520, 0.12, 200, [0.1, 0.47, 0.76]);
    setMaterial(MAT.plain);
    setMaterial(MAT.wood);
    drawBox(18, 0.06, seaZ - 1.2, 16, 0.22, 3.2, [0.64, 0.45, 0.26]);
    drawBox(18, 0.06, seaZ + 1.8, 6.5, 0.22, 3.6, [0.64, 0.45, 0.26]);
    setMaterial(MAT.plain);
    const sailColors = [[0.22, 0.76, 0.34], [0.95, 0.54, 0.16], [0.62, 0.32, 0.84]];
    sailColors.forEach((sc, idx) => {
      const sx = 12.5 + idx * 5.2;
      const bob = Math.sin(now / 480 + idx * 1.4) * 0.1;
      const sz = seaZ + 4.3 + Math.cos(now / 620 + idx) * 0.25;
      drawBox(sx, 0.22 + bob, sz, 1.5, 0.38, 2.9, [0.95, 0.94, 0.9]);
      drawBox(sx, 0.38 + bob, sz, 1.3, 0.14, 2.6, [0.68, 0.42, 0.22]);
      drawCone(sx, 1.65 + bob, sz, 0.18, 2.3, 1.65, sc, 4);
    });

    // Pine forest & pink cherry trees & town streetlights
    drawTownGreenery();
    drawBoat(now, seaZ);
    shadowless = true;
    drawDucks(now);
    shadowless = false;

    Object.values(meshes.scenery).forEach(layers => layers.forEach(layer => drawMesh(layer.mesh, 0, 0, 0, 1, 1, 1, layer.color)));

    // Spinning windmill
    const wx = -6.5, wz = -15;
    drawMesh(meshes.cylinder, wx, 0.15, wz, 2.1, 0.5, 2.1, [0.62, 0.59, 0.55]);
    drawMesh(meshes.cylinder, wx, 1.1, wz, 1.8, 1.8, 1.8, [0.95, 0.91, 0.82]);
    drawMesh(meshes.cylinder, wx, 2.6, wz, 1.5, 1.6, 1.5, [0.97, 0.93, 0.85]);
    setMaterial(MAT.roof);
    drawMesh(meshes.pine, wx, 3.9, wz, 2.0, 1.1, 2.0, [0.76, 0.28, 0.22]);
    setMaterial(MAT.plain);
    drawBox(wx, 0.7, wz + 0.88, 0.55, 1.1, 0.12, [0.45, 0.28, 0.18]);
    drawWindow(wx, 1.9, wz + 0.82, 0.4, 0.45, "south");
    const bladeAngle = now / 450;
    drawMesh(meshes.wheel, wx, 3.1, wz + 0.95, 0.36, 0.36, 0.5, [0.45, 0.28, 0.18]);
    for (let blade = 0; blade < 4; blade += 1) {
      const roll = bladeAngle / 2 + blade * Math.PI / 2;
      drawRolled(meshes.box, wx, 3.1, wz + 1.15, 0.1, 2.0, 0.08, [0.55, 0.36, 0.22], roll, 1.0);
      drawRolled(meshes.box, wx, 3.1, wz + 1.18, 0.46, 1.35, 0.04, [0.98, 0.95, 0.87], roll, 1.25);
    }

    // Nubes esponjosas al fondo, sin tapar la granja
    setMaterial(MAT.cloud);
    for (let c = 0; c < 7; c += 1) {
      const cx = (((now / 650) + c * 26) % 180) - 90;
      const cz = -34 - (c % 3) * 9;
      const cy = 19 + (c % 2) * 3.5;
      const size = 0.9 + (c % 3) * 0.22;
      drawSphere(cx, cy, cz, 6.4 * size, 2.2 * size, 3.4 * size, [0.98, 0.99, 1]);
      drawSphere(cx - 1.3 * size, cy + 0.8 * size, cz, 3.4 * size, 2.6 * size, 2.8 * size, [0.98, 0.99, 1]);
      drawSphere(cx + 1.2 * size, cy + 0.6 * size, cz + 0.3, 3.0 * size, 2.2 * size, 2.6 * size, [0.98, 0.99, 1]);
    }
    setMaterial(MAT.plain);

    // Unlockable expansion zones (construction sites until unlocked)
    if (state.unlockedZones.river) {
      // Una pradera a cada lado, sin tapar el río
      setMaterial(MAT.grass);
      drawBox(-14.3, -0.12, 21.5, 2.4, 0.08, 6.0, [0.46, 0.74, 0.38]);
      drawBox(-6.6, -0.12, 21.5, 3.4, 0.08, 6.0, [0.46, 0.74, 0.38]);
      setMaterial(MAT.plain);
      drawBuildingShell(-5.9, 21.5, 2.2, 1.5, 2.2, [0.97, 0.93, 0.85], [0.84, 0.36, 0.46], 1.0);
      drawDoor(-7.02, 21.5, [0.36, 0.5, 0.62]);
      drawWindow(-5.9, 0.9, 22.62, 0.8, 0.6, "south");
      drawFlowerBox(-5.9, 0.46, 22.76, 0.9, "south");
    } else {
      drawConstructionSite(-5.9, 21.5, 4.3, 4.4);
    }

    if (state.unlockedZones.mountain) {
      drawBuildingShell(-30, -20, 4.4, 1.9, 3.4, [0.6, 0.41, 0.26], [0.92, 0.95, 0.98], 1.7, meshes.gableRoof);
      drawBox(-30, 0.68, -18.27, 0.8, 1.2, 0.1, [0.36, 0.22, 0.14]);
      [-1.4, 1.4].forEach(dx => drawWindow(-30 + dx, 1.05, -18.28, 0.8, 0.7, "south"));
      drawTree(-34, -18, 1.1);
      drawTree(-26, -18, 1.0);
    } else {
      drawConstructionSite(-30, -20, 5.5, 4.8);
    }

    if (state.unlockedZones.district) {
      drawBox(52, -0.06, 23, 8.6, 0.08, 8, [0.76, 0.74, 0.68]);
      drawSphere(52, 0.45, 23, 3.2, 0.7, 3.2, [0.68, 0.7, 0.74]);
      const jet = 1.0 + Math.sin(now / 180) * 0.28;
      drawSphere(52, 1.1 + jet * 0.3, 23, 1.2, jet, 1.2, [0.35, 0.78, 0.98]);
    } else {
      drawConstructionSite(52, 23, 7.5, 5.5);
    }
  }

  // Edificios públicos vistos desde fuera
  const CIVIC_BUILDERS = {
    school() {
      drawBuildingShell(0, 0, 4.4, 2.9, 3.6, [0.93, 0.7, 0.42], [0.62, 0.25, 0.2], 0.9, meshes.hipRoof, false);
      drawBox(0, 1.5, 0, 4.48, 0.1, 3.68, [0.99, 0.96, 0.88]);
      [0.85, 2.2].forEach(y => [-1.6, -0.55, 0.55, 1.6].forEach(dx => drawWindow(dx, y, 1.82, 0.66, 0.72, "south")));
      [-1.25, 1.25].forEach(dz => drawWindow(-2.22, 0.95, dz, 0.7, 0.75, "west"));
      drawDoor(-2.22, 0, [0.2, 0.42, 0.5], 1.4);
      // Torre del reloj
      drawBox(0, 3.75, 0.3, 1.15, 1.5, 1.15, [0.97, 0.78, 0.5]);
      setMaterial(MAT.roof);
      drawMesh(meshes.pyramid, 0, 4.85, 0.3, 1.5, 0.8, 1.5, [0.62, 0.25, 0.2]);
      setMaterial(MAT.plain);
      drawMesh(meshes.wheel, 0, 3.9, 0.9, 0.72, 0.72, 0.06, [0.35, 0.25, 0.2]);
      drawMesh(meshes.wheel, 0, 3.9, 0.93, 0.62, 0.62, 0.06, [0.99, 0.98, 0.94]);
      drawBox(0, 4.0, 0.97, 0.05, 0.22, 0.02, [0.15, 0.13, 0.13]);
      drawBox(0.08, 3.9, 0.97, 0.18, 0.05, 0.02, [0.15, 0.13, 0.13]);
      // Patio: rayuela y tobogán
      [0, 1, 2, 3].forEach(i => drawBox(-1.7 + i * 0.42, 0.02, 2.45, 0.38, 0.04, 0.38, PETALS[i]));
      drawBox(1.5, 0.62, 2.4, 0.08, 1.2, 0.08, STEEL);
      drawBox(1.5, 0.62, 2.1, 0.08, 1.2, 0.08, STEEL);
      drawBox(1.5, 1.2, 2.25, 0.5, 0.08, 0.5, [0.95, 0.75, 0.2]);
      for (let i = 0; i < 6; i += 1) drawBox(1.24 - i * 0.17, 1.12 - i * 0.18, 2.25, 0.2, 0.07, 0.42, [0.9, 0.3, 0.25]);
    },
    hospital() {
      drawBuildingShell(0, 0, 4.6, 3.6, 3.6, [0.95, 0.97, 0.98], [0.3, 0.58, 0.7], 0.35, meshes.hipRoof, false);
      [1.25, 2.45].forEach(y => drawBox(0, y, 0, 4.68, 0.12, 3.68, [0.36, 0.68, 0.78]));
      [0.72, 1.85, 3.0].forEach(y => [-1.65, -0.55, 0.55, 1.65].forEach(dx => drawWindow(dx, y, 1.82, 0.78, 0.62, "south")));
      [1.85, 3.0].forEach(y => [-1.1, 0, 1.1].forEach(dz => drawWindow(-2.32, y, dz, 0.7, 0.62, "west")));
      drawDoor(-2.32, 0, [0.45, 0.75, 0.85], 1.45);
      drawBox(-2.75, 1.72, 0, 1.1, 0.12, 2.0, [0.88, 0.25, 0.27]);
      [-0.85, 0.85].forEach(dz => drawMesh(meshes.cylinder, -3.15, 0.86, dz, 0.1, 1.7, 0.1, STEEL));
      // Cruz en la azotea
      drawBox(0.9, 4.4, 0.3, 0.42, 1.25, 0.3, [0.88, 0.22, 0.24]);
      drawBox(0.9, 4.4, 0.3, 1.25, 0.42, 0.3, [0.88, 0.22, 0.24]);
      // Ambulancia
      drawBox(-0.9, 0.58, 2.42, 1.5, 0.7, 0.72, [0.98, 0.98, 0.98]);
      drawBox(-1.85, 0.46, 2.42, 0.5, 0.46, 0.68, [0.98, 0.98, 0.98]);
      drawBox(-1.72, 0.76, 2.42, 0.3, 0.26, 0.62, [0.4, 0.62, 0.75]);
      drawBox(-1.1, 0.5, 2.42, 1.96, 0.14, 0.75, [0.88, 0.25, 0.27]);
      drawBox(-1.2, 1.0, 2.42, 0.2, 0.12, 0.4, [0.3, 0.6, 0.98]);
      [-1.7, -0.55].forEach(dx => [2.08, 2.76].forEach(dz => drawMesh(meshes.wheel, dx, 0.2, dz, 0.36, 0.36, 0.1, [0.14, 0.14, 0.16])));
    },
    fire() {
      drawBuildingShell(0, 0, 4.6, 2.4, 3.6, [0.8, 0.28, 0.22], [0.36, 0.36, 0.4], 0.4, meshes.hipRoof, false);
      // Dos cocheras; de una asoma el camión
      [-1.15, 1.0].forEach((dx, i) => {
        drawBox(dx, 0.95, 1.82, 1.75, 1.8, 0.08, [0.98, 0.96, 0.92]);
        drawBox(dx, 0.92, 1.86, 1.5, 1.6, 0.06, i ? [0.93, 0.93, 0.95] : [0.12, 0.12, 0.15]);
        if (i) [0.4, 0.8, 1.2].forEach(y => drawBox(dx, y, 1.9, 1.5, 0.05, 0.04, [0.7, 0.72, 0.76]));
      });
      drawBox(-1.15, 0.72, 2.15, 1.05, 0.95, 1.1, [0.9, 0.16, 0.14]);
      drawBox(-1.15, 0.96, 2.72, 0.9, 0.4, 0.05, [0.45, 0.68, 0.8]);
      drawBox(-1.15, 0.42, 2.72, 1.1, 0.12, 0.08, [0.95, 0.95, 0.95]);
      [-0.36, 0.36].forEach(d => drawSphere(-1.15 + d, 0.56, 2.72, 0.16, 0.16, 0.08, [1, 0.95, 0.7]));
      drawBox(-1.15, 1.25, 2.4, 0.5, 0.12, 0.18, [0.3, 0.6, 0.98]);
      [-0.55, 0.55].forEach(d => drawBox(-1.15 + d, 0.22, 2.4, 0.14, 0.42, 0.42, [0.13, 0.13, 0.15]));
      drawDoor(-2.32, 0.2, [0.2, 0.24, 0.3], 1.35);
      drawWindow(-2.32, 1.3, -1.1, 0.7, 0.7, "west");
      // Torre de mangueras
      drawBox(1.5, 2.7, -0.9, 1.25, 5.2, 1.25, [0.72, 0.24, 0.19]);
      drawWindow(1.5, 4.5, -0.26, 0.6, 0.7, "south");
      setMaterial(MAT.roof);
      drawMesh(meshes.pyramid, 1.5, 5.65, -0.9, 1.6, 0.75, 1.6, [0.36, 0.36, 0.4]);
      setMaterial(MAT.plain);
    },
    townhall() {
      const stone = [0.95, 0.9, 0.8], white = [0.99, 0.97, 0.92];
      drawBuildingShell(0, 0, 4.4, 2.9, 3.4, stone, [0.35, 0.48, 0.52], 0.8, meshes.hipRoof, false);
      // Pórtico con columnas en la fachada
      drawBox(0, 0.1, 2.15, 3.6, 0.2, 1.0, [0.82, 0.79, 0.73]);
      [-1.45, -0.5, 0.5, 1.45].forEach(dx => {
        drawMesh(meshes.cylinder, dx, 1.3, 2.35, 0.26, 2.3, 0.26, white);
        drawBox(dx, 2.42, 2.35, 0.38, 0.14, 0.38, white);
      });
      drawBox(0, 2.6, 2.12, 3.7, 0.26, 0.95, white);
      drawMesh(meshes.gableRoof, 0, 3.02, 2.12, 3.9, 0.62, 1.05, stone);
      drawBox(0, 0.9, 1.74, 0.9, 1.5, 0.1, [0.42, 0.25, 0.16]);
      [-1.0, 1.0].forEach(dx => drawWindow(dx, 1.35, 1.72, 0.55, 1.1, "south"));
      drawDoor(-2.22, 0, [0.42, 0.25, 0.16], 1.5);
      [-1.1, 1.1].forEach(dz => drawWindow(-2.22, 1.5, dz, 0.6, 1.1, "west"));
      // Torre con reloj y cúpula
      drawBox(0, 4.0, 0, 1.3, 1.6, 1.3, stone);
      drawBox(0, 4.82, 0, 1.5, 0.12, 1.5, white);
      drawSphere(0, 4.95, 0, 1.25, 1.25, 1.25, [0.36, 0.6, 0.58]);
      drawMesh(meshes.cylinder, 0, 5.85, 0, 0.06, 0.8, 0.06, [0.9, 0.75, 0.35]);
      drawMesh(meshes.wheel, 0, 4.1, 0.67, 0.82, 0.82, 0.06, [0.9, 0.75, 0.35]);
      drawMesh(meshes.wheel, 0, 4.1, 0.7, 0.7, 0.7, 0.06, [0.99, 0.98, 0.94]);
      drawBox(0, 4.22, 0.75, 0.05, 0.26, 0.02, [0.15, 0.13, 0.13]);
      drawBox(-0.1, 4.1, 0.75, 0.22, 0.05, 0.02, [0.15, 0.13, 0.13]);
    },
    cinema() {
      drawBuildingShell(0, 0, 4.4, 3.2, 3.6, [0.29, 0.25, 0.44], [0.2, 0.18, 0.3], 0.3, meshes.hipRoof, false);
      // Marquesina con bombillas y torre luminosa
      drawBox(0, 1.75, 2.2, 3.9, 0.5, 0.9, [0.86, 0.2, 0.26]);
      drawBox(0, 1.75, 2.67, 3.6, 0.34, 0.05, [0.99, 0.97, 0.9]);
      setMaterial(MAT.glow);
      for (let i = 0; i < 13; i += 1) [1.53, 1.97].forEach(y => drawSphere(-1.86 + i * 0.31, y, 2.68, 0.1, 0.1, 0.1, [1, 0.88, 0.45]));
      for (let i = 0; i < 7; i += 1) [-0.42, 0.42].forEach(d => drawSphere(1.65 + d, 2.4 + i * 0.36, 1.98, 0.11, 0.11, 0.11, [1, 0.88, 0.45]));
      setMaterial(MAT.plain);
      drawBox(1.65, 3.2, 1.7, 0.95, 2.8, 0.5, [0.86, 0.2, 0.26]);
      drawBox(1.65, 4.72, 1.7, 0.6, 0.3, 0.5, [0.98, 0.8, 0.3]);
      [-0.55, 0.55].forEach(dx => drawBox(dx, 0.75, 1.84, 0.95, 1.35, 0.08, [0.55, 0.78, 0.9]));
      [-1.6, 1.65].forEach((dx, i) => {
        drawBox(dx, 0.85, 1.83, 0.72, 1.0, 0.08, [0.95, 0.8, 0.35]);
        drawBox(dx, 0.85, 1.88, 0.6, 0.88, 0.04, i ? [0.3, 0.6, 0.45] : [0.35, 0.5, 0.8]);
        drawSphere(dx, 0.9, 1.92, 0.34, 0.34, 0.06, i ? [0.95, 0.75, 0.2] : [0.98, 0.85, 0.6]);
      });
      drawDoor(-2.22, 0, [0.86, 0.2, 0.26], 1.4);
    }
  };
  const CIVIC_SIGNS = { school: [2.75, 0.4], hospital: [4.45, -1.1], fire: [2.75, 0], townhall: [2.0, 0], cinema: [3.05, -0.75] };

  function drawCivicBuildings(now) {
    Object.keys(CIVIC_BUILDERS).filter(isOnMap).forEach((kind, i) => {
      const b = TOWN_BUILDINGS[kind];
      if (!onScreen(b.x, b.z)) return;
      drawShadow(b.x, b.z, 4.6, 3.8);
      drawBaked(`civic-${kind}-${nightLights}`, b.x, b.z, CIVIC_BUILDERS[kind]);
      const [height, dx] = CIVIC_SIGNS[kind];
      drawSign(kind, b.x + dx, height, b.z + (kind === "townhall" ? 2.62 : 1.98), kind === "townhall" ? 0.95 : 1.4, -0.16);
      if (kind === "fire" && city.status(kind) === "todo" && now % 700 < 350) {
        setMaterial(MAT.glow);
        drawSphere(b.x - 1.15, 1.5, b.z + 2.4, 0.55, 0.4, 0.4, [0.5, 0.78, 1]);
        setMaterial(MAT.plain);
      }
      if (state.buildings[kind]) drawShopkeeper(b.x - 2.9, b.z + 0.9, kind, now, 0.8 + i * 1.3);
    });
  }

  function drawConstructedBuildings(now) {
    drawCivicBuildings(now);
    if (isOnMap("library")) {
      const b = TOWN_BUILDINGS.library;
      drawBaked(`library-${nightLights}`, b.x, b.z, () => {
        drawBuildingShell(0, 0, 4.2, 2.5, 3.6, [0.9, 0.84, 0.72], [0.32, 0.44, 0.62], 1.2, meshes.hipRoof, false);
        drawDoor(-2.12, 0, [0.38, 0.24, 0.14], 1.35);
        [-1.45, -0.6, 0.6, 1.45].forEach(dz => drawMesh(meshes.cylinder, -2.42, 1.2, dz, 0.24, 2.3, 0.24, [0.98, 0.97, 0.93]));
        drawBox(-2.4, 2.4, 0, 0.6, 0.24, 3.5, [0.98, 0.97, 0.93]);
        drawBox(-2.5, 0.06, 0, 0.9, 0.18, 3.5, [0.8, 0.78, 0.74]);
        [-1.3, 0, 1.3].forEach(dx => drawWindow(dx, 1.35, 1.82, 0.7, 1.2, "south"));
      });
      drawSign("library", b.x, 3.1, b.z + 1.98, 1.6, -0.16);
    }
    if (isOnMap("burger")) {
      const b = TOWN_BUILDINGS.burger;
      drawBaked(`burger-${nightLights}`, b.x, b.z, () => {
        drawBuildingShell(0, 0, 4.0, 1.9, 3.2, [0.98, 0.88, 0.55], [0.86, 0.24, 0.18], 0.7, meshes.hipRoof, false);
        drawDoor(-2.02, 0, [0.72, 0.2, 0.16]);
        drawAwning(-2.32, 1.62, 0, 3.0, [0.88, 0.24, 0.18]);
        [-1.05, 1.05].forEach(dx => drawWindow(dx, 1.05, 1.62, 1.1, 0.8, "south"));
      });
      drawSign("burger", b.x, 2.5, b.z + 1.98, 1.55, -0.16);
      // Hamburguesa gigante en el tejado
      drawBaked(`burger-roof-${nightLights}`, b.x, b.z, () => {
        drawMesh(meshes.cylinder, 0, 2.85, 0, 1.7, 0.3, 1.7, [0.9, 0.62, 0.3]);
        drawMesh(meshes.cylinder, 0, 3.06, 0, 1.9, 0.12, 1.9, [0.42, 0.74, 0.3]);
        drawMesh(meshes.cylinder, 0, 3.22, 0, 1.75, 0.22, 1.75, [0.42, 0.24, 0.15]);
        drawBox(0, 3.36, 0, 1.45, 0.07, 1.45, [0.99, 0.78, 0.22], 0.6);
        drawSphere(0, 3.42, 0, 1.85, 1.1, 1.85, [0.92, 0.64, 0.3]);
      });
      drawShopkeeper(b.x - 2.3, b.z + 0.55, "burger", now, 2.1);
    }
    if (isOnMap("hotel")) {
      const b = TOWN_BUILDINGS.hotel;
      drawBaked(`hotel-${nightLights}`, b.x, b.z, () => {
        drawBuildingShell(0, 0, 4.2, 3.6, 3.6, [0.97, 0.92, 0.82], [0.2, 0.5, 0.48], 1.2);
        drawDoor(-2.12, 0, [0.2, 0.42, 0.42], 1.35);
        drawAwning(-2.4, 1.75, 0, 1.6, [0.2, 0.5, 0.48]);
        [1.0, 2.7].forEach(y => [-1.35, 0, 1.35].forEach(dx => {
          drawWindow(dx, y, 1.82, 0.7, 0.9, "south");
          if (y > 2) drawFlowerBox(dx, y - 0.62, 1.98, 0.8, "south");
        }));
        [-1.2, 0, 1.2].forEach(dz => drawWindow(-2.12, 2.7, dz, 0.62, 0.9, "west"));
        drawBox(0, 1.86, 0, 4.28, 0.1, 3.68, [0.98, 0.97, 0.93]);
      });
      drawSign("hotel", b.x, 4.35, b.z + 1.98, 1.6, -0.16);
      drawShopkeeper(b.x - 2.4, b.z + 0.65, "hotel", now, 3.6);
    }
    if (isOnMap("helipad")) {
      const b = TOWN_BUILDINGS.helipad;
      drawBox(b.x, -0.02, b.z, 5.2, 0.16, 5.2, [0.36, 0.39, 0.43]);
      drawBox(b.x, 0.07, b.z, 0.35, 0.04, 2.0, [0.98, 0.86, 0.22]);
      drawBox(b.x - 0.65, 0.07, b.z, 0.35, 0.04, 2.0, [0.98, 0.86, 0.22]);
      drawBox(b.x - 0.32, 0.07, b.z, 0.95, 0.04, 0.35, [0.98, 0.86, 0.22]);
      drawSign("helipad", b.x - 0.4, 1.6, b.z + 2.3, 1.3, -0.16, true);
      const hover = 0.15 + Math.sin(now / 350) * 0.08;
      drawSphere(b.x + 0.1, 0.95 + hover, b.z, 2.3, 1.25, 1.3, [0.2, 0.56, 0.86]);
      drawSphere(b.x - 0.5, 1.02 + hover, b.z, 1.25, 0.95, 1.12, [0.62, 0.86, 0.95]);
      drawBox(b.x + 1.8, 1.05 + hover, b.z, 1.9, 0.22, 0.22, [0.18, 0.48, 0.76]);
      drawBox(b.x + 2.65, 1.35 + hover, b.z, 0.3, 0.75, 0.1, [0.95, 0.75, 0.2]);
      drawRolled(meshes.box, b.x + 2.65, 1.3 + hover, b.z + 0.14, 0.1, 0.95, 0.04, [0.18, 0.2, 0.24], now / 60);
      drawMesh(meshes.cylinder, b.x + 0.2, 1.52 + hover, b.z, 0.14, 0.3, 0.14, [0.18, 0.2, 0.24]);
      [-0.52, 0.52].forEach(dz => drawBox(b.x + 0.1, 0.25 + hover, b.z + dz, 1.9, 0.08, 0.1, [0.25, 0.28, 0.32]));
      drawBox(b.x + 0.2, 1.7 + hover, b.z, 3.6, 0.05, 0.18, [0.18, 0.2, 0.24], now / 80);
      drawBox(b.x + 0.2, 1.7 + hover, b.z, 0.18, 0.05, 3.6, [0.18, 0.2, 0.24], now / 80);
      drawShopkeeper(b.x - 2.5, b.z + 0.8, "helipad", now, 5.0);
    }
  }

  function drawHouse(i, hx, hz) {
    const roofColors = [[0.78, 0.28, 0.24], [0.26, 0.48, 0.72], [0.85, 0.56, 0.2], [0.34, 0.62, 0.42]];
    const walls = [[0.97, 0.93, 0.84], [0.88, 0.93, 0.97], [0.98, 0.88, 0.78], [0.9, 0.95, 0.86]];
    drawBuildingShell(hx, hz, 2.8, 1.6, 2.6, walls[i % walls.length], roofColors[i % roofColors.length], 1.25, i % 2 ? meshes.hipRoof : meshes.gableRoof);
    drawDoor(hx - 1.42, hz, roofColors[(i + 1) % roofColors.length]);
    drawWindow(hx, 0.92, hz + 1.32, 0.9, 0.66, "south");
    drawFlowerBox(hx, 0.44, hz + 1.46, 1.0, "south");
    drawSphere(hx - 1.2, 0.18, hz + 1.55, 0.7, 0.55, 0.6, [0.28, 0.62, 0.28]);
    drawBox(hx - 2.0, -0.07, hz, 1.1, 0.06, 0.8, [0.8, 0.74, 0.62]);
  }

  function visibleHouses() {
    return Math.min(MAX_VISIBLE_HOUSES, Math.max(1, state.township.houses));
  }

  function drawHouses() {
    // La casa que se está colocando se dibuja aparte para no rehacer las demás.
    const moving = builder && builder.id && builder.id.startsWith("house-") ? Number(builder.id.slice(6)) : -1;
    drawVersioned("houses", `${visibleHouses()}-${nightLights}-${moving}-${layoutVersion}`, () => {
      for (let i = 0; i < visibleHouses(); i += 1) if (i !== moving) drawHouse(i, houseSpots[i].x, houseSpots[i].z);
    });
    if (moving >= 0) drawHouse(moving, houseSpots[moving].x, houseSpots[moving].z);
  }

  function drawTrainStation(now) {
    const trackZ = -17.5;
    drawBox(5, -0.05, trackZ, 78, 0.08, 2.2, [0.45, 0.42, 0.38]);
    drawBox(5, 0.02, trackZ - 0.55, 78, 0.07, 0.12, [0.68, 0.7, 0.74]);
    drawBox(5, 0.02, trackZ + 0.55, 78, 0.07, 0.12, [0.68, 0.7, 0.74]);
    drawBox(20, 0.02, trackZ - 1.5, 7.5, 0.26, 1.0, [0.7, 0.67, 0.62]);
    drawBuildingShell(20, trackZ - 3.1, 5.2, 1.9, 2.2, [0.92, 0.82, 0.64], [0.66, 0.22, 0.18], 1.0);
    [-1.7, 0, 1.7].forEach(dx => drawWindow(20 + dx, 1.05, trackZ - 1.98, 0.8, 0.85, "south"));
    drawBaked("sleepers", 0, trackZ, () => {
    for (let sleeper = -33; sleeper <= 43; sleeper += 2) {
      drawBox(sleeper, -0.01, 0, 0.3, 0.05, 1.7, [0.38, 0.27, 0.18]);
    }
    });
    drawSign("train", 23.3, 1.9, trackZ - 1.4, 1.3, -0.16, true);
    const ts = state.township;
    let trainX = 20;
    if (ts.trainReturnsAt > now) {
      const progress = 1 - (ts.trainReturnsAt - now) / 15000;
      trainX = 20 + Math.sin(progress * Math.PI) * 28;
    }
    drawBox(trainX - 2.4, 0.75, trackZ, 2.4, 1.3, 1.4, [0.18, 0.42, 0.72]);
    drawMesh(meshes.cylinder, trainX - 3.2, 1.65, trackZ, 0.4, 0.75, 0.4, [0.22, 0.24, 0.28]);
    drawBox(trainX - 1.75, 1.75, trackZ, 1.0, 0.75, 1.3, [0.22, 0.48, 0.8]);
    drawBox(trainX - 1.75, 2.17, trackZ, 1.25, 0.1, 1.55, [0.85, 0.24, 0.2]);
    drawGlass(trainX - 1.75, 1.78, trackZ + 0.64, 0.6, 0.4, 0.06);
    drawSphere(trainX - 3.64, 0.95, trackZ, 0.18, 0.34, 0.34, [0.99, 0.9, 0.5]);
    [-3.2, -2.4, -1.6, -0.2, 1.0, 2.4, 3.6].forEach(dx => [-0.68, 0.68].forEach(dz => {
      drawMesh(meshes.wheel, trainX + dx, 0.26, trackZ + dz, 0.5, 0.5, 0.12, [0.18, 0.18, 0.2]);
    }));
    [-0.1, 0.4, 0.9].forEach(dx => drawSphere(trainX + dx, 1.22, trackZ, 0.6, 0.45, 0.9, [0.3, 0.22, 0.17]));
    [2.5, 3.0, 3.5].forEach(dx => drawSphere(trainX + dx, 1.22, trackZ, 0.55, 0.42, 0.9, [0.97, 0.75, 0.25]));
    drawBox(trainX + 0.4, 0.65, trackZ, 2.2, 1.0, 1.3, [0.82, 0.46, 0.2]);
    drawBox(trainX + 3.0, 0.65, trackZ, 2.2, 1.0, 1.3, [0.28, 0.62, 0.36]);
  }

  function drawMineEntrance() {
    const mx = -22;
    const mz = -18.5;
    drawSign("mine", mx - 2.0, 1.5, mz + 1.6, 1.1, -0.1, true);
    drawSphere(mx, 1.1, mz - 1.2, 5.8, 3.4, 4.2, [0.46, 0.42, 0.38]);
    drawBox(mx, 0.9, mz + 0.8, 2.3, 1.8, 0.8, [0.14, 0.12, 0.12]);
    drawBox(mx - 1.25, 0.95, mz + 1.1, 0.26, 2.0, 0.26, [0.48, 0.3, 0.16]);
    drawBox(mx + 1.25, 0.95, mz + 1.1, 0.26, 2.0, 0.26, [0.48, 0.3, 0.16]);
    drawBox(mx, 1.95, mz + 1.1, 2.9, 0.28, 0.3, [0.48, 0.3, 0.16]);
    drawBox(mx + 1.8, 0.42, mz + 2.2, 1.1, 0.65, 0.85, [0.36, 0.38, 0.42]);
    drawSphere(mx + 1.8, 0.8, mz + 2.2, 0.45, 0.35, 0.45, [0.96, 0.78, 0.22]);
  }

  function drawWeather(now) {
    if (!activeEvent || activeEvent.kind !== "rain") return;
    for (let i = 0; i < 28; i += 1) {
      const rx = ((i * 7.3) % 56) - 24;
      const rz = ((i * 5.1) % 34) - 16;
      const ry = 14 - (((now / 120 + i * 2.1) % 14));
      drawBox(rx, ry, rz, 0.08, 0.65, 0.08, [0.72, 0.88, 0.99]);
    }
  }

  function renderWorld(now, moving) {
    if (!gl || !meshes) return;
    const rect = elements.canvas.getBoundingClientRect();
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.floor(rect.width * pixelRatio));
    const height = Math.max(1, Math.floor(rect.height * pixelRatio));
    if (elements.canvas.width !== width || elements.canvas.height !== height) {
      elements.canvas.width = width;
      elements.canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    let sky = [0.74, 0.89, 0.96];
    let zenith = [0.3, 0.62, 0.9];
    let sunPower = 1;
    let tint = [1.0, 1.0, 1.0];
    const autoPhase = (now / 240000) % 1;
    const effectiveMode = timeOfDayMode !== "auto"
      ? timeOfDayMode
      : (activeEvent && activeEvent.kind === "golden_hour" ? "sunset"
        : (activeEvent && activeEvent.kind === "rain" ? "rain"
          : (autoPhase > 0.88 ? "night" : (autoPhase > 0.78 ? "sunset" : "day"))));
    if (effectiveMode === "sunset") {
      sky = [0.95, 0.68, 0.42];
      zenith = [0.45, 0.42, 0.66];
      sunPower = 1.1;
      tint = [1.06, 0.9, 0.76];
    } else if (effectiveMode === "night") {
      sky = [0.11, 0.17, 0.31];
      zenith = [0.03, 0.06, 0.16];
      sunPower = 0.45;
      tint = [0.58, 0.68, 0.92];
    } else if (effectiveMode === "rain") {
      sky = [0.48, 0.6, 0.72];
      zenith = [0.34, 0.44, 0.56];
      sunPower = 0.35;
      tint = [0.85, 0.9, 0.98];
    }
    const player = state.player;
    const focusX = (aerialView ? 14 : player.x * 0.55 + 2) + camPanX;
    const focusZ = (aerialView ? 6 : player.z * 0.55) + camPanZ;
    const eyeY = (aerialView ? 60 : 28) * cameraZoom;
    const horizontalOffset = aerialView ? [0, 30] : [6, 32];
    const yawCos = Math.cos(cameraYaw);
    const yawSin = Math.sin(cameraYaw);
    const eyeX = focusX + horizontalOffset[0] * yawCos - horizontalOffset[1] * yawSin;
    const eyeZ = focusZ + horizontalOffset[0] * yawSin + horizontalOffset[1] * yawCos;
    nightLights = effectiveMode === "night";
    if (interiorKind) {
      renderInterior(now, width, height);
      return;
    }
    monitorFrameRate(now);
    gl.useProgram(program);
    gl.uniform4f(locations.room, 0, 0, 0, 0);
    renderShadowMap(focusX, focusZ - 4);
    gl.clearColor(sky[0], sky[1], sky[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawSky(sky, zenith);
    gl.useProgram(program);
    gl.uniform3fv(locations.fogColor, sky);
    gl.uniform3fv(locations.lightTint, tint);
    gl.uniform3f(locations.eye, eyeX, eyeY, eyeZ);
    gl.uniform1f(locations.sun, sunPower);
    gl.uniform1f(locations.time, (now / 1000) % 3600);
    gl.uniform1i(locations.shadowMap, 0);
    gl.uniform1i(locations.signMap, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, signTexture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(locations.shadowOn, shadow && shadow.ready ? 1 : 0);
    if (shadow) {
      gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
      gl.uniformMatrix4fv(locations.shadowMatrix, false, shadow.matrix);
    }
    const viewProjection = computeViewProjection(
      Math.PI / 2.8,
      width / height,
      0.5,
      420,
      [eyeX, eyeY, eyeZ],
      [focusX, 0, focusZ]
    );
    gl.uniformMatrix4fv(locations.viewProjection, false, viewProjection);
    currentView = viewProjection;

    const zoneDepth = 8.2;
    const zoneCenterZ = 9.25;
    // La cordillera va primero: tapa la pradera que hay detrás y ahorra pintarla
    setMaterial(MAT.mountain);
    drawMesh(meshes.range, 0, 0, 0, 1, 1, 1, [0.5, 0.52, 0.55]);
    setMaterial(MAT.grass);
    drawBox(0, -0.38, 0, 520, 0.5, 520, [0.39, 0.68, 0.31]);
    drawBox(-26, -0.12, 7, 26, 0.05, 48, [0.36, 0.64, 0.27]);
    drawBox(3.75, -0.12, -zoneCenterZ, 22, 0.05, zoneDepth, [0.44, 0.65, 0.28]);
    drawBox(3.75, -0.12, zoneCenterZ, 22, 0.05, zoneDepth, [0.47, 0.73, 0.39]);
    setMaterial(MAT.dirt);
    drawStreets();
    setMaterial(MAT.plain);
    drawMarket(now);
    drawCoop(now);
    drawFeedMill(now);
    drawAnimalPen(COW_PEN, state.cows, "cow", now);
    drawAnimalPen(SHEEP_PEN, state.sheep, "sheep", now);
    Object.keys(CITY_SHOPS).forEach(kind => drawTownShop(kind, now));
    drawConstructedBuildings(now);
    drawLandscape(now);
    drawHouses();
    drawTrainStation(now);
    drawMineEntrance();
    drawWeather(now);
    const pulse = 0.08 + Math.sin(now / 280) * 0.03;
    const drawPad = (px, pz, active) => {
      drawBox(px, -0.04, pz, 1.7, 0.06, 1.7, active ? [0.28 + pulse, 0.86, 0.36] : [0.85, 0.82, 0.58]);
      drawBox(px, -0.01, pz, 1.2, 0.04, 1.2, active ? [0.82, 0.99, 0.72] : [0.95, 0.92, 0.78]);
    };
    ["burger", "hotel", "helipad", ...CIVIC].forEach(key => {
      if (!state.buildings[key]) return;
      const b = TOWN_BUILDINGS[key];
      drawPad(b.x - 2.6, b.z, isCivic(key) ? ["ready", "todo"].includes(city.status(key)) : shopShelf(key).length > 0 || craftableRecipes(key).length > 0);
    });
    const coopLayout = getCoopLayout();
    drawPad(coopLayout.x, coopLayout.front + 0.45, state.eggs > 0);
    drawPad(FEED_MILL.x + 3, FEED_MILL.z, craftableRecipes("mill").length > 0);
    drawPad(COW_PEN.x, COW_PEN.z + 2.4, state.milk > 0);
    drawPad(SHEEP_PEN.x, SHEEP_PEN.z + 2.4, state.wool > 0);
    drawPad(MARKET.x, MARKET.z + 2, inventoryCount() > 0);
    Object.entries(CITY_SHOPS).forEach(([kind, shop]) => {
      drawPad(shop.x - 2.6, shop.z, shopShelf(kind).length > 0 || craftableRecipes(kind).length > 0);
    });
    drawPlotBeds();
    state.plots.forEach((plot, index) => {
      const x = plot.x;
      const y = 0;
      const z = plot.z;
      const clipX = viewProjection[0] * x + viewProjection[4] * y + viewProjection[8] * z + viewProjection[12];
      const clipY = viewProjection[1] * x + viewProjection[5] * y + viewProjection[9] * z + viewProjection[13];
      const clipZ = viewProjection[2] * x + viewProjection[6] * y + viewProjection[10] * z + viewProjection[14];
      const clipW = viewProjection[3] * x + viewProjection[7] * y + viewProjection[11] * z + viewProjection[15];
      const radiusX = Math.abs(viewProjection[0]) * 1.5 + Math.abs(viewProjection[8]) * 1.4;
      const radiusY = Math.abs(viewProjection[1]) * 1.5 + Math.abs(viewProjection[9]) * 1.4 + Math.abs(viewProjection[5]) * 2.5;
      const radiusZ = Math.abs(viewProjection[2]) * 1.5 + Math.abs(viewProjection[10]) * 1.4 + Math.abs(viewProjection[6]) * 2.5;
      if (clipW <= 0 ||
        clipX < -clipW - radiusX || clipX > clipW + radiusX ||
        clipY < -clipW - radiusY || clipY > clipW + radiusY ||
        clipZ < -clipW - radiusZ || clipZ > clipW + radiusZ) return;
      drawPlot(plot, index, Date.now());
    });
    visitors.forEach(visitor => drawCustomer(visitor, now));
    townVisitors.forEach(visitor => drawCustomer(visitor, now));
    drawCitizens(now);
    drawTractor();
    groundLift = groundHeight(state.player.x, state.player.z);
    drawPlayer(now, moving);
    // Flecha para encontrarlo de un vistazo
    setMaterial(MAT.glow);
    drawMesh(meshes.pyramid, state.player.x, 2.95 + Math.sin(now / 260) * 0.12, state.player.z, 0.62, -0.5, 0.62, [1, 0.8, 0.2]);
    setMaterial(MAT.plain);
    groundLift = 0;
    if (builder) drawBuilderGuides(now);
    lastMapProjection = Float32Array.from(viewProjection);
    updateZoneSigns(viewProjection, Date.now());
  }

  function availableShopRecipes(kind) {
    const pool = SHOP_RECIPES[kind] || [];
    return pool.filter(recipe => state.township.level >= (recipe.unlockLevel || 1));
  }

  function productionShopKinds() {
    return [
      ...Object.keys(CITY_SHOPS),
      ...["burger", "hotel", "helipad"].filter(kind => state.buildings[kind])
    ];
  }

  function renderBusinessProduction() {
    const container = elements.businessProductionList;
    if (!container) return;
    container.replaceChildren();

    productionShopKinds().forEach(kind => {
      const shopMeta = CITY_SHOPS[kind] || TOWN_BUILDINGS[kind];
      const business = state.businesses[kind];
      if (!shopMeta || !business) return;
      const productCount = shopShelf(kind).length;
      const card = document.createElement("article");
      card.className = "business-production-card";
      card.dataset.shopKind = kind;

      const heading = document.createElement("div");
      heading.className = "business-production-heading";
      const title = document.createElement("strong");
      title.textContent = `${shopMeta.icon} ${shopMeta.name}`;
      const status = document.createElement("span");
      status.textContent = productCount > 0
        ? `✅ ${productCount} en el mostrador`
        : craftableRecipes(kind).length > 0 ? "🔨 Puedes fabricar algo" : "Faltan ingredientes";
      heading.append(title, status);

      const queue = document.createElement("div");
      queue.className = "production-queue";
      if (business.queue.length === 0) {
        const empty = document.createElement("span");
        empty.className = "production-empty";
        empty.textContent = "Cola vacía";
        queue.appendChild(empty);
      } else {
        business.queue.forEach((item, index) => {
          const row = document.createElement("div");
          row.className = "production-queue-row";
          row.dataset.queueShop = kind;
          row.dataset.queueIndex = String(index);
          const label = document.createElement("span");
          label.textContent = `${index + 1}. ${item.name}`;
          const progress = document.createElement("div");
          progress.className = "production-progress";
          const fill = document.createElement("span");
          const progressPercent = Math.max(0, Math.min(100, 100 - item.remainingMs / item.durationMs * 100));
          fill.style.width = `${progressPercent}%`;
          progress.appendChild(fill);
          const time = document.createElement("small");
          time.textContent = item.remainingMs > 0 ? `${Math.ceil(item.remainingMs / 1000)}s` : "Listo";
          row.append(label, progress, time);
          queue.appendChild(row);
        });
      }

      const actions = document.createElement("div");
      actions.className = "production-actions";
      const enterButton = document.createElement("button");
      enterButton.type = "button";
      enterButton.className = "production-button";
      enterButton.textContent = "🚪 Entrar";
      enterButton.addEventListener("click", () => openInterior(kind));
      actions.append(enterButton);

      card.append(heading, queue, actions);
      container.appendChild(card);
    });
  }

  function updateBusinessProductionTimers() {
    const container = elements.businessProductionList;
    if (container) {
      container.querySelectorAll(".production-queue-row[data-queue-shop]").forEach(row => {
        const kind = row.dataset.queueShop;
        const index = Number(row.dataset.queueIndex);
        const item = state.businesses[kind] && state.businesses[kind].queue[index];
        if (!item) return;
        const fill = row.querySelector(".production-progress span");
        const time = row.querySelector("small");
        const progressPercent = Math.max(0, Math.min(100, 100 - item.remainingMs / item.durationMs * 100));
        if (fill) fill.style.width = `${progressPercent}%`;
        if (time) time.textContent = item.remainingMs > 0 ? `${Math.ceil(item.remainingMs / 1000)}s` : "Listo";
      });
    }
  }

  function refreshShopZoneSignBubbles() {
    Object.keys(SHOP_RECIPES).forEach(kind => {
      const btn = zoneSignButtons[kind];
      if (!btn) return;
      const html = shopNeedBubbleHtml(kind);
      if (btn.innerHTML !== html) btn.innerHTML = html;
      btn.classList.toggle("ready-craft", shopShelf(kind).length > 0);
    });
    const marketBtn = zoneSignButtons.market;
    if (marketBtn) {
      const invTotal = inventoryCount();
      const marketHtml = marketBubbleHtml();
      if (marketBtn.innerHTML !== marketHtml) marketBtn.innerHTML = marketHtml;
      marketBtn.classList.toggle("ready-craft", invTotal > 0);
    }
  }

  function comandaReward(recipe, kind = "") {
    const base = Object.entries(recipe.items).reduce((sum, [key, qty]) => {
      const unit = key === "cow" ? 220 : (RESOURCE_VALUES[key] || 20);
      return sum + unit * qty;
    }, 0);
    const mult = kind === "helipad" ? 2.5 : 1.8;
    const unlockBonus = 1 + Math.max(0, (recipe.unlockLevel || 1) - 1) * 0.08;
    return Math.floor(base * mult * unlockBonus * (state.tractor ? 2 : 1));
  }

  function haveForRecipeKey(key) {
    return key === "cow" ? state.cows : (state.inventory[key] || 0);
  }

  function recipeByName(kind, name) {
    return SHOP_RECIPES[kind].find(recipe => recipe.name === name);
  }

  // Productos terminados de una tienda, uno por uno y con el nombre de su receta.
  // Se ajusta a los contadores por si vienen de una partida antigua o los gastó un pedido.
  function shopShelf(kind) {
    const business = state.businesses[kind];
    const names = (Array.isArray(business.shelf) ? business.shelf : []).filter(name => recipeByName(kind, name));
    business.shelf = Object.entries(business.products).flatMap(([productKey, amount]) => {
      const own = names
        .filter(name => productionProductKey(kind, recipeByName(kind, name)) === productKey)
        .sort((x, y) => comandaReward(recipeByName(kind, y), kind) - comandaReward(recipeByName(kind, x), kind));
      const fallback = SHOP_RECIPES[kind].find(recipe => productionProductKey(kind, recipe) === productKey);
      return Array.from({ length: Math.max(0, amount || 0) }, (_, index) => own[index] || (fallback && fallback.name)).filter(Boolean);
    });
    return business.shelf;
  }

  function productionProductKey(kind, recipe) {
    if (kind === "bakery") return recipe.name.includes("Tarta") ? "tartas" : "pan";
    if (kind === "restaurant") return "platos";
    if (kind === "clothing") return "ropa";
    if (kind === "florist") return "ramos";
    if (kind === "burger" || kind === "hotel" || kind === "helipad") return "platos";
    return "";
  }

  function interiorRecipes(kind) {
    return kind === "mill" ? FEED_RECIPES : (SHOP_RECIPES[kind] || []);
  }

  function hasIngredients(recipe) {
    return Object.entries(recipe.items).every(([key, qty]) => haveForRecipeKey(key) >= qty);
  }

  function craftableRecipes(kind) {
    return interiorRecipes(kind).filter(recipe => state.township.level >= (recipe.unlockLevel || 1) && hasIngredients(recipe));
  }

  // Casillas de producción: 3 de inicio y una más por cada 40 habitantes, hasta 8.
  const BASE_QUEUE_SLOTS = 3;
  const MAX_QUEUE_SLOTS = 8;
  const HOUSES_PER_SLOT = 4;

  const SLOT_BASE_PRICE = 5000;

  // Sin tienda devuelve las casillas gratuitas; con tienda suma las que se le han comprado.
  function queueSlots(kind) {
    const free = Math.min(MAX_QUEUE_SLOTS, BASE_QUEUE_SLOTS + Math.floor(state.township.houses / HOUSES_PER_SLOT));
    return free + ((kind && state.businesses[kind].extraSlots) || 0);
  }

  // La primera casilla de cada tienda cuesta 5.000 € y cada una dobla a la anterior.
  function slotPrice(kind) {
    return SLOT_BASE_PRICE * Math.pow(2, state.businesses[kind].extraSlots || 0);
  }

  function buyQueueSlot(kind) {
    const price = slotPrice(kind);
    if (state.money < price) return;
    state.money -= price;
    state.businesses[kind].extraSlots = (state.businesses[kind].extraSlots || 0) + 1;
    playSfx("levelup");
    announce(`Nueva casilla de producción: ahora tienes ${queueSlots(kind)}.`);
    updateHud();
    saveGame();
  }

  const productionMs = kind => Math.round(BUSINESS_PRODUCTION_MS[kind] / city.boost("craft"));

  function startShopProduction(kind, recipe) {
    if (state.businesses[kind].queue.length >= queueSlots(kind) || !craftableRecipes(kind).includes(recipe)) return false;
    const deductedParts = [];
    Object.entries(recipe.items).forEach(([key, qty]) => {
      if (key === "cow") {
        removeCows(qty);
        deductedParts.push(`-${qty} 🐄`);
      } else {
        state.inventory[key] = Math.max(0, (state.inventory[key] || 0) - qty);
        deductedParts.push(`-${qty} ${RESOURCE_ICONS[key] || ""}`);
      }
    });
    const durationMs = productionMs(kind);
    state.businesses[kind].queue.push({
      name: recipe.name,
      productKey: recipe.animal || productionProductKey(kind, recipe),
      ...(recipe.yields ? { yields: recipe.yields } : {}),
      remainingMs: durationMs,
      durationMs
    });
    announce(`"${recipe.name}" se está preparando (${deductedParts.join(" ")}).`);
    playSfx("harvest");
    spawnHarvestFx(interiorFxX(), 30, deductedParts.join(" "));
    updateHud();
    updateInteractionUI();
    refreshShopZoneSignBubbles();
    saveGame();
    return true;
  }

  function sellShopProduct(kind, name) {
    const recipe = recipeByName(kind, name);
    const shelf = shopShelf(kind);
    const index = shelf.indexOf(name);
    if (!recipe || index < 0) return;
    const productKey = productionProductKey(kind, recipe);
    shelf.splice(index, 1);
    state.businesses[kind].products[productKey] -= 1;
    const reward = comandaReward(recipe, kind);
    earnMoney(reward);
    if (kind === "bakery") state.businesses.bakery.sold[productKey] += 1;
    else state.businesses[kind].sold += 1;
    bumpMission("comandas", 1);
    announce(`Vendiste "${recipe.name}" por ${euro(reward)}.`);
    spawnHarvestFx(interiorFxX(), 30, `💰 +${euro(reward)}`);
    updateHud();
    updateInteractionUI();
    refreshShopZoneSignBubbles();
    saveGame();
  }

  let openPopoverZoneId = null;
  // Mientras se pulsa un botón de la ventana no se repinta, para no perder el clic.
  let popoverPointerDown = false;
  let popoverDirty = false;
  if (elements.zonePopover) {
    elements.zonePopover.addEventListener("pointerdown", () => { popoverPointerDown = true; });
    const release = () => {
      if (!popoverPointerDown) return;
      window.setTimeout(() => {
        popoverPointerDown = false;
        if (!popoverDirty) return;
        popoverDirty = false;
        renderZonePopover();
      }, 0);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  }
  if (elements.zonePopoverClose && elements.zonePopover) {
    elements.zonePopoverClose.addEventListener("click", () => {
      autoClosedZoneKey = openPopoverZoneId === "plant-plot"
        ? `plot-${activePlantPlotIndex}`
        : openPopoverZoneId;
      openPopoverZoneId = null;
      activePlantPlotIndex = null;
      autoOpenedZoneKey = null;
      elements.zonePopover.hidden = true;
    });
  }

  function renderZonePopover() {
    if (!openPopoverZoneId || !elements.zonePopover) return;
    if (popoverPointerDown) {
      popoverDirty = true;
      return;
    }
    const id = openPopoverZoneId;
    const now = Date.now();
    const scrollTop = elements.zonePopoverBody.scrollTop;
    elements.zonePopoverBody.replaceChildren();
    elements.zonePopoverActions.replaceChildren();

    const addLine = (text, ok = false) => {
      const row = document.createElement("div");
      row.className = `recipe-item${ok ? " ok" : ""}`;
      row.textContent = text;
      elements.zonePopoverBody.appendChild(row);
    };
    const addBtn = (label, disabled, onClick, cls = "action-button") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = label;
      b.disabled = disabled;
      b.addEventListener("click", onClick);
      elements.zonePopoverActions.appendChild(b);
    };

    if (id === "plant-plot" && activePlantPlotIndex !== null && state.plots[activePlantPlotIndex]) {
      const plot = state.plots[activePlantPlotIndex];
      elements.zonePopoverTitle.textContent = plot.zone === "flower" ? "💐 Plantar en Jardín" : "🌱 Plantar en Huerto";
      if (plot.crop) {
        addLine("Esta parcela ya está plantada. ¡Vuelve cuando haya crecido!");
      } else {
        addLine(`Granero: ${barnFreeSpace()} huecos libres. Lo rápido lo llena antes; lo lento vale más por hueco.`);
        const grid = document.createElement("div");
        grid.className = "plot-seed-grid";
        const seedKeys = Object.keys(CROPS).sort((a, b) => {
          const aMatch = CROPS[a].category === plot.zone ? 0 : 1;
          const bMatch = CROPS[b].category === plot.zone ? 0 : 1;
          return aMatch - bMatch;
        });
        seedKeys.forEach(seedKey => {
          const c = CROPS[seedKey];
          const unlocked = isCropUnlocked(seedKey);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "plot-seed-btn";
          btn.append(makeNode("span", "", unlocked ? `${c.icon} ${c.name} (${c.cost}€)` : `🔒 ${c.name} (Nv.${c.unlockLevel})`));
          if (unlocked) btn.append(makeNode("small", "", `⏱️ ${formatSeconds(cropGrowMs(seedKey))} · vale ${euro(withBonuses(marketValue(seedKey, 1)))} ${marketArrow(seedKey)}`));
          btn.disabled = !unlocked || state.money < c.cost;
          btn.addEventListener("click", () => {
            if (plot.crop || state.money < c.cost) return;
            selectedSeed = seedKey;
            selectSeed(seedKey);
            state.money -= c.cost;
            plot.crop = {
              type: seedKey,
              plantedAt: Date.now(),
              growMs: cropGrowMs(seedKey)
            };
            announce(`Plantaste ${c.name.toLowerCase()}. Estará en ${formatSeconds(plot.crop.growMs)}.`);
            openPopoverZoneId = null;
            activePlantPlotIndex = null;
            autoOpenedZoneKey = null;
            elements.zonePopover.hidden = true;
            updateHud();
            updateInteractionUI();
            saveGame();
          });
          grid.appendChild(btn);
        });
        elements.zonePopoverBody.appendChild(grid);
      }
      return;
    }

    if (interiorForTarget(id)) {
      const animal = ZONE_ANIMAL[id];
      elements.zonePopoverTitle.textContent = interiorTitle(id);
      if (animal) {
        const { ready, hungry, feed } = animalStatus(animal);
        addLine(animalSummary(animal), ready > 0);
        if (ready > 0) addBtn("🧺 Recoger", false, () => attendAnimals(id), "action-button secondary-action");
        else if (hungry > 0 && feed > 0) addBtn("🌾 Dar de comer", false, () => attendAnimals(id), "action-button secondary-action");
      } else if (isCivic(id)) {
        addLine(city.summary(id), city.status(id) === "ready");
      } else {
        const craftable = craftableRecipes(id);
        const queued = state.businesses[id].queue.length;
        const done = id === "mill" ? 0 : shopShelf(id).length;
        addLine(craftable.length > 0
          ? `🔨 Puedes fabricar: ${craftable.map(recipe => recipe.name).join(", ")}`
          : "Te faltan ingredientes. Entra para ver las recetas.", craftable.length > 0);
        if (queued > 0) addLine(`⏳ ${queued} en preparación`);
        if (done > 0) addLine(`✅ ${done} en el mostrador para vender`, true);
      }
      addBtn("🚪 Entrar", false, () => openInterior(id));
    } else if (id === "food" || id === "flower") {
      elements.zonePopoverTitle.textContent = id === "flower" ? "💐 Jardín de flores" : "🥕 Huerto de alimentos";
      const counts = {};
      let totalReady = 0;
      state.plots.forEach(p => {
        if (p.zone === id && p.crop && now - p.crop.plantedAt >= p.crop.growMs) {
          counts[p.crop.type] = (counts[p.crop.type] || 0) + 1;
          totalReady += 1;
        }
      });
      if (totalReady === 0) {
        addLine("Aún están creciendo los cultivos...");
      } else {
        Object.entries(counts).forEach(([k, n]) => {
          addLine(`${CROPS[k].icon} ${CROPS[k].name}: ${n} ${n === 1 ? "listo" : "listos"}`, true);
        });
      }
      addBtn("🧺 Recoger todo", totalReady === 0, () => { handleZoneSignAction(id); renderZonePopover(); });
    } else if (id === "train") {
      const ts = state.township;
      const reward = trainShipmentType.reward;
      const rewardText = `🎁 Traerá: +${reward.bricks} 🧱 · +${reward.glass} 🪟 · +${reward.tools} 🛠️ · +${reward.picks} ⛏️${trainShipmentType.cash ? ` · +${trainShipmentType.cash} 💵` : ""}`;
      elements.zonePopoverTitle.textContent = `🚂 Estación de Tren`;
      if (ts.trainReturnsAt > now) {
        const secs = Math.max(1, Math.ceil((ts.trainReturnsAt - now) / 1000));
        addLine(`⏳ ${trainShipmentType.name} en camino · vuelve en ${secs}s`);
        addLine(rewardText, true);
        addBtn(ts.cash >= 2 ? "⚡ Acelerar regreso (2 💵)" : `En camino (${secs}s)`, ts.cash < 2, () => {
          handleTrainAction();
          renderZonePopover();
        });
      } else if (ts.trainReturnsAt > 0) {
        addLine(`✅ ¡El tren ha llegado con materiales de construcción!`, true);
        addLine(rewardText, true);
        addBtn("📦 Recoger materiales", false, () => {
          handleTrainAction();
          renderZonePopover();
        });
      } else {
        const ready = hasShipment(trainCargo);
        addLine(ready
          ? `✅ ¡Carga lista para enviar "${trainShipmentType.name}"!`
          : `📋 Carga necesaria para enviar el tren:`, ready);
        trainCargo.forEach(item => {
          const have = state.inventory[item.key] || 0;
          const missing = Math.max(0, item.qty - have);
          addLine(missing > 0
            ? `${RESOURCE_ICONS[item.key]} ${RESOURCE_NAMES[item.key]}: tienes ${have}/${item.qty} (faltan ${missing})`
            : `${RESOURCE_ICONS[item.key]} ${RESOURCE_NAMES[item.key]}: ${have}/${item.qty} ✓`, have >= item.qty);
        });
        addLine(rewardText, ready);
        addBtn("🚂 Enviar tren", !ready, () => {
          handleTrainAction();
          renderZonePopover();
        });
      }
    } else if (id === "market") {
      renderMarketPopover(addLine, addBtn);
      elements.zonePopoverBody.scrollTop = scrollTop;
    }
  }

  const zoneSignButtons = {};
  function handleZoneSignAction(id) {
    const now = Date.now();
    if (ZONE_ANIMAL[id]) {
      attendAnimals(id);
      return;
    } else if (id === "food" || id === "flower") {
      let harvested = 0;
      state.plots.forEach(plot => {
        if (plot.zone === id && plot.crop && now - plot.crop.plantedAt >= plot.crop.growMs && barnFreeSpace() > 0) {
          storeInBarn(plot.crop.type, 1);
          plot.crop = null;
          harvested += 1;
        }
      });
      if (harvested > 0) {
        playSfx("harvest");
        bumpMission("harvest", harvested);
        announce(`Cosechaste ${harvested} ${id === "flower" ? "flores" : "cultivos"} en el granero.`);
      }
    } else if (id === "train") {
      const ts = state.township;
      const reward = trainShipmentType.reward;
      const rewardText = `🎁 Traerá: +${reward.bricks} 🧱 · +${reward.glass} 🪟 · +${reward.tools} 🛠️ · +${reward.picks} ⛏️${trainShipmentType.cash ? ` · +${trainShipmentType.cash} 💵` : ""}`;
      elements.zonePopoverTitle.textContent = `🚂 Estación de Tren`;
      if (ts.trainReturnsAt > now) {
        const secs = Math.max(1, Math.ceil((ts.trainReturnsAt - now) / 1000));
        addLine(`⏳ ${trainShipmentType.name} en camino · vuelve en ${secs}s`);
        addLine(rewardText, true);
        addBtn(ts.cash >= 2 ? "⚡ Acelerar regreso (2 💵)" : `En camino (${secs}s)`, ts.cash < 2, () => {
          handleTrainAction();
          renderZonePopover();
        });
      } else if (ts.trainReturnsAt > 0) {
        addLine(`✅ ¡El tren ha llegado con materiales de construcción!`, true);
        addLine(rewardText, true);
        addBtn("📦 Recoger materiales", false, () => {
          handleTrainAction();
          renderZonePopover();
        });
      } else {
        const ready = hasShipment(trainCargo);
        addLine(ready
          ? `✅ ¡Carga lista para enviar "${trainShipmentType.name}"!`
          : `📋 Carga necesaria para enviar el tren:`, ready);
        trainCargo.forEach(item => {
          const have = state.inventory[item.key] || 0;
          const missing = Math.max(0, item.qty - have);
          addLine(missing > 0
            ? `${RESOURCE_ICONS[item.key]} ${RESOURCE_NAMES[item.key]}: tienes ${have}/${item.qty} (faltan ${missing})`
            : `${RESOURCE_ICONS[item.key]} ${RESOURCE_NAMES[item.key]}: ${have}/${item.qty} ✓`, have >= item.qty);
        });
        addLine(rewardText, ready);
        addBtn("🚂 Enviar tren", !ready, () => {
          handleTrainAction();
          renderZonePopover();
        });
      }
    }
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  const SICKLE_SVG = `<svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M23 6C14.5 5.2 7.5 10.5 7.5 17.5C10.8 13.4 16.5 11.4 21.2 13.8L19.5 17.2L24.2 19.6L26 15.8C27.2 11.4 26 7.4 23 6Z" fill="#cbd5e1" stroke="#475569" stroke-width="2" stroke-linejoin="round"/><rect x="19" y="18.2" width="4.4" height="9.2" rx="2" transform="rotate(-28 19 18.2)" fill="#b45309" stroke="#78350f" stroke-width="1.6"/></svg>`;

  function spawnHarvestFx(sxPct, syPct, text, duration = 900) {
    const layer = document.getElementById("fx-layer");
    if (!layer) return;
    const el = document.createElement("div");
    el.className = "harvest-fx";
    el.style.left = `${sxPct}%`;
    el.style.top = `${syPct}%`;
    el.textContent = text;
    if (duration > 900) {
      el.classList.add("notice");
      el.style.animationDuration = `${duration}ms`;
    }
    layer.appendChild(el);
    window.setTimeout(() => el.remove(), duration);
  }

  function renderFloatingSeedDock() {
    const dock = document.getElementById("floating-seed-dock");
    if (!dock) return;
    dock.hidden = !floatingDockActive;
    if (!floatingDockActive) return;
    dock.replaceChildren();
    Object.entries(CROPS).filter(([k]) => isCropUnlocked(k)).forEach(([key, crop]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `seed-dock-item${selectedSeed === key ? " active" : ""}`;
      btn.disabled = state.money < crop.cost;
      btn.innerHTML = `<span>${crop.icon}</span><span>${crop.cost}€ · ${formatSeconds(cropGrowMs(key))}</span>`;
      btn.title = `${crop.name} (${crop.cost} €)`;
      btn.addEventListener("click", () => {
        selectSeed(key);
        renderFloatingSeedDock();
      });
      dock.appendChild(btn);
    });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "seed-dock-item";
    closeBtn.innerHTML = "<span>✕</span><span>Cerrar</span>";
    closeBtn.addEventListener("click", () => {
      floatingDockActive = false;
      dock.hidden = true;
    });
    dock.appendChild(closeBtn);
  }

  function harvestSinglePlot(plotIndex, sx, sy) {
    const plot = state.plots[plotIndex];
    const now = Date.now();
    if (!plot || !plot.crop || now - plot.crop.plantedAt < plot.crop.growMs) return;
    const type = plot.crop.type;
    if (!storeInBarn(type, 1)) {
      spawnHarvestFx(sx, sy, "🏠 ¡Granero lleno!");
      return;
    }
    plot.crop = null;
    playSfx("harvest");
    bumpMission("harvest", 1);
    spawnHarvestFx(sx, sy, `✂️ +1 ${CROPS[type].icon}`);
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  function plantSinglePlot(plotIndex, sx, sy) {
    const plot = state.plots[plotIndex];
    if (!plot || plot.crop) return;
    if (!isCropUnlocked(selectedSeed)) selectedSeed = "verduras";
    floatingDockActive = true;
    renderFloatingSeedDock();
    const crop = CROPS[selectedSeed];
    if (!crop || state.money < crop.cost) return;
    state.money -= crop.cost;
    plot.crop = {
      type: selectedSeed,
      plantedAt: Date.now(),
      growMs: cropGrowMs(selectedSeed)
    };
    spawnHarvestFx(sx, sy, `${crop.icon} -${crop.cost}€`);
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  function shopNeedBubbleHtml(kind) {
    if (isCivic(kind)) {
      const mark = { ready: ["done", "✅"], todo: ["ok", kind === "fire" ? "🚨" : "❗"], busy: ["queue", "⏳"] }[city.status(kind)];
      return `<span class="ts-need-chip train-tag">${TOWN_BUILDINGS[kind].icon}</span>${mark ? `<span class="ts-need-chip ${mark[0]}">${mark[1]}</span>` : ""}`;
    }
    const place = kind === "mill" ? FEED_MILL : (CITY_SHOPS[kind] || TOWN_BUILDINGS[kind]);
    const queued = state.businesses[kind].queue.length;
    const done = kind === "mill" ? 0 : shopShelf(kind).length;
    const chips = [`<span class="ts-need-chip train-tag">${place.icon}</span>`];
    if (done > 0) chips.push(`<span class="ts-need-chip done">✅${done}</span>`);
    if (queued > 0) chips.push(`<span class="ts-need-chip queue">⏳${queued}</span>`);
    if (done === 0 && queued === 0 && craftableRecipes(kind).length > 0) chips.push('<span class="ts-need-chip ok">🔨</span>');
    return chips.join("");
  }

  function animalBubbleHtml(animal) {
    const { ready, eating, hungry } = animalStatus(animal);
    if (ready > 0) return `${RESOURCE_ICONS[ANIMALS[animal].resource]}<span class="ts-count-pill">${ready}</span>`;
    if (hungry > 0) return `🍽️<span class="ts-count-pill hungry">${hungry}</span>`;
    return eating > 0 ? "😋" : ANIMALS[animal].icon;
  }

  function trainBubbleHtml(now) {
    const ts = state.township;
    if (ts.trainReturnsAt > now) {
      const secs = Math.max(1, Math.ceil((ts.trainReturnsAt - now) / 1000));
      return `<span class="ts-need-chip train-tag">🚂</span><span class="ts-need-chip queue">⏳${secs}s</span><span class="ts-need-chip train-tag">🧱🪟🛠️</span>`;
    }
    if (ts.trainReturnsAt > 0) {
      return `<span class="ts-need-chip done">🚂 ¡Listo! 🧱🪟🛠️</span>`;
    }
    const chips = [
      `<span class="ts-need-chip train-tag">🚂</span>`,
      ...trainCargo.map(item => {
        const have = state.inventory[item.key] || 0;
        const ok = have >= item.qty;
        return `<span class="ts-need-chip ${ok ? "ok" : "missing"}">${RESOURCE_ICONS[item.key]}${have}/${item.qty}</span>`;
      }),
      `<span class="ts-need-chip train-tag">→🧱</span>`
    ];
    return chips.join("");
  }

  // ---------------------------------------------------------------- Interiores
  const INTERIOR_ZONES = { coop: "coop", cowPen: "cows", sheepPen: "sheep", cows: "cows", sheep: "sheep", mill: "mill" };
  const interiorForTarget = kind => INTERIOR_ZONES[kind] || (SHOP_RECIPES[kind] || isCivic(kind) ? kind : null);

  function interiorTitle(kind) {
    const names = { coop: "🐔 Gallinero", cows: "🐄 Establo de vacas", sheep: "🐑 Refugio de ovejas" };
    if (names[kind]) return names[kind];
    const place = kind === "mill" ? FEED_MILL : (CITY_SHOPS[kind] || TOWN_BUILDINGS[kind]);
    return `${place.icon} ${place.name[0].toUpperCase()}${place.name.slice(1)}`;
  }

  const WOOD = [0.72, 0.5, 0.31];
  const DARK_WOOD = [0.46, 0.3, 0.19];
  const PALE_WOOD = [0.86, 0.68, 0.46];
  const STEEL = [0.76, 0.79, 0.83];

  function matBox(material, ...args) {
    setMaterial(material);
    drawBox(...args);
    setMaterial(MAT.plain);
  }

  // Suelo, paredes y ventana. No proyecta sombra para no oscurecer la habitación.
  const ROOM_EXTRA_HEIGHT = 2.8;

  // Colores de cortinas y banderines de cada tienda
  const ROOM_ACCENTS = {
    bakery: [[0.86, 0.36, 0.3], [0.98, 0.82, 0.5]], restaurant: [[0.75, 0.24, 0.2], [0.96, 0.93, 0.86]],
    clothing: [[0.6, 0.4, 0.78], [0.96, 0.72, 0.84]], florist: [[0.95, 0.55, 0.7], [0.55, 0.78, 0.5]],
    school: [[0.88, 0.55, 0.25], [0.35, 0.6, 0.72]], hospital: [[0.35, 0.68, 0.78], [0.97, 0.98, 0.98]], fire: [[0.82, 0.2, 0.16], [0.98, 0.8, 0.3]],
    townhall: [[0.45, 0.32, 0.62], [0.95, 0.82, 0.45]], cinema: [[0.7, 0.14, 0.2], [0.98, 0.8, 0.35]], library: [[0.25, 0.42, 0.55], [0.9, 0.75, 0.45]],
    burger: [[0.86, 0.22, 0.17], [0.99, 0.97, 0.9]], hotel: [[0.2, 0.48, 0.47], [0.93, 0.8, 0.52]],
    helipad: [[0.98, 0.78, 0.22], [0.3, 0.46, 0.66]], mill: [[0.5, 0.62, 0.32], [0.93, 0.78, 0.4]]
  };

  function drawRoomDecor(kind, { width, height, depth, windows = [], windowY = 1.95 }) {
    const back = -depth / 2;
    const accents = ROOM_ACCENTS[kind];
    // Lámparas colgantes
    [-2.1, 2.1].forEach(x => {
      drawBox(x, height + 1.4, 0.9, 0.035, 3, 0.035, [0.2, 0.17, 0.15]);
      drawMesh(meshes.pine, x, height + 0.02, 0.9, 0.78, 0.42, 0.78, accents ? accents[0] : [0.3, 0.32, 0.34]);
      setMaterial(MAT.glow);
      drawSphere(x, height - 0.2, 0.9, 0.26, 0.24, 0.26, [1, 0.93, 0.72]);
      setMaterial(MAT.plain);
    });
    if (!accents) {
      // Corrales: vigas y herramientas colgadas
      setMaterial(MAT.wood);
      [height + 0.35, height + 1.6].forEach(y => drawBox(0, y, back + 0.16, width, 0.2, 0.18, DARK_WOOD));
      const side = width / 2 - 0.09;
      drawBox(-side, 1.35, 0.4, 0.07, 1.9, 0.07, PALE_WOOD);
      drawBox(-side, 0.42, 0.4, 0.07, 0.07, 0.5, STEEL);
      [-0.2, 0, 0.2].forEach(dz => drawBox(-side, 0.27, 0.4 + dz, 0.05, 0.32, 0.05, STEEL));
      setMaterial(MAT.plain);
      return;
    }
    // Zócalo de madera
    if (["bakery", "clothing", "hotel"].includes(kind)) {
      const panel = accents[0].map(value => value * 0.45 + 0.45);
      drawBox(0, 0.56, back + 0.02, width, 0.66, 0.05, panel);
      drawBox(0, 0.92, back + 0.05, width, 0.07, 0.1, [0.98, 0.95, 0.88]);
      for (let x = -width / 2 + 0.4; x < width / 2; x += 0.62) drawBox(x, 0.56, back + 0.055, 0.44, 0.44, 0.03, panel.map(value => Math.min(1, value * 1.08)));
    }
    // Cortinas recogidas a los lados de cada ventana
    setMaterial(MAT.wool);
    windows.forEach(x => {
      drawBox(x, windowY + 0.68, back + 0.17, 1.9, 0.26, 0.16, accents[0]);
      [-1, 1].forEach(side => [0, 1, 2].forEach(fold => drawMesh(meshes.cylinder, x + side * (0.86 - fold * 0.1), windowY - 0.02, back + 0.16, 0.13, 1.24 - fold * 0.05, 0.13, accents[0].map(value => value * (1 - fold * 0.06)))));
    });
    setMaterial(MAT.plain);
    // Alfombra de la entrada
    drawBox(0, 0.015, 3.35, 3.2, 0.03, 1.1, accents[0].map(value => value * 0.8));
    drawBox(0, 0.024, 3.35, 2.8, 0.03, 0.78, accents[1]);
    // Banderines
    for (let i = 0; i < 13; i += 1) {
      const t = i / 12 * 2 - 1;
      const y = height + 0.72 + t * t * 0.55;
      drawBox(t * width * 0.48, y + 0.17, back + 0.1, width * 0.085, 0.025, 0.02, [0.95, 0.92, 0.85]);
      setMaterial(MAT.glow);
      drawMesh(meshes.pyramid, t * width * 0.48, y, back + 0.1, 0.4, -0.34, 0.03, accents[i % 2].map(value => value * 0.88));
      setMaterial(MAT.plain);
    }
    // Reloj de pared
    drawMesh(meshes.wheel, CLOCK.x, CLOCK.y, back + 0.08, 0.66, 0.66, 0.1, DARK_WOOD);
    drawMesh(meshes.wheel, CLOCK.x, CLOCK.y, back + 0.12, 0.55, 0.55, 0.06, [0.99, 0.98, 0.94]);
    for (let i = 0; i < 12; i += 1) {
      drawBox(CLOCK.x + Math.sin(i * Math.PI / 6) * 0.225, CLOCK.y + Math.cos(i * Math.PI / 6) * 0.225, back + 0.16, i % 3 ? 0.02 : 0.04, i % 3 ? 0.02 : 0.04, 0.01, [0.2, 0.17, 0.15]);
    }
    // Maceta junto a la pared derecha
    drawPotted(width / 2 - 0.75, 2.45, 1.05, accents[1]);
  }

  const CLOCK = { x: 3.65, y: 3.32 };

  // Lo que se mueve: el reloj con la hora real, el polvo al sol y un cliente.
  function drawRoomLife(kind, room, now) {
    const back = -room.depth / 2;
    const accents = ROOM_ACCENTS[kind];
    if (accents) {
      const time = new Date();
      const minutes = time.getMinutes();
      const hours = time.getHours() % 12 + minutes / 60;
      drawRolled(meshes.box, CLOCK.x, CLOCK.y, back + 0.17, 0.035, 0.15, 0.015, [0.16, 0.14, 0.13], -hours * Math.PI / 6, 0.07);
      drawRolled(meshes.box, CLOCK.x, CLOCK.y, back + 0.18, 0.022, 0.22, 0.015, [0.16, 0.14, 0.13], -minutes * Math.PI / 30, 0.1);
      // El segundero avanza a saltos, como en un reloj de verdad
      drawRolled(meshes.box, CLOCK.x, CLOCK.y, back + 0.19, 0.012, 0.25, 0.015, [0.82, 0.18, 0.14], -time.getSeconds() * Math.PI / 30, 0.08);
      drawMesh(meshes.wheel, CLOCK.x, CLOCK.y, back + 0.2, 0.05, 0.05, 0.02, [0.82, 0.18, 0.14]);
      if (kind !== "mill") {
        const look = Object.keys(ROOM_ACCENTS).indexOf(kind) % CUSTOMERS.length;
        const sway = Math.sin(now / 1700) * 0.12;
        drawBaked(`customer-inside-${look}`, -3.1, 3.0, () => buildFigure([...bodyParts(CUSTOMERS[look]), ...headParts(CUSTOMERS[look]), ...poseParts(CUSTOMERS[look], "stand")]), Math.PI - 0.55 + sway);
      }
    }
    if (nightLights) return;
    setMaterial(MAT.glow);
    (room.windows || []).forEach((x, w) => {
      for (let i = 0; i < 12; i += 1) {
        const t = (i * 0.37 + now / 26000) % 1;
        const travel = 0.5 + t * 3.6;
        const size = 0.018 + (i % 3) * 0.007;
        drawSphere(x + travel * 0.2 + Math.sin(now / 2300 + i * 2 + w) * 0.42, (room.windowY || 1.95) - travel * 0.4 + Math.cos(now / 1900 + i * 1.7) * 0.36, back + travel, size, size, size, [1, 0.95, 0.76]);
      }
    });
    setMaterial(MAT.plain);
  }

  function drawRoomShell({ width, height: visibleHeight, depth, wall, wallMaterial, floor, floorMaterial, trim, windows = [], windowY = 1.95 }) {
    // Paredes altas y suelo largo para llenar también las pantallas verticales.
    const height = visibleHeight + ROOM_EXTRA_HEIGHT;
    const length = depth + 5;
    const middle = 2.3;
    const back = -depth / 2;
    matBox(floorMaterial, 0, -0.1, middle, width + 0.4, 0.2, length, floor);
    matBox(wallMaterial, 0, height / 2, back - 0.1, width + 0.4, height, 0.2, wall);
    [-1, 1].forEach(side => {
      matBox(wallMaterial, side * (width / 2 + 0.1), height / 2, middle, 0.2, height, length, wall.map(value => value * 0.94));
      drawBox(side * (width / 2 - 0.03), 0.12, middle, 0.06, 0.24, length, trim);
      drawBox(side * (width / 2 + 0.1), height + 0.05, middle, 0.32, 0.12, length, trim);
    });
    drawBox(0, 0.12, back + 0.03, width, 0.24, 0.06, trim);
    drawBox(0, height + 0.05, back - 0.1, width + 0.5, 0.12, 0.32, trim);
    windows.forEach(x => {
      drawBox(x, windowY, back + 0.02, 1.5, 1.2, 0.08, trim);
      matBox(MAT.glow, x, windowY, back + 0.05, 1.3, 1.0, 0.08, nightLights ? [0.1, 0.16, 0.32] : [0.62, 0.86, 0.98]);
      matBox(MAT.glow, x, windowY - 0.36, back + 0.06, 1.3, 0.28, 0.08, nightLights ? [0.07, 0.15, 0.13] : [0.48, 0.76, 0.38]);
      drawBox(x, windowY, back + 0.1, 0.06, 1.0, 0.06, trim);
      drawBox(x, windowY, back + 0.1, 1.3, 0.06, 0.06, trim);
      drawBox(x, windowY - 0.63, back + 0.12, 1.7, 0.08, 0.26, trim);
    });
  }

  function drawTableAt(x, z, width, depth, height, top, legs) {
    matBox(MAT.wood, x, height - 0.05, z, width, 0.1, depth, top);
    [-1, 1].forEach(sx => [-1, 1].forEach(sz => {
      drawBox(x + sx * (width / 2 - 0.1), (height - 0.1) / 2, z + sz * (depth / 2 - 0.1), 0.12, height - 0.1, 0.12, legs);
    }));
  }

  function drawWallShelf(x, y, z, width) {
    matBox(MAT.wood, x, y, z, width, 0.08, 0.46, WOOD);
    [-1, 1].forEach(side => drawBox(x + side * (width / 2 - 0.15), y - 0.14, z - 0.08, 0.07, 0.24, 0.26, DARK_WOOD));
  }

  function drawFrontCounter(color, top) {
    matBox(MAT.wood, 0, 0.46, 1.55, 5.8, 0.92, 0.75, color);
    for (let i = -3; i <= 3; i += 1) drawBox(i * 0.82, 0.46, 1.94, 0.07, 0.8, 0.04, color.map(value => value * 0.78));
    drawBox(0, 0.97, 1.55, 6.05, 0.1, 0.95, top);
  }

  function drawPotted(x, z, size, flower) {
    drawMesh(meshes.cylinder, x, 0.22 * size, z, 0.5 * size, 0.44 * size, 0.5 * size, [0.79, 0.43, 0.3]);
    setMaterial(MAT.wool);
    [[0, 0.75, 0, 0.7], [-0.2, 0.62, 0.12, 0.45], [0.2, 0.66, -0.08, 0.5]].forEach(([dx, y, dz, s]) => {
      drawSphere(x + dx * size, y * size, z + dz * size, s * size, s * size, s * size, [0.27, 0.58, 0.29]);
    });
    setMaterial(MAT.plain);
    if (flower) [0, 1.3, 2.6, 3.9, 5.2].forEach(a => drawSphere(x + Math.cos(a) * 0.3 * size, 0.85 * size, z + Math.sin(a) * 0.3 * size, 0.16 * size, 0.16 * size, 0.16 * size, flower));
  }

  function drawSack(x, y, z, size, mark, angle = 0) {
    setMaterial(MAT.wool);
    drawMesh(meshes.sphere, x, y + 0.3 * size, z, 0.56 * size, 0.66 * size, 0.42 * size, [0.87, 0.74, 0.52], angle);
    drawMesh(meshes.box, x, y + 0.2 * size, z, 0.46 * size, 0.36 * size, 0.34 * size, [0.87, 0.74, 0.52], angle);
    drawMesh(meshes.sphere, x, y + 0.66 * size, z, 0.3 * size, 0.18 * size, 0.24 * size, [0.92, 0.8, 0.59], angle);
    setMaterial(MAT.plain);
    drawMesh(meshes.cylinder, x, y + 0.59 * size, z, 0.2 * size, 0.06 * size, 0.18 * size, [0.6, 0.3, 0.2], angle);
    drawSphere(x, y + 0.3 * size, z + 0.19 * size, 0.27 * size, 0.27 * size, 0.08 * size, mark);
  }

  function drawPot(x, y, z, size, color) {
    drawMesh(meshes.cylinder, x, y + 0.16 * size, z, 0.5 * size, 0.32 * size, 0.5 * size, color);
    drawMesh(meshes.cylinder, x, y + 0.32 * size, z, 0.54 * size, 0.04 * size, 0.54 * size, color.map(value => value * 0.8));
    [-1, 1].forEach(side => drawSphere(x + side * 0.29 * size, y + 0.24 * size, z, 0.12 * size, 0.07 * size, 0.1 * size, [0.2, 0.2, 0.22]));
  }

  function drawMannequin(x, z, dress, skirt) {
    drawMesh(meshes.cylinder, x, 0.05, z, 0.5, 0.08, 0.5, [0.3, 0.27, 0.35]);
    drawMesh(meshes.cylinder, x, 0.42, z, 0.07, 0.75, 0.07, [0.3, 0.27, 0.35]);
    if (skirt) drawMesh(meshes.pine, x, 0.98, z, 0.95, 0.95, 0.8, dress);
    drawMesh(meshes.cylinder, x, 1.3, z, 0.46, 0.6, 0.32, dress);
    drawSphere(x, 1.58, z, 0.58, 0.22, 0.34, dress);
    drawMesh(meshes.cylinder, x, 1.75, z, 0.12, 0.18, 0.12, [0.93, 0.84, 0.74]);
    drawSphere(x, 1.94, z, 0.29, 0.36, 0.29, [0.93, 0.84, 0.74]);
  }

  const PETALS = [[0.93, 0.25, 0.4], [0.99, 0.8, 0.2], [0.98, 0.6, 0.78], [0.62, 0.42, 0.9], [0.99, 0.98, 0.96], [0.98, 0.5, 0.2]];

  function drawBouquet(x, y, z, size, tone) {
    drawMesh(meshes.cylinder, x, y + 0.13 * size, z, 0.2 * size, 0.28 * size, 0.2 * size, [0.95, 0.9, 0.8]);
    setMaterial(MAT.wool);
    drawSphere(x, y + 0.32 * size, z, 0.52 * size, 0.3 * size, 0.5 * size, [0.35, 0.64, 0.33]);
    setMaterial(MAT.plain);
    for (let i = 0; i < 7; i += 1) {
      const a = i * 1.05;
      const r = i === 6 ? 0 : 0.18 * size;
      drawSphere(x + Math.cos(a) * r, y + (i === 6 ? 0.52 : 0.44) * size, z + Math.sin(a) * r, 0.19 * size, 0.17 * size, 0.19 * size, PETALS[(i + tone) % PETALS.length]);
    }
  }

  function drawLoaf(x, y, z, size, angle = 0) {
    setMaterial(MAT.wool);
    drawMesh(meshes.sphere, x, y + 0.12 * size, z, 0.58 * size, 0.28 * size, 0.32 * size, [0.86, 0.58, 0.28], angle);
    setMaterial(MAT.plain);
    [-0.14, 0, 0.14].forEach(d => drawMesh(meshes.sphere, x + Math.cos(angle) * d * size, y + 0.245 * size, z - Math.sin(angle) * d * size, 0.05 * size, 0.03 * size, 0.2 * size, [0.98, 0.85, 0.6], angle + 0.4));
  }

  function drawCake(x, y, z, size, cream) {
    drawMesh(meshes.cylinder, x, y + 0.02 * size, z, 0.7 * size, 0.04 * size, 0.7 * size, [0.97, 0.97, 0.98]);
    drawMesh(meshes.cylinder, x, y + 0.16 * size, z, 0.56 * size, 0.24 * size, 0.56 * size, [0.95, 0.76, 0.48]);
    drawMesh(meshes.cylinder, x, y + 0.16 * size, z, 0.575 * size, 0.05 * size, 0.575 * size, [0.87, 0.3, 0.4]);
    drawMesh(meshes.cylinder, x, y + 0.31 * size, z, 0.6 * size, 0.08 * size, 0.6 * size, cream);
    for (let i = 0; i < 6; i += 1) drawSphere(x + Math.cos(i * 1.047) * 0.21 * size, y + 0.38 * size, z + Math.sin(i * 1.047) * 0.21 * size, 0.1 * size, 0.1 * size, 0.1 * size, i % 2 ? [0.87, 0.14, 0.2] : [1, 0.97, 0.93]);
  }

  // Miniatura del producto terminado que se ve encima del mostrador.
  function drawProduct(kind, name, y) {
    if (kind === "bakery") {
      if (name.includes("Tarta")) drawCake(0, y, 0, 0.95, [1, 0.9, 0.93]);
      else { drawLoaf(0, y, -0.08, 1, 0.25); drawLoaf(0.05, y, 0.16, 0.85, -0.2); }
    } else if (kind === "clothing") {
      const color = name.includes("Abrigo") ? [0.42, 0.58, 0.82] : name.includes("Manta") ? [0.93, 0.7, 0.4] : [0.9, 0.42, 0.52];
      setMaterial(MAT.wool);
      [0, 1, 2].forEach(i => drawBox(0, y + 0.06 + i * 0.11, 0, 0.6 - i * 0.03, 0.1, 0.46, i === 1 ? color.map(value => Math.min(1, value + 0.14)) : color));
      setMaterial(MAT.plain);
      drawBox(0, y + 0.17, 0, 0.1, 0.36, 0.5, [0.99, 0.96, 0.9]);
    } else if (kind === "florist") {
      drawBouquet(0, y, 0, 1.05, name.length);
    } else if (kind === "helipad") {
      matBox(MAT.wood, 0, y + 0.24, 0, 0.62, 0.46, 0.5, PALE_WOOD);
      [-0.16, 0.16].forEach(dy => drawBox(0, y + 0.24 + dy, 0, 0.65, 0.07, 0.53, DARK_WOOD));
    } else {
      drawMesh(meshes.cylinder, 0, y + 0.03, 0, 0.66, 0.05, 0.66, [0.98, 0.98, 0.97]);
      if (kind === "burger" || name.includes("Hamburguesa")) {
        drawMesh(meshes.cylinder, -0.06, y + 0.1, 0, 0.36, 0.09, 0.36, [0.88, 0.6, 0.28]);
        drawMesh(meshes.cylinder, -0.06, y + 0.17, 0, 0.41, 0.05, 0.41, [0.42, 0.72, 0.28]);
        drawMesh(meshes.cylinder, -0.06, y + 0.22, 0, 0.38, 0.07, 0.38, [0.42, 0.23, 0.14]);
        drawSphere(-0.06, y + 0.28, 0, 0.4, 0.24, 0.4, [0.92, 0.64, 0.3]);
        [-0.1, 0, 0.1].forEach(dz => drawBox(0.23, y + 0.1, dz, 0.05, 0.16, 0.05, [0.98, 0.8, 0.3]));
      } else if (name.includes("Ensalada")) {
        setMaterial(MAT.wool);
        [[0, 0], [-0.14, 0.06], [0.13, -0.06], [0.03, 0.14]].forEach(([dx, dz]) => drawSphere(dx, y + 0.12, dz, 0.26, 0.16, 0.26, [0.45, 0.72, 0.3]));
        setMaterial(MAT.plain);
        [[0.1, 0.08], [-0.12, -0.08]].forEach(([dx, dz]) => drawSphere(dx, y + 0.21, dz, 0.12, 0.1, 0.12, [0.9, 0.24, 0.18]));
      } else {
        drawMesh(meshes.cylinder, 0, y + 0.1, 0, 0.46, 0.1, 0.46, name.includes("Tortilla") ? [0.98, 0.8, 0.34] : [0.7, 0.38, 0.2]);
        [[0.08, 0.05], [-0.1, 0.02], [0.02, -0.1]].forEach(([dx, dz], i) => drawSphere(dx, y + 0.17, dz, 0.12, 0.09, 0.12, [[0.95, 0.5, 0.15], [0.45, 0.7, 0.3], [0.97, 0.9, 0.7]][i]));
      }
    }
  }

  const FEED_MARKS = { hen: [0.95, 0.65, 0.2], sheep: [0.45, 0.68, 0.92], cow: [0.45, 0.7, 0.36] };

  // Cada interior: medidas y colores de la sala, muebles fijos (build) y lo que se mueve (live).
  const personFigure = (look, pose = "stand") => buildFigure([...bodyParts(look), ...headParts(look), ...poseParts(look, pose)]);
  // Fila de libros de colores en una estantería
  function drawBooks(x, y, z, width, seed = 0) {
    let at = x - width / 2;
    for (let i = 0; at < x + width / 2 - 0.08; i += 1) {
      const thick = 0.07 + ((i * 7 + seed) % 4) * 0.014;
      const tall = 0.3 + ((i * 5 + seed) % 5) * 0.022;
      drawBox(at + thick / 2, y + tall / 2, z, thick * 0.9, tall, 0.24, [[0.72, 0.24, 0.2], [0.22, 0.42, 0.6], [0.85, 0.65, 0.28], [0.3, 0.52, 0.36], [0.5, 0.34, 0.56], [0.9, 0.86, 0.76]][(i * 11 + seed) % 6]);
      at += thick;
    }
  }
  function drawBookcase(x, z, width, shelves) {
    matBox(MAT.wood, x, shelves * 0.24 + 0.06, z - 0.16, width, shelves * 0.48 + 0.12, 0.06, DARK_WOOD);
    [-1, 1].forEach(side => matBox(MAT.wood, x + side * width / 2, shelves * 0.24 + 0.06, z, 0.07, shelves * 0.48 + 0.12, 0.38, DARK_WOOD));
    for (let i = 0; i <= shelves; i += 1) {
      matBox(MAT.wood, x, 0.06 + i * 0.48, z, width, 0.06, 0.38, WOOD);
      if (i < shelves) drawBooks(x, 0.09 + i * 0.48, z + 0.02, width - 0.14, i * 5 + Math.round(Math.abs(x) * 3));
    }
  }

  const INTERIORS = {
    school: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.95, 0.9, 0.74], wallMaterial: MAT.plain, floor: [0.74, 0.54, 0.36], floorMaterial: MAT.wood, trim: [0.99, 0.97, 0.9], windows: [2.6] },
      build() {
        // Pizarra con cuentas y dibujos
        matBox(MAT.wood, -0.75, 2.05, -2.72, 3.3, 1.55, 0.08, WOOD);
        drawBox(-0.75, 2.05, -2.67, 3.1, 1.35, 0.05, [0.14, 0.33, 0.25]);
        const chalk = [0.93, 0.95, 0.92];
        const stroke = (x, y, w, h) => drawBox(x, y, -2.63, w, h, 0.02, chalk);
        [-1.95, -1.55].forEach(x => { stroke(x, 2.42, 0.2, 0.035); stroke(x + 0.09, 2.34, 0.035, 0.18); stroke(x, 2.25, 0.2, 0.035); stroke(x - 0.09, 2.17, 0.035, 0.16); stroke(x, 2.09, 0.2, 0.035); });
        stroke(-1.75, 2.25, 0.13, 0.03); stroke(-1.75, 2.25, 0.03, 0.13);
        stroke(-1.3, 2.29, 0.13, 0.03); stroke(-1.3, 2.21, 0.13, 0.03);
        stroke(-1.1, 2.33, 0.03, 0.18); stroke(-1.03, 2.25, 0.18, 0.03); stroke(-0.96, 2.25, 0.03, 0.34);
        for (let i = 0; i < 12; i += 1) { const angle = i * Math.PI / 6; drawSphere(0.2 + Math.cos(angle) * 0.27, 2.2 + Math.sin(angle) * 0.27, -2.63, 0.07, 0.07, 0.02, [0.98, 0.85, 0.4]); }
        for (let i = 0; i < 5; i += 1) stroke(-1.9 + i * 0.28, 1.72, 0.2, 0.025);
        matBox(MAT.wood, -0.75, 1.27, -2.6, 3.3, 0.06, 0.16, WOOD);
        [-0.9, -0.6, -0.3].forEach((x, i) => drawBox(x, 1.32, -2.58, 0.13, 0.04, 0.04, [[1, 1, 1], [0.98, 0.8, 0.4], [0.95, 0.6, 0.65]][i]));
        // Pupitres
        [-2.9, -1.35, 2.6].forEach(x => {
          drawTableAt(x, -0.55, 1.15, 0.6, 0.78, PALE_WOOD, [0.45, 0.5, 0.56]);
          drawBox(x - 0.2, 0.8, -0.5, 0.36, 0.03, 0.26, [0.98, 0.97, 0.93]);
          drawBox(x + 0.25, 0.81, -0.5, 0.2, 0.03, 0.03, [0.95, 0.7, 0.2]);
        });
        drawBookcase(3.55, -2.3, 1.2, 2);
        drawFrontCounter([0.62, 0.42, 0.25], [0.86, 0.68, 0.46]);
        // Globo terráqueo, libros y manzana
        drawMesh(meshes.cylinder, -2.1, 1.05, 1.5, 0.34, 0.06, 0.34, DARK_WOOD);
        drawMesh(meshes.cylinder, -2.1, 1.14, 1.5, 0.06, 0.2, 0.06, [0.9, 0.75, 0.35]);
        drawSphere(-2.1, 1.42, 1.5, 0.52, 0.52, 0.52, [0.25, 0.55, 0.82]);
        [[0.4, 0.3, 0.24], [1.6, -0.1, 0.28], [2.8, 0.25, 0.2], [4.6, 0.05, 0.3], [5.6, 0.45, 0.22]].forEach(([a2, lift, s]) => drawSphere(-2.1 + Math.cos(a2) * 0.21, 1.42 + lift * 0.4, 1.5 + Math.sin(a2) * 0.21, s, s * 0.8, s, [0.4, 0.68, 0.36]));
        [[0.72, 0.24, 0.2], [0.22, 0.42, 0.6], [0.85, 0.65, 0.28]].forEach((color, i) => drawBox(-0.9, 1.06 + i * 0.09, 1.5, 0.62 - i * 0.05, 0.085, 0.42, color, i * 0.12));
        drawSphere(-0.9, 1.38, 1.5, 0.2, 0.19, 0.2, [0.86, 0.16, 0.16]);
        drawBox(-0.88, 1.49, 1.5, 0.02, 0.07, 0.02, DARK_WOOD);
      },
      live(now) {
        [-2.9, -1.35, 2.6].forEach((x, i) => drawBaked(`pupil-${i}`, x, -1.15, () => personFigure(CUSTOMERS[[1, 5, 2][i]], "counter"), Math.sin(now / 1500 + i * 2) * 0.14, 0.72));
      }
    },
    hospital: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.86, 0.94, 0.95], wallMaterial: MAT.plain, floor: [0.88, 0.93, 0.94], floorMaterial: MAT.tile, trim: [0.98, 0.99, 1], windows: [2.6] },
      build() {
        [-3.1, -0.75, 2.4].forEach(x => {
          // Cama con ruedas, cabecero y almohada
          drawBox(x, 0.42, -1.55, 1.15, 0.12, 2.1, [0.72, 0.78, 0.83]);
          drawBox(x, 0.58, -1.55, 1.1, 0.22, 2.05, [0.99, 0.99, 1]);
          drawBox(x, 0.82, -2.6, 1.2, 0.85, 0.08, [0.5, 0.74, 0.82]);
          drawSphere(x, 0.76, -2.25, 0.85, 0.22, 0.5, [1, 1, 1]);
          [-0.48, 0.48].forEach(dx => [-2.4, -0.7].forEach(z => drawMesh(meshes.cylinder, x + dx, 0.2, z, 0.07, 0.4, 0.07, STEEL)));
          // Gotero
          drawMesh(meshes.cylinder, x - 0.8, 0.95, -2.3, 0.045, 1.9, 0.045, STEEL);
          drawBox(x - 0.8, 1.88, -2.3, 0.36, 0.04, 0.04, STEEL);
          drawSphere(x - 0.68, 1.68, -2.3, 0.18, 0.32, 0.1, [0.75, 0.9, 0.98]);
        });
        // Botiquín
        drawBox(3.55, 1.85, -2.62, 1.0, 0.95, 0.28, [0.99, 0.99, 1]);
        drawBox(3.55, 1.85, -2.46, 0.14, 0.46, 0.04, [0.88, 0.22, 0.24]);
        drawBox(3.55, 1.85, -2.46, 0.46, 0.14, 0.04, [0.88, 0.22, 0.24]);
        drawTableAt(3.55, -2.0, 1.1, 0.8, 0.85, [0.9, 0.95, 0.97], STEEL);
        [[3.2, [0.35, 0.65, 0.85]], [3.45, [0.9, 0.55, 0.3]], [3.7, [0.45, 0.72, 0.45]]].forEach(([x, color]) => {
          drawMesh(meshes.cylinder, x, 0.98, -2.0, 0.16, 0.26, 0.16, color);
          drawMesh(meshes.cylinder, x, 1.14, -2.0, 0.11, 0.07, 0.11, [0.98, 0.98, 0.98]);
        });
        drawFrontCounter([0.45, 0.72, 0.78], [0.97, 0.98, 0.99]);
        // Pantalla de pulsaciones y flores
        drawBox(-1.45, 1.38, 1.5, 0.85, 0.6, 0.08, [0.2, 0.24, 0.28]);
        drawBox(-1.45, 1.06, 1.5, 0.3, 0.1, 0.24, [0.2, 0.24, 0.28]);
        matBox(MAT.glow, -1.45, 1.38, 1.55, 0.76, 0.5, 0.02, [0.05, 0.16, 0.16]);
        [[-0.3, 0, 0.16, 0.025], [-0.17, 0.05, 0.025, 0.14], [-0.1, 0, 0.025, 0.28], [-0.03, -0.05, 0.025, 0.2], [0.16, 0, 0.34, 0.025]].forEach(([dx, dy, w, h]) => matBox(MAT.glow, -1.45 + dx, 1.38 + dy, 1.57, w, h, 0.01, [0.35, 1, 0.6]));
        drawMesh(meshes.cylinder, 2.45, 1.16, 1.5, 0.2, 0.28, 0.2, [0.55, 0.78, 0.9]);
        PETALS.slice(0, 4).forEach((color, i) => drawSphere(2.45 + Math.cos(i * 1.6) * 0.13, 1.42 + (i % 2) * 0.08, 1.5 + Math.sin(i * 1.6) * 0.13, 0.18, 0.18, 0.18, color));
      },
      live(now) {
        state.city.patients.forEach((patient, i) => {
          const x = [-3.1, -0.75, 2.4][i];
          const look = patient.look % CUSTOMERS.length;
          const well = patient.until > 0 && Date.now() >= patient.until;
          if (well) {
            // Ya de pie junto a la cama
            drawBaked(`well-${look}`, x, -0.35, () => personFigure(CUSTOMERS[look], "stand"), Math.sin(now / 1300 + i) * 0.15, 0.95);
            return;
          }
          drawBaked(`patient-${look}`, x, -1.95, () => {
            // La cabeza tumbada sobre la almohada: mira hacia arriba
            headParts({ ...CUSTOMERS[look], hat: "", style: "" }, { blink: true }).forEach(({ geometry, color }) => {
              const turn = list => list.flatMap((_, k) => (k % 3 ? [] : [list[k], list[k + 2] * 0.8 + list[k + 1] * 0.6, list[k + 2] * 0.6 - list[k + 1] * 0.8]));
              drawMesh({ source: { vertices: turn(geometry.vertices), normals: turn(geometry.normals), indices: geometry.indices } }, 0, 1.0, -0.18, 1, 1, 1, color);
            });
            setMaterial(MAT.wool);
            drawSphere(0, 0.72, 0.75, 0.95, 0.42, 1.75, [0.45, 0.72, 0.82]);
            drawBox(0, 0.72, 0.62, 1.14, 0.12, 1.5, [0.45, 0.72, 0.82]);
            setMaterial(MAT.plain);
            drawBox(0, 0.79, 0.0, 1.12, 0.06, 0.24, [0.99, 0.99, 1]);
          });
        });
      }
    },
    fire: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.86, 0.5, 0.4], wallMaterial: MAT.roof, floor: [0.62, 0.64, 0.67], floorMaterial: MAT.tile, trim: [0.95, 0.94, 0.9], windows: [] },
      build() {
        const red = [0.86, 0.15, 0.12], white = [0.97, 0.97, 0.97];
        // Camión de bomberos de lado
        drawBox(-1.3, 0.95, -1.7, 3.6, 1.1, 1.5, red);
        drawBox(1.05, 1.05, -1.7, 1.15, 1.3, 1.5, red);
        drawBox(1.2, 1.4, -0.93, 0.7, 0.5, 0.05, [0.55, 0.78, 0.9]);
        drawBox(1.64, 1.4, -1.7, 0.05, 0.5, 1.2, [0.55, 0.78, 0.9]);
        drawBox(-0.7, 0.68, -0.93, 4.7, 0.14, 0.05, white);
        [-2.6, -1.75, -0.9, -0.05].forEach(x => { drawBox(x, 1.1, -0.94, 0.72, 0.55, 0.04, [0.75, 0.78, 0.82]); drawBox(x, 1.1, -0.9, 0.2, 0.05, 0.04, [0.3, 0.32, 0.36]); });
        [1.75, 2.02].forEach(y => drawBox(-1.2, y - 0.1, -1.7 + (y > 1.9 ? 0.0 : 0), 3.5, 0.07, 0.07, STEEL));
        for (let i = 0; i < 9; i += 1) drawBox(-2.8 + i * 0.4, 1.78, -1.7, 0.05, 0.27, 0.06, STEEL);
        [-2.3, -1.2, 1.05].forEach(x => { drawMesh(meshes.wheel, x, 0.42, -0.95, 0.82, 0.82, 0.24, [0.12, 0.12, 0.14]); drawMesh(meshes.wheel, x, 0.42, -0.86, 0.42, 0.42, 0.12, [0.8, 0.82, 0.85]); });
        drawSphere(1.6, 0.72, -1.15, 0.12, 0.2, 0.2, [1, 0.95, 0.7]);
        // Barra para bajar deprisa
        drawMesh(meshes.cylinder, 2.55, 2.4, -1.6, 0.11, 4.8, 0.11, [0.95, 0.8, 0.4]);
        drawMesh(meshes.cylinder, 2.55, 0.05, -1.6, 0.95, 0.08, 0.95, [0.3, 0.32, 0.36]);
        // Percheros con cascos y chaquetas
        matBox(MAT.wood, 3.7, 1.95, -2.7, 1.1, 0.12, 0.08, DARK_WOOD);
        [3.4, 4.0].forEach(x => {
          drawSphere(x, 1.98, -2.55, 0.42, 0.34, 0.42, [0.97, 0.8, 0.22]);
          drawBox(x, 1.9, -2.5, 0.52, 0.05, 0.5, [0.97, 0.8, 0.22]);
          drawBox(x, 1.25, -2.6, 0.46, 0.9, 0.16, [0.3, 0.27, 0.24]);
          [1.0, 1.35].forEach(y => drawBox(x, y, -2.51, 0.47, 0.08, 0.02, [0.95, 0.9, 0.35]));
        });
        drawFrontCounter([0.7, 0.18, 0.15], [0.95, 0.94, 0.9]);
        // Manguera enrollada, extintor y teléfono
        [0.5, 0.36, 0.22].forEach((s, i) => drawMesh(meshes.cylinder, -2.2, 1.06 + i * 0.05, 1.5, s, 0.09, s, i % 2 ? [0.9, 0.85, 0.7] : [0.82, 0.76, 0.6]));
        drawMesh(meshes.cylinder, -1.3, 1.24, 1.5, 0.22, 0.44, 0.22, red);
        drawSphere(-1.3, 1.46, 1.5, 0.22, 0.14, 0.22, red);
        drawBox(-1.3, 1.56, 1.5, 0.09, 0.12, 0.09, [0.15, 0.15, 0.17]);
        drawBox(2.3, 1.08, 1.5, 0.42, 0.14, 0.32, red);
        drawBox(2.3, 1.19, 1.5, 0.5, 0.09, 0.12, red);
      },
      live(now) {
        const alarm = city.status("fire") === "todo";
        setMaterial(alarm ? MAT.glow : MAT.plain);
        const flash = alarm && now % 600 < 300;
        drawBox(1.05, 1.78, -1.7, 0.7, 0.16, 0.3, flash ? [0.55, 0.85, 1] : [0.2, 0.42, 0.72]);
        setMaterial(MAT.plain);
      }
    },
    townhall: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.93, 0.87, 0.76], wallMaterial: MAT.plain, floor: [0.8, 0.76, 0.7], floorMaterial: MAT.tile, trim: [0.99, 0.96, 0.88], windows: [-0.9, 2.2] },
      build() {
        const marble = [0.96, 0.94, 0.9], gold = [0.93, 0.76, 0.34];
        [-4.2, 0.65, 4.25].forEach(x => {
          drawMesh(meshes.cylinder, x, 2.3, -2.5, 0.42, 4.6, 0.42, marble);
          drawBox(x, 0.16, -2.5, 0.62, 0.32, 0.62, marble);
        });
        matBox(MAT.wool, 0, 0.02, 0.2, 2.4, 0.04, 5.2, [0.6, 0.16, 0.2]);
        [-1.2, 1.2].forEach(x => drawBox(x, 0.03, 0.2, 0.1, 0.05, 5.2, gold));
        // Bandera del pueblo: verde con un girasol
        drawMesh(meshes.cylinder, 3.35, 1.5, -1.9, 0.06, 3.0, 0.06, gold);
        drawSphere(3.35, 3.02, -1.9, 0.16, 0.16, 0.16, gold);
        [0, 1, 2, 3, 4].forEach(i => drawBox(2.95 - (i % 2) * 0.02, 2.35 - i * 0.02, -1.85 + (i % 2) * 0.05 - i * 0.005, 0.8 - i * 0.02, 1.0 - i * 0.18, 0.04, [0.3, 0.56 + i * 0.012, 0.32]));
        for (let i = 0; i < 9; i += 1) drawSphere(2.95 + Math.cos(i * 0.7) * 0.17, 2.35 + Math.sin(i * 0.7) * 0.17, -1.76, 0.13, 0.13, 0.04, [0.99, 0.8, 0.22]);
        drawSphere(2.95, 2.35, -1.74, 0.2, 0.2, 0.05, [0.42, 0.26, 0.15]);
        drawBookcase(-2.9, -2.35, 1.6, 3);
        // Maqueta del pueblo
        drawTableAt(-2.75, -0.7, 1.9, 1.2, 0.8, WOOD, DARK_WOOD);
        drawBox(-2.75, 0.83, -0.7, 1.75, 0.05, 1.05, [0.42, 0.68, 0.36]);
        drawBox(-2.75, 0.86, -0.7, 0.16, 0.03, 1.05, [0.35, 0.65, 0.9]);
        [[-0.6, -0.25, 0], [-0.55, 0.25, 1], [0.35, -0.28, 2], [0.7, 0.05, 3], [0.35, 0.3, 1]].forEach(([dx, dz, c]) => {
          drawBox(-2.75 + dx, 0.95, -0.7 + dz, 0.22, 0.2, 0.2, [0.98, 0.95, 0.86]);
          drawMesh(meshes.pyramid, -2.75 + dx, 1.11, -0.7 + dz, 0.28, 0.13, 0.26, PETALS[c]);
        });
        drawFrontCounter([0.4, 0.26, 0.17], [0.9, 0.86, 0.78]);
        // Sello, papeles y campana
        [0, 0.1, 0.2].forEach(turn => drawBox(-2.0 + turn, 1.03 + turn * 0.05, 1.5, 0.42, 0.015, 0.56, [0.99, 0.98, 0.94], turn));
        drawMesh(meshes.cylinder, -1.35, 1.1, 1.5, 0.18, 0.14, 0.18, DARK_WOOD);
        drawSphere(-1.35, 1.24, 1.5, 0.15, 0.2, 0.15, WOOD);
        drawSphere(2.3, 1.05, 1.5, 0.34, 0.32, 0.34, gold);
        drawSphere(2.3, 1.23, 1.5, 0.07, 0.07, 0.07, [0.7, 0.52, 0.2]);
      },
      live() {}
    },
    cinema: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.42, 0.2, 0.27], wallMaterial: MAT.plain, floor: [0.45, 0.16, 0.2], floorMaterial: MAT.wool, trim: [0.86, 0.68, 0.34], windows: [] },
      build() {
        drawBox(0, 2.0, -2.72, 4.9, 2.2, 0.08, [0.1, 0.09, 0.12]);
        // Telón recogido
        setMaterial(MAT.wool);
        [-1, 1].forEach(side => [0, 1, 2, 3].forEach(i => drawMesh(meshes.cylinder, side * (2.55 + i * 0.2), 1.9, -2.5 + (i % 2) * 0.08, 0.26, 3.8, 0.24, [0.72, 0.12, 0.17])));
        setMaterial(MAT.plain);
        // Butacas
        [-0.35, -1.35].forEach((z, row) => [-2.4, -1.6, -0.8, 0, 0.8, 1.6, 2.4].forEach(x => {
          const lift = row * 0.0;
          drawBox(x, 0.36 + lift, z, 0.62, 0.2, 0.5, [0.8, 0.16, 0.2]);
          matBox(MAT.wool, x, 0.68 + lift, z + 0.24, 0.62, 0.62, 0.14, [0.72, 0.13, 0.18]);
          [-0.35, 0.35].forEach(dx => drawBox(x + dx, 0.42 + lift, z, 0.07, 0.38, 0.5, [0.2, 0.14, 0.14]));
        }));
        // Máquina de palomitas
        drawBox(3.55, 0.45, -0.9, 1.0, 0.9, 0.8, [0.86, 0.16, 0.18]);
        drawBox(3.55, 1.35, -0.9, 0.95, 0.9, 0.75, [0.95, 0.9, 0.72]);
        drawBox(3.55, 1.9, -0.9, 1.08, 0.2, 0.88, [0.86, 0.16, 0.18]);
        [-0.44, 0.44].forEach(dx => [-0.35, 0.35].forEach(dz => drawBox(3.55 + dx, 1.35, -0.9 + dz, 0.08, 0.92, 0.08, [0.93, 0.76, 0.34])));
        for (let i = 0; i < 26; i += 1) drawSphere(3.2 + (i * 0.37 % 0.72), 1.0 + (i * 0.23 % 0.42), -0.52 + (i % 3) * 0.02, 0.13, 0.12, 0.12, i % 3 ? [1, 0.97, 0.85] : [1, 0.88, 0.5]);
        drawFrontCounter([0.5, 0.12, 0.17], [0.93, 0.78, 0.42]);
        // Cubos de palomitas, refresco y entradas
        [-2.3, -1.7].forEach(x => {
          [0, 1, 2, 3].forEach(i => drawBox(x - 0.15 + i * 0.1, 1.2, 1.5, 0.1, 0.36, 0.34, i % 2 ? [0.98, 0.98, 0.96] : [0.86, 0.16, 0.18]));
          for (let i = 0; i < 9; i += 1) drawSphere(x + Math.cos(i * 2.4) * 0.12, 1.41 + (i % 3) * 0.045, 1.5 + Math.sin(i * 2.4) * 0.11, 0.13, 0.11, 0.13, [1, 0.96, 0.8]);
        });
        drawMesh(meshes.cylinder, -1.15, 1.2, 1.5, 0.22, 0.36, 0.22, [0.25, 0.5, 0.78]);
        drawBox(-1.12, 1.46, 1.5, 0.03, 0.3, 0.03, [0.98, 0.98, 0.98]);
        [0, 0.09].forEach(dx => drawBox(2.3 + dx, 1.03 + dx * 0.1, 1.5 + dx, 0.4, 0.015, 0.2, [0.98, 0.82, 0.4], dx * 3));
      },
      live(now) {
        const { show } = state.city;
        const playing = show && Date.now() < show.until;
        setMaterial(MAT.glow);
        if (!playing) {
          drawBox(0, 2.0, -2.66, 4.6, 1.95, 0.04, [0.8, 0.79, 0.76]);
        } else {
          // Película en la pantalla: paisaje que pasa y protagonista que avanza
          const night = show.film === 2;
          drawBox(0, 2.0, -2.66, 4.6, 1.95, 0.04, night ? [0.14, 0.18, 0.38] : [0.55, 0.82, 0.96]);
          drawBox(0, 1.27, -2.63, 4.6, 0.48, 0.03, night ? [0.16, 0.32, 0.22] : [0.47, 0.74, 0.36]);
          drawSphere(1.5, 2.6, -2.62, 0.42, 0.42, 0.03, night ? [0.96, 0.95, 0.82] : [1, 0.86, 0.35]);
          for (let i = 0; i < 5; i += 1) {
            const x = 2.1 - ((now / 1400 + i * 0.9) % 4.3);
            drawBox(x, 1.62, -2.6, 0.06, 0.3, 0.02, [0.42, 0.27, 0.16]);
            drawSphere(x, 1.86, -2.6, 0.38, 0.42, 0.03, night ? [0.2, 0.42, 0.3] : [0.28, 0.58, 0.28]);
          }
          const hop = Math.abs(Math.sin(now / 190)) * 0.12;
          if (show.film === 0) {
            drawSphere(-0.3, 1.5 + hop, -2.57, 0.46, 0.4, 0.03, [1, 0.84, 0.3]);
            drawSphere(-0.05, 1.76 + hop, -2.55, 0.28, 0.28, 0.03, [1, 0.88, 0.4]);
            drawSphere(0.12, 1.75 + hop, -2.54, 0.12, 0.07, 0.03, [0.95, 0.5, 0.15]);
            drawSphere(0.0, 1.8 + hop, -2.53, 0.04, 0.05, 0.03, [0.1, 0.1, 0.1]);
          } else if (show.film === 1) {
            drawBox(-0.2, 1.62 + hop, -2.57, 0.24, 0.42, 0.03, [0.85, 0.35, 0.25]);
            drawSphere(-0.2, 1.95 + hop, -2.56, 0.26, 0.28, 0.03, [0.95, 0.74, 0.57]);
            drawBox(-0.2, 2.05 + hop, -2.55, 0.48, 0.05, 0.03, [0.45, 0.28, 0.16]);
            drawBox(-0.2, 2.13 + hop, -2.55, 0.26, 0.14, 0.03, [0.45, 0.28, 0.16]);
          } else {
            const shake = Math.sin(now / 60) * 0.01;
            drawBox(-0.2, 1.62 + shake, -2.57, 0.8, 0.28, 0.03, [0.85, 0.2, 0.18]);
            drawBox(-0.42, 1.9 + shake, -2.56, 0.36, 0.36, 0.03, [0.62, 0.82, 0.92]);
            drawSphere(-0.45, 1.5, -2.54, 0.42, 0.42, 0.03, [0.12, 0.12, 0.14]);
            drawSphere(0.12, 1.42, -2.54, 0.26, 0.26, 0.03, [0.12, 0.12, 0.14]);
            drawSphere(0.95, 1.6, -2.55, 1.2, 0.24, 0.02, [0.95, 0.9, 0.55]);
          }
        }
        setMaterial(MAT.plain);
        if (playing) {
          [[-1.6, 1], [0, 4], [0.8, 6], [2.4, 3]].forEach(([x, look], i) => drawBaked(`viewer-${look}`, x, -0.5, () => buildFigure([...bodyParts(CUSTOMERS[look]), ...headParts(CUSTOMERS[look])]), Math.PI + Math.sin(now / 1700 + i) * 0.06, 0.72));
        }
      }
    },
    library: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.8, 0.84, 0.78], wallMaterial: MAT.plain, floor: [0.55, 0.36, 0.24], floorMaterial: MAT.wood, trim: [0.95, 0.88, 0.72], windows: [] },
      build() {
        [-3.2, -1.35, 2.05].forEach(x => drawBookcase(x, -2.45, 1.7, 5));
        drawBookcase(3.75, -2.45, 1.0, 5);
        // Escalera de mano
        [-0.18, 0.18].forEach(dx => matBox(MAT.wood, 2.75 + dx, 1.3, -1.95, 0.06, 2.6, 0.06, WOOD));
        for (let i = 0; i < 6; i += 1) drawBox(2.75, 0.35 + i * 0.4, -1.95, 0.4, 0.05, 0.05, WOOD);
        // Rincón de lectura: mesa, lámpara y sillón
        matBox(MAT.wool, -2.5, 0.02, -0.7, 2.7, 0.05, 1.8, [0.3, 0.45, 0.55]);
        drawTableAt(-2.0, -0.8, 1.0, 0.8, 0.68, WOOD, DARK_WOOD);
        drawMesh(meshes.cylinder, -1.75, 0.72, -0.9, 0.22, 0.05, 0.22, [0.9, 0.75, 0.35]);
        drawMesh(meshes.cylinder, -1.75, 0.9, -0.9, 0.05, 0.36, 0.05, [0.9, 0.75, 0.35]);
        drawMesh(meshes.pine, -1.75, 1.15, -0.9, 0.46, 0.3, 0.46, [0.3, 0.55, 0.42]);
        [-1, 1].forEach(side => drawBox(-2.15 + side * 0.13, 0.72, -0.65, 0.26, 0.03, 0.34, [0.99, 0.97, 0.9], side * 0.05));
        setMaterial(MAT.wool);
        const seat = [0.68, 0.28, 0.24];
        drawBox(-3.35, 0.35, -0.8, 0.95, 0.42, 0.9, seat);
        drawBox(-3.35, 0.85, -1.2, 0.95, 1.0, 0.24, seat);
        [-0.5, 0.5].forEach(dx => drawBox(-3.35 + dx, 0.55, -0.8, 0.2, 0.5, 0.95, seat));
        setMaterial(MAT.plain);
        drawFrontCounter([0.42, 0.28, 0.18], [0.72, 0.5, 0.31]);
        [[-2.2, 4], [-1.45, 3]].forEach(([x, count], pile) => {
          for (let i = 0; i < count; i += 1) drawBox(x, 1.06 + i * 0.085, 1.5, 0.56 - (i % 2) * 0.06, 0.08, 0.4, [[0.72, 0.24, 0.2], [0.22, 0.42, 0.6], [0.85, 0.65, 0.28], [0.3, 0.52, 0.36]][(i + pile) % 4], (i - 1) * 0.12);
        });
        drawSphere(2.35, 1.2, 1.5, 0.36, 0.36, 0.36, [0.25, 0.55, 0.82]);
        drawMesh(meshes.cylinder, 2.35, 1.04, 1.5, 0.26, 0.05, 0.26, DARK_WOOD);
      },
      live() {}
    },
    bakery: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.98, 0.87, 0.7], wallMaterial: MAT.plain, floor: [0.86, 0.68, 0.5], floorMaterial: MAT.tile, trim: [0.99, 0.96, 0.9], windows: [0.35] },
      build() {
        setMaterial(MAT.roof);
        drawBox(-2.75, 1.0, -2.0, 2.5, 2.0, 1.5, [0.74, 0.4, 0.29]);
        drawBox(-2.75, 3.6, -2.25, 1.1, 3.2, 0.9, [0.74, 0.4, 0.29]);
        setMaterial(MAT.plain);
        drawBox(-2.75, 2.04, -1.95, 2.7, 0.12, 1.7, [0.9, 0.82, 0.7]);
        drawBox(-2.75, 0.98, -1.24, 1.5, 0.94, 0.08, [0.5, 0.27, 0.2]);
        matBox(MAT.wood, -2.75, 0.4, -1.1, 1.7, 0.09, 0.4, DARK_WOOD);
        drawWallShelf(2.75, 1.45, -2.55, 2.5);
        drawWallShelf(2.75, 2.3, -2.55, 2.5);
        [1.85, 2.45, 3.05, 3.65].forEach((x, i) => { drawLoaf(x, 1.49, -2.5, 0.95, 0.5); if (i % 2) drawCake(x, 2.34, -2.52, 0.75, [1, 0.72, 0.8]); else drawLoaf(x, 2.34, -2.5, 0.9, 1.3); });
        drawTableAt(2.75, -1.35, 2.3, 0.95, 0.95, PALE_WOOD, DARK_WOOD);
        setMaterial(MAT.wool);
        drawSphere(2.2, 1.04, -1.3, 0.6, 0.24, 0.5, [0.98, 0.93, 0.8]);
        setMaterial(MAT.plain);
        drawMesh(meshes.wheel, 2.95, 1.04, -1.15, 0.14, 0.14, 0.62, WOOD);
        drawMesh(meshes.cylinder, 3.45, 1.12, -1.45, 0.46, 0.3, 0.46, [0.42, 0.66, 0.85]);
        drawSack(-0.95, 0, -2.25, 1.15, [0.93, 0.82, 0.5]);
        drawSack(1.15, 0, -2.3, 1.0, [0.93, 0.82, 0.5], 0.4);
        drawFrontCounter([0.8, 0.52, 0.32], [0.97, 0.91, 0.82]);
      },
      live(now, busy) {
        const flicker = 0.85 + Math.sin(now / 90) * 0.08 + Math.sin(now / 37) * 0.05;
        matBox(MAT.glow, -2.75, 0.98, -1.21, 1.2, 0.7, 0.06, busy ? [1 * flicker, 0.5 * flicker, 0.14] : [0.32, 0.12, 0.07]);
        if (busy) {
          setMaterial(MAT.glow);
          for (let i = 0; i < 5; i += 1) drawMesh(meshes.pine, -3.2 + i * 0.22, 0.85, -1.17, 0.2, 0.34 + Math.sin(now / 80 + i * 2) * 0.1, 0.06, [1, 0.82, 0.3]);
          setMaterial(MAT.plain);
          drawLoaf(-2.75, 0.74, -1.12, 0.8);
        }
      }
    },
    restaurant: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.95, 0.93, 0.88], wallMaterial: MAT.tile, floor: [0.72, 0.38, 0.32], floorMaterial: MAT.tile, trim: [0.72, 0.26, 0.2], windows: [2.6] },
      build() {
        drawBox(-1.9, 0.5, -2.2, 3.6, 1.0, 1.1, STEEL);
        drawBox(-1.9, 1.02, -2.2, 3.7, 0.07, 1.16, [0.32, 0.33, 0.36]);
        [-3.0, -2.2].forEach(x => { drawBox(x, 0.48, -1.63, 0.66, 0.6, 0.05, [0.24, 0.25, 0.28]); drawBox(x, 0.85, -1.6, 0.56, 0.05, 0.08, [0.93, 0.93, 0.95]); });
        [-3.1, -2.3, -1.5, -0.7].forEach(x => { drawMesh(meshes.cylinder, x, 1.07, -2.2, 0.52, 0.04, 0.52, [0.18, 0.18, 0.2]); drawSphere(x, 0.93, -1.62, 0.11, 0.11, 0.08, [0.85, 0.2, 0.16]); });
        drawPot(-3.1, 1.09, -2.2, 1.05, [0.8, 0.24, 0.18]);
        drawPot(-1.5, 1.09, -2.2, 1.25, STEEL);
        drawMesh(meshes.cylinder, -2.3, 1.13, -2.2, 0.52, 0.07, 0.52, [0.22, 0.22, 0.25]);
        drawBox(-2.3, 1.15, -1.8, 0.07, 0.05, 0.5, [0.22, 0.22, 0.25]);
        drawMesh(meshes.hipRoof, -1.9, 2.72, -2.25, 3.5, 0.7, 1.2, STEEL);
        drawBox(-1.9, 2.36, -2.25, 3.5, 0.12, 1.2, [0.62, 0.65, 0.7]);
        drawBox(0.95, 1.1, -2.25, 1.2, 2.2, 1.0, [0.9, 0.93, 0.96]);
        drawBox(0.95, 1.42, -1.74, 1.14, 0.03, 0.05, [0.5, 0.53, 0.58]);
        [1.7, 1.0].forEach(y => drawBox(0.52, y, -1.7, 0.06, 0.4, 0.08, [0.5, 0.53, 0.58]));
        drawTableAt(3.0, -1.5, 1.9, 1.0, 0.95, PALE_WOOD, DARK_WOOD);
        [[2.5, [0.95, 0.5, 0.15]], [2.75, [0.95, 0.5, 0.15]], [3.1, [0.88, 0.22, 0.16]], [3.35, [0.88, 0.22, 0.16]]].forEach(([x, c]) => drawSphere(x, 1.04, -1.4, 0.21, 0.19, 0.21, c));
        setMaterial(MAT.wool); drawSphere(3.65, 1.08, -1.6, 0.4, 0.32, 0.4, [0.5, 0.75, 0.33]); setMaterial(MAT.plain);
        drawFrontCounter([0.62, 0.22, 0.17], [0.95, 0.93, 0.9]);
      },
      live(now, busy) {
        setMaterial(MAT.glow);
        (busy ? [-3.1, -1.5] : []).forEach(x => drawMesh(meshes.cylinder, x, 1.09, -2.2, 0.48 + Math.sin(now / 60) * 0.03, 0.03, 0.48, [0.35, 0.62, 1]));
        setMaterial(MAT.plain);
        if (busy) { drawSmoke(-3.1, 1.5, -2.2, now, 6, 0.42); drawSmoke(-1.5, 1.55, -2.2, now + 700, 6, 0.42); }
      }
    },
    clothing: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.86, 0.79, 0.93], wallMaterial: MAT.plain, floor: [0.72, 0.52, 0.36], floorMaterial: MAT.wood, trim: [0.99, 0.97, 1], windows: [0.2] },
      build() {
        matBox(MAT.wool, 0, 0.02, 0.1, 4.6, 0.05, 2.2, [0.78, 0.5, 0.66]);
        drawMannequin(-3.55, -1.9, [0.95, 0.36, 0.5], true);
        drawMannequin(-2.45, -2.1, [0.26, 0.64, 0.7], false);
        [2.0, 3.7].forEach(x => drawBox(x, 0.8, -2.35, 0.08, 1.6, 0.08, STEEL));
        drawBox(2.85, 1.6, -2.35, 1.8, 0.08, 0.08, STEEL);
        [2.15, 2.4, 2.65, 2.9, 3.15, 3.4].forEach((x, i) => { matBox(MAT.wool, x, 1.08, -2.35, 0.14, 0.92, 0.6, PETALS[i]); drawBox(x, 1.57, -2.35, 0.03, 0.1, 0.03, [0.3, 0.3, 0.34]); });
        drawWallShelf(2.85, 2.45, -2.55, 2.4);
        [1.95, 2.3, 2.65, 3.0, 3.35, 3.7].forEach((x, i) => { drawMesh(meshes.cylinder, x, 2.65, -2.5, 0.22, 0.3, 0.22, PETALS[(i + 3) % 6]); [2.51, 2.81].forEach(y => drawMesh(meshes.cylinder, x, y, -2.5, 0.27, 0.05, 0.27, PALE_WOOD)); });
        drawTableAt(2.75, -0.75, 1.9, 0.85, 0.95, PALE_WOOD, DARK_WOOD);
        drawBox(2.75, 1.02, -0.75, 1.0, 0.12, 0.36, [0.2, 0.2, 0.24]);
        drawBox(3.15, 1.28, -0.75, 0.2, 0.5, 0.26, [0.2, 0.2, 0.24]);
        drawBox(2.8, 1.5, -0.75, 0.9, 0.18, 0.26, [0.2, 0.2, 0.24]);
        drawBox(2.42, 1.36, -0.75, 0.15, 0.3, 0.22, [0.9, 0.76, 0.35]);
        setMaterial(MAT.wool);
        [[-1.35, [0.95, 0.93, 0.88]], [-0.95, [0.55, 0.72, 0.9]], [-1.15, [0.95, 0.66, 0.72]]].forEach(([x, c], i) => drawSphere(x, i === 2 ? 0.55 : 0.24, -2.25, 0.45, 0.45, 0.45, c));
        setMaterial(MAT.plain);
        drawFrontCounter([0.52, 0.37, 0.66], [0.97, 0.94, 0.99]);
      },
      live(now, busy) {
        drawRolled(meshes.box, 3.32, 1.42, -0.75, 0.06, 0.34, 0.34, [0.9, 0.76, 0.35], busy ? now / 120 : 0);
        drawBox(2.42, 1.14 + (busy ? Math.abs(Math.sin(now / 60)) * 0.09 : 0.06), -0.75, 0.03, 0.2, 0.03, STEEL);
        matBox(MAT.wool, 2.2 + (busy ? Math.sin(now / 900) * 0.08 : 0), 1.1, -0.7, 0.7, 0.04, 0.5, [0.95, 0.5, 0.6]);
      }
    },
    florist: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.82, 0.94, 0.86], wallMaterial: MAT.wood, floor: [0.82, 0.76, 0.66], floorMaterial: MAT.tile, trim: [0.99, 0.99, 0.97], windows: [-1.35, 1.35], windowY: 2.1 },
      build() {
        [[-2.55, 0.35, 0], [-2.55, 0.8, 0.55]].forEach(([z, h], row) => {
          [-3.0, 3.0].forEach(x => matBox(MAT.wood, x, (row ? 0.4 : 0.8) / 2, row ? -1.75 : -2.35, 2.3, row ? 0.4 : 0.8, 0.6, WOOD));
        });
        [-3.0, 3.0].forEach((cx, side) => [0, 1].forEach(row => [-0.75, 0, 0.75].forEach((dx, i) => {
          const y = row ? 0.4 : 0.8;
          const z = row ? -1.75 : -2.35;
          drawMesh(meshes.cylinder, cx + dx, y + 0.2, z, 0.44, 0.4, 0.44, [0.72, 0.78, 0.82]);
          for (let k = 0; k < 6; k += 1) {
            const a = k * 1.05;
            const c = PETALS[(i + row * 3 + side) % 6];
            const fx = cx + dx + Math.cos(a) * 0.17;
            const fz = z + Math.sin(a) * 0.17;
            drawBox(fx, y + 0.5, fz, 0.03, 0.4, 0.03, [0.3, 0.58, 0.26]);
            drawSphere(fx, y + 0.74 + (k % 2) * 0.08, fz, 0.22, 0.19, 0.22, c);
            drawSphere(fx, y + 0.83 + (k % 2) * 0.08, fz, 0.09, 0.07, 0.09, [0.99, 0.85, 0.3]);
          }
        })));
        drawTableAt(0, -2.2, 2.0, 0.8, 0.9, PALE_WOOD, [0.99, 0.99, 0.97]);
        drawPotted(-3.7, 0.2, 1.3, PETALS[2]);
        drawPotted(3.75, 0.2, 1.3, PETALS[1]);
        [-0.6, 0.1].forEach((x, i) => drawBouquet(x, 0.9, -2.2, 0.9, i * 2));
        drawMesh(meshes.cylinder, 0.7, 1.08, -2.2, 0.32, 0.34, 0.32, [0.4, 0.66, 0.85]);
        drawBox(0.98, 1.18, -2.2, 0.34, 0.06, 0.06, [0.4, 0.66, 0.85]);
        drawFrontCounter([0.48, 0.68, 0.45], [0.99, 0.97, 0.93]);
      },
      live(now) {
        for (let i = 0; i < 3; i += 1) {
          const t = now / 1300 + i * 2.1;
          const flap = 0.07 + Math.abs(Math.sin(now / 70 + i)) * 0.13;
          [-1, 1].forEach(side => drawSphere(Math.sin(t * 0.8) * 3 + side * flap * 0.6, 2.1 + Math.sin(t * 1.9) * 0.4, -1 + Math.cos(t) * 0.8, flap, 0.17, 0.12, PETALS[i + 1]));
        }
      }
    },
    burger: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.99, 0.84, 0.42], wallMaterial: MAT.tile, floor: [0.88, 0.86, 0.83], floorMaterial: MAT.tile, trim: [0.82, 0.2, 0.15], windows: [] },
      build() {
        drawBox(-2.4, 0.5, -2.15, 2.7, 1.0, 1.1, STEEL);
        drawBox(-2.4, 1.03, -2.15, 2.6, 0.08, 1.0, [0.2, 0.2, 0.22]);
        for (let i = 0; i < 9; i += 1) drawBox(-3.5 + i * 0.275, 1.08, -2.15, 0.06, 0.04, 0.95, [0.42, 0.42, 0.45]);
        [-3.2, -2.6, -2.0, -1.5].forEach(x => drawMesh(meshes.cylinder, x, 1.13, -2.05, 0.4, 0.08, 0.4, [0.4, 0.21, 0.13]));
        drawBox(-2.4, 2.5, -2.3, 2.7, 0.5, 1.0, STEEL);
        drawBox(3.0, 0.5, -2.2, 2.1, 1.0, 1.0, [0.82, 0.2, 0.15]);
        drawBox(3.0, 1.45, -2.35, 1.6, 0.9, 0.7, [0.9, 0.9, 0.93]);
        [2.5, 3.0, 3.5].forEach((x, i) => { drawBox(x, 1.65, -1.98, 0.3, 0.3, 0.05, PETALS[i * 2 % 6]); drawMesh(meshes.cylinder, x, 1.12, -1.8, 0.2, 0.24, 0.2, [0.98, 0.96, 0.92]); });
        [2.0, 2.6, 3.2, 3.8].forEach((x, i) => { drawBox(x, 2.6, -2.72, 0.5, 0.62, 0.06, [0.2, 0.16, 0.14]); drawSphere(x, 2.66, -2.68, 0.3, 0.22, 0.06, i % 2 ? [0.95, 0.72, 0.25] : [0.92, 0.6, 0.28]); });
        drawFrontCounter([0.82, 0.2, 0.15], [0.98, 0.96, 0.92]);
      },
      live(now, busy) {
        if (!busy) return;
        drawSmoke(-3.0, 1.3, -2.05, now, 6, 0.42); drawSmoke(-1.8, 1.3, -2.05, now + 900, 6, 0.42);
        setMaterial(MAT.glow);
        for (let i = 0; i < 8; i += 1) drawMesh(meshes.pine, -3.45 + i * 0.3, 1.1, -1.72, 0.14, 0.2 + Math.sin(now / 70 + i * 2) * 0.07, 0.08, [1, 0.58, 0.16]);
        setMaterial(MAT.plain);
      }
    },
    hotel: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.74, 0.86, 0.84], wallMaterial: MAT.plain, floor: [0.58, 0.38, 0.26], floorMaterial: MAT.wood, trim: [0.93, 0.8, 0.52], windows: [-2.6] },
      build() {
        matBox(MAT.wool, 0, 0.02, 0.1, 6.4, 0.05, 2.0, [0.66, 0.2, 0.22]);
        matBox(MAT.wood, -2.6, 0.35, -1.7, 2.2, 0.4, 2.0, WOOD);
        drawBox(-2.6, 0.68, -1.65, 2.1, 0.3, 1.9, [0.99, 0.99, 0.98]);
        matBox(MAT.wool, -2.6, 0.72, -1.2, 2.16, 0.3, 1.1, [0.9, 0.5, 0.38]);
        [-3.1, -2.1].forEach(x => drawSphere(x, 0.9, -2.35, 0.8, 0.28, 0.42, [1, 1, 1]));
        matBox(MAT.wood, -2.6, 0.75, -2.7, 2.3, 1.1, 0.14, DARK_WOOD);
        matBox(MAT.wood, 0.6, 1.9, -2.7, 1.9, 1.2, 0.1, DARK_WOOD);
        for (let r = 0; r < 3; r += 1) for (let c = 0; c < 5; c += 1) { drawSphere(-0.1 + c * 0.35, 2.32 - r * 0.38, -2.62, 0.07, 0.07, 0.05, [0.95, 0.78, 0.3]); drawBox(-0.1 + c * 0.35, 2.2 - r * 0.38, -2.62, 0.05, 0.18, 0.03, [0.95, 0.78, 0.3]); }
        drawTableAt(3.1, -1.8, 1.6, 1.0, 0.85, PALE_WOOD, DARK_WOOD);
        drawMesh(meshes.cylinder, 2.8, 0.88, -1.8, 0.6, 0.04, 0.6, [0.98, 0.98, 0.98]);
        [[-0.12, 0], [0.12, 0.05]].forEach(([dx, dz]) => drawLoaf(2.8 + dx, 0.9, -1.8 + dz, 0.45, dx * 5));
        drawMesh(meshes.cylinder, 3.45, 1.0, -1.7, 0.24, 0.26, 0.24, [0.98, 0.98, 0.98]);
        drawPotted(3.75, 0.2, 1.2, PETALS[0]);
        [3.1].forEach(x => { drawBox(x, 2.2, -2.72, 1.3, 0.95, 0.07, [0.93, 0.8, 0.52]); drawBox(x, 2.2, -2.68, 1.1, 0.75, 0.05, [0.55, 0.78, 0.9]); drawMesh(meshes.pyramid, x - 0.15, 2.05, -2.67, 0.7, 0.42, 0.04, [0.5, 0.62, 0.55]); });
        drawFrontCounter([0.45, 0.28, 0.18], [0.93, 0.8, 0.52]);
        drawSphere(2.5, 1.08, 1.5, 0.24, 0.2, 0.24, [0.95, 0.8, 0.35]);
      },
      live(now, busy) { if (busy) drawSmoke(3.45, 1.2, -1.7, now, 6, 0.42); }
    },
    helipad: {
      room: { width: 8.6, height: 3.5, depth: 5.6, wall: [0.66, 0.73, 0.8], wallMaterial: MAT.wall, floor: [0.62, 0.64, 0.67], floorMaterial: MAT.tile, trim: [0.98, 0.78, 0.22], windows: [2.6] },
      build() {
        [[-3.4, 0], [-2.4, 0], [-2.9, 0.82], [-1.5, 0]].forEach(([x, y]) => {
          matBox(MAT.wood, x, y + 0.4, -2.1, 0.9, 0.78, 0.9, PALE_WOOD);
          [0.12, 0.68].forEach(d => drawBox(x, y + d, -2.1, 0.94, 0.09, 0.94, DARK_WOOD));
        });
        drawBox(2.6, 0.55, -1.7, 3.0, 0.14, 0.9, [0.25, 0.26, 0.29]);
        [1.4, 3.8].forEach(x => [-2.0, -1.4].forEach(z => drawBox(x, 0.25, z, 0.12, 0.5, 0.12, STEEL)));
        drawBox(0.1, 2.0, -2.72, 2.2, 1.4, 0.07, [0.16, 0.36, 0.55]);
        [[-0.4, 2.2, 0.6, 0.4], [-0.25, 1.75, 0.3, 0.5], [0.45, 2.2, 0.75, 0.45], [0.45, 1.8, 0.35, 0.45]].forEach(([x, y, w, h]) => drawSphere(x, y, -2.68, w, h, 0.05, [0.52, 0.74, 0.42]));
        drawSack(-0.4, 0, -2.25, 1.0, [0.45, 0.7, 0.36]);
        drawFrontCounter([0.32, 0.42, 0.55], [0.9, 0.92, 0.95]);
      },
      live(now, busy) {
        for (let i = 0; i < 3; i += 1) {
          const t = ((busy ? now / 5000 : 0.1) + i / 3) % 1;
          matBox(MAT.wood, 1.35 + t * 2.5, 0.85, -1.7, 0.5, 0.45, 0.5, PALE_WOOD);
        }
        const blink = Math.sin(now / 250) > 0;
        matBox(MAT.glow, 3.9, 0.95, -1.25, 0.16, 0.16, 0.16, busy && blink ? [0.3, 1, 0.4] : [0.5, 0.2, 0.15]);
      }
    },
    mill: {
      room: { width: 8.6, height: 3.7, depth: 5.6, wall: [0.78, 0.58, 0.38], wallMaterial: MAT.wood, floor: [0.66, 0.48, 0.32], floorMaterial: MAT.wood, trim: [0.45, 0.3, 0.19], windows: [3.3] },
      build() {
        // Tolva, muelas y salida de pienso
        drawBox(-1.9, 0.45, -1.9, 2.3, 0.9, 1.5, [0.32, 0.5, 0.42]);
        drawMesh(meshes.cylinder, -1.9, 1.05, -1.9, 1.7, 0.3, 1.4, [0.66, 0.64, 0.6]);
        [-2.75, -1.05].forEach(x => drawBox(x, 1.7, -2.3, 0.12, 1.7, 0.12, DARK_WOOD));
        [0, 1, 2, 3].forEach(i => drawMesh(meshes.cylinder, -1.9, 1.95 + i * 0.17, -1.9, 0.55 + i * 0.33, 0.18, 0.55 + i * 0.33, [0.86, 0.68, 0.3]));
        setMaterial(MAT.wool); drawSphere(-1.9, 2.62, -1.9, 1.3, 0.3, 1.3, [0.95, 0.8, 0.36]); setMaterial(MAT.plain);
        drawBox(-0.5, 0.62, -1.7, 0.7, 0.12, 0.5, STEEL);
        drawBox(0.95, 0.36, -1.7, 2.2, 0.12, 0.8, [0.25, 0.26, 0.29]);
        [0.05, 1.85].forEach(x => drawBox(x, 0.16, -1.7, 0.12, 0.32, 0.7, STEEL));
        [[-3.7, 0, "hen"], [-3.7, 0.62, "cow"], [-3.75, 0, "sheep"]].forEach(([x, y, m], i) => drawSack(x, y, i === 2 ? -1.3 : -2.2, 1.1, FEED_MARKS[m], 0.3));
        drawHayBale(3.4, -2.0);
        [[2.7, [0.95, 0.5, 0.15]], [3.5, [0.96, 0.78, 0.2]]].forEach(([x, color]) => {
          matBox(MAT.wood, x, 0.22, -0.75, 0.72, 0.42, 0.56, WOOD);
          [[-0.18, 0.1], [0.05, -0.1], [0.2, 0.1], [0, 0.12]].forEach(([dx, dz]) => drawSphere(x + dx, 0.48, -0.75 + dz, 0.24, 0.2, 0.24, color));
        });
        drawFrontCounter([0.62, 0.42, 0.26], [0.88, 0.7, 0.48]);
      },
      live(now, busy) {
        const turn = busy ? now / 900 : 0.4;
        drawMesh(meshes.cylinder, -1.9, 1.33, -1.9, 1.35, 0.26, 1.1, [0.78, 0.76, 0.72], turn);
        drawBox(-1.9 + Math.cos(turn) * 0.35, 1.5, -1.9 - Math.sin(turn) * 0.28, 0.7, 0.08, 0.1, DARK_WOOD, turn);
        [0, Math.PI / 4].forEach(offset => drawRolled(meshes.box, 1.9, 2.55, -2.62, 1.05, 0.13, 0.12, DARK_WOOD, turn * 0.35 + offset));
        [Math.PI / 2, Math.PI * 0.75].forEach(offset => drawRolled(meshes.box, 1.9, 2.55, -2.62, 1.05, 0.13, 0.12, WOOD, turn * 0.35 + offset));
        if (busy) {
          const t = (now / 2600) % 1;
          drawSack(0.1 + t * 1.7, 0.42, -1.7, 0.95, FEED_MARKS[state.businesses.mill.queue[0].productKey]);
          for (let i = 0; i < 5; i += 1) { const f = (now / 500 + i / 5) % 1; drawSphere(-1.9 + Math.sin(i * 9) * 0.1, 1.95 - f * 0.45, -1.9 + Math.cos(i * 5) * 0.1, 0.08, 0.08, 0.08, [0.95, 0.8, 0.36]); }
        }
      }
    },
    coop: { animal: "hen", room: { width: 6.4, height: 2.7, depth: 4.6, wall: [0.93, 0.74, 0.44], wallMaterial: MAT.wood, floor: [0.8, 0.62, 0.36], floorMaterial: MAT.dirt, trim: [0.5, 0.32, 0.2], windows: [0], windowY: 1.75 },
      build() {
        // Ponederos con paja y palo para dormir
        [-2.2, 2.2].forEach(cx => [0, 1].forEach(row => [-0.42, 0.42].forEach(dx => {
          const y = 0.3 + row * 0.72;
          matBox(MAT.wood, cx + dx, y - 0.06, -1.85, 0.84, 0.08, 0.75, WOOD);
          [-0.41, 0.41].forEach(side => matBox(MAT.wood, cx + dx + side, y + 0.28, -1.85, 0.06, 0.66, 0.75, WOOD));
          matBox(MAT.wool, cx + dx, y + 0.06, -1.82, 0.7, 0.18, 0.62, [0.95, 0.82, 0.44]);
        })));
        [-2.2, 2.2].forEach(cx => drawMesh(meshes.gableRoof, cx, 1.85, -1.85, 1.9, 0.35, 1.0, [0.72, 0.28, 0.22]));
        drawBox(0, 0.85, -1.7, 1.9, 0.08, 0.08, DARK_WOOD);
        [-0.8, 0.8].forEach(x => drawBox(x, 0.42, -1.7, 0.08, 0.85, 0.08, DARK_WOOD));
        drawGrassTufts({ left: -3, back: -1.2, width: 6, depth: 3 }, 91, 9);
      }, live() {} },
    cows: { animal: "cow", room: { width: 10, height: 3.8, depth: 6.6, wall: [0.7, 0.32, 0.24], wallMaterial: MAT.wood, floor: [0.76, 0.62, 0.38], floorMaterial: MAT.dirt, trim: [0.96, 0.93, 0.86], windows: [-2.6, 2.6], windowY: 2.4 },
      build() {
        [-1.7, 1.7].forEach(x => { matBox(MAT.wood, x, 0.6, -2.75, 0.14, 1.2, 1.0, WOOD); matBox(MAT.wood, x, 2.75, -2.3, 0.2, 5.5, 0.2, DARK_WOOD); });
        matBox(MAT.wood, 0, 3.75, -2.3, 10, 0.22, 0.22, DARK_WOOD);
        [-4.3, 4.35].forEach(x => drawHayBale(x, -2.6));
        drawHayBale(0, -2.7);
        [3.45].forEach(x => { drawMesh(meshes.cylinder, x, 0.35, -2.75, 0.42, 0.65, 0.42, STEEL); drawMesh(meshes.cylinder, x, 0.76, -2.75, 0.26, 0.2, 0.26, [0.62, 0.65, 0.7]); });
        for (let i = 0; i < 16; i += 1) matBox(MAT.wool, ((i * 2.37) % 9) - 4.5, 0.02, ((i * 1.71) % 5) - 2.2, 0.6, 0.04, 0.1, [0.95, 0.82, 0.44], i);
      }, live() {} },
    sheep: { animal: "sheep", room: { width: 9, height: 3.4, depth: 6, wall: [0.82, 0.7, 0.5], wallMaterial: MAT.wood, floor: [0.72, 0.64, 0.4], floorMaterial: MAT.dirt, trim: [0.36, 0.52, 0.42], windows: [0], windowY: 2.1 },
      build() {
        [-2.9, 2.9].forEach(x => { matBox(MAT.wood, x, 0.35, -2.4, 2.2, 0.6, 0.8, WOOD); matBox(MAT.wool, x, 0.68, -2.4, 2.0, 0.24, 0.66, [0.94, 0.82, 0.46]); });
        drawHayBale(0, -2.4);
        matBox(MAT.wood, 3.9, 0.24, -1.2, 0.7, 0.46, 0.7, WOOD);
        setMaterial(MAT.wool);
        [[3.78, -1.3, [0.97, 0.95, 0.9]], [4.02, -1.1, [0.6, 0.76, 0.92]], [3.85, -1.0, [0.95, 0.7, 0.75]]].forEach(([x, z, c]) => drawSphere(x, 0.55, z, 0.34, 0.32, 0.34, c));
        setMaterial(MAT.plain);
        for (let i = 0; i < 14; i += 1) matBox(MAT.wool, ((i * 2.37) % 8) - 4, 0.02, ((i * 1.71) % 4.6) - 1.8, 0.55, 0.04, 0.1, [0.95, 0.84, 0.48], i);
      }, live() {} }
  };

  let interiorKind = null;
  let interiorPins = [];
  let interiorProjection = null;
  let interiorReturnFocus = null;
  let interiorPointerDown = false;
  let interiorPanelDirty = false;
  let lastMapProjection = null;

  const interiorUi = {
    root: document.getElementById("interior-ui"),
    title: document.getElementById("interior-title"),
    wallet: document.getElementById("interior-wallet"),
    body: document.getElementById("interior-body"),
    panel: document.getElementById("interior-panel"),
    pins: document.getElementById("interior-pins"),
    close: document.getElementById("interior-close"),
    spacer: document.getElementById("stage-spacer")
  };

  // Parte del lienzo que no tapa el panel, en píxeles CSS.
  function interiorFreeArea() {
    const stage = elements.canvas.getBoundingClientRect();
    const panel = interiorUi.panel.getBoundingClientRect();
    const side = panel.top - stage.top < stage.height * 0.3;
    return side
      ? { width: Math.max(80, panel.left - stage.left), height: stage.height, stage }
      : { width: stage.width, height: Math.max(80, panel.top - stage.top), stage };
  }

  function interiorFxX() {
    if (!interiorKind) return 50;
    const area = interiorFreeArea();
    return area.width / area.stage.width * 50;
  }

  function resetShadowCasters() {
    if (!shadow) return;
    shadow.casterMeshes.length = 0;
    shadow.ready = false;
  }

  function openInterior(kind) {
    if (!INTERIORS[kind] || !interiorUi.root || builder) return;
    if (TOWN_BUILDINGS[kind] && !state.buildings[kind]) return;
    const stage = document.getElementById("world-stage");
    if (!interiorKind) {
      interiorReturnFocus = document.activeElement;
      interiorUi.spacer.style.height = `${stage.offsetHeight}px`;
      interiorUi.spacer.hidden = false;
    }
    interiorKind = kind;
    Object.keys(keys).forEach(key => { keys[key] = false; });
    joystickVector.x = 0;
    joystickVector.y = 0;
    openPopoverZoneId = null;
    autoOpenedZoneKey = null;
    autoClosedZoneKey = kind;
    elements.zonePopover.hidden = true;
    stage.classList.add("inside");
    document.body.classList.add("interior-open");
    interiorUi.root.hidden = false;
    interiorUi.root.dataset.kind = kind;
    interiorUi.body.scrollTop = 0;
    resetShadowCasters();
    renderInteriorPanel();
    interiorUi.close.focus({ preventScroll: true });
    window.GranjaSound.enter(kind, ZONE_ANIMAL[kind] ? state[ANIMALS[ZONE_ANIMAL[kind]].count] : 0);
  }

  function closeInterior() {
    if (!interiorKind) return;
    interiorKind = null;
    window.GranjaSound.leave();
    document.getElementById("world-stage").classList.remove("inside");
    document.body.classList.remove("interior-open");
    interiorUi.root.hidden = true;
    interiorUi.spacer.hidden = true;
    interiorUi.pins.replaceChildren();
    interiorPins = [];
    resetShadowCasters();
    gl.viewport(0, 0, elements.canvas.width, elements.canvas.height);
    if (interiorReturnFocus && interiorReturnFocus.isConnected) interiorReturnFocus.focus({ preventScroll: true });
    updateInteractionUI();
  }

  // Recoge lo que esté listo o, si no hay nada, da de comer. Devuelve si hizo algo.
  function warnBarnFull() {
    const sx = interiorKind ? interiorFxX() : 50;
    const sy = 35;
    spawnHarvestFx(sx, sy, "🏠 Granero lleno: vende algo para poder recoger", 2600);
  }

  function attendAnimals(zone, sx, sy) {
    const animal = ZONE_ANIMAL[zone];
    const info = ANIMALS[animal];
    let text = "";
    if (state[info.stock] > 0) {
      const stored = collectAnimalProduct(animal);
      if (!stored) {
        warnBarnFull();
        return true;
      }
      text = `+${stored} ${RESOURCE_ICONS[info.resource]}${state[info.stock] > 0 ? " · 🏠 granero lleno" : ""}`;
      announce(`Guardaste ${formatResourceCount(info.resource, stored)} en el granero.`);
    } else {
      const fed = feedAnimals(animal);
      if (!fed) return false;
      text = `🌾 ${fed} a comer`;
      announce(`${fed} ${fed === 1 ? info.one : info.many} comiendo.`);
      playSfx(zone);
    }
    playSfx("harvest");
    if (sx !== undefined) spawnHarvestFx(sx, sy, text);
    else if (interiorKind) spawnHarvestFx(interiorFxX(), 35, text);
    else showFloating(text, elements.interactButton);
    updateHud();
    updateInteractionUI();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
    return true;
  }

  function makeNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function makeAction(label, className, disabled, onClick) {
    const button = makeNode("button", className, label);
    button.type = "button";
    button.disabled = disabled;
    button.addEventListener("click", onClick);
    return button;
  }

  const ingredientIcon = key => (key === "cow" ? "🐄" : RESOURCE_ICONS[key]);
  const ingredientName = (key, amount) => (key === "cow" ? (amount === 1 ? "vaca" : "vacas") : (amount === 1 ? RESOURCE_SINGULAR[key] : RESOURCE_NAMES[key]));

  function recipeCard(kind, recipe) {
    const unlocked = state.township.level >= (recipe.unlockLevel || 1);
    const ready = unlocked && hasIngredients(recipe);
    const full = state.businesses[kind].queue.length >= queueSlots(kind);
    const card = makeAction(undefined, `recipe-card${ready ? " can-make" : ""}${unlocked ? "" : " locked"}`, !ready || full, () => startShopProduction(kind, recipe));
    card.append(makeNode("span", "recipe-card-icon", unlocked ? recipe.icon : "🔒"));
    const copy = makeNode("span", "recipe-card-copy");
    copy.append(makeNode("strong", "", recipe.name));
    const list = makeNode("span", "recipe-card-items");
    Object.entries(recipe.items).forEach(([key, qty]) => {
      const have = haveForRecipeKey(key);
      const chip = makeNode("span", have >= qty ? "ok" : "missing", `${ingredientIcon(key)} ${have}/${qty}`);
      chip.title = ingredientName(key, qty);
      list.append(chip);
    });
    copy.append(list);
    const missing = Object.entries(recipe.items)
      .filter(([key, qty]) => haveForRecipeKey(key) < qty)
      .map(([key, qty]) => `${qty - haveForRecipeKey(key)} ${ingredientName(key, qty - haveForRecipeKey(key))}`);
    const seconds = Math.round(productionMs(kind) / 1000);
    const gain = kind === "mill" ? `da ${recipe.yields} sacos` : `se vende por ${euro(withBonuses(comandaReward(recipe, kind)))}`;
    const stored = Object.entries(recipe.items).filter(([key]) => key !== "cow");
    const loose = withBonuses(stored.reduce((sum, [key, qty]) => sum + marketValue(key, qty), 0));
    const space = stored.reduce((sum, [, qty]) => sum + qty, 0);
    copy.append(makeNode("small", "", !unlocked
      ? `Se desbloquea en el nivel ${recipe.unlockLevel}`
      : missing.length ? `Te falta: ${missing.join(", ")}` : `⏱️ ${seconds} s · ${gain}`));
    if (unlocked) copy.append(makeNode("small", "recipe-card-trade", `Sin fabricar: ${euro(loose)} · libera ${space} 🏠`));
    card.append(copy, makeNode("span", "recipe-card-go", !unlocked ? "" : ready ? (full ? "Cola llena" : "Fabricar") : ""));
    return card;
  }

  function renderInteriorPanel() {
    if (!interiorKind) return;
    if (interiorPointerDown) {
      interiorPanelDirty = true;
      return;
    }
    const kind = interiorKind;
    const animal = ZONE_ANIMAL[kind];
    const body = interiorUi.body;
    const scroll = body.scrollTop;
    interiorUi.title.textContent = interiorTitle(kind);
    interiorUi.wallet.textContent = `💶 ${euro(state.money)} · 🏠 ${inventoryCount()}/${state.township.barnCapacity || 150}`;
    const content = [];

    if (animal) {
      const info = ANIMALS[animal];
      const { count, ready, eating, hungry, feed } = animalStatus(animal);
      const locked = state.township.level < ANIMAL_UNLOCK_LEVEL[animal];
      const stats = makeNode("div", "animal-stats");
      [["🍽️", hungry, "con hambre"], ["😋", eating, "comiendo"], [RESOURCE_ICONS[info.resource], ready, "listos"], ["🌾", feed, "sacos"]].forEach(([icon, amount, label]) => {
        const cell = makeNode("div", "animal-stat");
        cell.append(makeNode("span", "", icon), makeNode("strong", "", String(amount)), makeNode("small", "", label));
        stats.append(cell);
      });
      content.push(stats);
      if (ready > 0 && barnFreeSpace() <= 0) {
        content.push(makeNode("p", "interior-warning", `🏠 El granero está lleno (${inventoryCount()}/${state.township.barnCapacity || 150}). Lo que han producido te espera aquí: vende o usa algo y podrás recogerlo.`));
      }
      if (eating > 0) {
        const bar = makeNode("div", "interior-progress");
        bar.dataset.animalProgress = animal;
        bar.append(makeNode("span"));
        content.push(bar);
      }
      const buttons = makeNode("div", "interior-actions");
      const feeding = Math.min(hungry, feed);
      buttons.append(
        makeAction(ready > 0 && barnFreeSpace() <= 0 ? "🏠 Granero lleno" : ready > 0 ? `🧺 Recoger ${ready} ${RESOURCE_ICONS[info.resource]}` : "🧺 Nada que recoger", "interior-button collect", ready === 0, () => attendAnimals(kind)),
        makeAction(feeding > 0 ? `🌾 Dar de comer a ${feeding}` : hungry > 0 ? "🌾 No queda pienso" : "🌾 Nadie tiene hambre", "interior-button", feeding === 0, () => {
          const fed = feedAnimals(animal);
          if (!fed) return;
          playSfx("harvest");
          spawnHarvestFx(interiorFxX(), 35, `🌾 -${fed}`);
          updateHud();
          saveGame();
        })
      );
      content.push(buttons);
      const bulk = getBulkCount(info.price);
      const extra = makeNode("div", "interior-actions");
      extra.append(
        makeAction("🏭 Ir al molino de pienso", "interior-button plain", false, () => openInterior("mill")),
        makeAction(locked ? `🔒 Nivel ${ANIMAL_UNLOCK_LEVEL[animal]}` : `➕ ${bulk} ${bulk === 1 ? info.one : info.many} · ${euro(bulk * info.price)}`, "interior-button plain", locked || state.money < bulk * info.price, { hen: buyHen, cow: buyCow, sheep: buySheep }[animal])
      );
      content.push(extra);
      content.push(makeNode("p", "interior-note", count === 0
        ? `Todavía no tienes ${info.many}.`
        : `Cada saco alimenta a un animal, que te da ${formatResourceCount(info.resource, 1)} en ${Math.round(info.ms / city.boost("animals") / 1000)} s. También puedes pulsar los globos de cada animal.`));
    } else if (isCivic(kind)) {
      content.push(...city.panel(kind));
    } else {
      const queue = state.businesses[kind].queue;
      const slots = makeNode("div", "interior-queue");
      const available = Math.max(queueSlots(kind), queue.length);
      for (let i = 0; i < available; i += 1) {
        const item = queue[i];
        const slot = makeNode("div", `queue-slot${item ? " busy" : ""}`);
        const recipe = item && interiorRecipes(kind).find(candidate => candidate.name === item.name);
        slot.append(makeNode("span", "queue-slot-icon", item ? (recipe ? recipe.icon : "📦") : "＋"));
        if (item) {
          slot.dataset.slot = String(i);
          const bar = makeNode("div", "interior-progress");
          bar.append(makeNode("span"));
          slot.append(bar, makeNode("small", "", ""));
        } else {
          slot.append(makeNode("small", "", "Libre"));
        }
        slots.append(slot);
      }
      const price = slotPrice(kind);
      const buySlot = makeAction("", "queue-slot buy", state.money < price, () => buyQueueSlot(kind));
      buySlot.append(makeNode("span", "queue-slot-icon", "➕"), makeNode("small", "", euro(price)));
      buySlot.title = "Comprar una casilla más para esta tienda";
      buySlot.setAttribute("aria-label", `Comprar una casilla más por ${euro(price)}`);
      slots.append(buySlot);
      if (queueSlots() < MAX_QUEUE_SLOTS) {
        const next = makeNode("div", "queue-slot locked");
        const people = (queueSlots() - BASE_QUEUE_SLOTS + 1) * HOUSES_PER_SLOT * 10;
        next.append(makeNode("span", "queue-slot-icon", "🔒"), makeNode("small", "", `${people} hab.`));
        next.title = `Se abre gratis al llegar a ${people} habitantes`;
        slots.append(next);
      }
      content.push(makeNode("h3", "", `Preparando ${queue.length} de ${available}`), slots);

      const craftable = craftableRecipes(kind).length;
      content.push(makeNode("h3", "", craftable > 0 ? `Puedes fabricar ${craftable} con lo que tienes` : "Te faltan ingredientes"));
      const list = makeNode("div", "recipe-cards");
      interiorRecipes(kind).forEach(recipe => list.append(recipeCard(kind, recipe)));
      content.push(list);

      if (kind === "mill") {
        content.push(makeNode("h3", "", "Sacos guardados"));
        const feedRow = makeNode("div", "interior-actions");
        Object.entries(ANIMALS).forEach(([key, info]) => {
          feedRow.append(makeAction(`${info.icon} ${state.feed[key]} sacos`, "interior-button plain", false, () => openInterior(info.zone)));
        });
        content.push(feedRow);
      } else {
        const shelf = shopShelf(kind);
        content.push(makeNode("h3", "", shelf.length ? "En el mostrador" : "El mostrador está vacío"));
        const goods = makeNode("div", "interior-actions");
        [...new Set(shelf)].forEach(name => {
          const recipe = recipeByName(kind, name);
          goods.append(makeAction(`${recipe.icon} ${name} x${shelf.filter(item => item === name).length} · Vender ${euro(withBonuses(comandaReward(recipe, kind)))}`, "interior-button sell", false, () => sellShopProduct(kind, name)));
        });
        content.push(goods);
        if (shelf.length) content.push(makeNode("p", "interior-note", "También puedes guardarlos para el tablón de pedidos."));
      }

      const used = [...new Set(interiorRecipes(kind).flatMap(recipe => Object.keys(recipe.items)))];
      content.push(makeNode("h3", "", "En tu granero"));
      const pantry = makeNode("div", "interior-pantry");
      used.forEach(key => pantry.append(makeNode("span", haveForRecipeKey(key) > 0 ? "" : "none", `${ingredientIcon(key)} ${haveForRecipeKey(key)}`)));
      content.push(pantry);
    }
    // Mantiene el foco del teclado en el mismo botón al repintar.
    const focusIndex = [...body.querySelectorAll("button")].indexOf(document.activeElement);
    body.replaceChildren(...content);
    body.scrollTop = scroll;
    if (focusIndex >= 0) {
      const next = body.querySelectorAll("button")[focusIndex];
      if (next && !next.disabled) next.focus({ preventScroll: true });
      else interiorUi.close.focus({ preventScroll: true });
    }
    updateInteriorTimers();
  }

  function updateInteriorTimers() {
    if (!interiorKind) return;
    if (isCivic(interiorKind)) {
      city.refresh(interiorUi.body);
      return;
    }
    const animalBar = interiorUi.body.querySelector("[data-animal-progress]");
    if (animalBar) {
      const info = ANIMALS[animalBar.dataset.animalProgress];
      const best = Math.max(0, ...state[info.timers]);
      animalBar.firstElementChild.style.width = `${Math.min(100, best / info.ms * 100)}%`;
    }
    interiorUi.body.querySelectorAll("[data-slot]").forEach(slot => {
      const item = state.businesses[interiorKind].queue[Number(slot.dataset.slot)];
      if (!item) return;
      slot.querySelector(".interior-progress span").style.width = `${100 - item.remainingMs / item.durationMs * 100}%`;
      slot.querySelector("small").textContent = `${Math.ceil(item.remainingMs / 1000)} s`;
    });
  }

  // Estado de los animales que se ven en la sala (seis como máximo).
  function visibleAnimalStates(animal) {
    const { count, ready, eating } = animalStatus(animal);
    const shown = Math.min(6, count);
    return Array.from({ length: shown }, (_, index) => {
      const position = Math.floor(index * count / Math.max(1, shown));
      return position < ready ? "ready" : position < ready + eating ? "eating" : "hungry";
    });
  }

  function drawInteriorAnimals(kind, now) {
    const animal = ZONE_ANIMAL[kind];
    const info = ANIMALS[animal];
    const layout = {
      hen: { rows: [[-1.35, 0.5, 2.2], [-2.3, -0.45, 1.4]], zs: [-0.75, 0.95], reach: 0.62, bowl: 0.42, pin: 1.35 },
      cow: { rows: [[-1.9, 1.3, 3.7], [-3.6, -0.5, 2.5]], zs: [-1.0, 1.6], reach: 1.35, bowl: 0.8, pin: 2.15 },
      sheep: { rows: [[-1.7, 0.9, 3.1], [-3.1, -0.6, 1.9]], zs: [-0.95, 1.35], reach: 1.0, bowl: 0.66, pin: 1.75 }
    }[animal];
    interiorPins = visibleAnimalStates(animal).map((status, index) => {
      // Primero la fila de delante; la de atrás va desplazada para que no se tapen.
      const row = index < 3 ? 1 : 0;
      const x = layout.rows[row][index % 3];
      const z = layout.zs[row];
      const angle = -0.55 + Math.sin(index * 2.4) * 0.22;
      const eating = status === "eating";
      const look = eating ? 0 : Math.sin(now / 1500 + index * 1.7) * 0.12;
      const pose = { x: 0, z: 0, angle: angle + look, walk: 0, graze: eating ? 0.78 + Math.sin(now / 420 + index) * 0.1 : 0 };
      const bx = x + Math.cos(angle) * layout.reach;
      const bz = z - Math.sin(angle) * layout.reach;
      drawMesh(meshes.cylinder, bx, 0.09, bz, layout.bowl, 0.18, layout.bowl, [0.5, 0.35, 0.24]);
      drawMesh(meshes.cylinder, bx, 0.18, bz, layout.bowl * 0.84, 0.03, layout.bowl * 0.84, eating ? [0.93, 0.76, 0.35] : [0.3, 0.2, 0.14]);
      if (animal === "hen") drawChicken(x, z, pose, index, now);
      else if (animal === "cow") drawCow(x, z, pose, index, now);
      else drawSheep(x, z, pose, index, now);
      if (status === "ready") {
        const px = x - layout.reach * 0.75;
        const pz = z + layout.reach * 0.6;
        if (animal === "hen") {
          matBox(MAT.wool, px, 0.05, pz, 0.42, 0.1, 0.36, [0.94, 0.8, 0.44]);
          drawSphere(px, 0.18, pz, 0.2, 0.25, 0.2, [0.99, 0.94, 0.84]);
        } else if (animal === "cow") {
          drawMesh(meshes.cylinder, px, 0.28, pz, 0.42, 0.56, 0.42, STEEL);
          drawMesh(meshes.cylinder, px, 0.57, pz, 0.36, 0.03, 0.36, [0.99, 0.99, 0.97]);
        } else {
          setMaterial(MAT.wool);
          [[0, 0], [0.24, 0.05], [0.12, 0.14]].forEach(([dx, dz], i) => drawSphere(px + dx, i === 2 ? 0.42 : 0.18, pz + dz, 0.38, 0.36, 0.38, [0.98, 0.96, 0.9]));
          setMaterial(MAT.plain);
        }
      }
      return { x, y: layout.pin, z, status, icon: status === "ready" ? RESOURCE_ICONS[info.resource] : status === "eating" ? "😋" : "🍽️" };
    });
  }

  function renderInteriorPins(area) {
    const holder = interiorUi.pins;
    while (holder.children.length > interiorPins.length) holder.lastElementChild.remove();
    interiorPins.forEach((pin, index) => {
      let button = holder.children[index];
      if (!button) {
        button = makeAction("", "interior-pin", false, () => {
          const animal = ZONE_ANIMAL[interiorKind];
          const current = interiorPins[index];
          if (!animal || !current || current.status === "eating") return;
          const done = current.status === "ready" ? collectAnimalProduct(animal, 1) : feedAnimals(animal, 1);
          if (!done) {
            if (current.status === "hungry") announce("No queda pienso. Fabrica más en el molino.");
            spawnHarvestFx(parseFloat(button.style.left), parseFloat(button.style.top), current.status === "hungry" ? "🌾 Falta pienso" : "🏠 ¡Granero lleno!");
            return;
          }
          playSfx("harvest");
          spawnHarvestFx(parseFloat(button.style.left), parseFloat(button.style.top), current.status === "ready" ? `+1 ${current.icon}` : "🌾");
          updateHud();
          saveGame();
        });
        holder.append(button);
      }
      const m = interiorProjection;
      const w = m[3] * pin.x + m[7] * pin.y + m[11] * pin.z + m[15];
      const px = ((m[0] * pin.x + m[4] * pin.y + m[8] * pin.z + m[12]) / w * 0.5 + 0.5) * area.width;
      const py = (0.5 - (m[1] * pin.x + m[5] * pin.y + m[9] * pin.z + m[13]) / w * 0.5) * area.height;
      button.style.left = `${(px / area.stage.width * 100).toFixed(2)}%`;
      button.style.top = `${(py / area.stage.height * 100).toFixed(2)}%`;
      if (button.textContent !== pin.icon) button.textContent = pin.icon;
      if (button.dataset.status !== pin.status) {
        button.dataset.status = pin.status;
        button.setAttribute("aria-label", { ready: "Recoger producto", eating: "Comiendo", hungry: "Dar de comer" }[pin.status]);
      }
    });
  }

  function renderInterior(now, width, height) {
    const kind = interiorKind;
    const scene = INTERIORS[kind];
    const { room } = scene;
    const area = interiorFreeArea();
    const ratio = width / area.stage.width;
    const viewWidth = Math.floor(area.width * ratio);
    const viewHeight = Math.floor(area.height * ratio);
    const aspect = viewWidth / viewHeight;
    monitorFrameRate(now);
    renderShadowMap(0, 0, 8);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0.16, 0.12, 0.1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.viewport(0, height - viewHeight, viewWidth, viewHeight);
    // La cámara se aleja lo justo para que quepa la sala en cualquier pantalla.
    const fov = 0.72;
    const tangent = Math.tan(fov / 2);
    const distance = Math.max((room.width / 2 + 0.15) / (tangent * aspect), (room.height / 2 + 0.75) / tangent);
    const centerY = room.height / 2 - 0.35;
    const front = 1.4;
    const sway = Math.sin(now / 5200) * 0.25;
    const eye = [sway, centerY + distance * 0.3, front + distance * 0.95];
    gl.useProgram(program);
    gl.uniform3f(locations.fogColor, 0.8, 0.72, 0.6);
    gl.uniform3fv(locations.lightTint, nightLights ? [1.12, 0.97, 0.78] : [1.2, 1.17, 1.1]);
    gl.uniform3f(locations.eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(locations.sun, nightLights ? 0.75 : 0.95);
    gl.uniform1f(locations.time, (now / 1000) % 3600);
    gl.uniform1i(locations.shadowMap, 0);
    gl.uniform1i(locations.signMap, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, signTexture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(locations.shadowOn, shadow && shadow.ready ? 1 : 0);
    if (shadow) {
      gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
      gl.uniformMatrix4fv(locations.shadowMatrix, false, shadow.matrix);
    }
    const { windows = [], windowY = 1.95 } = room;
    gl.uniform4f(locations.room, room.width / 2, -room.depth / 2, room.height, 1);
    gl.uniform4f(locations.windows, windows[0] ?? 99, windows[1] ?? 99, windowY, nightLights ? 0 : 0.62);
    const fire = { bakery: [-2.75, 0.9, -0.7], burger: [-2.4, 1.5, -1.4], restaurant: [-2.3, 1.4, -1.4] }[kind];
    const burning = fire && state.businesses[kind].queue.length > 0;
    gl.uniform4f(locations.fire, ...(fire || [0, 1, 0]), burning ? 0.95 + Math.sin(now / 90) * 0.1 + Math.sin(now / 37) * 0.07 : 0);
    interiorProjection = Float32Array.from(computeViewProjection(fov, aspect, 0.5, 120, eye, [0, centerY, 0]));
    gl.uniformMatrix4fv(locations.viewProjection, false, interiorProjection);

    shadowless = true;
    drawBaked(`room-${kind}-${nightLights}`, 0, 0, () => {
      drawRoomShell(room);
      drawRoomDecor(kind, room);
    });
    const signKey = { coop: "hen", cows: "cow" }[kind] || kind;
    const signX = { school: -0.75, hospital: 0.4, fire: -0.6, townhall: -0.9, cinema: 0.02, library: 0.35, burger: 0.55, restaurant: 0.95, clothing: -1.7, hotel: 0.6, helipad: -1.55, mill: 0.6, cows: 0, sheep: -1.4, coop: -1.2 }[kind] || (kind === "florist" ? 0 : -1.05);
    const signSize = kind === "coop" ? 0.6 : 0.95;
    const signLift = { school: 0.32, townhall: 0.3, cinema: 0.68 }[kind] || 0;
    const signY = room.height - signSize / 2 - (kind === "cows" ? 0.3 : 0.12) + signLift;
    drawSign(signKey, signX, signY, -room.depth / 2 + 0.05, signSize, 0);
    drawRoomLife(kind, room, now);
    shadowless = false;
    drawBaked(`furniture-${kind}`, 0, 0, () => scene.build());
    if (scene.animal) {
      drawInteriorAnimals(kind, now);
    } else {
      const busy = isCivic(kind) ? city.status(kind) === "busy" && kind !== "cinema" : state.businesses[kind].queue.length > 0;
      scene.live(now, busy);
      drawKeeperInside(kind, now, busy);
      if (isCivic(kind)) {
        // Lo que hay sobre el mostrador ya es parte de la sala
      } else if (kind === "mill") {
        Object.keys(ANIMALS).forEach((animal, index) => {
          for (let i = 0; i < Math.min(3, Math.ceil(state.feed[animal] / 6)); i += 1) {
            drawBaked(`sack-${animal}`, -2.3 + index * 1.75 + i * 0.5, 1.55, () => drawSack(0, 1.02, 0, 0.8, FEED_MARKS[animal]));
          }
        });
      } else {
        shopShelf(kind).slice(0, 7).forEach((name, index) => {
          drawBaked(`product-${kind}-${name}`, -2.4 + index * 0.8, 1.55, () => drawProduct(kind, name, 1.02));
        });
      }
    }
    renderInteriorPins(area);
  }

  // --- Colocar y mover edificios ---
  // `builder.id` es el edificio elegido; `purchase` solo existe si aún no está pagado.
  let builder = null;
  const buildUi = {
    bar: document.getElementById("build-bar"),
    text: document.getElementById("build-text"),
    ok: document.getElementById("build-ok"),
    cancel: document.getElementById("build-cancel"),
    toggle: document.getElementById("build-mode-btn")
  };

  function itemPlace(id) {
    return id.startsWith("house-") ? houseSpots[Number(id.slice(6))] : MOVABLE[id];
  }

  function itemName(id) {
    if (id.startsWith("house-")) return "la vivienda";
    if (CITY_SHOPS[id]) return `la ${CITY_SHOPS[id].name}`.replace("la restaurante", "el restaurante");
    return {
      library: "la biblioteca", school: "el colegio", hospital: "el hospital", fire: "el parque de bomberos", townhall: "el ayuntamiento", cinema: "el cine", burger: "la hamburguesería", hotel: "el hotel", helipad: "el helipuerto",
      mill: "el molino", coop: "el gallinero", cows: "el establo de vacas", sheep: "el refugio de ovejas"
    }[id];
  }

  // Los edificios comprables solo están en el mapa si se han construido o se están colocando.
  function isOnMap(id) {
    return !(id in TOWN_BUILDINGS) || state.buildings[id] || Boolean(builder && builder.id === id);
  }

  function placedItems() {
    const items = Object.keys(MOVABLE).filter(isOnMap);
    for (let i = 0; i < visibleHouses(); i += 1) items.push(`house-${i}`);
    if (builder && builder.id && !items.includes(builder.id)) items.push(builder.id);
    return items;
  }

  function itemArea(id, place = itemPlace(id)) {
    const shape = id.startsWith("house-") ? "house" : id === "cows" || id === "sheep" ? "pen" : FOOTPRINTS[id] ? id : "shop";
    const [left, right, back, front] = FOOTPRINTS[shape];
    return { left: place.x + left, right: place.x + right, back: place.z + back, front: place.z + front };
  }

  function isFreeSpot(id, place = itemPlace(id)) {
    const area = itemArea(id, place);
    if (area.left < BUILD_BOUNDS.left || area.right > BUILD_BOUNDS.right || area.back < BUILD_BOUNDS.back || area.front > BUILD_BOUNDS.front) return false;
    const touches = other => area.left < other.right && area.right > other.left && area.back < other.front && area.front > other.back;
    return !FIXED_AREAS.some(touches) && !state.plots.slice(CORE_PLOTS).some(plot => touches(itemArea("plot", plot))) && !placedItems().some(other => other !== id && touches(itemArea(other)));
  }

  function nearestFreeSpot(id, start) {
    let best = null;
    for (let x = BUILD_BOUNDS.left; x <= BUILD_BOUNDS.right; x += 1) {
      for (let z = BUILD_BOUNDS.back; z <= BUILD_BOUNDS.front; z += 1) {
        const spot = { x: Math.round(x), z: Math.round(z) };
        const distance = Math.hypot(spot.x - start.x, spot.z - start.z);
        if ((!best || distance < best.distance) && isFreeSpot(id, spot)) best = { ...spot, distance };
      }
    }
    return best;
  }

  // Punto del suelo que hay bajo el dedo o el ratón.
  function groundAtPoint(clientX, clientY) {
    if (!lastMapProjection) return null;
    const rect = elements.canvas.getBoundingClientRect();
    const m = lastMapProjection;
    const nx = (clientX - rect.left) / rect.width * 2 - 1;
    const ny = 1 - (clientY - rect.top) / rect.height * 2;
    const a1 = m[0] - nx * m[3], b1 = m[8] - nx * m[11], c1 = nx * m[15] - m[12];
    const a2 = m[1] - ny * m[3], b2 = m[9] - ny * m[11], c2 = ny * m[15] - m[13];
    const det = a1 * b2 - a2 * b1;
    if (Math.abs(det) < 1e-6) return null;
    return { x: (c1 * b2 - c2 * b1) / det, z: (a1 * c2 - a2 * c1) / det };
  }

  function itemAtPoint(clientX, clientY) {
    const point = groundAtPoint(clientX, clientY);
    const inside = point && placedItems().find(id => {
      const area = itemArea(id);
      return point.x > area.left && point.x < area.right && point.z > area.back && point.z < area.front;
    });
    return inside || buildingAtPoint(clientX, clientY);
  }

  function renderBuildBar() {
    const active = Boolean(builder);
    document.getElementById("world-stage").classList.toggle("building", active);
    buildUi.bar.hidden = !active;
    buildUi.toggle.setAttribute("aria-pressed", String(active));
    if (!active) return;
    const { id, purchase } = builder;
    const free = id && isFreeSpot(id);
    const text = !id
      ? "Toca el edificio, corral o casa que quieras mover."
      : free
        ? `Arrastra ${itemName(id)} o toca el sitio donde la quieres.`.replace(/(el [^.]*? o toca el sitio donde) la/, "$1 lo")
        : "Aquí no cabe: hay una calle, el río, un cultivo u otro edificio.";
    if (buildUi.text.textContent !== text) buildUi.text.textContent = text;
    buildUi.text.classList.toggle("bad", Boolean(id) && !free);
    buildUi.ok.hidden = !id;
    buildUi.ok.disabled = !free;
    buildUi.ok.textContent = purchase ? "Construir aquí" : "Colocar aquí";
    buildUi.cancel.textContent = id ? "Cancelar" : "Terminar";
  }

  function showOnMap(place) {
    // Centra la cámara en el punto, vaya donde vaya el granjero.
    camPanX = place.x - (aerialView ? 14 : state.player.x * 0.55 + 2);
    camPanZ = place.z + 2 - (aerialView ? 6 : state.player.z * 0.55);
  }

  function enterBuildMode() {
    if (interiorKind) closeInterior();
    openPopoverZoneId = null;
    elements.zonePopover.hidden = true;
    Object.keys(keys).forEach(key => { keys[key] = false; });
    joystickVector.x = 0;
    joystickVector.y = 0;
    builder = { id: null, origin: null, purchase: null, grab: null, mapOnly: true };
  }

  // Edificio nuevo: se enseña en un sitio libre y no se cobra hasta confirmar.
  function startPlacement(id, purchase) {
    if (builder) cancelPlacement();
    enterBuildMode();
    const place = itemPlace(id);
    builder.id = id;
    builder.purchase = purchase;
    builder.origin = { x: place.x, z: place.z };
    builder.mapOnly = false;
    if (!isFreeSpot(id)) {
      const spot = nearestFreeSpot(id, place);
      if (spot) Object.assign(place, { x: spot.x, z: spot.z });
    }
    showOnMap(place);
    renderBuildBar();
    document.getElementById("world-stage").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function selectForMoving(id) {
    if (builder.id) releaseSelection();
    const place = itemPlace(id);
    builder.id = id;
    builder.origin = { x: place.x, z: place.z };
    renderBuildBar();
  }

  function releaseSelection() {
    if (builder.id && builder.origin) Object.assign(itemPlace(builder.id), builder.origin);
    builder.id = null;
    builder.origin = null;
  }

  function moveSelection(x, z) {
    const place = itemPlace(builder.id);
    place.x = Math.max(BUILD_BOUNDS.left, Math.min(BUILD_BOUNDS.right, Math.round(x * 2) / 2));
    place.z = Math.max(BUILD_BOUNDS.back, Math.min(BUILD_BOUNDS.front, Math.round(z * 2) / 2));
    renderBuildBar();
  }

  function confirmPlacement() {
    if (!builder || !builder.id || !isFreeSpot(builder.id)) return;
    const { id, purchase, mapOnly } = builder;
    if (purchase && !purchase()) {
      cancelPlacement();
      return;
    }
    builder.id = null;
    builder.origin = null;
    layoutVersion += 1;
    townVisitors.length = 0;
    if (!mapOnly) builder = null;
    else {
      playSfx("harvest");
      announce(`Has colocado ${itemName(id)}.`);
    }
    renderBuildBar();
    updateInteractionUI();
    saveGame();
  }

  function cancelPlacement() {
    if (!builder) return;
    const keepOpen = builder.id && builder.mapOnly;
    releaseSelection();
    if (!keepOpen) builder = null;
    renderBuildBar();
  }

  function grabBuilding(clientX, clientY) {
    if (!builder.id || itemAtPoint(clientX, clientY) !== builder.id) return false;
    const point = groundAtPoint(clientX, clientY);
    const place = itemPlace(builder.id);
    if (!point) return false;
    builder.grab = { x: place.x - point.x, z: place.z - point.z };
    return true;
  }

  function dragBuilding(clientX, clientY) {
    const point = groundAtPoint(clientX, clientY);
    if (builder && builder.id && builder.grab && point) moveSelection(point.x + builder.grab.x, point.z + builder.grab.z);
  }

  function tapWhileBuilding(clientX, clientY) {
    const id = itemAtPoint(clientX, clientY);
    if (!builder.id) {
      if (id) selectForMoving(id);
      return;
    }
    const point = groundAtPoint(clientX, clientY);
    if (point) moveSelection(point.x, point.z);
  }

  function handleBuilderKey(event) {
    if (event.key === "Escape") {
      cancelPlacement();
      return true;
    }
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step || !builder.id) return false;
    event.preventDefault();
    const place = itemPlace(builder.id);
    moveSelection(place.x + step[0], place.z + step[1]);
    return true;
  }

  function drawBuilderGuides(now) {
    setMaterial(MAT.glow);
    placedItems().forEach(id => {
      const area = itemArea(id);
      const selected = id === builder.id;
      const color = !selected ? [0.98, 0.93, 0.7] : isFreeSpot(id) ? [0.36, 0.86, 0.36] : [0.95, 0.27, 0.22];
      const cx = (area.left + area.right) / 2;
      const cz = (area.back + area.front) / 2;
      const width = area.right - area.left;
      const depth = area.front - area.back;
      const line = selected ? 0.24 : 0.12;
      [area.back, area.front].forEach(z => drawBox(cx, 0.02, z, width, 0.06, line, color));
      [area.left, area.right].forEach(x => drawBox(x, 0.02, cz, line, 0.06, depth, color));
      if (selected) {
        const y = 5.6 + Math.sin(now / 220) * 0.3;
        drawBox(cx, y, cz, 0.5, 0.9, 0.5, color, 0.78);
        drawMesh(meshes.cone, cx, y - 0.8, cz, 1.2, -0.8, 1.2, color);
      }
    });
    setMaterial(MAT.plain);
  }

  if (buildUi.bar) {
    buildUi.ok.addEventListener("click", confirmPlacement);
    buildUi.cancel.addEventListener("click", cancelPlacement);
    buildUi.toggle.addEventListener("click", () => {
      if (builder) {
        cancelPlacement();
        if (builder) cancelPlacement();
        return;
      }
      enterBuildMode();
      renderBuildBar();
    });
  }

  // Edificio que hay bajo un toque en el mapa.
  function buildingAtPoint(clientX, clientY) {
    if (!lastMapProjection) return null;
    const rect = elements.canvas.getBoundingClientRect();
    const m = lastMapProjection;
    const coop = getCoopLayout();
    const targets = [
      ...Object.entries(CITY_SHOPS).map(([id, shop]) => [id, shop.x, shop.z, 1.4, 2.1]),
      ...["burger", "hotel", "helipad", ...CIVIC].filter(id => state.buildings[id]).map(id => [id, TOWN_BUILDINGS[id].x, TOWN_BUILDINGS[id].z, 1.4, 2.1]),
      ["mill", FEED_MILL.x, FEED_MILL.z, 1.6, 2.1],
      ["coop", coop.x, coop.z + 0.8, 1.2, 2.2],
      ["cows", COW_PEN.x + 0.4, COW_PEN.z - 1, 0.8, 2.6],
      ["sheep", SHEEP_PEN.x + 0.4, SHEEP_PEN.z - 1, 0.8, 2.6]
    ];
    let best = null;
    targets.forEach(([id, x, z, y, radius]) => {
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w <= 0.1) return;
      const px = rect.left + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * rect.width;
      const py = rect.top + (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * rect.height;
      const reach = radius * rect.height / (w * 2 * Math.tan(Math.PI / 5.6));
      const distance = Math.hypot(clientX - px, clientY - py) / reach;
      if (distance < 1 && (!best || distance < best.distance)) best = { id, distance };
    });
    return best && best.id;
  }

  if (interiorUi.root) {
    interiorUi.close.addEventListener("click", closeInterior);
    interiorUi.root.addEventListener("pointerdown", () => { interiorPointerDown = true; });
    const release = () => {
      if (!interiorPointerDown) return;
      // Espera a que llegue el clic antes de repintar los botones.
      window.setTimeout(() => {
        interiorPointerDown = false;
        if (interiorPanelDirty) {
          interiorPanelDirty = false;
          renderInteriorPanel();
        }
      }, 0);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  }

  // Molino de pienso visto desde fuera.
  function drawFeedMill(now) {
    const { x, z } = FEED_MILL;
    drawBaked(`mill-${nightLights}`, x, z, () => {
      drawBuildingShell(0, 0, 3.4, 2.5, 3.0, [0.93, 0.8, 0.55], [0.5, 0.3, 0.2], 1.4, meshes.gableRoof, false);
      drawBox(0, 0.25, 0, 3.5, 0.5, 3.1, [0.6, 0.58, 0.55]);
      drawBox(1.74, 0.95, 0, 0.08, 1.7, 1.2, [0.98, 0.96, 0.9]);
      matBox(MAT.wood, 1.78, 0.92, 0, 0.08, 1.55, 1.05, DARK_WOOD);
      drawWindow(-0.85, 1.2, 1.52, 0.75, 0.75, "south");
      drawWindow(0.85, 1.2, 1.52, 0.75, 0.75, "south");
      // Silo metálico y tubo de carga
      drawMesh(meshes.cylinder, -2.75, 1.75, -0.2, 1.7, 3.5, 1.7, [0.78, 0.81, 0.85]);
      [0.5, 1.4, 2.3, 3.2].forEach(y => drawMesh(meshes.cylinder, -2.75, y, -0.2, 1.76, 0.08, 1.76, [0.6, 0.64, 0.69]));
      drawMesh(meshes.pine, -2.75, 3.95, -0.2, 1.95, 0.9, 1.95, [0.78, 0.3, 0.22]);
      drawBox(-1.75, 3.05, -0.2, 1.6, 0.24, 0.24, [0.6, 0.64, 0.69]);
      [[2.35, 1.1, "hen"], [2.4, 1.6, "cow"], [2.0, 1.75, "sheep"]].forEach(([sx, sz, mark], i) => drawSack(sx, 0, sz, 0.95, FEED_MARKS[mark], i * 0.5));
      drawHayBale(-1.1, 2.1);
    });
    drawSign("mill", x, 3.15, z + 1.72, 1.5, -0.16);
    const turn = state.businesses.mill.queue.length ? now / 1100 : now / 3200;
    [0, Math.PI / 4, Math.PI / 2, Math.PI * 0.75].forEach(offset => {
      drawRolled(meshes.box, x + 0.95, 4.15, z + 0.9, 1.5, 0.16, 0.06, [0.98, 0.95, 0.88], turn + offset);
    });
    drawSphere(x + 0.95, 4.15, z + 0.97, 0.26, 0.26, 0.16, [0.8, 0.26, 0.2]);
    drawMesh(meshes.cylinder, x + 0.95, 3.6, z + 0.78, 0.13, 1.2, 0.13, DARK_WOOD);
    if (state.businesses.mill.queue.length) drawSmoke(x - 0.9, 3.7, z - 0.6, now, 3);
  }

  function updateZoneSigns(vp, now) {
    if (!elements.zoneSignsLayer) return;
    const invTotal = inventoryCount();
    const coop = getCoopLayout();
    const activeIds = new Set();
    const ts = state.township;
    const trainArrived = ts.trainReturnsAt > 0 && ts.trainReturnsAt <= now;
    const trainTraveling = ts.trainReturnsAt > now;
    const trainReadyToSend = !trainTraveling && !trainArrived && hasShipment(trainCargo);

    const defs = [
      ...[
        ["coop", coop.x, 3.0, coop.z],
        ["cows", COW_PEN.x + 1.15, 3.1, COW_PEN.z - 2.3],
        ["sheep", SHEEP_PEN.x + 1.15, 2.6, SHEEP_PEN.z - 2.3]
      ].map(([id, x, y, z]) => ({
        id, x, y, z,
        cls: "ts-bubble round-pin",
        html: animalBubbleHtml(ZONE_ANIMAL[id]),
        show: true,
        onClick: (sx, sy) => { if (!attendAnimals(id, sx, sy)) openInterior(id); }
      })),
      {
        id: "mill", x: FEED_MILL.x - 0.4, y: 4.7, z: FEED_MILL.z,
        cls: "ts-bubble shop-need-pin",
        html: shopNeedBubbleHtml("mill"),
        show: true,
        onClick: () => openInterior("mill")
      },
      { id: "market", x: MARKET.x, y: 3.2, z: MARKET.z, cls: `ts-bubble round-pin${invTotal > 0 ? " ready-craft" : ""}`, html: marketBubbleHtml(), show: true, ready: invTotal > 0, onClick: () => openMarket() },
      {
        id: "train",
        x: 20,
        y: 3.15,
        z: -17.5,
        cls: `ts-bubble shop-need-pin${trainArrived || trainReadyToSend ? " ready-craft" : ""}`,
        html: trainBubbleHtml(now),
        show: true,
        ready: trainArrived || trainReadyToSend,
        onClick: (sx, sy) => {
          if (trainArrived || trainReadyToSend) {
            handleTrainAction(sx, sy);
          } else {
            openPopoverZoneId = "train";
            elements.zonePopover.hidden = false;
            renderZonePopover();
          }
        }
      }
    ];

    ["bakery", "restaurant", "clothing", "florist"].forEach(kind => {
      const s = CITY_SHOPS[kind];
      const ready = shopShelf(kind).length > 0;
      defs.push({
        id: kind,
        x: s.x - 4.6,
        y: 0.4,
        z: s.z + 0.2,
        cls: `ts-bubble shop-need-pin${ready ? " ready-craft" : ""}`,
        html: shopNeedBubbleHtml(kind),
        show: true,
        ready,
        onClick: () => openInterior(kind)
      });
    });

    ["burger", "hotel", "helipad", ...CIVIC].forEach(kind => {
      if (!state.buildings[kind]) return;
      const b = TOWN_BUILDINGS[kind];
      const ready = isCivic(kind) ? city.status(kind) === "ready" : shopShelf(kind).length > 0;
      defs.push({
        id: kind,
        x: b.x - 4.6,
        y: 0.4,
        z: b.z + 0.4,
        cls: `ts-bubble shop-need-pin${ready ? " ready-craft" : ""}`,
        html: shopNeedBubbleHtml(kind),
        show: true,
        ready,
        onClick: () => openInterior(kind)
      });
    });

    // Show at most ONE clean Sickle bubble per zone ONLY while mature crops exist; remove completely once harvested!
    const ripeFoodPlots = state.plots.filter(p => p.zone === "food" && p.crop && now - p.crop.plantedAt >= p.crop.growMs);
    const ripeFlowerPlots = state.plots.filter(p => p.zone === "flower" && p.crop && now - p.crop.plantedAt >= p.crop.growMs);

    if (ripeFoodPlots.length > 0) {
      const anchor = ripeFoodPlots[0];
      defs.push({
        id: "sickle-food",
        x: anchor.x,
        y: 1.5,
        z: anchor.z,
        cls: "ts-bubble sickle-pin",
        html: `${SICKLE_SVG}${ripeFoodPlots.length > 1 ? `<span class="ts-count-pill">${ripeFoodPlots.length}</span>` : ""}`,
        show: true,
        onClick: (sx, sy) => {
          if (barnFreeSpace() <= 0) {
            spawnHarvestFx(sx, sy, "🏠 ¡Granero lleno!");
            return;
          }
          const icon = CROPS[anchor.crop.type].icon;
          handleZoneSignAction("food");
          spawnHarvestFx(sx, sy, `✂️ +${ripeFoodPlots.length} ${icon}`);
        }
      });
    }

    if (ripeFlowerPlots.length > 0) {
      const anchor = ripeFlowerPlots[0];
      defs.push({
        id: "sickle-flower",
        x: anchor.x,
        y: 1.5,
        z: anchor.z,
        cls: "ts-bubble sickle-pin",
        html: `${SICKLE_SVG}${ripeFlowerPlots.length > 1 ? `<span class="ts-count-pill">${ripeFlowerPlots.length}</span>` : ""}`,
        show: true,
        onClick: (sx, sy) => {
          if (barnFreeSpace() <= 0) {
            spawnHarvestFx(sx, sy, "🏠 ¡Granero lleno!");
            return;
          }
          const icon = CROPS[anchor.crop.type].icon;
          handleZoneSignAction("flower");
          spawnHarvestFx(sx, sy, `✂️ +${ripeFlowerPlots.length} ${icon}`);
        }
      });
    }

    defs.forEach(def => {
      if (!def.show) return;
      activeIds.add(def.id);
      let btn = zoneSignButtons[def.id];
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.addEventListener("pointerdown", e => {
          e.stopPropagation();
          pointerDownOnStage = true;
          if (btn._onAct) btn._onAct();
        });
        btn.addEventListener("pointerenter", () => {
          if (!pointerDownOnStage) return;
          if (btn._swipeAction) btn._swipeAction();
        });
        elements.zoneSignsLayer.appendChild(btn);
        zoneSignButtons[def.id] = btn;
      }
      const cx = vp[0] * def.x + vp[4] * def.y + vp[8] * def.z + vp[12];
      const cy = vp[1] * def.x + vp[5] * def.y + vp[9] * def.z + vp[13];
      const cw = vp[3] * def.x + vp[7] * def.y + vp[11] * def.z + vp[15];
      if (cw <= 0.1) {
        btn.hidden = true;
        return;
      }
      const sx = (cx / cw * 0.5 + 0.5) * 100;
      const sy = (0.5 - cy / cw * 0.5) * 100;
      const visible = sx >= -5 && sx <= 105 && sy >= -5 && sy <= 105;
      btn.hidden = !visible;
      if (!visible) return;
      btn.className = def.cls;
      btn.style.left = `${sx.toFixed(2)}%`;
      btn.style.top = `${sy.toFixed(2)}%`;
      if (btn.innerHTML !== def.html) btn.innerHTML = def.html;
      btn._onAct = () => def.onClick(sx, sy);
      btn._swipeAction = def.swipeHarvest !== undefined
        ? () => harvestSinglePlot(def.swipeHarvest, sx, sy)
        : (def.swipePlant !== undefined && floatingDockActive
          ? () => plantSinglePlot(def.swipePlant, sx, sy)
          : null);
    });

    Object.entries(zoneSignButtons).forEach(([id, btn]) => {
      if (!activeIds.has(id)) {
        btn.remove();
        delete zoneSignButtons[id];
      }
    });
  }

  window.addEventListener("pointerup", () => { pointerDownOnStage = false; });
  window.addEventListener("pointercancel", () => { pointerDownOnStage = false; });

  function updateMovement(deltaSeconds) {
    let horizontal = Number(keys.right) - Number(keys.left);
    let vertical = Number(keys.down) - Number(keys.up);
    if (joystickVector.x || joystickVector.y) {
      horizontal = joystickVector.x;
      vertical = joystickVector.y;
    }
    if (!horizontal && !vertical) return false;
    const length = Math.hypot(horizontal, vertical) || 1;
    const dirX = horizontal / length;
    const dirZ = vertical / length;
    // Rotate movement relative to cameraYaw when camera has been rotated with 2 fingers
    const cosYaw = Math.cos(cameraYaw);
    const sinYaw = Math.sin(cameraYaw);
    const worldDirX = dirX * cosYaw - dirZ * sinYaw;
    const worldDirZ = dirX * sinYaw + dirZ * cosYaw;

    const stepDist = 6.6 * deltaSeconds;
    const maxZ = 41;
    if (!aerialView) {
      // Al caminar, la cámara vuelve sola con el granjero.
      const keep = Math.exp(-deltaSeconds * 3.2);
      camPanX = Math.abs(camPanX) < 0.05 ? 0 : camPanX * keep;
      camPanZ = Math.abs(camPanZ) < 0.05 ? 0 : camPanZ * keep;
    }
    state.player.x = Math.max(-45, Math.min(72, state.player.x + worldDirX * stepDist));
    state.player.z = Math.max(-28, Math.min(maxZ, state.player.z + worldDirZ * stepDist));

    const targetAngle = Math.atan2(worldDirX, worldDirZ);
    const currentAngle = Number.isFinite(state.player.angle) ? state.player.angle : 0;
    let angleDiff = targetAngle - currentAngle;
    while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
    while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
    state.player.angle = currentAngle + angleDiff * Math.min(1, deltaSeconds * 18);
    return true;
  }

  function updateGameTimers() {
    const now = Date.now();
    const elapsed = Math.max(0, now - state.lastTick);
    state.lastTick = now;
    let changed = false;

    Object.keys(ANIMALS).forEach(animal => {
      if (state[ANIMALS[animal].timers].length && advanceAnimals(animal, elapsed) > 0) changed = true;
    });

    updateMarket(now);
    if (city.tick(now)) {
      if (interiorKind) renderInteriorPanel();
      else if (isCivic(openPopoverZoneId)) renderZonePopover();
    }
    const businessChanged = processBusinessQueues(elapsed);
    if (businessChanged) changed = true;
    const hasActiveQueue = Object.values(state.businesses).some(business => business.queue.length > 0);

    if (changed) {
      updateHud();
      if (openPopoverZoneId) renderZonePopover();
      refreshShopZoneSignBubbles();
      saveGame();
    } else if (hasActiveQueue) {
      updateBusinessProductionTimers();
    }
    if (interiorKind) updateInteriorTimers();
  }

  function gameLoop(timestamp) {
    const deltaSeconds = Math.min(0.05, Math.max(0, (timestamp - (gameLoop.lastFrame || timestamp)) / 1000));
    gameLoop.lastFrame = timestamp;
    const nowMs = Date.now();
    updateEvents(nowMs);
    if (!interiorKind && !builder) autoInteractNearby(nowMs);
    const moving = !interiorKind && !builder && updateMovement(deltaSeconds);
    const tractorMoving = updateTractor(deltaSeconds);
    updateTownVisitors(deltaSeconds);
    updateVisitors(deltaSeconds);
    updateCitizens(deltaSeconds);
    if (moving || tractorMoving) {
      updateInteractionUI();
      if (Math.floor(timestamp / 250) !== Math.floor((timestamp - deltaSeconds * 1000) / 250)) {
        saveGame();
      }
    }
    if (!gameLoop.lastTick || timestamp - gameLoop.lastTick >= 100) {
      gameLoop.lastTick = timestamp;
      updateGameTimers();
      updateInteractionUI();
    }
    renderWorld(timestamp, moving);
    requestAnimationFrame(gameLoop);
  }

  elements.buyPlot.addEventListener("click", addPlot);
  elements.buyHen.addEventListener("click", buyHen);
  elements.buyCow.addEventListener("click", buyCow);
  elements.buySheep.addEventListener("click", buySheep);
  elements.sellCowButton.addEventListener("click", sellCowForMeat);
  elements.buyWatering.addEventListener("click", () => buyUpgrade("watering", 150));
  elements.buyTractor.addEventListener("click", buyTractor);
  CIVIC.filter(key => key !== "library").forEach(key => document.getElementById(`buy-${key}`).addEventListener("click", () => buyBuilding(key)));
  if (elements.buyLibrary) elements.buyLibrary.addEventListener("click", () => buyBuilding("library"));
  if (elements.buyBurger) elements.buyBurger.addEventListener("click", () => buyBuilding("burger"));
  if (elements.buyHotel) elements.buyHotel.addEventListener("click", () => buyBuilding("hotel"));
  if (elements.buyHelipad) elements.buyHelipad.addEventListener("click", () => buyBuilding("helipad"));
  const unlockRiverBtn = document.getElementById("unlock-river");
  const unlockMountainBtn = document.getElementById("unlock-mountain");
  const unlockDistrictBtn = document.getElementById("unlock-district");
  if (unlockRiverBtn) unlockRiverBtn.addEventListener("click", () => unlockZone("river"));
  if (unlockMountainBtn) unlockMountainBtn.addEventListener("click", () => unlockZone("mountain"));
  if (unlockDistrictBtn) unlockDistrictBtn.addEventListener("click", () => unlockZone("district"));
  const resetSaveBtn = document.getElementById("reset-save-btn");
  if (resetSaveBtn) {
    resetSaveBtn.addEventListener("click", async () => {
      if (!window.confirm("¿Reiniciar la granja desde cero con 500 €?")) return;
      cloudLoadFailedLock = false;
      resetStateToFresh();
      await flushSave({ forceCloud: true });
      updateHud();
      updateInteractionUI();
      if (openPopoverZoneId) renderZonePopover();
      refreshShopZoneSignBubbles();
      announce("Granja reiniciada desde cero con 500 €.");
    });
  }

  const cloudSaveBtn = document.getElementById("cloud-save-btn");
  if (cloudSaveBtn) {
    cloudSaveBtn.addEventListener("click", async () => {
      if (!supabaseUser || !supabaseClient) return;
      cloudSaveBtn.disabled = true;
      const prevText = cloudSaveBtn.textContent;
      cloudSaveBtn.textContent = "☁️ Guardando...";
      try {
        const ok = await flushSave({ forceCloud: true });
        announce(ok ? "Partida sincronizada en la nube." : "No se pudo sincronizar con la nube.");
      } finally {
        cloudSaveBtn.disabled = false;
        cloudSaveBtn.textContent = prevText;
      }
    });
  }

  const authModal = document.getElementById("auth-modal");
  const accountButton = document.getElementById("account-button");
  const accountLabel = document.getElementById("account-label");
  const authSubtitle = document.getElementById("auth-subtitle");
  const authClose = document.getElementById("auth-close");
  const tabLogin = document.getElementById("tab-login");
  const tabRegister = document.getElementById("tab-register");
  const authForm = document.getElementById("auth-form");
  const authEmail = document.getElementById("auth-email");
  const authUsername = document.getElementById("auth-username");
  const authUsernameLabel = document.getElementById("auth-username-label");
  const authPassword = document.getElementById("auth-password");
  const authError = document.getElementById("auth-error");
  const authSubmit = document.getElementById("auth-submit");
  const authLogout = document.getElementById("auth-logout");
  const authGoogleBtn = document.getElementById("auth-google-btn");
  function applyPendingSaveData() {
    if (!pendingSaveData) return;
    if (pendingSaveData.villageOrders && pendingSaveData.villageOrders.length === 3) {
      pendingSaveData.villageOrders.forEach((o, i) => {
        const normalized = normalizeOrder(o);
        if (normalized) villageOrders[i] = normalized;
      });
    }
    if (isValidShipment(pendingSaveData.trainCargo, 2)) trainCargo = pendingSaveData.trainCargo;
    else trainCargo = makeShipment(2, 2, 5);
    trainShipmentType = restoreShipmentType("train", pendingSaveData.trainShipmentType);
    if (isValidShipment(pendingSaveData.planeCargo, 3)) planeCargo = pendingSaveData.planeCargo;
    else planeCargo = makeShipment(3, 3, 6);
    planeShipmentType = restoreShipmentType("plane", pendingSaveData.planeShipmentType);
    lastOrdersSig = "";
    lastMissionsSig = "";
    pendingSaveData = null;
  }

  function resetStateToFresh() {
    restoreLayout(null);
    state.money = 500;
    state.totalEarned = 0;
    state.nextMilestone = MILESTONE_STEP;
    state.goldenSeeds = 0;
    state.plots = PLOT_SPOTS.slice(0, 2).map(spot => ({ ...spot, crop: null }));
    state.player = { x: -1, z: -1.2, angle: 0 };
    state.inventory = Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [key, 0]));
    state.hens = 0; state.henTimers = []; state.eggs = 0;
    state.cows = 0; state.cowTimers = []; state.milk = 0;
    state.sheep = 0; state.sheepTimers = []; state.wool = 0;
    state.feed = createFeedState();
    state.businesses = createBusinessState();
    state.businessTick = 0; state.businessElapsed = 0;
    state.watering = false;
    state.tractor = false; state.tractorVehicle = null;
    state.buildings = emptyBuildings();
    state.city = city.fresh();
    state.unlockedZones = { river: false, mountain: false, district: false };
    state.township = createTownshipState();
    state.missions = createMissionsState();
    state.lastTick = Date.now();
    villageOrders[0] = createOrder();
    villageOrders[1] = createOrder();
    villageOrders[2] = createOrder();
    trainCargo = makeShipment(2, 2, 5);
    planeCargo = makeShipment(3, 3, 6);
    trainShipmentType = randomShipmentType("train");
    planeShipmentType = randomShipmentType("plane");
    lastOrdersSig = "";
    lastMissionsSig = "";
    pendingSaveData = null;
  }

  function updateAccountUI() {
    const users = loadUsers();
    const displayName = currentProfileName
      || (supabaseUser && supabaseUser.email ? supabaseUser.email.split("@")[0] : null)
      || (currentUser && users[currentUser] ? users[currentUser].username : null);
    if (accountLabel) accountLabel.textContent = displayName ? `Perfil: ${displayName}` : "Perfiles";
    if (authLogout) authLogout.hidden = !currentUser;
    if (cloudSaveBtn) cloudSaveBtn.hidden = !(supabaseUser && supabaseClient);
    if (authSubtitle) {
      authSubtitle.textContent = currentUser
        ? `Sesión activa como ${displayName || "granjero"} · Tu progreso se guarda automáticamente en la nube.`
        : "Inicia sesión para guardar tu granja en la nube y jugar en cualquier navegador o dispositivo.";
    }
  }

  function setAuthMode(mode) {
    authMode = mode;
    if (tabLogin) {
      tabLogin.classList.toggle("selected", mode === "login");
      tabLogin.setAttribute("aria-selected", String(mode === "login"));
    }
    if (tabRegister) {
      tabRegister.classList.toggle("selected", mode === "register");
      tabRegister.setAttribute("aria-selected", String(mode === "register"));
    }
    if (authSubmit) authSubmit.textContent = mode === "register" ? "Crear cuenta y guardar" : "Entrar en mi granja";
    if (authUsernameLabel) authUsernameLabel.hidden = mode !== "register";
    if (authUsername) authUsername.required = mode === "register";
    if (authError) authError.hidden = true;
  }

  if (accountButton && authModal) {
    accountButton.addEventListener("click", () => {
      setAuthMode("login");
      updateAccountUI();
      authModal.hidden = false;
      if (authEmail && !currentUser) authEmail.focus();
    });
  }
  if (authClose && authModal) authClose.addEventListener("click", () => { authModal.hidden = true; });
  if (tabLogin) tabLogin.addEventListener("click", () => setAuthMode("login"));
  if (tabRegister) tabRegister.addEventListener("click", () => setAuthMode("register"));
  if (authGoogleBtn) {
    authGoogleBtn.addEventListener("click", async () => {
      if (authOperationPending) return;
      if (!supabaseClient) {
        if (authError) {
          authError.textContent = "Supabase no está configurado en este entorno.";
          authError.hidden = false;
        }
        return;
      }
      authOperationPending = true;
      authSyncInProgress = true;
      authGoogleBtn.disabled = true;
      if (authError) authError.hidden = true;
      if (saveTimerId) {
        window.clearTimeout(saveTimerId);
        saveTimerId = null;
      }
      if (cloudSyncTimerId) {
        window.clearTimeout(cloudSyncTimerId);
        cloudSyncTimerId = null;
      }
      try {
        if (currentUser && supabaseUser) {
          await flushSave({ forceCloud: true, allowDuringAuth: true });
        } else {
          const guestSnapshot = buildSavePayload();
          try {
            window.localStorage.setItem(SAVE_KEY, JSON.stringify(guestSnapshot));
            if (saveProgressScore(guestSnapshot) > 0) {
              window.sessionStorage.setItem(OAUTH_GUEST_ADOPT_KEY, "1");
            } else {
              window.sessionStorage.removeItem(OAUTH_GUEST_ADOPT_KEY);
            }
          } catch (e) { }
        }
        skipNextUnloadSave = true;
        const redirectTo = `${window.location.origin}${window.location.pathname}`;
        const { error } = await supabaseClient.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo }
        });
        if (error) throw error;
      } catch (error) {
        skipNextUnloadSave = false;
        authSyncInProgress = false;
        authOperationPending = false;
        authGoogleBtn.disabled = false;
        console.error("No se pudo iniciar sesión con Google.", error);
        if (authError) {
          authError.textContent = error.message || "No se pudo conectar con Google. Comprueba que el proveedor Google esté activo en Supabase.";
          authError.hidden = false;
        }
      }
    });
  }
  // Al volver atrás desde Google el navegador puede restaurar la página congelada
  // con el guardado bloqueado y el botón desactivado.
  window.addEventListener("pageshow", event => {
    if (!event.persisted || !skipNextUnloadSave) return;
    skipNextUnloadSave = false;
    authSyncInProgress = false;
    authOperationPending = false;
    if (authGoogleBtn) authGoogleBtn.disabled = false;
  });
  if (supabaseClient) {
    supabaseClient.auth.onAuthStateChange(async (eventName, session) => {
      if ((eventName === "SIGNED_IN" || eventName === "TOKEN_REFRESHED") && session && session.user) {
        if (currentUser === session.user.id || authSyncInProgress) return;
        authSyncInProgress = true;
        try {
          const authedUser = session.user;
          const metaName = deriveDisplayNameFromUser(authedUser);
          const [profileName, syncResult] = await Promise.all([
            loadProfileName(authedUser.id, metaName),
            syncRemoteAndLocalSave(authedUser.id)
          ]);
          supabaseUser = authedUser;
          currentUser = authedUser.id;
          currentProfileName = profileName;
          // Si falla la descarga, no subir nada que pueda sobrescribir la nube.
          cloudLoadFailedLock = syncResult.status === "error";
          resetStateToFresh();
          loadGame();
          applyPendingSaveData();
          if (syncResult.needsCloudUpload) flushSave({ forceCloud: true, allowDuringAuth: true });
          updateAccountUI();
          updateHud();
          updateInteractionUI();
          if (authModal) authModal.hidden = true;
          announce(`¡Sesión iniciada con Google como ${currentProfileName || "granjero"}!`);
        } finally {
          authSyncInProgress = false;
        }
      }
    });
  }
  if (authLogout) {
    authLogout.addEventListener("click", async () => {
      if (authOperationPending) return;
      authOperationPending = true;
      authSyncInProgress = true;
      authLogout.disabled = true;
      if (saveTimerId) {
        window.clearTimeout(saveTimerId);
        saveTimerId = null;
      }
      if (cloudSyncTimerId) {
        window.clearTimeout(cloudSyncTimerId);
        cloudSyncTimerId = null;
      }
      try {
        // 1. Flush and AWAIT cloud save while the Supabase session token is still active!
        if (currentUser) {
          await flushSave({ forceCloud: true, allowDuringAuth: true });
        }
        // 2. Sign out of Supabase after cloud save is safely persisted
        if (supabaseClient) {
          const { error } = await supabaseClient.auth.signOut();
          if (error) {
            console.error("No se pudo cerrar la sesión de Supabase.", error);
            authError.textContent = "No se pudo cerrar la sesión. Inténtalo de nuevo.";
            authError.hidden = false;
            return;
          }
        }
        // 3. Switch active user to guest BEFORE resetting in-memory state
        supabaseUser = null;
        currentUser = null;
        currentProfileName = null;
        cloudLoadFailedLock = false;
        try { window.localStorage.removeItem(SESSION_KEY); } catch (e) { }
        resetStateToFresh();
        loadGame();
        applyPendingSaveData();
        updateAccountUI();
        updateHud();
        updateInteractionUI();
        if (openPopoverZoneId) renderZonePopover();
        refreshShopZoneSignBubbles();
        if (elements.saveStatus) {
          elements.saveStatus.textContent = "Sesión cerrada. Tu granja quedó guardada en la nube.";
        }
        if (authModal) authModal.hidden = true;
        announce("Sesión cerrada. Tu partida está guardada en la nube.");
      } finally {
        authSyncInProgress = false;
        authOperationPending = false;
        authLogout.disabled = false;
      }
    });
  }
  if (authForm) {
    authForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (authOperationPending) return;
      const email = (authEmail.value || "").trim().toLowerCase();
      const rawName = (authUsername.value || "").trim();
      const pass = authPassword.value || "";
      if (!email || !email.includes("@") || pass.length < 6 || (authMode === "register" && rawName.length < 2)) {
        authError.textContent = "Introduce un correo válido, nombre mínimo 2 caracteres y contraseña mínimo 6.";
        authError.hidden = false;
        return;
      }
      if (!supabaseClient) {
        authError.textContent = "Supabase no está configurado en este entorno.";
        authError.hidden = false;
        return;
      }
      authOperationPending = true;
      authSyncInProgress = true;
      authSubmit.disabled = true;
      authError.hidden = true;
      if (saveTimerId) {
        window.clearTimeout(saveTimerId);
        saveTimerId = null;
      }
      if (cloudSyncTimerId) {
        window.clearTimeout(cloudSyncTimerId);
        cloudSyncTimerId = null;
      }
      try {
        // If switching directly from an active logged-in account, save its progress first
        if (currentUser && supabaseUser) {
          await flushSave({ forceCloud: true, allowDuringAuth: true });
        }
        const preAuthIsGuest = !currentUser;
        const guestSnapshot = preAuthIsGuest ? JSON.parse(JSON.stringify(buildSavePayload())) : null;
        const guestHasProgress = preAuthIsGuest && saveProgressScore(guestSnapshot) > 0;

        if (authMode === "register") {
          const { data, error } = await supabaseClient.auth.signUp({
            email,
            password: pass,
            options: { data: { username: rawName } }
          });
          if (error) throw error;
          if (data.user && guestHasProgress) {
            try {
              window.localStorage.setItem(getSaveKeyForUser(data.user.id), JSON.stringify(guestSnapshot));
            } catch (e) { }
          }
          if (!data.session) {
            authModal.hidden = true;
            authPassword.value = "";
            announce("Cuenta creada. Revisa tu correo para confirmar la cuenta y entrar.");
            return;
          }
          supabaseUser = data.session.user;
          currentUser = supabaseUser.id;
          currentProfileName = rawName;
          cloudLoadFailedLock = false;
          await supabaseClient
            .from("profiles")
            .upsert({ id: currentUser, username: rawName }, { onConflict: "id" });
          if (!preAuthIsGuest) {
            resetStateToFresh();
          }
          await flushSave({ forceCloud: true, allowDuringAuth: true });
          updateAccountUI();
          updateHud();
          updateInteractionUI();
          if (openPopoverZoneId) renderZonePopover();
          refreshShopZoneSignBubbles();
          authModal.hidden = true;
          authPassword.value = "";
          announce(`¡Cuenta creada para ${rawName}! Tu granja ya está guardada en la nube.`);
        } else {
          const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password: pass });
          if (error) throw error;
          const authedUser = data.user;
          const metaName = deriveDisplayNameFromUser(authedUser);
          const [profileName, syncResult] = await Promise.all([
            loadProfileName(authedUser.id, metaName),
            syncRemoteAndLocalSave(authedUser.id)
          ]);
          if (syncResult.status === "error" && !syncResult.hasSave) {
            await supabaseClient.auth.signOut();
            throw new Error("No se pudo descargar tu granja de la nube. Revisa tu conexión e inténtalo de nuevo (tu progreso en la nube está protegido).");
          }
          supabaseUser = authedUser;
          currentUser = authedUser.id;
          currentProfileName = profileName;
          cloudLoadFailedLock = syncResult.status === "error";

          if (syncResult.hasSave) {
            resetStateToFresh();
            loadGame();
            applyPendingSaveData();
            if (syncResult.needsCloudUpload && !cloudLoadFailedLock) {
              await flushSave({ forceCloud: true, allowDuringAuth: true });
            } else if (!cloudLoadFailedLock && elements.saveStatus) {
              elements.saveStatus.textContent = "☁️ Partida recuperada de la nube.";
            }
          } else if (guestHasProgress && guestSnapshot) {
            try {
              window.localStorage.setItem(getSaveKeyForUser(currentUser), JSON.stringify(guestSnapshot));
            } catch (e) { }
            resetStateToFresh();
            loadGame();
            applyPendingSaveData();
            await flushSave({ forceCloud: true, allowDuringAuth: true });
          } else {
            resetStateToFresh();
            await flushSave({ forceCloud: true, allowDuringAuth: true });
          }
          updateAccountUI();
          updateHud();
          updateInteractionUI();
          if (openPopoverZoneId) renderZonePopover();
          refreshShopZoneSignBubbles();
          authModal.hidden = true;
          authPassword.value = "";
          announce(`¡Bienvenido de nuevo, ${currentProfileName || email}! Tu granja se ha cargado.`);
        }
      } catch (error) {
        console.error("No se pudo completar la autenticación.", error);
        authError.textContent = error.message || "No se pudo completar la autenticación.";
        authError.hidden = false;
      } finally {
        authSyncInProgress = false;
        authOperationPending = false;
        authSubmit.disabled = false;
      }
    });
  }
  elements.prestigeButton.addEventListener("click", triggerPrestige);
  document.querySelectorAll(".bulk-btn[data-bulk]").forEach(btn => {
    btn.addEventListener("click", () => {
      bulkMode = btn.dataset.bulk === "max" ? "max" : Number(btn.dataset.bulk);
      document.querySelectorAll(".bulk-btn[data-bulk]").forEach(b => b.classList.toggle("selected", b === btn));
      updateHud();
    });
  });
  Object.entries(elements.seedButtons).forEach(([seed, button]) => {
    button.addEventListener("click", () => selectSeed(seed));
  });
  elements.interactButton.addEventListener("click", interact);

  function directionForKey(key) {
    if (key === "w" || key === "arrowup") return "up";
    if (key === "s" || key === "arrowdown") return "down";
    if (key === "a" || key === "arrowleft") return "left";
    if (key === "d" || key === "arrowright") return "right";
    return null;
  }

  document.addEventListener("keydown", event => {
    if (builder && handleBuilderKey(event)) return;
    if (authModal && !authModal.hidden) return;
    if (interiorKind) {
      if (event.key === "Escape") closeInterior();
      return;
    }
    const direction = directionForKey(event.key.toLowerCase());
    if (direction) {
      event.preventDefault();
      keys[direction] = true;
    } else if ((event.key.toLowerCase() === "e" || event.key === " ") && !event.repeat) {
      event.preventDefault();
      interact();
    }
  });
  document.addEventListener("keyup", event => {
    const direction = directionForKey(event.key.toLowerCase());
    if (direction) keys[direction] = false;
  });
  const movementJoystick = document.getElementById("movement-joystick");
  const movementJoystickKnob = movementJoystick
    ? movementJoystick.querySelector(".movement-joystick-knob")
    : null;
  let joystickPointerId = null;

  function resetMovementJoystick() {
    joystickPointerId = null;
    joystickVector.x = 0;
    joystickVector.y = 0;
    if (movementJoystick) movementJoystick.classList.remove("active");
    if (movementJoystickKnob) movementJoystickKnob.style.transform = "translate(-50%, -50%)";
  }

  function updateMovementJoystick(event) {
    if (!movementJoystick || !movementJoystickKnob) return;
    const rect = movementJoystick.getBoundingClientRect();
    const maxDistance = rect.width * 0.31;
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const distance = Math.hypot(dx, dy);
    const scale = distance > maxDistance ? maxDistance / distance : 1;
    const knobX = dx * scale;
    const knobY = dy * scale;
    joystickVector.x = knobX / maxDistance;
    joystickVector.y = knobY / maxDistance;
    movementJoystickKnob.style.transform =
      `translate(calc(-50% + ${knobX}px), calc(-50% + ${knobY}px))`;
  }

  if (movementJoystick) {
    movementJoystick.addEventListener("pointerdown", event => {
      event.preventDefault();
      joystickPointerId = event.pointerId;
      movementJoystick.setPointerCapture(event.pointerId);
      movementJoystick.classList.add("active");
      updateMovementJoystick(event);
    });
    movementJoystick.addEventListener("pointermove", event => {
      if (event.pointerId !== joystickPointerId) return;
      event.preventDefault();
      updateMovementJoystick(event);
    });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(eventName => {
      movementJoystick.addEventListener(eventName, event => {
        if (event.pointerId !== joystickPointerId) return;
        resetMovementJoystick();
      });
    });
  }
  window.addEventListener("blur", () => {
    Object.keys(keys).forEach(direction => { keys[direction] = false; });
    resetMovementJoystick();
  });

  // --- TOWNSHIP SYSTEMS: TRAIN, PLANE, HOUSES, MINE & MATCH-3 ---
  function availableShipmentKeys() {
    return Object.keys(RESOURCE_VALUES).filter(key => {
      if (key === "carne") return false;
      if (CROPS[key]) return isCropUnlocked(key);
      if (key === "eggs") return true;
      if (key === "lana") return state.township.level >= ANIMAL_UNLOCK_LEVEL.sheep;
      if (key === "leche") return state.township.level >= ANIMAL_UNLOCK_LEVEL.cow;
      return false;
    });
  }

  const SHIPMENT_TYPES = {
    train: [
      { name: "Carga de materiales", reward: { bricks: 2, glass: 2, tools: 2, picks: 3, xp: 30 }, cash: 0, durationMs: 15000 },
      { name: "Carga de construcción", reward: { bricks: 3, glass: 2, tools: 3, picks: 4, xp: 40 }, cash: 0, durationMs: 18000 },
      { name: "Carga especial", reward: { bricks: 4, glass: 3, tools: 3, picks: 5, xp: 55 }, cash: 1, durationMs: 22000 }
    ],
    plane: [
      { name: "Carga ligera", reward: { cash: 5, bricks: 1, glass: 1, tools: 1, xp: 80 }, multiplier: 2.2 },
      { name: "Carga premium", reward: { cash: 7, bricks: 2, glass: 2, tools: 2, xp: 110 }, multiplier: 2.6 },
      { name: "Carga exprés", reward: { cash: 9, bricks: 3, glass: 2, tools: 3, xp: 140 }, multiplier: 3 }
    ]
  };

  function randomShipmentType(kind) {
    const types = SHIPMENT_TYPES[kind];
    return types[Math.floor(Math.random() * types.length)];
  }

  function restoreShipmentType(kind, name) {
    const type = SHIPMENT_TYPES[kind].find(item => item.name === name);
    return type || randomShipmentType(kind);
  }

  function makeShipment(count, minQty, maxQty) {
    const available = availableShipmentKeys();
    for (let index = available.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [available[index], available[swapIndex]] = [available[swapIndex], available[index]];
    }
    return available.slice(0, count).map(key => ({
      key,
      qty: minQty + Math.floor(Math.random() * (maxQty - minQty + 1))
    }));
  }

  function isValidShipment(cargo, expectedCount) {
    const available = availableShipmentKeys();
    return Array.isArray(cargo) &&
      cargo.length === expectedCount &&
      cargo.every(item =>
        item && available.includes(item.key) &&
        Number.isInteger(item.qty) && item.qty >= 1
      ) &&
      new Set(cargo.map(item => item.key)).size === expectedCount;
  }
  let trainCargo = makeShipment(2, 2, 5);
  let planeCargo = makeShipment(3, 3, 6);
  let trainShipmentType = randomShipmentType("train");
  let planeShipmentType = randomShipmentType("plane");

  function hasShipment(cargo) {
    return cargo.every(item => (state.inventory[item.key] || 0) >= item.qty);
  }
  function formatCargo(cargo) {
    return cargo.map(i => `${RESOURCE_ICONS[i.key]} ${i.qty} ${RESOURCE_NAMES[i.key]} (${state.inventory[i.key] || 0}/${i.qty})`).join(" · ");
  }

  function updateTownshipHud() {
    const ts = state.township;
    if (elements.cityLevel) elements.cityLevel.textContent = `Nv. ${ts.level} · ${ts.xp}/${xpForLevel(ts.level)} XP`;
    if (elements.cityPop) elements.cityPop.textContent = `Pob: ${ts.houses * 10}`;
    if (elements.cityCash) elements.cityCash.textContent = `${ts.cash} Billetes`;
    if (elements.matBricks) elements.matBricks.textContent = String(ts.bricks);
    if (elements.matGlass) elements.matGlass.textContent = String(ts.glass);
    if (elements.matTools) elements.matTools.textContent = String(ts.tools);
    if (elements.matIngots) elements.matIngots.textContent = String(ts.ingots);
    if (elements.housesCount) elements.housesCount.textContent = String(ts.houses);
    if (elements.demandStatus) {
      const demand = populationDemand();
      const demandName = demand >= 5 ? "Muy alta" : demand >= 3 ? "Alta" : demand >= 1 ? "Media" : "Baja";
      elements.demandStatus.textContent = `Demanda actual: ${demandName} · ${ts.houses * 10} habitantes`;
    }
    if (elements.picksCount) elements.picksCount.textContent = String(ts.picks);

    const houseCost = 400 * ts.houses;
    if (elements.buyHouse) {
      elements.buyHouse.textContent = euro(houseCost);
      elements.buyHouse.disabled = state.money < houseCost;
    }

    const now = Date.now();
    if (elements.trainStatus && elements.trainButton) {
      if (ts.trainReturnsAt > now) {
        const secs = Math.ceil((ts.trainReturnsAt - now) / 1000);
        elements.trainStatus.textContent = `${trainShipmentType.name} en camino... vuelve en ${secs}s.`;
        elements.trainButton.textContent = ts.cash >= 2 ? "Acelerar (2 💵)" : `${secs}s`;
        elements.trainButton.disabled = ts.cash < 2;
      } else if (ts.trainReturnsAt > 0) {
        elements.trainStatus.textContent = `¡El tren ha llegado! Recompensa: ${trainShipmentType.name}.`;
        elements.trainButton.textContent = "Recoger tren";
        elements.trainButton.disabled = false;
      } else {
        elements.trainStatus.textContent = `${trainShipmentType.name}: ${formatCargo(trainCargo)}`;
        elements.trainButton.textContent = "Enviar tren";
        elements.trainButton.disabled = !hasShipment(trainCargo);
      }
    }

    if (elements.planeStatus && elements.planeButton) {
      const planeReward = Math.floor(planeCargo.reduce((s, i) => s + i.qty * RESOURCE_VALUES[i.key], 0) * planeShipmentType.multiplier);
      elements.planeStatus.textContent = `${planeShipmentType.name}: ${formatCargo(planeCargo)} → ${euro(planeReward)} + ${planeShipmentType.reward.cash} 💵`;
      elements.planeButton.disabled = !hasShipment(planeCargo);
    }
    renderMissions();
  }

  let lastMissionsSig = "";
  function bumpMission(key, amount = 1) {
    if (!state.missions || !state.missions[key]) return;
    state.missions[key].count += amount;
  }

  function renderMissions() {
    const list = document.getElementById("missions-list");
    if (!list || !state.missions) return;
    const readyCount = Object.keys(MISSION_DEFS).filter(k => state.missions[k] && state.missions[k].count >= state.missions[k].target).length;
    const navMissionsBadge = document.getElementById("nav-missions-badge");
    if (navMissionsBadge) {
      navMissionsBadge.hidden = readyCount === 0;
      if (readyCount > 0) navMissionsBadge.textContent = String(readyCount);
    }
    const sig = Object.keys(MISSION_DEFS).map(k => `${k}:${state.missions[k].count}/${state.missions[k].target}`).join("|");
    if (sig === lastMissionsSig) return;
    lastMissionsSig = sig;
    list.replaceChildren();
    Object.entries(MISSION_DEFS).forEach(([key, def]) => {
      const m = state.missions[key];
      const ready = m.count >= m.target;
      const card = document.createElement("article");
      card.className = `order-card${ready ? " ready" : ""}`;
      const copy = document.createElement("div");
      copy.className = "order-copy";
      const title = document.createElement("strong");
      title.textContent = `${def.title} (${Math.min(m.count, m.target)}/${m.target})`;
      const sub = document.createElement("span");
      sub.textContent = `${def.desc} · Premio: ${euro(def.coins)} + ${def.cash} 💵${def.picks ? ` + ${def.picks} ⛏️` : ""}`;
      copy.append(title, sub);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "order-btn";
      btn.disabled = !ready;
      btn.textContent = ready ? "Reclamar" : "En curso";
      btn.addEventListener("click", () => {
        if (m.count < m.target) return;
        m.count -= m.target;
        m.target = Math.ceil(m.target * 1.8);
        earnMoney(def.coins);
        state.township.cash += def.cash;
        state.township.picks += def.picks;
        addXp(45);
        announce(`🎯 ¡Misión "${def.title}" completada! +${euro(def.coins)} y +${def.cash} Billetes.`);
        updateHud();
        saveGame();
      });
      card.append(copy, btn);
      list.appendChild(card);
    });
  }

  function handleTrainAction(fxX = null, fxY = null) {
    const ts = state.township;
    const now = Date.now();
    if (ts.trainReturnsAt > now) {
      if (ts.cash >= 2) {
        ts.cash -= 2;
        ts.trainReturnsAt = now;
        updateHud();
        if (openPopoverZoneId === "train") renderZonePopover();
        saveGame();
      }
      return;
    }
    if (ts.trainReturnsAt > 0) {
      ts.trainReturnsAt = 0;
      const reward = trainShipmentType.reward;
      ts.bricks += reward.bricks;
      ts.glass += reward.glass;
      ts.tools += reward.tools;
      ts.picks += reward.picks;
      ts.cash += trainShipmentType.cash;
      addXp(reward.xp);
      trainCargo = makeShipment(2, 2, 5);
      trainShipmentType = randomShipmentType("train");
      const fxText = `+${reward.bricks}🧱 +${reward.glass}🪟 +${reward.tools}🛠️ +${reward.picks}⛏️`;
      if (fxX !== null && fxY !== null) spawnHarvestFx(fxX, fxY, fxText);
      else showFloating(fxText, elements.trainButton || elements.barnPill);
      announce(`🚂 ¡Tren descargado! +${reward.bricks} ladrillos, +${reward.glass} cristales, +${reward.tools} herramientas y +${reward.picks} picos.`);
      updateHud();
      if (openPopoverZoneId) renderZonePopover();
      refreshShopZoneSignBubbles();
      saveGame();
      return;
    }
    if (!hasShipment(trainCargo)) return;
    const deductText = trainCargo.map(i => `-${i.qty}${RESOURCE_ICONS[i.key] || ""}`).join(" ");
    trainCargo.forEach(i => { state.inventory[i.key] -= i.qty; });
    ts.trainReturnsAt = now + trainShipmentType.durationMs;
    playSfx("train");
    bumpMission("transport", 1);
    if (fxX !== null && fxY !== null) spawnHarvestFx(fxX, fxY, `🚂 ${deductText}`);
    showFloating(deductText, elements.barnPill || elements.inventoryTotal, "deduct");
    flashDeductElement(elements.barnPill);
    announce(`🚂 ¡Tren enviado! Volverá en ${Math.ceil(trainShipmentType.durationMs / 1000)} segundos.`);
    updateHud();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
  }

  if (elements.trainButton) {
    elements.trainButton.addEventListener("click", () => handleTrainAction());
  }

  if (elements.planeButton) {
    elements.planeButton.addEventListener("click", () => {
      if (!hasShipment(planeCargo)) return;
      const base = planeCargo.reduce((s, i) => s + i.qty * RESOURCE_VALUES[i.key], 0);
      planeCargo.forEach(i => { state.inventory[i.key] -= i.qty; });
      const reward = Math.floor(base * planeShipmentType.multiplier);
      earnMoney(reward);
      const planeReward = planeShipmentType.reward;
      state.township.cash += planeReward.cash;
      state.township.bricks += planeReward.bricks;
      state.township.glass += planeReward.glass;
      state.township.tools += planeReward.tools;
      addXp(planeReward.xp);
      bumpMission("transport", 1);
      planeCargo = makeShipment(3, 3, 6);
      planeShipmentType = randomShipmentType("plane");
      announce(`✈️ ¡Avión enviado! Ganaste ${euro(reward)}, +${planeReward.cash} Billetes gratis y materiales.`);
      updateHud();
      if (openPopoverZoneId) renderZonePopover();
      refreshShopZoneSignBubbles();
      saveGame();
    });
  }

  if (elements.buyHouse) {
    elements.buyHouse.addEventListener("click", () => {
      const cost = 400 * state.township.houses;
      if (state.money < cost) return;
      const build = () => {
        if (state.money < cost || cost !== 400 * state.township.houses) return false;
        state.money -= cost;
        const slotsBefore = queueSlots();
        state.township.houses += 1;
        addXp(25);
        announce(`🏡 ¡Nueva vivienda construida! Población: ${state.township.houses * 10}.${queueSlots() > slotsBefore ? " Tus tiendas ganan una casilla de producción." : ""}`);
        updateHud();
        saveGame();
        return true;
      };
      // En el mapa se ven hasta 16 casas; a partir de ahí solo suma población.
      if (state.township.houses < MAX_VISIBLE_HOUSES) startPlacement(`house-${state.township.houses}`, build);
      else build();
    });
  }

  // --- MINE SUBSYSTEM ---
  const mineModal = document.getElementById("mine-modal");
  const mineClose = document.getElementById("mine-close");
  const mineGrid = document.getElementById("mine-grid");
  const mineLog = document.getElementById("mine-log");
  const minePicksLabel = document.getElementById("mine-picks-label");
  const oreCopper = document.getElementById("ore-copper");
  const oreSilver = document.getElementById("ore-silver");
  const oreGold = document.getElementById("ore-gold");
  const smeltIngotBtn = document.getElementById("smelt-ingot-btn");
  const buyPicksBtn = document.getElementById("buy-picks-btn");
  const minePurpose = document.getElementById("mine-purpose");
  let mineTiles = [];

  function generateMineLayer() {
    mineTiles = Array.from({ length: 20 }, () => {
      const r = Math.random();
      if (r < 0.28) return { dug: false, reward: "copper", icon: "🟠" };
      if (r < 0.48) return { dug: false, reward: "silver", icon: "⚪" };
      if (r < 0.60) return { dug: false, reward: "gold", icon: "🟡" };
      if (r < 0.72) return { dug: false, reward: "cash", icon: "💵" };
      if (r < 0.86) return { dug: false, reward: "coins", icon: "💰" };
      return { dug: false, reward: "empty", icon: "·" };
    });
  }
  generateMineLayer();

  function renderMine() {
    if (!mineGrid) return;
    const ts = state.township;
    if (minePicksLabel) minePicksLabel.textContent = String(ts.picks);
    if (oreCopper) oreCopper.textContent = String(ts.copper);
    if (oreSilver) oreSilver.textContent = String(ts.silver);
    if (oreGold) oreGold.textContent = String(ts.gold);
    if (smeltIngotBtn) {
      const canSmelt = (ts.copper >= 2 && ts.silver >= 1) || ts.gold >= 1;
      smeltIngotBtn.disabled = !canSmelt;
      smeltIngotBtn.textContent = ts.gold >= 1
        ? "🔥 Fundir lingote (1 Oro)"
        : "🔥 Fundir lingote (2 Cobre + 1 Plata)";
    }
    if (buyPicksBtn) buyPicksBtn.disabled = state.money < 250;
    mineGrid.replaceChildren();
    mineTiles.forEach((tile, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mine-tile${tile.dug ? " dug" : ""}`;
      btn.textContent = tile.dug ? tile.icon : "🪨";
      btn.disabled = tile.dug || ts.picks <= 0;
      btn.addEventListener("click", () => {
        if (tile.dug || ts.picks <= 0) return;
        ts.picks -= 1;
        tile.dug = true;
        playSfx("dig");
        bumpMission("mine", 1);
        if (tile.reward === "copper") { ts.copper += 1; mineLog.textContent = "🟠 Cobre: combínalo con plata para fundir lingotes."; }
        else if (tile.reward === "silver") { ts.silver += 1; mineLog.textContent = "⚪ Plata: combínala con 2 cobre para fundir lingotes."; }
        else if (tile.reward === "gold") { ts.gold += 1; mineLog.textContent = "🟡 Oro: 1 pepita permite fundir un lingote directamente."; }
        else if (tile.reward === "cash") { ts.cash += 2; mineLog.textContent = "💵 +2 Billetes: sirven para acelerar el tren y comprar mejoras."; }
        else if (tile.reward === "coins") { earnMoney(200); mineLog.textContent = "💰 Cofre encontrado: +200 € para comprar semillas y animales."; }
        else { mineLog.textContent = "Solo roca... ¡sigue excavando!"; }
        if (mineTiles.every(t => t.dug)) {
          generateMineLayer();
          mineLog.textContent = "⬇️ ¡Capa despejada! Bajando a un nivel más profundo...";
        }
        renderMine();
        updateHud();
        saveGame();
      });
      mineGrid.appendChild(btn);
    });
  }

  if (elements.openMineBtn && mineModal) {
    elements.openMineBtn.addEventListener("click", () => {
      mineModal.hidden = false;
      if (minePurpose) minePurpose.hidden = false;
      if (mineLog) mineLog.textContent = "Pica una roca: el cobre y la plata sirven para fundir lingotes; el oro puede fundir uno directamente.";
      renderMine();
    });
  }
  if (mineClose && mineModal) mineClose.addEventListener("click", () => { mineModal.hidden = true; });
  if (buyPicksBtn) {
    buyPicksBtn.addEventListener("click", () => {
      if (state.money < 250) return;
      state.money -= 250;
      state.township.picks += 5;
      mineLog.textContent = "Compraste +5 picos por 250 €.";
      renderMine();
      updateHud();
      saveGame();
    });
  }
  if (smeltIngotBtn) {
    smeltIngotBtn.addEventListener("click", () => {
      const ts = state.township;
      if (ts.gold >= 1) { ts.gold -= 1; }
      else if (ts.copper >= 2 && ts.silver >= 1) { ts.copper -= 2; ts.silver -= 1; }
      else return;
      ts.ingots += 1;
      addXp(40);
      mineLog.textContent = `🔥 ¡Lingote fundido! Total: ${ts.ingots} (+${ts.ingots * 15}% velocidad de cultivos).`;
      renderMine();
      updateHud();
      saveGame();
    });
  }

  // --- MATCH-3 MINIGAME (6x6) ---
  const match3Modal = document.getElementById("match3-modal");
  const match3Close = document.getElementById("match3-close");
  const match3BoardEl = document.getElementById("match3-board");
  const m3ScoreEl = document.getElementById("m3-score");
  const m3MovesEl = document.getElementById("m3-moves");
  const m3StatusEl = document.getElementById("m3-status");
  const m3RestartBtn = document.getElementById("m3-restart-btn");
  const m3SpeedBtn = document.getElementById("m3-speed-btn");
  const M3_GEMS = ["🥕", "🌹", "🌽", "🥚", "🥛", "🌻"];
  let m3Grid = [];
  let m3Selected = null;
  let m3Score = 0;
  let m3Moves = 12;
  let m3Won = false;
  let m3FastMode = true;
  let m3SwapPending = false;

  function initMatch3() {
    m3Score = 0;
    m3Moves = 12;
    m3Won = false;
    m3Selected = null;
    m3Grid = Array.from({ length: 36 }, () => M3_GEMS[Math.floor(Math.random() * M3_GEMS.length)]);
    while (findM3Matches().size > 0) {
      findM3Matches().forEach(i => { m3Grid[i] = M3_GEMS[Math.floor(Math.random() * M3_GEMS.length)]; });
    }
    if (m3StatusEl) m3StatusEl.textContent = "Alcanza 120 puntos. La victoria da 1.500 €, materiales, 5 Billetes y 60 XP.";
    renderMatch3();
  }

  function findM3Matches() {
    const matched = new Set();
    for (let r = 0; r < 6; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        const i = r * 6 + c;
        if (m3Grid[i] && m3Grid[i] === m3Grid[i + 1] && m3Grid[i] === m3Grid[i + 2]) {
          matched.add(i); matched.add(i + 1); matched.add(i + 2);
        }
      }
    }
    for (let c = 0; c < 6; c += 1) {
      for (let r = 0; r < 4; r += 1) {
        const i = r * 6 + c;
        if (m3Grid[i] && m3Grid[i] === m3Grid[i + 6] && m3Grid[i] === m3Grid[i + 12]) {
          matched.add(i); matched.add(i + 6); matched.add(i + 12);
        }
      }
    }
    return matched;
  }

  function resolveM3Board() {
    let totalCleared = 0;
    let matches = findM3Matches();
    while (matches.size > 0) {
      totalCleared += matches.size;
      matches.forEach(i => { m3Grid[i] = M3_GEMS[Math.floor(Math.random() * M3_GEMS.length)]; });
      matches = findM3Matches();
    }
    return totalCleared;
  }

  function renderMatch3() {
    if (!match3BoardEl) return;
    if (m3ScoreEl) m3ScoreEl.textContent = String(m3Score);
    if (m3MovesEl) m3MovesEl.textContent = String(m3Moves);
    match3BoardEl.replaceChildren();
    m3Grid.forEach((gem, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `m3-cell${m3Selected === idx ? " selected" : ""}`;
      btn.textContent = gem;
      btn.disabled = m3Moves <= 0 || m3Won;
      btn.addEventListener("click", () => {
        if (m3Moves <= 0 || m3Won || m3SwapPending) return;
        if (m3Selected === null) {
          m3Selected = idx;
          renderMatch3();
          return;
        }
        const r1 = Math.floor(m3Selected / 6), c1 = m3Selected % 6;
        const r2 = Math.floor(idx / 6), c2 = idx % 6;
        if (Math.abs(r1 - r2) + Math.abs(c1 - c2) === 1) {
          const applySwap = () => {
            const tmp = m3Grid[m3Selected];
            m3Grid[m3Selected] = m3Grid[idx];
            m3Grid[idx] = tmp;
            const cleared = resolveM3Board();
            if (cleared > 0) {
              m3Moves -= 1;
              m3Score += cleared * 10;
              if (m3Score >= 120 && !m3Won) {
                m3Won = true;
                earnMoney(1500);
                state.township.bricks += 2;
                state.township.glass += 2;
                state.township.cash += 5;
                addXp(60);
                m3StatusEl.textContent = "🎉 ¡Victoria! +1.500 €, +2 ladrillos, +2 cristales, +5 Billetes y +60 XP.";
                announce("💎 ¡Ganaste en Match-3! +1.500 €, materiales, +5 Billetes y +60 XP.");
                updateHud();
                saveGame();
              } else if (m3Moves <= 0) {
                m3StatusEl.textContent = "¡Sin movimientos! Pulsa Nueva partida para intentarlo otra vez.";
              }
            } else {
              m3Grid[idx] = m3Grid[m3Selected];
              m3Grid[m3Selected] = tmp;
            }
            m3Selected = null;
            m3SwapPending = false;
            renderMatch3();
          };
          m3SwapPending = true;
          if (m3FastMode) applySwap();
          else window.setTimeout(applySwap, 180);
        } else {
          m3Selected = idx === m3Selected ? null : idx;
        }
        renderMatch3();
      });
      match3BoardEl.appendChild(btn);
    });
  }

  if (elements.openMatch3Btn && match3Modal) {
    elements.openMatch3Btn.addEventListener("click", () => {
      match3Modal.hidden = false;
      initMatch3();
    });
  }
  if (match3Close && match3Modal) match3Close.addEventListener("click", () => { match3Modal.hidden = true; });
  if (m3RestartBtn) m3RestartBtn.addEventListener("click", initMatch3);
  if (m3SpeedBtn) {
    m3SpeedBtn.addEventListener("click", () => {
      m3FastMode = !m3FastMode;
      m3SpeedBtn.textContent = m3FastMode ? "⚡ Rápido" : "🐢 Normal";
      m3StatusEl.textContent = m3FastMode
        ? "Modo rápido: los intercambios se resuelven al instante."
        : "Modo normal: los intercambios tienen una breve animación.";
    });
  }

  // --- SOUND, CAMERA CONTROLS & EXPORT/IMPORT BACKUP ---
  const showToggle = (button, on, icons) => {
    button.textContent = icons[on ? 0 : 1];
    button.setAttribute("aria-pressed", String(on));
  };
  const soundToggleBtn = document.getElementById("sound-toggle");
  const musicToggleBtn = document.getElementById("music-toggle");
  if (soundToggleBtn && musicToggleBtn) {
    const refresh = () => {
      showToggle(soundToggleBtn, window.GranjaSound.soundOn, ["🔊", "🔇"]);
      showToggle(musicToggleBtn, window.GranjaSound.soundOn && window.GranjaSound.musicOn, ["🎵", "🎵"]);
    };
    soundToggleBtn.addEventListener("click", () => {
      window.GranjaSound.toggleSound();
      refresh();
    });
    musicToggleBtn.addEventListener("click", () => {
      // Con todo en silencio, pulsar la nota vuelve a activar sonido y música
      if (!window.GranjaSound.soundOn) {
        window.GranjaSound.toggleSound();
        if (!window.GranjaSound.musicOn) window.GranjaSound.toggleMusic();
      } else {
        window.GranjaSound.toggleMusic();
      }
      refresh();
    });
    refresh();
  }
  const zoomInBtn = document.getElementById("zoom-in");
  const zoomOutBtn = document.getElementById("zoom-out");
  const camAerialBtn = document.getElementById("cam-aerial");
  const camCenterBtn = document.getElementById("cam-center");
  const fullscreenToggleBtn = document.getElementById("fullscreen-toggle");
  const worldStage = document.getElementById("world-stage");
  let fullscreenOperationPending = false;
  const mobileOptionsToggle = document.getElementById("mobile-options-toggle");
  const mobileOptionsMenu = document.getElementById("mobile-options-menu");

  function getFullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function isFarmFullscreen() {
    return Boolean(worldStage && getFullscreenElement() === worldStage);
  }

  function updateFullscreenButton() {
    if (!fullscreenToggleBtn) return;
    const active = isFarmFullscreen();
    fullscreenToggleBtn.textContent = active ? "✕" : "⛶";
    fullscreenToggleBtn.title = active ? "Salir de pantalla completa" : "Pantalla completa";
    fullscreenToggleBtn.setAttribute("aria-label", active ? "Salir de pantalla completa" : "Activar pantalla completa");
  }

  async function lockLandscapeOrientation() {
    const orientation = window.screen && window.screen.orientation;
    if (!orientation || typeof orientation.lock !== "function") {
      console.warn("Este navegador no permite bloquear la orientación horizontal.");
      return;
    }
    try {
      await orientation.lock("landscape");
    } catch (error) {
      console.warn("El navegador no permitió bloquear la orientación horizontal.", error);
    }
  }

  async function unlockOrientation() {
    const orientation = window.screen && window.screen.orientation;
    if (!orientation || typeof orientation.unlock !== "function") return;
    try {
      orientation.unlock();
    } catch (error) {
      console.warn("No se pudo desbloquear la orientación.", error);
    }
  }

  async function enterFarmFullscreen() {
    if (!worldStage) return false;
    if (isFarmFullscreen()) {
      await lockLandscapeOrientation();
      return true;
    }
    const requestFullscreen = worldStage.requestFullscreen || worldStage.webkitRequestFullscreen;
    if (typeof requestFullscreen !== "function") {
      console.warn("Este navegador no admite pantalla completa.");
      return false;
    }
    try {
      await requestFullscreen.call(worldStage);
      await lockLandscapeOrientation();
      return true;
    } catch (error) {
      console.warn("No se pudo activar la pantalla completa.", error);
      return false;
    }
  }

  async function exitFarmFullscreen() {
    if (!isFarmFullscreen()) {
      await unlockOrientation();
      return;
    }
    const exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof exitFullscreen !== "function") {
      console.warn("Este navegador no admite salir de pantalla completa.");
      return;
    }
    try {
      await exitFullscreen.call(document);
    } catch (error) {
      console.warn("No se pudo salir de pantalla completa.", error);
    }
    await unlockOrientation();
  }

  if (fullscreenToggleBtn) {
    fullscreenToggleBtn.addEventListener("click", async () => {
      if (fullscreenOperationPending) return;
      fullscreenOperationPending = true;
      fullscreenToggleBtn.disabled = true;
      try {
        if (isFarmFullscreen()) {
          await exitFarmFullscreen();
        } else {
          await enterFarmFullscreen();
        }
      } finally {
        fullscreenOperationPending = false;
        fullscreenToggleBtn.disabled = false;
        updateFullscreenButton();
      }
    });
  }
  document.addEventListener("fullscreenchange", () => {
    updateFullscreenButton();
    if (!isFarmFullscreen()) unlockOrientation();
  });
  document.addEventListener("webkitfullscreenchange", () => {
    updateFullscreenButton();
    if (!isFarmFullscreen()) unlockOrientation();
  });
  updateFullscreenButton();

  if (mobileOptionsToggle && mobileOptionsMenu) {
    mobileOptionsToggle.addEventListener("click", () => {
      const opening = mobileOptionsMenu.hidden;
      mobileOptionsMenu.hidden = !opening;
      mobileOptionsToggle.setAttribute("aria-expanded", String(opening));
    });
    mobileOptionsMenu.querySelectorAll("[data-scroll-target]").forEach(link => {
      link.addEventListener("click", async event => {
        event.preventDefault();
        const target = document.getElementById(link.dataset.scrollTarget);
        if (!target) return;
        mobileOptionsMenu.hidden = true;
        mobileOptionsToggle.setAttribute("aria-expanded", "false");
        if (isFarmFullscreen()) await exitFarmFullscreen();
        requestAnimationFrame(() => {
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
    });
  }
  if (zoomInBtn) zoomInBtn.addEventListener("click", () => { cameraZoom = Math.max(0.55, cameraZoom - 0.15); });
  if (zoomOutBtn) zoomOutBtn.addEventListener("click", () => { cameraZoom = Math.min(2.0, cameraZoom + 0.15); });
  if (camAerialBtn) {
    camAerialBtn.addEventListener("click", () => {
      aerialView = !aerialView;
      camAerialBtn.classList.toggle("active", aerialView);
    });
  }
  if (camCenterBtn) {
    camCenterBtn.addEventListener("click", () => {
      camPanX = 0;
      camPanZ = 0;
      cameraYaw = 0;
      aerialView = false;
      cameraZoom = 1.0;
      if (camAerialBtn) camAerialBtn.classList.remove("active");
    });
  }
  if (elements.upgradeBarnBtn) {
    elements.upgradeBarnBtn.addEventListener("click", () => {
      const barnMats = barnMaterialCost();
      if (!hasMaterials(barnMats)) return;
      spendMaterials(barnMats);
      growBarn(30);
    });
  }
  document.getElementById("buy-barn-btn").addEventListener("click", buyBarnSpace);
  document.querySelectorAll("[data-buy-material]").forEach(button => {
    button.addEventListener("click", () => buyMaterial(button.dataset.buyMaterial));
  });

  const timeCycleBtn = document.getElementById("time-cycle-btn");
  if (timeCycleBtn) {
    const modes = ["auto", "day", "sunset", "night"];
    const icons = { auto: "☀️", day: "🌤️", sunset: "🌅", night: "🌙" };
    timeCycleBtn.addEventListener("click", () => {
      timeOfDayMode = modes[(modes.indexOf(timeOfDayMode) + 1) % modes.length];
      timeCycleBtn.textContent = icons[timeOfDayMode];
    });
  }

  if (elements.canvas) {
    elements.canvas.addEventListener("wheel", event => {
      event.preventDefault();
      cameraZoom = Math.max(0.55, Math.min(2.0, cameraZoom + (event.deltaY > 0 ? 0.1 : -0.1)));
    }, { passive: false });
    const activePointers = new Map();
    let gestureMode = "none";
    let dragStartX = 0;
    let dragStartY = 0;
    let dragLastX = 0;
    let dragLastY = 0;
    let lastRotateAngle = 0;
    let pressedAt = 0;

    function resetSinglePointer(pointer) {
      gestureMode = "pan";
      dragStartX = pointer.x;
      dragStartY = pointer.y;
      dragLastX = pointer.x;
      dragLastY = pointer.y;
    }

    elements.canvas.addEventListener("pointerdown", event => {
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      elements.canvas.classList.add("dragging");
      if (elements.canvas.setPointerCapture) elements.canvas.setPointerCapture(event.pointerId);
      pressedAt = activePointers.size === 1 ? performance.now() : 0;
      if (activePointers.size === 1) {
        resetSinglePointer(activePointers.get(event.pointerId));
        if (builder && grabBuilding(event.clientX, event.clientY)) gestureMode = "place";
      } else if (activePointers.size === 2) {
        const [first, second] = [...activePointers.values()];
        gestureMode = "rotate";
        lastRotateAngle = Math.atan2(second.y - first.y, second.x - first.x);
      }
    });
    elements.canvas.addEventListener("pointermove", event => {
      if (!activePointers.has(event.pointerId)) return;
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activePointers.size >= 2) {
        const [first, second] = [...activePointers.values()];
        const rotateAngle = Math.atan2(second.y - first.y, second.x - first.x);
        let angleDelta = rotateAngle - lastRotateAngle;
        while (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
        while (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
        cameraYaw = (cameraYaw + angleDelta + Math.PI * 2) % (Math.PI * 2);
        lastRotateAngle = rotateAngle;
        gestureMode = "rotate";
        return;
      }
      if (gestureMode === "place") {
        dragBuilding(event.clientX, event.clientY);
        return;
      }
      if (gestureMode !== "pan") return;
      const dx = event.clientX - dragLastX;
      const dy = event.clientY - dragLastY;
      dragLastX = event.clientX;
      dragLastY = event.clientY;
      if (Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY) > 6) {
        const scale = 0.08 * cameraZoom;
        camPanX = Math.max(-60, Math.min(80, camPanX - dx * scale));
        camPanZ = Math.max(-45, Math.min(55, camPanZ - dy * scale));
      }
    });
    function endPointer(event) {
      const pointer = activePointers.get(event.pointerId);
      if (!pointer) return;
      activePointers.delete(event.pointerId);
      const tapped = event.type === "pointerup" && !interiorKind && performance.now() - pressedAt < 450 &&
        Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY) <= 6;
      if (tapped) {
        const building = builder ? null : buildingAtPoint(event.clientX, event.clientY);
        if (builder && gestureMode !== "place") tapWhileBuilding(event.clientX, event.clientY);
        else if (building) openInterior(building);
      }
      if (activePointers.size === 1) {
        resetSinglePointer([...activePointers.values()][0]);
      } else if (activePointers.size === 0) {
        gestureMode = "none";
        elements.canvas.classList.remove("dragging");
      }
    }
    elements.canvas.addEventListener("pointerup", endPointer);
    elements.canvas.addEventListener("pointercancel", endPointer);
  }

  const exportSaveBtn = document.getElementById("export-save-btn");
  const importSaveBtn = document.getElementById("import-save-btn");
  const importSaveFile = document.getElementById("import-save-file");
  if (exportSaveBtn) {
    exportSaveBtn.addEventListener("click", async () => {
      await flushSave();
      try {
        const raw = window.localStorage.getItem(getActiveSaveKey()) || "{}";
        const blob = new Blob([raw], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `granjita-feliz-${currentProfileName || currentUser || "invitado"}.json`;
        a.click();
        URL.revokeObjectURL(url);
        announce("Copia de seguridad descargada.");
      } catch (e) { }
    });
  }
  if (importSaveBtn && importSaveFile) {
    importSaveBtn.addEventListener("click", () => importSaveFile.click());
    importSaveFile.addEventListener("change", () => {
      const file = importSaveFile.files && importSaveFile.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!isValidSavePayload(parsed)) throw new Error("Formato inválido");
          parsed.savedAt = Date.now();
          window.localStorage.setItem(getActiveSaveKey(), JSON.stringify(parsed));
          cloudLoadFailedLock = false;
          resetStateToFresh();
          loadGame();
          applyPendingSaveData();
          await flushSave({ forceCloud: true });
          updateHud();
          updateInteractionUI();
          if (openPopoverZoneId) renderZonePopover();
          refreshShopZoneSignBubbles();
          announce("Partida importada y guardada correctamente.");
        } catch (e) {
          announce("El archivo seleccionado no es una partida válida.");
        } finally {
          importSaveFile.value = "";
        }
      };
      reader.readAsText(file);
    });
  }

  buildSeedPickerDOM();
  await restoreSession();
  loadGame();
  applyPendingSaveData();
  updateAccountUI();
  initializeTutorial();
  if (oauthErrorMessage && !supabaseUser && authModal && authError) {
    authError.textContent = oauthErrorMessage;
    authError.hidden = false;
    authModal.hidden = false;
  }
  if (!saveErrorMessage) {
    elements.saveStatus.textContent = supabaseUser
      ? "☁️ Partida sincronizada con la nube."
      : "Progreso guardado en este dispositivo (inicia sesión para guardar en la nube).";
  } else {
    elements.saveStatus.textContent = saveErrorMessage;
  }
  if (pendingCloudUploadAfterBoot && supabaseUser && !cloudLoadFailedLock) {
    pendingCloudUploadAfterBoot = false;
    flushSave({ forceCloud: true });
  }
  updateHud();
  updateInteractionUI();
  try {
    initializeWebGL();
  } catch (error) {
    console.error("No se pudo iniciar la granja 3D.", error);
    elements.webglMessage.hidden = false;
    elements.interactionTitle.textContent = "Escena 3D no disponible";
    elements.interactionDescription.textContent = "Prueba a abrir el juego en un navegador con WebGL activado.";
  }
  window.setInterval(saveGame, 3500);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushSave({ forceCloud: true });
    }
  });
  window.addEventListener("pagehide", () => {
    flushSave({ forceCloud: true });
  });
  requestAnimationFrame(gameLoop);
})();

if ("serviceWorker" in navigator) {
  let refreshingSw = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshingSw) return;
    refreshingSw = true;
    window.location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js")
      .then(reg => reg.update())
      .catch(error => {
        console.error("No se pudo instalar el modo aplicación.", error);
      });
  });
}

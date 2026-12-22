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
    MISSION_DEFS,
    ORDER_CUSTOMERS
  } = window.GranjaData;
  const { writeModelMatrix, computeViewProjection } = window.GranjaMath3D;

  // Unified shop state (completed recipe counts per shop)
  const BUSINESS_SUPPLIES = {
    bakery: ["cereales", "eggs", "leche", "maiz"],
    restaurant: ["verduras", "tomates", "lechugas", "papas", "eggs"],
    clothing: ["lana", "algodon"],
    florist: ["rosas", "claveles", "tulipanes", "girasoles", "lavanda", "margaritas", "orquideas", "lirios", "amapolas"]
  };
  const BUSINESS_PRODUCTION_MS = {
    bakery: 12000,
    restaurant: 15000,
    clothing: 10000,
    florist: 8000,
    burger: 14000,
    hotel: 16000,
    helipad: 18000
  };
  function createBusinessState() {
    return {
      bakery: { stock: { cereales: 0, eggs: 0, leche: 0, harina: 0 }, products: { pan: 0, tartas: 0 }, queue: [], sold: { pan: 0, tartas: 0 } },
      restaurant: { stock: { carne: 0, tomates: 0, lechugas: 0, papas: 0, eggs: 0 }, products: { platos: 0 }, queue: [], sold: 0 },
      clothing: { stock: { lana: 0 }, products: { ropa: 0 }, queue: [], sold: 0 },
      florist: { stock: { rosas: 0, claveles: 0, tulipanes: 0, girasoles: 0, lavanda: 0, margaritas: 0, orquideas: 0, lirios: 0, amapolas: 0 }, products: { ramos: 0 }, queue: [], sold: 0 },
      burger: { products: { platos: 0 }, queue: [], sold: 0 },
      hotel: { products: { platos: 0 }, queue: [], sold: 0 },
      helipad: { products: { platos: 0 }, queue: [], sold: 0 }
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
  const MAX_PLOTS = PLOT_SPOTS.length;
  const ANIMAL_PRODUCTION_MS = { eggs: 8000, milk: 10000, wool: 10000 };
  const ORDER_DURATION_MS = 60000;
  const ANIMAL_PICKUP_LIMITS = { eggs: 12, milk: 3, wool: 3 };
  const TRACTOR_ROUTE = [
    { x: -7, z: 13 }, { x: 14.5, z: 13 }, { x: 14.5, z: -13 }, { x: -7, z: -13 }
  ];
  const COW_PEN = { x: -20, z: 0, growRight: false };
  const SHEEP_PEN = { x: -20, z: 12, growRight: false };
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
      title: "🐔 Recoge animales",
      text: "Compra gallinas, vacas u ovejas. Acércate a su zona y pulsa E para recoger una tanda. El excedente queda esperando y el granero limita cuánto cabe."
    },
    {
      title: "🏘️ Fabrica y entrega",
      text: "Elige una receta en una tienda, añade productos a la cola y espera. Cuando termine, entrega el producto a un pedido o a la tienda para cobrar."
    },
    {
      title: "🚂 Haz crecer el pueblo",
      text: "Envía el tren para conseguir materiales, construye casas y desbloquea zonas. Usa el botón «Cómo jugar» si quieres repetir esta guía."
    }
  ];
  const CONTEXT_HINTS = {
    plot: "Las parcelas vacías sirven para plantar. Las maduras se recogen con E.",
    coop: "Las gallinas producen huevos. Recoge hasta 12 por tanda.",
    cowPen: "Las vacas producen leche. Recoge hasta 3 litros por tanda.",
    sheepPen: "Las ovejas producen lana. Recoge hasta 3 vellones por tanda.",
    market: "Aquí vendes todo el contenido del granero por monedas.",
    bakery: "Elige una receta, añade la producción a la cola y entrega el producto.",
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
  let soundEnabled = true;
  let audioCtx = null;

  function playSfx(type) {
    if (!soundEnabled || typeof window === "undefined") return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const playTone = (freq, dur, delay = 0, wave = "sine", vol = 0.06) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now + delay);
        gain.gain.setValueAtTime(vol, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + delay);
        osc.stop(now + delay + dur);
      };
      if (type === "coin") { playTone(880, 0.1, 0); playTone(1320, 0.16, 0.08); }
      else if (type === "harvest") { playTone(520, 0.08, 0, "triangle", 0.05); playTone(680, 0.09, 0.05, "triangle", 0.04); }
      else if (type === "train") { playTone(320, 0.25, 0, "sawtooth", 0.04); playTone(260, 0.3, 0.26, "sawtooth", 0.04); }
      else if (type === "levelup") { playTone(523, 0.12, 0); playTone(659, 0.12, 0.1); playTone(784, 0.14, 0.2); playTone(1046, 0.24, 0.32); }
      else if (type === "dig") { playTone(190, 0.07, 0, "square", 0.04); }
    } catch (e) { }
  }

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
    buildings: { library: false, burger: false, hotel: false, helipad: false },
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
      announce("🏠 ¡Granero lleno! Vende productos o amplíalo con materiales del tren.");
      return 0;
    }
    const stored = Math.min(free, amount);
    state.inventory[key] = (state.inventory[key] || 0) + stored;
    if (stored < amount) {
      announce("🏠 Granero al límite: el resto de la recogida sigue en el corral.");
    }
    return stored;
  }

  function collectAnimalProduct(stockKey, resourceKey) {
    const quantity = Math.min(state[stockKey], ANIMAL_PICKUP_LIMITS[stockKey]);
    if (quantity <= 0) return 0;
    const stored = storeInBarn(resourceKey, quantity);
    if (stored > 0) state[stockKey] -= stored;
    return stored;
  }

  function hasMaterials(mats) {
    if (!mats) return true;
    const ts = state.township;
    return ts.bricks >= (mats.bricks || 0) && ts.glass >= (mats.glass || 0) && ts.tools >= (mats.tools || 0);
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
        ? `${crop.icon} ${crop.name} · ${crop.cost} €`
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

  function spotForIndex(index) {
    if (PLOT_SPOTS[index]) return PLOT_SPOTS[index];
    const isFlower = index % 2 === 1;
    const slot = Math.floor(index / 2);
    const col = slot % 6;
    const row = Math.floor(slot / 6);
    return {
      x: -5 + col * 3.5,
      z: isFlower ? 7.5 + row * 3.5 : -7.5 - row * 3.5,
      zone: isFlower ? "flower" : "food"
    };
  }

  function createTractorVehicle() {
    return { x: -6, z: 1, targetIndex: 1, angle: 0 };
  }

  function getCoopLayout() {
    const groups = Math.max(1, Math.ceil(Math.min(20, Math.max(1, state.hens)) / 5));
    const x = -20;
    const z = -12;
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
    const newEggs = state.hens * Math.floor(offlineSeconds / (ANIMAL_PRODUCTION_MS.eggs / 1000));
    const newMilk = state.cows * Math.floor(offlineSeconds / (ANIMAL_PRODUCTION_MS.milk / 1000));
    const newWool = state.sheep * Math.floor(offlineSeconds / (ANIMAL_PRODUCTION_MS.wool / 1000));
    // Keep each animal pen to one manageable pickup batch while away.
    const addedEggs = Math.min(Math.max(0, ANIMAL_PICKUP_LIMITS.eggs - state.eggs), newEggs);
    const addedMilk = Math.min(Math.max(0, ANIMAL_PICKUP_LIMITS.milk - state.milk), newMilk);
    const addedWool = Math.min(Math.max(0, ANIMAL_PICKUP_LIMITS.wool - state.wool), newWool);
    state.eggs += addedEggs;
    state.milk += addedMilk;
    state.wool += addedWool;
    const trainArrived = state.township.trainReturnsAt > 0 && state.township.trainReturnsAt <= Date.now();
    const parts = [];
    if (ripeCrops > 0) parts.push(`${ripeCrops} cosechas listas`);
    if (addedEggs > 0) parts.push(`+${addedEggs} 🥚`);
    if (addedMilk > 0) parts.push(`+${addedMilk} 🥛`);
    if (addedWool > 0) parts.push(`+${addedWool} 🧶`);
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
          ...spotForIndex(index),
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
      state.henTimers = Array.from({ length: state.hens }, (_, index) => {
        const timer = Array.isArray(saved.henTimers) ? saved.henTimers[index] : 0;
        return Number.isFinite(timer) && timer >= 0 ? timer % ANIMAL_PRODUCTION_MS.eggs : 0;
      });
      if (Number.isInteger(saved.eggs) && saved.eggs >= 0) state.eggs = saved.eggs;
      if (Number.isInteger(saved.cows) && saved.cows >= 0) state.cows = saved.cows;
      state.cowTimers = Array.from({ length: state.cows }, (_, index) => {
        const timer = Array.isArray(saved.cowTimers) ? saved.cowTimers[index] : 0;
        return Number.isFinite(timer) && timer >= 0 ? timer % ANIMAL_PRODUCTION_MS.milk : 0;
      });
      if (Number.isInteger(saved.milk) && saved.milk >= 0) state.milk = saved.milk;
      if (Number.isInteger(saved.sheep) && saved.sheep >= 0) state.sheep = saved.sheep;
      state.sheepTimers = Array.from({ length: state.sheep }, (_, index) => {
        const timer = Array.isArray(saved.sheepTimers) ? saved.sheepTimers[index] : 0;
        return Number.isFinite(timer) && timer >= 0 ? timer % ANIMAL_PRODUCTION_MS.wool : 0;
      });
      if (Number.isInteger(saved.wool) && saved.wool >= 0) state.wool = saved.wool;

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
        }
      };
      state.businessTick = Number.isInteger(saved.businessTick) && saved.businessTick >= 0 ? saved.businessTick : 0;
      state.businessElapsed = Number.isFinite(saved.businessElapsed) && saved.businessElapsed >= 0 ? saved.businessElapsed % 2500 : 0;

      state.watering = Boolean(saved.watering);
      state.tractor = Boolean(saved.tractor);
      if (saved.buildings && typeof saved.buildings === "object") {
        state.buildings = {
          library: Boolean(saved.buildings.library),
          burger: Boolean(saved.buildings.burger),
          hotel: Boolean(saved.buildings.hotel),
          helipad: Boolean(saved.buildings.helipad)
        };
      }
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
        planeShipmentType: typeof saved.planeShipmentType === "string" ? saved.planeShipmentType : "",
        activeShopComandas: saved.activeShopComandas && typeof saved.activeShopComandas === "object" ? saved.activeShopComandas : null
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
      businesses: state.businesses,
      businessTick: state.businessTick,
      businessElapsed: state.businessElapsed,
      watering: state.watering,
      tractor: state.tractor,
      tractorVehicle: state.tractorVehicle,
      buildings: state.buildings,
      unlockedZones: state.unlockedZones,
      township: state.township,
      missions: state.missions,
      villageOrders,
      trainCargo,
      planeCargo,
      trainShipmentType: trainShipmentType.name,
      planeShipmentType: planeShipmentType.name,
      activeShopComandas,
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

  function saleValue() {
    const multiplier = state.tractor ? 2 : 1;
    return Object.keys(RESOURCE_VALUES).reduce(
      (total, key) => total + state.inventory[key] * RESOURCE_VALUES[key],
      0
    ) * multiplier;
  }

  function setUpgradeButton(button, purchased, cannotAfford, price, completed) {
    button.disabled = purchased || cannotAfford;
    button.classList.toggle("purchased", purchased);
    button.textContent = purchased ? completed : price;
  }

  function updateHud() {
    ensureActiveShopRecipes();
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
      ? "Compra 10 gallinas y acércate para recoger sus huevos."
      : state.eggs === 0 ? "Acércate cuando haya huevos listos."
        : `${state.eggs} ${state.eggs === 1 ? "huevo listo" : "huevos listos"} · pulsa E en el gallinero.`;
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
      : `${state.milk} ${state.milk === 1 ? "litro listo" : "litros listos"} en el establo.`;
    elements.buyCow.textContent = cowLocked ? `🔒 Nv.${ANIMAL_UNLOCK_LEVEL.cow}` : (cowCount > 1 ? `${cowCount}x · ${euro(cowCount * 180)}` : "180 €");
    elements.buyCow.disabled = cowLocked || state.money < cowCount * 180;
    elements.buyCow.setAttribute("aria-label", cowLocked
      ? `Vacas desbloqueables al Nivel ${ANIMAL_UNLOCK_LEVEL.cow}`
      : `Comprar ${cowCount} ${cowCount === 1 ? "vaca" : "vacas"} por ${euro(cowCount * 180)}`);
    elements.sheepCount.textContent = String(state.sheep);
    elements.sheepStatus.textContent = sheepLocked
      ? `🔒 Se desbloquea al Nivel ${ANIMAL_UNLOCK_LEVEL.sheep}.`
      : `${state.wool} ${state.wool === 1 ? "vellón listo" : "vellones listos"} en la pradera.`;
    elements.buySheep.textContent = sheepLocked ? `🔒 Nv.${ANIMAL_UNLOCK_LEVEL.sheep}` : (sheepCount > 1 ? `${sheepCount}x · ${euro(sheepCount * 130)}` : "130 €");
    elements.buySheep.disabled = sheepLocked || state.money < sheepCount * 130;
    elements.buySheep.setAttribute("aria-label", sheepLocked
      ? `Ovejas desbloqueables al Nivel ${ANIMAL_UNLOCK_LEVEL.sheep}`
      : `Comprar ${sheepCount} ${sheepCount === 1 ? "oveja" : "ovejas"} por ${euro(sheepCount * 130)}`);
    elements.buyHen.innerHTML = `<span aria-hidden="true">🐣</span> Comprar ${henCount} ${henCount === 1 ? "gallina" : "gallinas"} <strong>${euro(henCount * 30)}</strong>`;
    elements.buyHen.disabled = state.money < henCount * 30;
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
    elements.bakeryStatus.textContent = `Cola: ${bakery.queue.length}/3 · Entregados: ${bakerySold}`;
    elements.restaurantStatus.textContent = `Cola: ${restaurant.queue.length}/3 · Entregados: ${restaurant.sold}`;
    elements.clothingStatus.textContent = `Cola: ${clothing.queue.length}/3 · Entregados: ${clothing.sold}`;
    elements.floristStatus.textContent = `Cola: ${florist.queue.length}/3 · Entregados: ${florist.sold}`;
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
      const steps = Math.max(1, Math.floor((barnCap - 150) / 30) + 1);
      const barnMats = { bricks: 1 + steps, glass: 1 + steps, tools: 2 + steps };
      elements.upgradeBarnBtn.textContent = formatMatCost(barnMats);
      elements.upgradeBarnBtn.disabled = !hasMaterials(barnMats);
    }
    document.getElementById("tractor-label").hidden = !state.tractor;
    setUpgradeButton(elements.buyWatering, state.watering, state.money < 150, "150 €", "Instalado");
    setUpgradeButton(elements.buyTractor, state.tractor, state.money < 1000, "1.000 €", "Comprado");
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
      const label = `${euro(def.cost)} · ${formatMatCost(def.materials)}`;
      const cannot = state.money < def.cost || !hasMaterials(def.materials);
      setUpgradeButton(btn, false, cannot, label, doneText);
    };
    setBuildingBtn(elements.buyLibrary, state.buildings.library, TOWN_BUILDINGS.library, "Construida");
    setBuildingBtn(elements.buyBurger, state.buildings.burger, TOWN_BUILDINGS.burger, "Construida");
    setBuildingBtn(elements.buyHotel, state.buildings.hotel, TOWN_BUILDINGS.hotel, "Construido");
    setBuildingBtn(elements.buyHelipad, state.buildings.helipad, TOWN_BUILDINGS.helipad, "Construido");
    const uRiver = document.getElementById("unlock-river");
    const uMountain = document.getElementById("unlock-mountain");
    const uDistrict = document.getElementById("unlock-district");
    setBuildingBtn(uRiver, state.unlockedZones.river, UNLOCK_ZONES.river, "Desbloqueada");
    setBuildingBtn(uMountain, state.unlockedZones.mountain, UNLOCK_ZONES.mountain, "Desbloqueada");
    setBuildingBtn(uDistrict, state.unlockedZones.district, UNLOCK_ZONES.district, "Desbloqueada");
    updateTownshipHud();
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
    while (ts.xp >= ts.level * 120) {
      ts.xp -= ts.level * 120;
      ts.level += 1;
      ts.cash += 5;
      ts.picks += 3;
      state.money += ts.level * 250;
      playSfx("levelup");
      announce(`⭐ ¡Subiste a Nivel ${ts.level}! Nuevos cultivos/edificios desbloqueados, +5 Billetes y +3 picos.`);
    }
  }

  function earnMoney(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const prestigeMult = 1 + state.goldenSeeds * 0.25;
    const eventMult = activeEvent && activeEvent.kind === "golden_hour" ? 2 : 1;
    const libraryMult = state.buildings.library ? 1.3 : 1;
    const houseMult = 1 + Math.max(0, state.township.houses - 1) * 0.1;
    const zoneMult = 1 + (state.unlockedZones.river ? 0.15 : 0) + (state.unlockedZones.mountain ? 0.2 : 0) + (state.unlockedZones.district ? 0.25 : 0);
    const finalAmount = Math.floor(amount * prestigeMult * eventMult * libraryMult * houseMult * zoneMult);
    state.money += finalAmount;
    state.totalEarned += finalAmount;
    playSfx("coin");
    addXp(Math.max(1, Math.floor(finalAmount / 25)));
    checkMilestoneRewards();
  }

  function unlockZone(key) {
    const def = UNLOCK_ZONES[key];
    if (!def || state.unlockedZones[key]) return;
    if (state.township.level < (def.unlockLevel || 1) || state.money < def.cost || !hasMaterials(def.materials)) return;
    state.money -= def.cost;
    spendMaterials(def.materials);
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
    if (state.township.level < (def.unlockLevel || 1) || state.money < def.cost || !hasMaterials(def.materials)) return;
    state.money -= def.cost;
    spendMaterials(def.materials);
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
    state.businesses = createBusinessState();
    state.watering = false;
    state.tractor = false; state.tractorVehicle = null;
    state.buildings = { library: false, burger: false, hotel: false, helipad: false };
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
        ? Math.min(order.expiresAt, Date.now() + ORDER_DURATION_MS)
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
      if (kind && productKey) state.businesses[kind].products[productKey] -= item.qty;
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
    return { customer, items, reward, refreshUntil: 0, expiresAt: Date.now() + ORDER_DURATION_MS };
  }
  const villageOrders = [createOrder(), createOrder(), createOrder()];
  let lastOrdersSig = "";

  function fulfillOrder(index) {
    const order = villageOrders[index];
    if (!order || order.refreshUntil > Date.now() || !order.items.every(item => haveForOrderItem(item) >= item.qty)) return;
    order.items.forEach(consumeOrderItem);
    earnMoney(order.reward);
    announce(`¡Pedido de ${order.customer} entregado! Ganaste ${euro(order.reward)}.`);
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
      sub.textContent = `Tiempo ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} · Premio ${euro(order.reward)}`;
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
    ["burger", "hotel", "helipad"].forEach(key => {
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
      : (target && target.kind === "plot" ? `plot-${target.index}` : (target ? target.kind : null));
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

    if (target && SHOP_RECIPES[target.kind]) {
      if (autoClosedZoneKey === target.kind) return;
      if (openPopoverZoneId !== target.kind) {
        openPopoverZoneId = target.kind;
        activePlantPlotIndex = null;
        autoOpenedZoneKey = target.kind;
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

    if (autoOpenedZoneKey) {
      openPopoverZoneId = null;
      activePlantPlotIndex = null;
      autoOpenedZoneKey = null;
      if (elements.zonePopover) elements.zonePopover.hidden = true;
    }

    if (!target) return;
    const shouldAct = target.kind === "market" && inventoryCount() > 0;
    if (shouldAct) {
      lastAutoInteractAt = now;
      interact();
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
        state.plots.push({ ...spotForIndex(state.plots.length), crop: null });
        return "¡1 trozo de tierra nuevo!";
      },
      () => {
        state.hens += 10;
        for (let i = 0; i < 10; i += 1) state.henTimers.push(0);
        return "¡10 gallinas nuevas!";
      },
      () => {
        state.cows += 2;
        for (let i = 0; i < 2; i += 1) state.cowTimers.push(0);
        return "¡2 vacas nuevas!";
      },
      () => {
        state.sheep += 3;
        for (let i = 0; i < 3; i += 1) state.sheepTimers.push(0);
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
    state.money -= price;
    state.plots.push({ ...spotForIndex(state.plots.length), crop: null });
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
          description = `Estarán listas en ${Math.max(0, remaining / 1000).toFixed(1)} segundos.`;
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
        description = `${buyerWaiting ? "Hay un cliente esperando. " : ""}Vende tu mochila: ${contents}. Recibirás ${euro(saleValue())}.`;
        action = "Vender";
        enabled = true;
      } else {
        description = "Tu mochila está vacía. Recoge una cosecha y vuelve aquí.";
        action = "Sin productos";
      }
    } else if (nearbyTarget && nearbyTarget.kind === "coop") {
      title = "Gallinero";
      if (state.hens === 0) {
        description = "Aún no tienes gallinas. Puedes comprar una en el panel.";
        action = "Gallinero";
      } else if (state.eggs > 0) {
        description = `Pulsa E para recoger hasta ${Math.min(ANIMAL_PICKUP_LIMITS.eggs, state.eggs, barnFreeSpace())} huevos. Hay ${state.eggs} listos.`;
        action = "Recoger huevos";
        enabled = true;
      } else {
        description = "Tus gallinas están preparando huevos.";
        action = "Esperar";
      }
    } else if (nearbyTarget && nearbyTarget.kind === "cowPen") {
      title = "Establo · Vacas";
      description = state.milk > 0
        ? `Pulsa E para recoger hasta ${Math.min(ANIMAL_PICKUP_LIMITS.milk, state.milk, barnFreeSpace())} L. Hay ${state.milk} L listos.`
        : state.cows > 0 ? "Las vacas están preparando leche." : "Compra una vaca y acércate al establo.";
      action = state.milk > 0 ? "Recoger leche" : "Esperar";
      enabled = state.milk > 0;
    } else if (nearbyTarget && nearbyTarget.kind === "sheepPen") {
      title = "Pradera · Ovejas";
      description = state.wool > 0
        ? `Pulsa E para recoger hasta ${Math.min(ANIMAL_PICKUP_LIMITS.wool, state.wool, barnFreeSpace())} vellones. Hay ${state.wool} listos.`
        : state.sheep > 0 ? "Las ovejas están produciendo lana." : "Compra una oveja y acércate a la pradera.";
      action = state.wool > 0 ? "Recoger lana" : "Esperar";
      enabled = state.wool > 0;
    } else if (nearbyTarget && SHOP_RECIPES[nearbyTarget.kind]) {
      const kind = nearbyTarget.kind;
      const shop = CITY_SHOPS[kind] || TOWN_BUILDINGS[kind];
      const recipe = activeShopComandas[kind];
      const queue = state.businesses[kind]?.queue || [];
      const productReady = canFulfillComanda(kind);
      const canStart = canStartProduction(kind);
      title = `${shop.name.charAt(0).toUpperCase()}${shop.name.slice(1)} del pueblo`;
      if (productReady) {
        description = `Producto listo para entregar "${recipe.name}" por ${euro(comandaReward(recipe, kind))}. Pulsa E para cobrar.`;
        action = "Entregar";
        enabled = true;
      } else if (canStart) {
        const costList = Object.entries(recipe.items)
          .map(([key, qty]) => `${qty} ${key === "cow" ? (qty === 1 ? "vaca" : "vacas") : RESOURCE_NAMES[key]}`)
          .join(", ");
        description = `Pulsa E para fabricar "${recipe.name}" (usa ${costList}). Cola: ${queue.length}/3.`;
        action = "Fabricar";
        enabled = true;
      } else if (queue.length >= 3) {
        description = `Cola de fabricación llena (3/3) en ${shop.name}. Espera a que termine un producto.`;
        action = "Cola llena";
        enabled = false;
      } else {
        const missingList = Object.entries(recipe.items)
          .filter(([key, qty]) => haveForRecipeKey(key) < qty)
          .map(([key, qty]) => `${qty - haveForRecipeKey(key)} ${key === "cow" ? "vaca(s)" : RESOURCE_NAMES[key]}`)
          .join(", ");
        description = `Para fabricar "${recipe.name}" faltan: ${missingList}.`;
        action = "Tienda";
        enabled = false;
      }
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
    const marketDistance = distanceTo(18, 0);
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
    ["burger", "hotel", "helipad"].forEach(kind => {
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

  function sellAtMarket() {
    const value = saleValue();
    if (value <= 0) {
      announce("No tienes nada que vender. ¡Recoge una cosecha primero!");
      return false;
    }
    const sold = inventoryCount();
    earnMoney(value);
    state.inventory = Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [key, 0]));
    const buyer = visitors.find(visitor => visitor.phase === "comprando");
    if (buyer) buyer.phase = "saliendo";
    showFloating(`+${euro(value)}`, elements.interactButton);
    announce(`Vendiste ${sold} ${sold === 1 ? "producto" : "productos"}${buyer ? " a un cliente" : ""} y ganaste ${euro(value)}.`);
    updateHud();
    updateInteractionUI();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
    return true;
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
          growMs: crop.growMs / (state.watering ? 2 : 1)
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
    } else if (target.kind === "coop") {
      if (state.eggs === 0 || state.hens === 0) {
        announce(state.hens === 0 ? "Compra una gallina para tener huevos." : "Aún no hay huevos para recoger.");
        return;
      }
      const stored = collectAnimalProduct("eggs", "eggs");
      if (!stored) return;
      showFloating(`+${stored} 🥚`, elements.interactButton);
      announce(`Guardaste ${stored} ${stored === 1 ? "huevo" : "huevos"}; quedan ${state.eggs} en el gallinero.`);
    } else if (target.kind === "cowPen") {
      if (state.milk === 0) {
        announce(state.cows === 0 ? "Compra una vaca para producir leche." : "Las vacas todavía están preparando leche.");
        return;
      }
      const stored = collectAnimalProduct("milk", "leche");
      if (!stored) return;
      showFloating(`+${stored} 🥛`, elements.interactButton);
      announce(`Guardaste ${stored} L de leche; quedan ${state.milk} L en el establo.`);
    } else if (target.kind === "sheepPen") {
      if (state.wool === 0) {
        announce(state.sheep === 0 ? "Compra una oveja para producir lana." : "Las ovejas todavía están preparando lana.");
        return;
      }
      const stored = collectAnimalProduct("wool", "lana");
      if (!stored) return;
      showFloating(`+${stored} 🧶`, elements.interactButton);
      announce(`Guardaste ${stored} vellones; quedan ${state.wool} en la pradera.`);
    } else if (SHOP_RECIPES[target.kind]) {
      if (canFulfillComanda(target.kind)) {
        fulfillShopComanda(target.kind);
      } else if (canStartProduction(target.kind)) {
        startShopProduction(target.kind, elements.interactButton);
      }
      return;
    } else {
      sellAtMarket();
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
    state.cows -= 1;
    state.cowTimers.pop();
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

  function buyCow() {
    if (state.township.level < ANIMAL_UNLOCK_LEVEL.cow) return;
    const count = getBulkCount(180);
    const cost = count * 180;
    if (state.money < cost) return;
    state.money -= cost;
    state.cows += count;
    for (let i = 0; i < count; i += 1) state.cowTimers.push(0);
    updateHud();
    saveGame();
    announce(`¡${count} ${count === 1 ? "vaca nueva" : "vacas nuevas"} en el establo!`);
  }

  function buySheep() {
    if (state.township.level < ANIMAL_UNLOCK_LEVEL.sheep) return;
    const count = getBulkCount(130);
    const cost = count * 130;
    if (state.money < cost) return;
    state.money -= cost;
    state.sheep += count;
    for (let i = 0; i < count; i += 1) state.sheepTimers.push(0);
    updateHud();
    saveGame();
    announce(`¡${count} ${count === 1 ? "oveja nueva" : "ovejas nuevas"} en la pradera!`);
  }

  function buyHen() {
    const count = getBulkCount(30);
    const cost = count * 30;
    if (state.money < cost) return;
    state.money -= cost;
    state.hens += count;
    for (let index = 0; index < count; index += 1) state.henTimers.push(0);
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
    if (state.money < 1000 || state.tractor) return;
    state.money -= 1000;
    state.tractor = true;
    state.tractorVehicle = createTractorVehicle();
    updateHud();
    saveGame();
  }

  // Materiales del sombreador principal
  const MAT = { plain: 0, grass: 1, river: 2, sea: 3, mountain: 4, cloud: 5, glow: 6, dirt: 7, waterfall: 8, roof: 9, wall: 10, sign: 11, hide: 12, wool: 13 };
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
      void main() {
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
      varying vec3 vNormal;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying vec2 vScale;
      varying vec3 vShadow;
      varying float vDist;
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
          vec3 art = texture2D(uSignMap, (uSign.xy + clamp(uv, 0.01, 0.99)) * 0.25).rgb;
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
          if (uMaterial > 12.5) {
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
            float n = noise(vWorld.xy * 0.55 + vWorld.z * 0.37);
            float h = vLocal.y;
            vec3 rock = base * (0.82 + 0.36 * n);
            vec3 meadow = vec3(0.33, 0.53, 0.29) * (0.88 + 0.24 * n);
            base = mix(meadow, rock, smoothstep(0.1, 0.34, h + (n - 0.5) * 0.16));
            base = mix(base, vec3(0.96, 0.98, 1.0), smoothstep(0.56, 0.62, h + (n - 0.5) * 0.2 + normal.y * 0.06));
          } else if (uMaterial > 0.5) {
            float broad = noise(p * 0.11) * 0.6 + noise(p * 0.37 + 11.0) * 0.4;
            float blades = noise(p * vec2(5.5, 3.6)) * 0.6 + noise(p * vec2(13.0, 8.0)) * 0.4;
            base = mix(base * vec3(0.84, 0.92, 0.82), base * vec3(1.16, 1.06, 0.96), broad);
            base *= 1.0 + (blades - 0.5) * 0.26 * (1.0 - far);
            float cloudShade = smoothstep(0.55, 0.8, noise(p * 0.045 + vec2(uTime * 0.035, 0.0)));
            shade *= 1.0 - 0.28 * cloudShade;
          }
          float sun = max(dot(normal, SUN), 0.0) * shade * uSun;
          vec3 ambient = mix(vec3(0.5, 0.48, 0.45), vec3(0.58, 0.64, 0.72), normal.y * 0.5 + 0.5);
          lit = base * (ambient + sun * vec3(0.56, 0.52, 0.43)) * uLightTint;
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
      ["signMap", "uSignMap"], ["sign", "uSign"],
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
      cone: createConeMesh(6),
      mountains: [1, 2, 3].map(createMountainMesh),
      hipRoof: createRoofMesh(0.24),
      gableRoof: createRoofMesh(0.5),
      pyramid: createRoofMesh(0),
      pine: createConeMesh(10),
      cylinder: createCylinderMesh(12, false),
      wheel: createCylinderMesh(14, true)
    };
    meshes.scenery = createScenery();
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
  function renderShadowMap(focusX, focusZ) {
    if (!shadow) return;
    const casterCount = shadow.casterMeshes.length;
    shadow.frame += 1;
    if (casterCount && (!shadow.ready || shadow.frame % 2 === 0)) {
      const step = 4;
      const cx = Math.round(focusX / step) * step;
      const cz = Math.round(focusZ / step) * step;
      const view = lookAtMatrix([cx + LIGHT_DIR[0] * 80, LIGHT_DIR[1] * 80, cz + LIGHT_DIR[2] * 80], [cx, 0, cz]);
      const ortho = new Float32Array(16);
      ortho[0] = 1 / SHADOW_HALF_SIZE;
      ortho[5] = 1 / SHADOW_HALF_SIZE;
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
  function createMountainMesh(seed) {
    const rings = 7;
    const segments = 22;
    const random = (a, b) => {
      const value = Math.sin(a * 127.1 + b * 311.7 + seed * 74.7) * 43758.5453;
      return value - Math.floor(value);
    };
    const point = (ring, segment) => {
      const index = segment % segments;
      const t = ring / rings;
      if (ring === 0) return [0, 1, 0];
      const angle = index * Math.PI * 2 / segments;
      const ridge = Math.sin(angle * 5 + seed * 2) * 0.5 + (random(ring, index) - 0.5);
      const radius = 0.5 * t * (1 + (random(index, ring + 9) - 0.5) * 0.18);
      const height = ring === rings ? 0 : Math.pow(1 - t, 1.2) + ridge * 0.13 * Math.sin(t * Math.PI);
      return [Math.cos(angle) * radius, Math.max(0, height), Math.sin(angle) * radius];
    };
    const vertices = [];
    const normals = [];
    const indices = [];
    const addTriangle = (a, b, c) => {
      const normal = normalize(cross(
        [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      ));
      const start = vertices.length / 3;
      vertices.push(...a, ...b, ...c);
      normals.push(...normal, ...normal, ...normal);
      indices.push(start, start + 1, start + 2);
    };
    for (let ring = 0; ring < rings; ring += 1) {
      for (let segment = 0; segment < segments; segment += 1) {
        const a = point(ring, segment);
        const b = point(ring, segment + 1);
        const c = point(ring + 1, segment);
        const d = point(ring + 1, segment + 1);
        if (ring > 0) addTriangle(a, b, c);
        addTriangle(b, d, c);
      }
    }
    return createMesh(vertices, normals, indices);
  }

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
        { x0: -50, x1: -18, z0: 18, z1: 25.5, trees: 17, bushes: 8, flowers: 14, rocks: 4 },
        { x0: -46, x1: -34, z0: -13, z1: 15, trees: 7, bushes: 6, flowers: 9 },
        { x0: 35, x1: 64, z0: 17.5, z1: 25.5, trees: 17, bushes: 7, flowers: 10 },
        { x0: 61, x1: 72, z0: -17, z1: 17, trees: 14, bushes: 6 },
        { x0: -13.2, x1: -12.7, z0: -11, z1: -1.8, rocks: 5 },
        { x0: -9.2, x1: -8.7, z0: -11, z1: -1.8, rocks: 5, flowers: 3 },
        { x0: -9.2, x1: -8.5, z0: 2.2, z1: 10.4, rocks: 5, flowers: 4 },
        { x0: -13.2, x1: -12.7, z0: 20.5, z1: 26, rocks: 4 },
        { x0: 16.2, x1: 19.8, z0: 2.8, z1: 14.5, bushes: 4, flowers: 9 },
        { x0: 16.2, x1: 19.8, z0: -14.5, z1: -2.8, bushes: 4, flowers: 9 }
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

  function drawMesh(mesh, x, y, z, sx, sy, sz, color, angle) {
    if (!gl || !mesh) return;
    if (recorder) {
      recorder.push({ part: [mesh, x, y, z, sx, sy, sz, angle || 0], color, material: currentMaterial, tall: y + sy * 0.5 > 0.14 });
      return;
    }
    drawModel(mesh, writeModelMatrix(x, y, z, sx, sy, sz, angle || 0), color, y + sy * 0.5 > 0.14);
  }

  function drawModel(mesh, model, color, tall) {
    bindMesh(mesh);
    gl.uniformMatrix4fv(locations.model, false, model);
    gl.uniform3fv(locations.color, color);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    // Los objetos planos pegados al suelo no proyectan sombra.
    const casts = currentMaterial === MAT.plain || currentMaterial >= MAT.roof;
    if (shadow && casts && tall && shadow.casterMeshes.length < MAX_SHADOW_CASTERS) {
      shadow.casterModels.set(model, shadow.casterMeshes.length * 16);
      shadow.casterMeshes.push(mesh);
    }
  }

  // Dibuja algo fijo. La primera vez une sus piezas por color; después cuesta muy poco.
  function drawBaked(key, x, z, build) {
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
      drawModel(layer.mesh, writeModelMatrix(x, 0, z, 1, 1, 1, 0), layer.color, layer.tall);
    });
    setMaterial(previous);
  }

  const SIGN_CELLS = {
    bakery: 0, restaurant: 1, clothing: 2, florist: 3,
    burger: 4, hotel: 5, library: 6, helipad: 7,
    hen: 8, cow: 9, sheep: 10, market: 11,
    train: 12, mine: 13
  };

  // Dibuja todos los letreros en una sola textura de 4 x 4 casillas.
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
    const cell = size / 4;
    Object.entries(signs).forEach(([key, [name, color, drawLogo]]) => {
      const index = SIGN_CELLS[key];
      ctx.save();
      ctx.translate((index % 4) * cell, Math.floor(index / 4) * cell);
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
    gl.uniform3f(locations.sign, index % 4, 3 - Math.floor(index / 4), nightLights ? 0.85 : 0);
    drawBox(x + Math.sin(angle) * 0.09, y, z + Math.cos(angle) * 0.09, size, size, 0.1, [1, 1, 1], angle);
    setMaterial(MAT.plain);
  }

  function drawSmoke(x, y, z, now, amount = 4) {
    setMaterial(MAT.cloud);
    for (let i = 0; i < amount; i += 1) {
      const life = (now / 3200 + i / amount) % 1;
      const size = (0.22 + life * 0.5) * (1 - Math.pow(life, 5));
      drawSphere(x + Math.sin(life * 5 + i) * 0.16 + life * 0.35, y + life * 1.9, z, size, size * 0.9, size, [0.93, 0.93, 0.95]);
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
      drawModel(mesh, m, color, true);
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
    const light = [0.8, 0.61, 0.39];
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
      if (isCow) drawCow(x, z, pose, id, now);
      else drawSheep(x, z, pose, index, now);
    }
  }

  function drawShopkeeper(x, z, shirtColor, hatColor, now, phase) {
    drawPerson(x, z, -Math.PI / 2 + 0.55, {
      shirt: shirtColor,
      pants: [0.22, 0.28, 0.38],
      hair: [0.36, 0.23, 0.15],
      hat: hatColor,
      apron: [0.98, 0.97, 0.93],
      bob: Math.sin(now / 320 + phase) * 0.02
    }, 0, Math.max(0, Math.sin(now / 260 + phase)) * 0.14);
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
    const { shirt, hat, phase, signY } = {
      bakery: { shirt: [0.97, 0.96, 0.92], hat: [0.99, 0.99, 0.99], phase: 0, signY: 2.75 },
      restaurant: { shirt: [0.85, 0.26, 0.22], hat: [0.98, 0.98, 0.98], phase: 1.5, signY: 2.65 },
      clothing: { shirt: [0.58, 0.38, 0.76], hat: [0.38, 0.24, 0.54], phase: 3.1, signY: 2.75 },
      florist: { shirt: [0.92, 0.36, 0.58], hat: [0.35, 0.7, 0.36], phase: 4.4, signY: 2.6 }
    }[kind];
    const { x, z } = shop;
    drawShadow(x, z, 4.3, 3.6);
    drawBaked(`shop-${kind}-${nightLights}`, x, z, SHOP_BUILDERS[kind]);
    drawShopkeeper(x - 2.25, z + 0.55, shirt, hat, now, phase);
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
    const x = 18;
    const z = 0;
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
    drawShopkeeper(x, z - 0.55, [0.24, 0.62, 0.34], [0.92, 0.78, 0.38], now, 0.7);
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
    const colors = CUSTOMER_COLORS[visitor.appearance];
    const dx = visitor.x - (visitor.lastX ?? visitor.x);
    const dz = visitor.z - (visitor.lastZ ?? visitor.z);
    visitor.lastX = visitor.x;
    visitor.lastZ = visitor.z;
    if (Math.hypot(dx, dz) > 0.002) visitor.facing = Math.atan2(dx, dz);
    const facing = visitor.facing || 0;
    const stride = visitor.moving ? Math.sin(now / 100 + visitor.appearance) : 0;
    const hairColors = [[0.45, 0.29, 0.18], [0.2, 0.17, 0.15], [0.72, 0.5, 0.25], [0.55, 0.25, 0.14]];
    drawPerson(visitor.x, visitor.z, facing, {
      shirt: colors.shirt,
      pants: colors.pants,
      hair: hairColors[visitor.appearance % hairColors.length]
    }, stride);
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
      x: 9,
      z: -0.5,
      phase: "llegando",
      waitUntil: 0,
      moving: true,
      appearance: Math.floor(Math.random() * CUSTOMER_COLORS.length)
    };
  }

  function createTownVisitor() {
    const shopKeys = Object.keys(CITY_SHOPS);
    const targetShop = shopKeys[Math.floor(Math.random() * shopKeys.length)];
    return {
      x: 13.8,
      z: CITY_SHOPS[targetShop].z + (Math.random() - 0.5) * 0.8,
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
      const shop = CITY_SHOPS[visitor.targetShop];
      if (visitor.phase === "llegando") {
        const target = { x: shop.x - 2.3, z: shop.z };
        moveAgent(visitor, target, deltaSeconds, 2.1);
        if (Math.hypot(visitor.x - target.x, visitor.z - target.z) < 0.35) {
          visitor.phase = "comprando";
          visitor.waitUntil = now + 5000 + Math.random() * 2500;
        }
      } else if (visitor.phase === "comprando" && now >= visitor.waitUntil) {
        visitor.phase = "saliendo";
      } else if (visitor.phase === "saliendo") {
        moveAgent(visitor, { x: 23, z: shop.z + 0.6 }, deltaSeconds, 2.3);
      }
    });
    for (let index = townVisitors.length - 1; index >= 0; index -= 1) {
      if (townVisitors[index].phase === "saliendo" && townVisitors[index].x >= 22.7) {
        townVisitors.splice(index, 1);
      }
    }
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
        const target = { x: 8.1 + index * 0.55, z: -4.25 + index * 0.85 };
        moveAgent(visitor, target, deltaSeconds, 2.5);
        if (Math.hypot(visitor.x - target.x, visitor.z - target.z) < 0.35) {
          visitor.phase = "comprando";
          visitor.waitUntil = now + 8000;
        }
      } else if (visitor.phase === "comprando" && now >= visitor.waitUntil) {
        visitor.phase = "saliendo";
      } else if (visitor.phase === "saliendo") {
        moveAgent(visitor, { x: 9, z: 1.5 + index }, deltaSeconds, 2.6);
      }
    });
    for (let index = visitors.length - 1; index >= 0; index -= 1) {
      if (visitors[index].phase === "saliendo" && visitors[index].x >= 8.7 && visitors[index].z > 0.5) {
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
            growMs: crop.growMs / (state.watering ? 2 : 1)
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
    Object.values(state.businesses).forEach(business => {
      if (!Array.isArray(business.queue)) business.queue = [];
      if (business.queue.length > 0) {
        business.queue[0].remainingMs = Math.max(0, business.queue[0].remainingMs - elapsed);
      }
      while (business.queue.length > 0 && business.queue[0].remainingMs <= 0) {
        const finished = business.queue.shift();
        business.products[finished.productKey] = (business.products[finished.productKey] || 0) + 1;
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
    // Mountains with snow caps along the northern & western horizon
    const extraRows = Math.max(0, Math.ceil(state.plots.length / 12) - 2);
    const terrainExpansion = extraRows * 3.5;
    const peaks = [
      [-42, -30, 14, 15], [-26, -33, 16, 18], [-8, -35, 18, 20],
      [12, -34, 15, 17], [32, -32, 16, 19], [48, -28, 14, 16],
      [-48, -10, 13, 14], [-50, 10, 14, 15]
    ];
    setMaterial(MAT.mountain);
    peaks.forEach(([mx, mz, w, h], index) => {
      drawMesh(meshes.mountains[index % 3], mx, -0.3, mz - terrainExpansion, w * 1.35, h * 0.95, w * 1.2, [0.5, 0.52, 0.55], index * 1.3);
    });
    // Cordillera lejana para dar profundidad
    for (let i = 0; i < 9; i += 1) {
      drawMesh(meshes.mountains[(i + 1) % 3], -96 + i * 24, -0.3, -66 - terrainExpansion - (i % 2) * 9, 38, 19 + (i % 3) * 5, 28, [0.48, 0.52, 0.58], i * 2.1);
    }

    // Río animado con orillas de arena, desde la cascada hasta el mar
    const seaZ = 29 + terrainExpansion;
    const riverStart = -34 - terrainExpansion;
    const riverEnd = seaZ - 1.6;
    const riverCenter = (riverStart + riverEnd) / 2;
    setMaterial(MAT.dirt);
    drawBox(-11, -0.13, riverCenter, 4.1, 0.08, riverEnd - riverStart, [0.8, 0.72, 0.5]);
    drawBox(0, -0.16, seaZ - 2.2, 520, 0.08, 2.4, [0.88, 0.79, 0.56]);
    setMaterial(MAT.river);
    drawBox(-11, -0.1, riverCenter, 3.2, 0.08, riverEnd - riverStart, [0.16, 0.54, 0.8]);
    // Cascada escalonada apoyada en la ladera
    const waterfallZ = -24.8 - terrainExpansion;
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

    // Red Suspension Bridge (Township iconic red bridge!) at z = 0 over river x = -11
    drawBox(-11, 0.08, 0, 5.2, 0.18, 3.2, [0.68, 0.52, 0.34]);
    [-12.8, -9.2].forEach(bx => {
      drawBox(bx, 1.55, -1.45, 0.28, 3.1, 0.28, [0.82, 0.18, 0.16]);
      drawBox(bx, 1.55, 1.45, 0.28, 3.1, 0.28, [0.82, 0.18, 0.16]);
      drawBox(bx, 2.75, 0, 0.22, 0.22, 3.0, [0.82, 0.18, 0.16]);
    });
    drawBox(-11, 1.95, -1.45, 4.6, 0.12, 0.12, [0.86, 0.22, 0.18]);
    drawBox(-11, 1.95, 1.45, 4.6, 0.12, 0.12, [0.86, 0.22, 0.18]);
    // Secondary wooden bridges
    [-12, 12].forEach(bz => {
      drawBox(-11, 0.04, bz, 4.4, 0.14, 2.8, [0.64, 0.44, 0.24]);
      drawBox(-11, 0.38, bz - 1.35, 4.4, 0.12, 0.14, [0.52, 0.34, 0.18]);
      drawBox(-11, 0.38, bz + 1.35, 4.4, 0.12, 0.14, [0.52, 0.34, 0.18]);
    });

    // Animated Red & Blue Pickup Trucks driving along the main avenue
    const truckT = ((now / 140) % 56) - 28;
    const redX = -4 + Math.abs(truckT) * 0.82;
    const redDir = truckT >= 0 ? 1 : -1;
    drawPickupTruck(redX, -0.75, [0.88, 0.22, 0.18], [0.96, 0.78, 0.18], redDir);
    const blueT = (((now / 165) + 28) % 56) - 28;
    const blueX = -2 + Math.abs(blueT) * 0.78;
    drawPickupTruck(blueX, 0.75, [0.18, 0.48, 0.88], [0.96, 0.52, 0.14], blueT >= 0 ? -1 : 1);

    // Southern Sea Harbor with wooden pier & 3 colorful sailboats (Green, Orange, Purple!)
    setMaterial(MAT.sea);
    drawBox(0, -0.14, seaZ + 98, 520, 0.12, 200, [0.1, 0.47, 0.76]);
    setMaterial(MAT.plain);
    drawBox(18, 0.06, seaZ - 1.2, 16, 0.22, 3.2, [0.64, 0.45, 0.26]);
    drawBox(18, 0.06, seaZ + 1.8, 6.5, 0.22, 3.6, [0.64, 0.45, 0.26]);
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
    drawBaked("landscape-trees", 0, 0, () => {
    [[-16, -16, 1.15], [-34, -14, 1.25], [-36, 4, 1.2], [16, -15, 1.1], [36, -15, 1.2], [38, 15, 1.15]].forEach(([px, pz, ps]) => drawPineTree(px, pz, ps));
    [[15.5, -6, 1.0], [15.5, 6, 1.05], [22.5, 14, 1.0]].forEach(([cx, cz, cs]) => drawCherryTree(cx, cz, cs));
    });
    [-10, -3, 4, 11].forEach(lz => {
      drawBox(22.6, 0.95, lz, 0.12, 1.9, 0.12, [0.22, 0.25, 0.28]);
      setMaterial(MAT.glow);
      drawSphere(22.6, 1.98, lz, 0.34, 0.34, 0.34, [0.99, 0.92, 0.56]);
      setMaterial(MAT.plain);
    });
    // Tiny animated wooden boat on the river
    const boatZ = 5.5 + Math.sin(now / 1800) * 3.2;
    drawBox(-11, 0.16, boatZ, 0.9, 0.26, 1.9, [0.62, 0.38, 0.2]);
    drawCone(-11, 0.85, boatZ, 0.12, 1.1, 0.9, [0.98, 0.98, 0.95]);

    Object.entries(meshes.scenery).forEach(([group, layers]) => {
      const offsetZ = group === "north" ? -terrainExpansion : 0;
      layers.forEach(layer => drawMesh(layer.mesh, 0, 0, offsetZ, 1, 1, 1, layer.color));
    });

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
      const cz = -34 - (c % 3) * 9 - terrainExpansion;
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
      drawBox(-14.3, -0.12, 17, 2.4, 0.08, 6.0, [0.46, 0.74, 0.38]);
      drawBox(-7.2, -0.12, 17, 3.4, 0.08, 6.0, [0.46, 0.74, 0.38]);
      setMaterial(MAT.plain);
      drawBuildingShell(-7.2, 17, 2.2, 1.5, 2.2, [0.97, 0.93, 0.85], [0.84, 0.36, 0.46], 1.0);
      drawDoor(-8.32, 17, [0.36, 0.5, 0.62]);
      drawWindow(-7.2, 0.9, 18.12, 0.8, 0.6, "south");
      drawFlowerBox(-7.2, 0.46, 18.26, 0.9, "south");
    } else {
      drawConstructionSite(-7.2, 17, 5.2, 4.6);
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
      drawBox(26, -0.06, 18, 12, 0.08, 8.5, [0.76, 0.74, 0.68]);
      drawSphere(26, 0.45, 18, 3.2, 0.7, 3.2, [0.68, 0.7, 0.74]);
      const jet = 1.0 + Math.sin(now / 180) * 0.28;
      drawSphere(26, 1.1 + jet * 0.3, 18, 1.2, jet, 1.2, [0.35, 0.78, 0.98]);
    } else {
      drawConstructionSite(26, 18, 7.5, 5.5);
    }
  }

  function drawConstructedBuildings(now) {
    ["library", "burger", "hotel", "helipad"].forEach(key => {
      if (!state.buildings[key]) {
        const b = TOWN_BUILDINGS[key];
        drawConstructionSite(b.x, b.z, 4.6, 4.2);
      }
    });
    if (state.buildings.library) {
      const b = TOWN_BUILDINGS.library;
      drawBuildingShell(b.x, b.z, 4.2, 2.5, 3.6, [0.9, 0.84, 0.72], [0.32, 0.44, 0.62], 1.2, meshes.hipRoof, false);
      drawDoor(b.x - 2.12, b.z, [0.38, 0.24, 0.14], 1.35);
      [-1.45, -0.6, 0.6, 1.45].forEach(dz => drawMesh(meshes.cylinder, b.x - 2.42, 1.2, b.z + dz, 0.24, 2.3, 0.24, [0.98, 0.97, 0.93]));
      drawBox(b.x - 2.4, 2.4, b.z, 0.6, 0.24, 3.5, [0.98, 0.97, 0.93]);
      drawBox(b.x - 2.5, 0.06, b.z, 0.9, 0.18, 3.5, [0.8, 0.78, 0.74]);
      [-1.3, 0, 1.3].forEach(dx => drawWindow(b.x + dx, 1.35, b.z + 1.82, 0.7, 1.2, "south"));
      drawSign("library", b.x, 3.1, b.z + 1.98, 1.6, -0.16);
    }
    if (state.buildings.burger) {
      const b = TOWN_BUILDINGS.burger;
      drawBuildingShell(b.x, b.z, 4.0, 1.9, 3.2, [0.98, 0.88, 0.55], [0.86, 0.24, 0.18], 0.7, meshes.hipRoof, false);
      drawDoor(b.x - 2.02, b.z, [0.72, 0.2, 0.16]);
      drawAwning(b.x - 2.32, 1.62, b.z, 3.0, [0.88, 0.24, 0.18]);
      [-1.05, 1.05].forEach(dx => drawWindow(b.x + dx, 1.05, b.z + 1.62, 1.1, 0.8, "south"));
      drawSign("burger", b.x, 2.5, b.z + 1.98, 1.55, -0.16);
      // Hamburguesa gigante en el tejado
      drawMesh(meshes.cylinder, b.x, 2.85, b.z, 1.7, 0.3, 1.7, [0.9, 0.62, 0.3]);
      drawMesh(meshes.cylinder, b.x, 3.06, b.z, 1.9, 0.12, 1.9, [0.42, 0.74, 0.3]);
      drawMesh(meshes.cylinder, b.x, 3.22, b.z, 1.75, 0.22, 1.75, [0.42, 0.24, 0.15]);
      drawBox(b.x, 3.36, b.z, 1.45, 0.07, 1.45, [0.99, 0.78, 0.22], 0.6);
      drawSphere(b.x, 3.42, b.z, 1.85, 1.1, 1.85, [0.92, 0.64, 0.3]);
      drawShopkeeper(b.x - 2.3, b.z + 0.55, [0.9, 0.22, 0.18], [0.98, 0.82, 0.2], now, 2.1);
    }
    if (state.buildings.hotel) {
      const b = TOWN_BUILDINGS.hotel;
      drawBuildingShell(b.x, b.z, 4.2, 3.6, 3.6, [0.97, 0.92, 0.82], [0.2, 0.5, 0.48], 1.2);
      drawDoor(b.x - 2.12, b.z, [0.2, 0.42, 0.42], 1.35);
      drawAwning(b.x - 2.4, 1.75, b.z, 1.6, [0.2, 0.5, 0.48]);
      [1.0, 2.7].forEach(y => [-1.35, 0, 1.35].forEach(dx => {
        drawWindow(b.x + dx, y, b.z + 1.82, 0.7, 0.9, "south");
        if (y > 2) drawFlowerBox(b.x + dx, y - 0.62, b.z + 1.98, 0.8, "south");
      }));
      [-1.2, 0, 1.2].forEach(dz => drawWindow(b.x - 2.12, 2.7, b.z + dz, 0.62, 0.9, "west"));
      drawBox(b.x, 1.86, b.z, 4.28, 0.1, 3.68, [0.98, 0.97, 0.93]);
      drawSign("hotel", b.x, 4.35, b.z + 1.98, 1.6, -0.16);
      drawShopkeeper(b.x - 2.4, b.z + 0.65, [0.18, 0.42, 0.52], [0.95, 0.8, 0.28], now, 3.6);
    }
    if (state.buildings.helipad) {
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
      drawShopkeeper(b.x - 2.5, b.z + 0.8, [0.22, 0.38, 0.62], [0.95, 0.8, 0.2], now, 5.0);
    }
  }

  function drawHouses() {
    const visibleHouses = Math.min(16, Math.max(1, state.township.houses));
    const roofColors = [[0.78, 0.28, 0.24], [0.26, 0.48, 0.72], [0.85, 0.56, 0.2], [0.34, 0.62, 0.42]];
    drawBaked(`houses-${visibleHouses}-${nightLights}`, 0, 0, () => {
    for (let i = 0; i < visibleHouses; i += 1) {
      const col = Math.floor(i / 4);
      const row = i % 4;
      const hx = 40 + col * 4.8;
      const hz = -10.5 + row * 7.0;
      const walls = [[0.97, 0.93, 0.84], [0.88, 0.93, 0.97], [0.98, 0.88, 0.78], [0.9, 0.95, 0.86]];
      drawBuildingShell(hx, hz, 2.8, 1.6, 2.6, walls[i % walls.length], roofColors[i % roofColors.length], 1.25, i % 2 ? meshes.hipRoof : meshes.gableRoof);
      drawDoor(hx - 1.42, hz, roofColors[(i + 1) % roofColors.length]);
      drawWindow(hx, 0.92, hz + 1.32, 0.9, 0.66, "south");
      drawFlowerBox(hx, 0.44, hz + 1.46, 1.0, "south");
      drawSphere(hx - 1.2, 0.18, hz + 1.55, 0.7, 0.55, 0.6, [0.28, 0.62, 0.28]);
    }
    });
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
    const focusX = (aerialView ? 6 : player.x * 0.55 + 2) + camPanX;
    const focusZ = (aerialView ? 0 : player.z * 0.55) + camPanZ;
    const eyeY = (aerialView ? 48 : 28) * cameraZoom;
    const horizontalOffset = aerialView ? [0, 24] : [6, 32];
    const yawCos = Math.cos(cameraYaw);
    const yawSin = Math.sin(cameraYaw);
    const eyeX = focusX + horizontalOffset[0] * yawCos - horizontalOffset[1] * yawSin;
    const eyeZ = focusZ + horizontalOffset[0] * yawSin + horizontalOffset[1] * yawCos;
    nightLights = effectiveMode === "night";
    monitorFrameRate(now);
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

    const extraRows = Math.max(0, Math.ceil(state.plots.length / 12) - 2);
    const zoneDepth = 8.2 + extraRows * 3.5;
    const zoneCenterZ = 9.25 + extraRows * 1.75;
    setMaterial(MAT.grass);
    drawBox(0, -0.38, 0, 520, 0.5, 520, [0.39, 0.68, 0.31]);
    drawBox(-26, -0.12, 0, 26, 0.05, 34, [0.36, 0.64, 0.27]);
    drawBox(3.75, -0.12, -zoneCenterZ, 22, 0.05, zoneDepth, [0.44, 0.65, 0.28]);
    drawBox(3.75, -0.12, zoneCenterZ, 22, 0.05, zoneDepth, [0.47, 0.73, 0.39]);
    setMaterial(MAT.dirt);
    drawBox(26, -0.12, 0, 12, 0.05, 30, [0.66, 0.64, 0.58]);
    drawBox(3, -0.09, 0, 44, 0.08, 2.6, [0.79, 0.68, 0.45]);
    drawBox(-14, -0.09, 0, 2.0, 0.08, 30, [0.79, 0.68, 0.45]);
    drawBox(21.5, -0.09, 0, 2.4, 0.08, 30, [0.74, 0.67, 0.54]);
    drawBox(COW_PEN.x + 3.5, -0.08, COW_PEN.z, 7.0, 0.08, 1.4, [0.79, 0.68, 0.45]);
    drawBox(SHEEP_PEN.x + 3.5, -0.08, SHEEP_PEN.z, 7.0, 0.08, 1.4, [0.79, 0.68, 0.45]);
    setMaterial(MAT.plain);
    drawBaked(`farm-trees-${Boolean(shadow)}`, 0, 0, () => [
      [-32, -18, 1.0], [-32, 18, 1.0], [-15, -21, 0.9], [-15.5, 19, 0.9],
      [16, 17, 0.9], [16, -17, 0.9], [33, -16, 1.0], [33, 16, 1.0]
    ].forEach(([x, z, size]) => drawTree(x, z, size)));
    drawMarket(now);
    drawCoop(now);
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
    ["burger", "hotel", "helipad"].forEach(key => {
      if (!state.buildings[key]) return;
      const b = TOWN_BUILDINGS[key];
      drawPad(b.x - 2.6, b.z, canFulfillComanda(key));
    });
    const coopLayout = getCoopLayout();
    drawPad(coopLayout.x, coopLayout.front + 0.45, state.eggs > 0);
    drawPad(COW_PEN.x, COW_PEN.z + 2.4, state.milk > 0);
    drawPad(SHEEP_PEN.x, SHEEP_PEN.z + 2.4, state.wool > 0);
    drawPad(18, 2.0, inventoryCount() > 0);
    Object.entries(CITY_SHOPS).forEach(([kind, shop]) => {
      const hasSupply = BUSINESS_SUPPLIES[kind].some(k => (state.inventory[k] || 0) > 0);
      drawPad(shop.x - 2.6, shop.z, hasSupply);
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
    drawTractor();
    drawPlayer(now, moving);
    updateZoneSigns(viewProjection, Date.now());
  }

  function availableShopRecipes(kind) {
    const pool = SHOP_RECIPES[kind] || [];
    return pool.filter(recipe => state.township.level >= (recipe.unlockLevel || 1));
  }

  function ensureActiveShopRecipes() {
    Object.keys(SHOP_RECIPES).forEach(kind => {
      const pool = availableShopRecipes(kind);
      const active = activeShopComandas[kind];
      const matched = pool.find(recipe =>
        recipe.name === active?.name &&
        JSON.stringify(recipe.items) === JSON.stringify(active?.items)
      );
      activeShopComandas[kind] = matched || pool[0] || SHOP_RECIPES[kind][0];
    });
  }

  const activeShopComandas = Object.fromEntries(
    Object.keys(SHOP_RECIPES).map(kind => [kind, availableShopRecipes(kind)[0] || SHOP_RECIPES[kind][0]])
  );

  function selectShopRecipe(kind, recipe) {
    if (!SHOP_RECIPES[kind] || !availableShopRecipes(kind).includes(recipe)) return;
    activeShopComandas[kind] = recipe;
    updateHud();
    if (openPopoverZoneId === kind) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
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
      const activeRecipe = activeShopComandas[kind];
      const productKey = productionProductKey(kind, activeRecipe);
      const productCount = business.products[productKey] || 0;
      const card = document.createElement("article");
      card.className = "business-production-card";
      card.dataset.shopKind = kind;

      const heading = document.createElement("div");
      heading.className = "business-production-heading";
      const title = document.createElement("strong");
      title.textContent = `${shopMeta.icon} ${shopMeta.name}`;
      const status = document.createElement("span");
      status.textContent = productCount > 0
        ? `Producto terminado guardado aquí: ${productCount}`
        : "El producto terminado se guardará aquí";
      heading.append(title, status);

      const recipeChoices = document.createElement("div");
      recipeChoices.className = "recipe-choice-list";
      SHOP_RECIPES[kind].forEach(recipe => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `recipe-choice${recipe === activeRecipe ? " active" : ""}`;
        const available = availableShopRecipes(kind).includes(recipe);
        const unlockLevel = recipe.unlockLevel || 1;
        button.textContent = available ? recipe.name : `🔒 ${recipe.name} (Nv.${unlockLevel})`;
        button.disabled = !available || recipe === activeRecipe;
        button.addEventListener("click", () => selectShopRecipe(kind, recipe));
        recipeChoices.appendChild(button);
      });

      const ingredients = document.createElement("div");
      ingredients.className = "production-ingredients";
      Object.entries(activeRecipe.items).forEach(([key, qty]) => {
        const chip = document.createElement("span");
        const have = haveForRecipeKey(key);
        chip.className = have >= qty ? "ready" : "missing";
        chip.textContent = `${key === "cow" ? "🐄" : RESOURCE_ICONS[key]} ${have}/${qty}`;
        ingredients.appendChild(chip);
      });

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
      const startButton = document.createElement("button");
      startButton.type = "button";
      startButton.className = "production-button";
      startButton.textContent = business.queue.length >= 3
        ? "Cola llena"
        : business.queue.length > 0
          ? "🏭 Fabricar otro producto"
          : "🏭 Fabricar producto";
      startButton.disabled = !canStartProduction(kind);
      startButton.addEventListener("click", () => startShopProduction(kind, startButton));
      const deliverButton = document.createElement("button");
      deliverButton.type = "button";
      deliverButton.className = "production-button deliver";
      deliverButton.textContent = productCount > 0
        ? `✅ Usar producto de esta tienda (${euro(comandaReward(activeRecipe, kind))})`
        : "Producto terminado aún no disponible";
      deliverButton.disabled = !canFulfillComanda(kind);
      deliverButton.addEventListener("click", () => fulfillShopComanda(kind));
      actions.append(startButton, deliverButton);

      card.append(heading, recipeChoices, ingredients, queue, actions);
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
    if (openPopoverZoneId && SHOP_RECIPES[openPopoverZoneId] && elements.zonePopoverBody) {
      const queue = state.businesses[openPopoverZoneId]?.queue || [];
      elements.zonePopoverBody.querySelectorAll("[data-popover-queue-index]").forEach(el => {
        const index = Number(el.dataset.popoverQueueIndex);
        const item = queue[index];
        if (!item) return;
        const secs = item.remainingMs > 0 ? `${Math.ceil(item.remainingMs / 1000)}s` : "Listo";
        el.textContent = `⏳ ${index + 1}. ${item.name} · ${secs}`;
      });
    }
  }

  function refreshShopZoneSignBubbles() {
    Object.keys(SHOP_RECIPES).forEach(kind => {
      const btn = zoneSignButtons[kind];
      if (!btn) return;
      const html = shopNeedBubbleHtml(kind);
      if (btn.innerHTML !== html) btn.innerHTML = html;
      btn.classList.toggle("ready-craft", canFulfillComanda(kind));
    });
    const marketBtn = zoneSignButtons.market;
    if (marketBtn) {
      const invTotal = inventoryCount();
      const marketHtml = `💰${invTotal > 0 ? `<span class="ts-count-pill">${invTotal}</span>` : ""}`;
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

  function canFulfillComanda(kind) {
    const recipe = activeShopComandas[kind];
    if (!recipe) return false;
    const productKey = productionProductKey(kind, recipe);
    return (state.businesses[kind].products[productKey] || 0) > 0;
  }

  function productionProductKey(kind, recipe) {
    if (kind === "bakery") return recipe.name.includes("Tarta") ? "tartas" : "pan";
    if (kind === "restaurant") return "platos";
    if (kind === "clothing") return "ropa";
    if (kind === "florist") return "ramos";
    if (kind === "burger" || kind === "hotel" || kind === "helipad") return "platos";
    return "";
  }

  function canStartProduction(kind) {
    const recipe = activeShopComandas[kind];
    if (!recipe || state.businesses[kind].queue.length >= 3) return false;
    return Object.entries(recipe.items).every(([key, qty]) => haveForRecipeKey(key) >= qty);
  }

  function startShopProduction(kind, triggerElement = null) {
    const recipe = activeShopComandas[kind];
    if (!recipe || !canStartProduction(kind)) return false;
    const deductedParts = [];
    Object.entries(recipe.items).forEach(([key, qty]) => {
      if (key === "cow") {
        state.cows = Math.max(0, state.cows - qty);
        for (let i = 0; i < qty; i += 1) state.cowTimers.pop();
        deductedParts.push(`-${qty} 🐄`);
      } else {
        state.inventory[key] = Math.max(0, (state.inventory[key] || 0) - qty);
        deductedParts.push(`-${qty} ${RESOURCE_ICONS[key] || ""}`);
      }
    });
    const durationMs = BUSINESS_PRODUCTION_MS[kind];
    state.businesses[kind].queue.push({
      name: recipe.name,
      productKey: productionProductKey(kind, recipe),
      remainingMs: durationMs,
      durationMs
    });
    const shopName = CITY_SHOPS[kind] ? CITY_SHOPS[kind].name : TOWN_BUILDINGS[kind].name;
    const deductText = deductedParts.join(" ");
    announce(`➕ "${recipe.name}" añadido a la cola de ${shopName} (${deductText}).`);
    updateHud();
    updateInteractionUI();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    flashDeductElement(elements.barnPill);
    flashDeductElement(elements.inventoryBreakdown);
    const updatedCard = elements.businessProductionList
      ? elements.businessProductionList.querySelector(`[data-shop-kind="${kind}"]`)
      : null;
    if (updatedCard) {
      flashDeductElement(updatedCard.querySelector(".production-ingredients"));
    }
    if (openPopoverZoneId && elements.zonePopoverBody && !elements.zonePopover.hidden) {
      elements.zonePopoverBody.querySelectorAll(".recipe-item:not(.queue)").forEach(row => {
        flashDeductElement(row);
      });
    }
    if (deductText) {
      showFloating(deductText, elements.barnPill || elements.inventoryTotal, "deduct");
      const visualAnchor = (triggerElement && triggerElement.isConnected)
        ? triggerElement
        : (updatedCard || (openPopoverZoneId === kind && elements.zonePopover && !elements.zonePopover.hidden ? elements.zonePopover : null));
      if (visualAnchor) {
        showFloating(deductText, visualAnchor, "deduct");
      }
      const shopPin = zoneSignButtons[kind];
      if (shopPin && !shopPin.hidden && shopPin.style.left && shopPin.style.top) {
        spawnHarvestFx(parseFloat(shopPin.style.left), parseFloat(shopPin.style.top), deductText);
      }
    }
    saveGame();
    return true;
  }

  function fulfillShopComanda(kind) {
    const recipe = activeShopComandas[kind];
    if (!recipe || !canFulfillComanda(kind)) return;
    const productKey = productionProductKey(kind, recipe);
    state.businesses[kind].products[productKey] -= 1;
    const reward = comandaReward(recipe, kind);
    earnMoney(reward);
    if (kind === "bakery") state.businesses.bakery.sold[productKey] += 1;
    else if (state.businesses[kind]) state.businesses[kind].sold += 1;
    const pool = availableShopRecipes(kind);
    const next = pool[Math.floor(Math.random() * pool.length)];
    activeShopComandas[kind] = next;
    const shopLabel = CITY_SHOPS[kind] ? CITY_SHOPS[kind].name : (TOWN_BUILDINGS[kind] ? TOWN_BUILDINGS[kind].name : kind);
    bumpMission("comandas", 1);
    announce(`¡Comanda "${recipe.name}" completada en ${shopLabel}! Ganaste ${euro(reward)}.`);
    updateHud();
    updateInteractionUI();
    if (openPopoverZoneId) renderZonePopover();
    refreshShopZoneSignBubbles();
    saveGame();
  }

  let openPopoverZoneId = null;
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
    const id = openPopoverZoneId;
    const now = Date.now();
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
        addLine("Esta parcela ya está plantada. ¡Espera unos segundos a que crezca!");
      } else {
        addLine("Elige qué quieres plantar en esta parcela:");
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
          btn.textContent = unlocked ? `${c.icon} ${c.name} (${c.cost}€)` : `🔒 ${c.name} (Nv.${c.unlockLevel})`;
          btn.disabled = !unlocked || state.money < c.cost;
          btn.addEventListener("click", () => {
            if (plot.crop || state.money < c.cost) return;
            selectedSeed = seedKey;
            selectSeed(seedKey);
            state.money -= c.cost;
            const rainMult = activeEvent && activeEvent.kind === "rain" ? 2 : 1;
            const ingotMult = 1 + state.township.ingots * 0.15;
            plot.crop = {
              type: seedKey,
              plantedAt: Date.now(),
              growMs: c.growMs / ((state.watering ? 2 : 1) * rainMult * ingotMult)
            };
            announce(`Plantaste ${c.name.toLowerCase()}. Espera unos segundos para recogerlo.`);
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

    if (id === "coop") {
      elements.zonePopoverTitle.textContent = "🐔 Gallinero";
      addLine(`🥚 ${state.eggs} huevos listos · hasta ${ANIMAL_PICKUP_LIMITS.eggs} por recogida`, state.eggs > 0);
      addBtn("🧺 Recoger huevos", state.eggs === 0, () => { handleZoneSignAction("coop"); renderZonePopover(); });
    } else if (id === "cows") {
      elements.zonePopoverTitle.textContent = "🐄 Establo de vacas";
      addLine(`🥛 ${state.milk} L listos · hasta ${ANIMAL_PICKUP_LIMITS.milk} L por recogida`, state.milk > 0);
      addBtn("🧺 Recoger leche", state.milk === 0, () => { handleZoneSignAction("cows"); renderZonePopover(); });
    } else if (id === "sheep") {
      elements.zonePopoverTitle.textContent = "🐑 Pradera de ovejas";
      addLine(`🧶 ${state.wool} vellones listos · hasta ${ANIMAL_PICKUP_LIMITS.wool} por recogida`, state.wool > 0);
      addBtn("🧺 Recoger lana", state.wool === 0, () => { handleZoneSignAction("sheep"); renderZonePopover(); });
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
      const invTotal = inventoryCount();
      elements.zonePopoverTitle.textContent = "💰 Puesto de venta";
      addLine(`🧺 Productos en mochila: ${invTotal}`, invTotal > 0);
      addBtn("💰 Vender todo", invTotal === 0, () => { handleZoneSignAction("market"); renderZonePopover(); });
    } else if (SHOP_RECIPES[id]) {
      const shop = CITY_SHOPS[id] || TOWN_BUILDINGS[id];
      const business = state.businesses[id];
      const recipe = activeShopComandas[id];
      const productKey = productionProductKey(id, recipe);
      const productCount = business?.products[productKey] || 0;
      const queue = business?.queue || [];
      const reward = comandaReward(recipe, id);
      const productReady = canFulfillComanda(id);
      const canStart = canStartProduction(id);
      const iconMap = { florist: "💐", restaurant: "🍲", bakery: "🥖", clothing: "🧵", burger: "🍔", hotel: "🏨", helipad: "🚁" };
      elements.zonePopoverTitle.textContent = `${iconMap[id] || "🏪"} ${shop.name[0].toUpperCase() + shop.name.slice(1)}`;
      if (SHOP_RECIPES[id].length > 1) {
        const choices = document.createElement("div");
        choices.className = "recipe-choice-list";
        const availablePool = availableShopRecipes(id);
        SHOP_RECIPES[id].forEach(candidate => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `recipe-choice${candidate === recipe ? " active" : ""}`;
          const unlocked = availablePool.includes(candidate);
          btn.textContent = unlocked ? candidate.name : `🔒 ${candidate.name} (Nv.${candidate.unlockLevel || 1})`;
          btn.disabled = !unlocked || candidate === recipe;
          btn.addEventListener("click", () => selectShopRecipe(id, candidate));
          choices.appendChild(btn);
        });
        elements.zonePopoverBody.appendChild(choices);
      }
      addLine(productReady
        ? `✅ Producto listo (${productCount}) para entregar "${recipe.name}" (${euro(reward)}).`
        : `📋 Ingredientes para "${recipe.name}" (${euro(reward)}):`, productReady);
      Object.entries(recipe.items).forEach(([key, qty]) => {
        const have = haveForRecipeKey(key);
        const missing = Math.max(0, qty - have);
        const icon = key === "cow" ? "🐄" : RESOURCE_ICONS[key];
        const label = key === "cow" ? (qty === 1 ? "vaca" : "vacas") : RESOURCE_NAMES[key];
        addLine(missing > 0
          ? `${icon} ${label}: tienes ${have}/${qty} (faltan ${missing})`
          : `${icon} ${label}: ${have}/${qty} ✓`, have >= qty);
      });
      if (queue.length > 0) {
        queue.forEach((item, idx) => {
          const row = document.createElement("div");
          row.className = "recipe-item queue";
          row.dataset.popoverQueueIndex = String(idx);
          const secs = item.remainingMs > 0 ? `${Math.ceil(item.remainingMs / 1000)}s` : "Listo";
          row.textContent = `⏳ ${idx + 1}. ${item.name} · ${secs}`;
          elements.zonePopoverBody.appendChild(row);
        });
      }
      const makeLabel = queue.length >= 3
        ? "Cola llena (3/3)"
        : queue.length > 0
          ? "🏭 Fabricar otro producto"
          : "🏭 Fabricar producto";
      if (productReady) {
        addBtn(`✅ Usar producto de esta tienda (${euro(reward)})`, false, () => fulfillShopComanda(id));
        addBtn(makeLabel, !canStart, () => startShopProduction(id, elements.zonePopover), "action-button secondary-action");
      } else {
        addBtn(makeLabel, !canStart, () => startShopProduction(id, elements.zonePopover));
      }
    }
  }

  const zoneSignButtons = {};
  function handleZoneSignAction(id) {
    const now = Date.now();
    if (id === "coop" && state.eggs > 0) {
      const stored = collectAnimalProduct("eggs", "eggs");
      if (stored > 0) {
        announce(`Guardaste ${stored} huevos; quedan ${state.eggs} en el gallinero.`);
      }
    } else if (id === "cows" && state.milk > 0) {
      const stored = collectAnimalProduct("milk", "leche");
      if (stored > 0) {
        announce(`Guardaste ${stored} L de leche; quedan ${state.milk} L en el establo.`);
      }
    } else if (id === "sheep" && state.wool > 0) {
      const stored = collectAnimalProduct("wool", "lana");
      if (stored > 0) {
        announce(`Guardaste ${stored} vellones; quedan ${state.wool} en la pradera.`);
      }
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
    } else if (id === "market") {
      sellAtMarket();
      return;
    } else if (SHOP_RECIPES[id]) {
      if (canFulfillComanda(id)) fulfillShopComanda(id);
      return;
    }
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  const SICKLE_SVG = `<svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M23 6C14.5 5.2 7.5 10.5 7.5 17.5C10.8 13.4 16.5 11.4 21.2 13.8L19.5 17.2L24.2 19.6L26 15.8C27.2 11.4 26 7.4 23 6Z" fill="#cbd5e1" stroke="#475569" stroke-width="2" stroke-linejoin="round"/><rect x="19" y="18.2" width="4.4" height="9.2" rx="2" transform="rotate(-28 19 18.2)" fill="#b45309" stroke="#78350f" stroke-width="1.6"/></svg>`;

  function spawnHarvestFx(sxPct, syPct, text) {
    const layer = document.getElementById("fx-layer");
    if (!layer) return;
    const el = document.createElement("div");
    el.className = "harvest-fx";
    el.style.left = `${sxPct}%`;
    el.style.top = `${syPct}%`;
    el.textContent = text;
    layer.appendChild(el);
    window.setTimeout(() => el.remove(), 900);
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
      btn.innerHTML = `<span>${crop.icon}</span><span>${crop.cost}€</span>`;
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
    const rainMult = activeEvent && activeEvent.kind === "rain" ? 2 : 1;
    const ingotMult = 1 + state.township.ingots * 0.15;
    plot.crop = {
      type: selectedSeed,
      plantedAt: Date.now(),
      growMs: crop.growMs / ((state.watering ? 2 : 1) * rainMult * ingotMult)
    };
    spawnHarvestFx(sx, sy, `${crop.icon} -${crop.cost}€`);
    updateHud();
    updateInteractionUI();
    saveGame();
  }

  function shopNeedBubbleHtml(kind) {
    const recipe = activeShopComandas[kind];
    if (!recipe) return "";
    const business = state.businesses[kind];
    const productKey = productionProductKey(kind, recipe);
    const readyCount = business?.products[productKey] || 0;
    const queueCount = business?.queue?.length || 0;
    const chips = Object.entries(recipe.items).map(([key, qty]) => {
      const have = haveForRecipeKey(key);
      const ok = have >= qty;
      const icon = key === "cow" ? "🐄" : RESOURCE_ICONS[key];
      return `<span class="ts-need-chip ${ok ? "ok" : "missing"}">${icon}${have}/${qty}</span>`;
    });
    if (queueCount > 0) chips.push(`<span class="ts-need-chip queue">⏳${queueCount}</span>`);
    if (readyCount > 0) chips.push(`<span class="ts-need-chip done">✅${readyCount}</span>`);
    return chips.join("");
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
      { id: "coop", x: coop.x, y: 3.0, z: coop.z, cls: "ts-bubble round-pin", html: `🥚${state.eggs > 0 ? `<span class="ts-count-pill">${state.eggs}</span>` : ""}`, show: state.hens > 0, ready: state.eggs > 0, sx: 50, sy: 50, onClick: (sx, sy) => { if (state.eggs > 0) { const n = state.eggs; handleZoneSignAction("coop"); spawnHarvestFx(sx, sy, `+${n} 🥚`); } else { openPopoverZoneId = "coop"; elements.zonePopover.hidden = false; renderZonePopover(); } } },
      { id: "cows", x: COW_PEN.x + 1.15, y: 3.1, z: COW_PEN.z - 2.3, cls: "ts-bubble round-pin", html: `🥛${state.milk > 0 ? `<span class="ts-count-pill">${state.milk}</span>` : ""}`, show: state.cows > 0, ready: state.milk > 0, onClick: (sx, sy) => { if (state.milk > 0) { const n = state.milk; handleZoneSignAction("cows"); spawnHarvestFx(sx, sy, `+${n} 🥛`); } else { openPopoverZoneId = "cows"; elements.zonePopover.hidden = false; renderZonePopover(); } } },
      { id: "sheep", x: SHEEP_PEN.x + 1.15, y: 2.6, z: SHEEP_PEN.z - 2.3, cls: "ts-bubble round-pin", html: `🧶${state.wool > 0 ? `<span class="ts-count-pill">${state.wool}</span>` : ""}`, show: state.sheep > 0, ready: state.wool > 0, onClick: (sx, sy) => { if (state.wool > 0) { const n = state.wool; handleZoneSignAction("sheep"); spawnHarvestFx(sx, sy, `+${n} 🧶`); } else { openPopoverZoneId = "sheep"; elements.zonePopover.hidden = false; renderZonePopover(); } } },
      { id: "market", x: 18, y: 3.2, z: 0, cls: `ts-bubble round-pin${invTotal > 0 ? " ready-craft" : ""}`, html: `💰${invTotal > 0 ? `<span class="ts-count-pill">${invTotal}</span>` : ""}`, show: true, ready: invTotal > 0, onClick: (sx, sy) => { if (invTotal > 0) { handleZoneSignAction("market"); spawnHarvestFx(sx, sy, "💰 ¡Vendido!"); } else { openPopoverZoneId = "market"; elements.zonePopover.hidden = false; renderZonePopover(); } } },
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
      const ready = canFulfillComanda(kind);
      defs.push({
        id: kind,
        x: s.x - 5,
        y: 0.2,
        z: s.z + 0.2,
        cls: `ts-bubble shop-need-pin${ready ? " ready-craft" : ""}`,
        html: shopNeedBubbleHtml(kind),
        show: true,
        ready,
        onClick: (sx, sy) => {
          if (canFulfillComanda(kind)) {
            const r = comandaReward(activeShopComandas[kind], kind);
            fulfillShopComanda(kind);
            spawnHarvestFx(sx, sy, `💰 +${euro(r)}`);
          } else {
            openPopoverZoneId = kind;
            elements.zonePopover.hidden = false;
            renderZonePopover();
          }
        }
      });
    });

    ["burger", "hotel", "helipad"].forEach(kind => {
      if (!state.buildings[kind]) return;
      const b = TOWN_BUILDINGS[kind];
      const ready = canFulfillComanda(kind);
      defs.push({
        id: kind,
        x: b.x + 5,
        y: 0.4,
        z: b.z + 0.4,
        cls: `ts-bubble shop-need-pin${ready ? " ready-craft" : ""}`,
        html: shopNeedBubbleHtml(kind),
        show: true,
        ready,
        onClick: (sx, sy) => {
          if (canFulfillComanda(kind)) {
            const r = comandaReward(activeShopComandas[kind], kind);
            fulfillShopComanda(kind);
            spawnHarvestFx(sx, sy, `💰 +${euro(r)}`);
          } else {
            openPopoverZoneId = kind;
            elements.zonePopover.hidden = false;
            renderZonePopover();
          }
        }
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
    const maxZ = 28 + Math.max(0, Math.ceil(state.plots.length / 12) - 2) * 4;
    state.player.x = Math.max(-45, Math.min(45, state.player.x + worldDirX * stepDist));
    state.player.z = Math.max(-maxZ, Math.min(maxZ, state.player.z + worldDirZ * stepDist));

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

    state.henTimers.forEach((timer, index) => {
      state.henTimers[index] += elapsed;
      const produced = Math.floor(state.henTimers[index] / ANIMAL_PRODUCTION_MS.eggs);
      if (produced > 0) {
        state.henTimers[index] %= ANIMAL_PRODUCTION_MS.eggs;
        const newEggs = Math.min(produced, Math.max(0, ANIMAL_PICKUP_LIMITS.eggs - state.eggs));
        if (newEggs > 0) {
          state.eggs += newEggs;
          changed = true;
        }
      }
    });

    state.cowTimers.forEach((timer, index) => {
      state.cowTimers[index] += elapsed;
      const produced = Math.floor(state.cowTimers[index] / ANIMAL_PRODUCTION_MS.milk);
      if (produced > 0) {
        state.cowTimers[index] %= ANIMAL_PRODUCTION_MS.milk;
        const newMilk = Math.min(produced, Math.max(0, ANIMAL_PICKUP_LIMITS.milk - state.milk));
        if (newMilk > 0) {
          state.milk += newMilk;
          changed = true;
        }
      }
    });

    state.sheepTimers.forEach((timer, index) => {
      state.sheepTimers[index] += elapsed;
      const produced = Math.floor(state.sheepTimers[index] / ANIMAL_PRODUCTION_MS.wool);
      if (produced > 0) {
        state.sheepTimers[index] %= ANIMAL_PRODUCTION_MS.wool;
        const newWool = Math.min(produced, Math.max(0, ANIMAL_PICKUP_LIMITS.wool - state.wool));
        if (newWool > 0) {
          state.wool += newWool;
          changed = true;
        }
      }
    });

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
  }

  function gameLoop(timestamp) {
    const deltaSeconds = Math.min(0.05, Math.max(0, (timestamp - (gameLoop.lastFrame || timestamp)) / 1000));
    gameLoop.lastFrame = timestamp;
    const nowMs = Date.now();
    updateEvents(nowMs);
    autoInteractNearby(nowMs);
    const moving = updateMovement(deltaSeconds);
    const tractorMoving = updateTractor(deltaSeconds);
    updateTownVisitors(deltaSeconds);
    updateVisitors(deltaSeconds);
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
    if (pendingSaveData.activeShopComandas) {
      Object.entries(pendingSaveData.activeShopComandas).forEach(([k, rec]) => {
        const matched = SHOP_RECIPES[k] && SHOP_RECIPES[k].find(recipe =>
          rec && rec.name === recipe.name &&
          JSON.stringify(rec.items) === JSON.stringify(recipe.items)
        );
        if (matched) activeShopComandas[k] = matched;
      });
    }
    lastOrdersSig = "";
    lastMissionsSig = "";
    pendingSaveData = null;
  }

  function resetStateToFresh() {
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
    state.businesses = createBusinessState();
    state.businessTick = 0; state.businessElapsed = 0;
    state.watering = false;
    state.tractor = false; state.tractorVehicle = null;
    state.buildings = { library: false, burger: false, hotel: false, helipad: false };
    state.unlockedZones = { river: false, mountain: false, district: false };
    state.township = createTownshipState();
    state.missions = createMissionsState();
    state.lastTick = Date.now();
    Object.keys(SHOP_RECIPES).forEach(kind => {
      activeShopComandas[kind] = availableShopRecipes(kind)[0] || SHOP_RECIPES[kind][0];
    });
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
    if (authModal && !authModal.hidden) return;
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
    if (elements.cityLevel) elements.cityLevel.textContent = `Nv. ${ts.level} · ${ts.xp}/${ts.level * 120} XP`;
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
      state.money -= cost;
      state.township.houses += 1;
      addXp(25);
      updateHud();
      announce(`🏡 ¡Nueva vivienda construida! Población: ${state.township.houses * 10}.`);
      updateHud();
      saveGame();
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
  const soundToggleBtn = document.getElementById("sound-toggle");
  if (soundToggleBtn) {
    soundToggleBtn.addEventListener("click", () => {
      soundEnabled = !soundEnabled;
      soundToggleBtn.textContent = soundEnabled ? "🔊" : "🔇";
    });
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
      const barnCap = state.township.barnCapacity || 150;
      const steps = Math.max(1, Math.floor((barnCap - 150) / 30) + 1);
      const barnMats = { bricks: 1 + steps, glass: 1 + steps, tools: 2 + steps };
      if (!hasMaterials(barnMats)) return;
      spendMaterials(barnMats);
      state.township.barnCapacity = barnCap + 30;
      playSfx("levelup");
      addXp(50);
      announce(`🏠 ¡Granero ampliado a ${state.township.barnCapacity} espacios!`);
      updateHud();
      saveGame();
    });
  }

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
      if (activePointers.size === 1) {
        resetSinglePointer(activePointers.get(event.pointerId));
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
      if (gestureMode !== "pan") return;
      const dx = event.clientX - dragLastX;
      const dy = event.clientY - dragLastY;
      dragLastX = event.clientX;
      dragLastY = event.clientY;
      if (Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY) > 6) {
        const scale = 0.08 * cameraZoom;
        camPanX = Math.max(-45, Math.min(55, camPanX - dx * scale));
        camPanZ = Math.max(-35, Math.min(35, camPanZ - dy * scale));
      }
    });
    function endPointer(event) {
      const pointer = activePointers.get(event.pointerId);
      if (!pointer) return;
      activePointers.delete(event.pointerId);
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

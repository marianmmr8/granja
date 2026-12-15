(() => {
  const SAVE_KEY = "granjita-feliz-save-v1";
  const CROPS = {
    verduras: { name: "Verduras", icon: "🥕", cost: 5, growMs: 4000, value: 15, color: [0.98, 0.53, 0.12] },
    rosas: { name: "Rosas", icon: "🌹", cost: 15, growMs: 8000, value: 45, color: [0.91, 0.2, 0.36] },
    cereales: { name: "Cereales", icon: "🌾", cost: 8, growMs: 6000, value: 20, color: [0.88, 0.68, 0.23] },
    maiz: { name: "Maíz", icon: "🌽", cost: 10, growMs: 7000, value: 25, color: [0.96, 0.76, 0.19] },
    tomates: { name: "Tomates", icon: "🍅", cost: 12, growMs: 6500, value: 30, color: [0.88, 0.22, 0.16] },
    lechugas: { name: "Lechugas", icon: "🥬", cost: 8, growMs: 5000, value: 22, color: [0.35, 0.68, 0.28] },
    papas: { name: "Papas", icon: "🥔", cost: 10, growMs: 7000, value: 28, color: [0.66, 0.48, 0.27] }
  };
  const RESOURCE_VALUES = {
    verduras: CROPS.verduras.value,
    rosas: CROPS.rosas.value,
    cereales: CROPS.cereales.value,
    maiz: CROPS.maiz.value,
    tomates: CROPS.tomates.value,
    lechugas: CROPS.lechugas.value,
    papas: CROPS.papas.value,
    eggs: 20,
    leche: 28,
    lana: 32,
    carne: 36
  };
  const RESOURCE_NAMES = {
    verduras: "verduras",
    rosas: "rosas",
    cereales: "cereales",
    maiz: "maíz",
    tomates: "tomates",
    lechugas: "lechugas",
    papas: "papas",
    eggs: "huevos",
    leche: "leche",
    lana: "lana",
    carne: "carne"
  };
  const RESOURCE_SINGULAR = {
    verduras: "verdura",
    rosas: "rosa",
    cereales: "cereal",
    maiz: "maíz",
    tomates: "tomate",
    lechugas: "lechuga",
    papas: "papa",
    eggs: "huevo",
    leche: "litro de leche",
    lana: "vellón de lana",
    carne: "ración de carne"
  };
  const RESOURCE_ICONS = {
    verduras: "🥕", rosas: "🌹", cereales: "🌾", maiz: "🌽", tomates: "🍅",
    lechugas: "🥬", papas: "🥔", eggs: "🥚", leche: "🥛", lana: "🧶", carne: "🥩"
  };
  const BUSINESS_SUPPLIES = {
    bakery: ["cereales", "eggs", "leche"],
    restaurant: ["carne", "tomates", "lechugas", "papas", "eggs"],
    clothing: ["lana"]
  };
  const BUSINESS_ARTICLES = { bakery: "La", restaurant: "El", clothing: "La" };
  function createBusinessState() {
    return {
      bakery: {
        stock: { cereales: 0, eggs: 0, leche: 0, harina: 0 },
        products: { pan: 0, tartas: 0 },
        sold: { pan: 0, tartas: 0 }
      },
      restaurant: {
        stock: { carne: 0, tomates: 0, lechugas: 0, papas: 0, eggs: 0 },
        products: { platos: 0 },
        sold: 0
      },
      clothing: {
        stock: { lana: 0 },
        products: { ropa: 0 },
        sold: 0
      }
    };
  }
  function validCountRecord(record, keys) {
    return record && keys.every(key => Number.isInteger(record[key]) && record[key] >= 0);
  }
  function validBusinessState(businesses) {
    return businesses &&
      businesses.bakery &&
      validCountRecord(businesses.bakery.stock, ["cereales", "eggs", "leche", "harina"]) &&
      validCountRecord(businesses.bakery.products, ["pan", "tartas"]) &&
      validCountRecord(businesses.bakery.sold, ["pan", "tartas"]) &&
      businesses.restaurant &&
      validCountRecord(businesses.restaurant.stock, ["carne", "tomates", "lechugas", "papas", "eggs"]) &&
      validCountRecord(businesses.restaurant.products, ["platos"]) &&
      Number.isInteger(businesses.restaurant.sold) && businesses.restaurant.sold >= 0 &&
      businesses.clothing &&
      validCountRecord(businesses.clothing.stock, ["lana"]) &&
      validCountRecord(businesses.clothing.products, ["ropa"]) &&
      Number.isInteger(businesses.clothing.sold) && businesses.clothing.sold >= 0;
  }
  const PLOT_SPOTS = [
    { x: -4, z: -3 }, { x: -1, z: -3 }, { x: 2, z: -3 }, { x: 5, z: -3 },
    { x: -4, z: 0 }, { x: -1, z: 0 }, { x: 2, z: 0 }, { x: 5, z: 0 },
    { x: -4, z: 3 }, { x: -1, z: 3 }, { x: 2, z: 3 }, { x: 5, z: 3 },
    { x: 8, z: -3 }, { x: 11, z: -3 }, { x: 8, z: 0 },
    { x: 11, z: 0 }, { x: 8, z: 3 }, { x: 11, z: 3 }
  ];
  const MAX_PLOTS = PLOT_SPOTS.length;
  const MAX_WORKERS = 10;
  const TRACTOR_ROUTE = [
    { x: -5.5, z: 4.2 }, { x: 5.5, z: 4.2 }, { x: 5.5, z: -5 }, { x: -5.5, z: -5 }
  ];
  const COW_PEN = { x: -8, z: 6.7, growRight: false };
  const SHEEP_PEN = { x: 2, z: 7, growRight: true };
  const CITY_SHOPS = {
    bakery: { name: "panadería", x: 19, z: -5.2 },
    restaurant: { name: "restaurante", x: 19, z: 0 },
    clothing: { name: "tienda de ropa", x: 19, z: 5.2 }
  };
  const CUSTOMER_COLORS = [
    { shirt: [0.83, 0.35, 0.42], pants: [0.24, 0.37, 0.56] },
    { shirt: [0.3, 0.55, 0.78], pants: [0.42, 0.32, 0.22] },
    { shirt: [0.86, 0.6, 0.23], pants: [0.37, 0.41, 0.55] }
  ];
  const state = {
    money: 20,
    plots: PLOT_SPOTS.slice(0, 2).map(spot => ({ ...spot, crop: null })),
    player: { x: -1, z: -1.2 },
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
    workers: 0,
    workerAgents: [],
    watering: false,
    tractor: false,
    tractorVehicle: null,
    victoryShown: false,
    lastTick: Date.now()
  };
  const elements = {
    money: document.getElementById("money"),
    goal: document.getElementById("goal"),
    production: document.getElementById("production"),
    goalProgressLabel: document.getElementById("goal-progress-label"),
    goalProgress: document.getElementById("goal-progress"),
    plotCount: document.getElementById("plot-count"),
    plotPrice: document.getElementById("plot-price"),
    buyPlot: document.getElementById("buy-plot"),
    henCount: document.getElementById("hen-count"),
    coopHensVisual: document.getElementById("coop-hens-visual"),
    eggStatus: document.getElementById("egg-status"),
    eggCount: document.getElementById("egg-count"),
    inventoryTotal: document.getElementById("inventory-total"),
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
    sellCowButton: document.getElementById("sell-cow-button"),
    buyWorkers: document.getElementById("buy-workers"),
    workerDescription: document.getElementById("worker-description"),
    workerLabel: document.getElementById("worker-label"),
    visitorLabel: document.getElementById("visitor-label"),
    buyWatering: document.getElementById("buy-watering"),
    buyTractor: document.getElementById("buy-tractor"),
    victoryModal: document.getElementById("victory-modal"),
    victoryMessage: document.getElementById("victory-message"),
    announcements: document.getElementById("announcements"),
    saveStatus: document.getElementById("save-status"),
    interactionTitle: document.getElementById("interaction-title"),
    interactionDescription: document.getElementById("interaction-description"),
    interactButton: document.getElementById("interact-button"),
    seedButtons: {
      verduras: document.getElementById("select-vegetables"),
      rosas: document.getElementById("select-roses"),
      cereales: document.getElementById("select-cereals"),
      maiz: document.getElementById("select-corn"),
      tomates: document.getElementById("select-tomatoes"),
      lechugas: document.getElementById("select-lettuce"),
      papas: document.getElementById("select-potatoes")
    },
    canvas: document.getElementById("farm-canvas"),
    webglMessage: document.getElementById("webgl-message")
  };
  const keys = { up: false, down: false, left: false, right: false };
  const euro = value => `${Math.floor(value).toLocaleString("es-ES")} €`;
  const formatResourceCount = (key, amount) =>
    `${amount} ${amount === 1 ? RESOURCE_SINGULAR[key] : RESOURCE_NAMES[key]}`;
  const nextPlotPrice = () => 50 + Math.max(0, state.plots.length - 2) * 50;
  const nextWorkerPrice = () => 80 + state.workers * 80;
  const inventoryCount = () => Object.values(state.inventory).reduce((total, amount) => total + amount, 0);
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
    return { x: -5 + (index % 5) * 2.5, z: -5 + Math.floor(index / 5) * 2.5 };
  }

  function createWorker(index) {
    return {
      x: -2.5 + (index % 3) * 1.1,
      z: 1.8 + Math.floor(index / 3) * 1.1,
      patrolIndex: index % state.plots.length,
      nextWorkAt: 0,
      workingUntil: 0,
      patrolWaitUntil: 0,
      moving: false
    };
  }

  function createTractorVehicle() {
    return { x: -6, z: 1, targetIndex: 1, angle: 0 };
  }

  function getCoopLayout() {
    const groups = Math.max(1, Math.ceil(Math.max(1, state.hens) / 5));
    const x = -7.5;
    const z = -8;
    const back = z + 1.55;
    const width = 4.8 + (groups - 1) * 0.9;
    const depth = 2.15;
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

  function loadGame() {
    let rawSave;
    try {
      rawSave = window.localStorage.getItem(SAVE_KEY);
    } catch (error) {
      console.error("No se pudo acceder a la partida guardada.", error);
      saveErrorMessage = "El navegador no permite guardar el progreso.";
      return;
    }
    if (!rawSave) return;

    try {
      const saved = JSON.parse(rawSave);
      if (
        (saved.version !== 1 && saved.version !== 2 && saved.version !== 3 && saved.version !== 4 && saved.version !== 5) ||
        !Number.isFinite(saved.money) || saved.money < 0 ||
        !Array.isArray(saved.plots) || saved.plots.length < 2 ||
        !saved.plots.every(plot => plot && validCrop(plot.crop)) ||
        !Number.isInteger(saved.hens) || saved.hens < 0 ||
        !Number.isInteger(saved.eggs) || saved.eggs < 0 ||
        (saved.version >= 5
          ? !Number.isInteger(saved.workers) || saved.workers < 0 || saved.workers > MAX_WORKERS ||
            !Array.isArray(saved.workerAgents) || saved.workerAgents.length !== saved.workers
          : typeof saved.workers !== "boolean") ||
        typeof saved.watering !== "boolean" ||
        typeof saved.tractor !== "boolean" ||
        typeof saved.victoryShown !== "boolean"
      ) {
        throw new Error("Los datos guardados no tienen el formato esperado.");
      }

      const migratedPlots = saved.version === 1
        ? saved.plots.map((plot, index) => ({ ...spotForIndex(index), crop: plot.crop }))
        : saved.plots;
      if (
        !migratedPlots.every(plot => Number.isFinite(plot.x) && Number.isFinite(plot.z)) ||
        (saved.version >= 2 && (
          !saved.player ||
          !Number.isFinite(saved.player.x) ||
          !Number.isFinite(saved.player.z) ||
          !saved.inventory ||
          !Number.isInteger(saved.inventory.verduras) || saved.inventory.verduras < 0 ||
          !Number.isInteger(saved.inventory.rosas) || saved.inventory.rosas < 0 ||
          !Number.isInteger(saved.inventory.eggs) || saved.inventory.eggs < 0
        )) ||
        (saved.version >= 4 && (
          !Object.keys(RESOURCE_VALUES).every(key =>
            Number.isInteger(saved.inventory[key]) && saved.inventory[key] >= 0
          ) ||
          !Number.isInteger(saved.cows) || saved.cows < 0 ||
          !Array.isArray(saved.cowTimers) || saved.cowTimers.length !== saved.cows ||
          !saved.cowTimers.every(timer => Number.isFinite(timer) && timer >= 0) ||
          !Number.isInteger(saved.milk) || saved.milk < 0 ||
          !Number.isInteger(saved.sheep) || saved.sheep < 0 ||
          !Array.isArray(saved.sheepTimers) || saved.sheepTimers.length !== saved.sheep ||
          !saved.sheepTimers.every(timer => Number.isFinite(timer) && timer >= 0) ||
          !Number.isInteger(saved.wool) || saved.wool < 0 ||
          !validBusinessState(saved.businesses) ||
          !Number.isInteger(saved.businessTick) || saved.businessTick < 0 ||
          !Number.isFinite(saved.businessElapsed) || saved.businessElapsed < 0
        )) ||
        (saved.version >= 5 && !saved.workerAgents.every(worker =>
          worker && Number.isFinite(worker.x) && Number.isFinite(worker.z) &&
          Number.isInteger(worker.patrolIndex) && worker.patrolIndex >= 0 &&
          Number.isFinite(worker.nextWorkAt) && Number.isFinite(worker.workingUntil) &&
          Number.isFinite(worker.patrolWaitUntil) && typeof worker.moving === "boolean"
        ))
      ) {
        throw new Error("La posición o la mochila guardada no es válida.");
      }

      state.money = saved.money;
      state.plots = migratedPlots;
      state.player = saved.version >= 2 ? saved.player : { x: -1, z: -1.2 };
      state.inventory = saved.version >= 2
        ? Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [
          key,
          Number.isInteger(saved.inventory[key]) && saved.inventory[key] >= 0 ? saved.inventory[key] : 0
        ]))
        : Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [key, 0]));
      state.hens = saved.hens;
      state.henTimers = Array.from({ length: state.hens }, (_, index) => {
        const timer = saved.henTimers && saved.henTimers[index];
        return Number.isFinite(timer) && timer >= 0 ? timer % 5000 : 0;
      });
      state.eggs = saved.eggs;
      state.cows = saved.version >= 4 ? saved.cows : 0;
      state.cowTimers = Array.from({ length: state.cows }, (_, index) => saved.cowTimers[index] % 8000);
      state.milk = saved.version >= 4 ? saved.milk : 0;
      state.sheep = saved.version >= 4 ? saved.sheep : 0;
      state.sheepTimers = Array.from({ length: state.sheep }, (_, index) => saved.sheepTimers[index] % 10000);
      state.wool = saved.version >= 4 ? saved.wool : 0;
      state.businesses = saved.version >= 4 ? saved.businesses : createBusinessState();
      state.businessTick = saved.version >= 4 ? saved.businessTick : 0;
      state.businessElapsed = saved.version >= 4 ? saved.businessElapsed % 2500 : 0;
      state.workers = saved.version >= 5 ? saved.workers : Number(saved.workers);
      if (saved.version >= 5) {
        state.workerAgents = saved.workerAgents.map((worker, index) => ({
          ...createWorker(index),
          ...worker
        }));
      } else if (state.workers) {
        const savedWorker = saved.version >= 3 ? saved.worker : null;
        state.workerAgents = [savedWorker &&
          Number.isFinite(savedWorker.x) &&
          Number.isFinite(savedWorker.z) &&
          Number.isInteger(savedWorker.patrolIndex) &&
          savedWorker.patrolIndex >= 0
          ? { ...createWorker(0), ...savedWorker }
          : createWorker(0)];
      }
      state.watering = saved.watering;
      state.tractor = saved.tractor;
      const savedVehicle = saved.version >= 3 ? saved.tractorVehicle : null;
      state.tractorVehicle = state.tractor
        ? savedVehicle &&
          Number.isFinite(savedVehicle.x) &&
          Number.isFinite(savedVehicle.z) &&
          Number.isInteger(savedVehicle.targetIndex) &&
          savedVehicle.targetIndex >= 0 &&
          savedVehicle.targetIndex < TRACTOR_ROUTE.length &&
          Number.isFinite(savedVehicle.angle)
          ? { ...createTractorVehicle(), ...savedVehicle }
          : createTractorVehicle()
        : null;
      state.victoryShown = saved.victoryShown;
      state.lastTick = Date.now();
    } catch (error) {
      console.error("No se pudo recuperar la partida guardada.", error);
      saveErrorMessage = "No se pudo leer la partida guardada.";
      preserveUnreadableSave = true;
    }
  }

  function saveGame() {
    if (preserveUnreadableSave) return;
    try {
      window.localStorage.setItem(SAVE_KEY, JSON.stringify({
        version: 5,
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
        workers: state.workers,
        workerAgents: state.workerAgents,
        watering: state.watering,
        tractor: state.tractor,
        tractorVehicle: state.tractorVehicle,
        victoryShown: state.victoryShown,
      }));
      saveErrorMessage = "";
      elements.saveStatus.textContent = "Progreso guardado en este dispositivo.";
    } catch (error) {
      console.error("No se pudo guardar la partida.", error);
      saveErrorMessage = "No se pudo guardar. Revisa el almacenamiento del navegador.";
      elements.saveStatus.textContent = saveErrorMessage;
    }
  }

  function showFloating(text, anchor) {
    const rect = anchor.getBoundingClientRect();
    const gain = document.createElement("span");
    gain.className = "floating-gain";
    gain.textContent = text;
    gain.style.left = `${rect.left + rect.width / 2}px`;
    gain.style.top = `${Math.max(12, rect.top + rect.height / 2)}px`;
    document.body.appendChild(gain);
    gain.addEventListener("animationend", () => gain.remove(), { once: true });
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

  function productionPerSecond() {
    let income = state.hens * 4 + state.cows * (RESOURCE_VALUES.leche / 8) + state.sheep * (RESOURCE_VALUES.lana / 10);
    if (state.workers > 0) {
      state.plots.forEach(plot => {
        if (plot.crop) {
          income += CROPS[plot.crop.type].value * (state.tractor ? 2 : 1) * 1000 / plot.crop.growMs;
        }
      });
    }
    return income.toFixed(1).replace(".", ",");
  }

  function setUpgradeButton(button, purchased, cannotAfford, price, completed) {
    button.disabled = purchased || cannotAfford;
    button.classList.toggle("purchased", purchased);
    button.textContent = purchased ? completed : price;
  }

  function updateHud() {
    elements.money.textContent = euro(state.money);
    elements.goal.textContent = state.tractor ? "¡Tractor Dorado!" : "Meta: 1.000 €";
    elements.goalProgressLabel.textContent = `${Math.min(1000, Math.floor(state.money)).toLocaleString("es-ES")} / 1.000 €`;
    elements.goalProgress.style.width = `${Math.min(100, state.money / 10)}%`;
    elements.production.textContent = `${productionPerSecond()} €/s`;
    elements.plotCount.textContent = `${state.plots.length} ${state.plots.length === 1 ? "parcela" : "parcelas"}`;
    elements.plotPrice.textContent = state.plots.length >= MAX_PLOTS ? "Granja completa" : euro(nextPlotPrice());
    elements.buyPlot.disabled = state.money < nextPlotPrice() || state.plots.length >= MAX_PLOTS;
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
    elements.cowCount.textContent = String(state.cows);
    elements.cowStatus.textContent = `${state.milk} ${state.milk === 1 ? "litro listo" : "litros listos"}${state.workers ? " · los operarios la recogerán y llevarán a la panadería." : " para recoger junto al establo."}`;
    elements.buyCow.disabled = state.money < 180;
    elements.sheepCount.textContent = String(state.sheep);
    elements.sheepStatus.textContent = `${state.wool} ${state.wool === 1 ? "vellón listo" : "vellones listos"}${state.workers ? " · los operarios la recogerán y llevarán a la tienda de ropa." : " para recoger en la pradera."}`;
    elements.buySheep.disabled = state.money < 130;
    const bakery = state.businesses.bakery;
    const restaurant = state.businesses.restaurant;
    const clothing = state.businesses.clothing;
    elements.bakeryStatus.textContent =
      `Harina ${bakery.stock.harina} · Pan ${bakery.products.pan} · Tartas ${bakery.products.tartas} · Vendidos ${bakery.sold.pan + bakery.sold.tartas}`;
    elements.restaurantStatus.textContent =
      `Ingredientes ${Object.values(restaurant.stock).reduce((sum, amount) => sum + amount, 0)} · Platos ${restaurant.products.platos} · Vendidos ${restaurant.sold}`;
    elements.clothingStatus.textContent =
      `Lana ${clothing.stock.lana} · Prendas ${clothing.products.ropa} · Vendidas ${clothing.sold}`;
    elements.inventoryTotal.textContent = `${inventoryCount()} en la mochila`;
    elements.buyHen.disabled = state.money < 300;
    elements.workerDescription.textContent = state.workers
      ? `${state.workers} ${state.workers === 1 ? "operario siembra" : "operarios siembran"} el cultivo elegido, recogen productos y abastecen las tiendas.`
      : "Siembran el cultivo elegido, recogen productos y abastecen las tiendas.";
    elements.workerLabel.hidden = !state.workers;
    elements.workerLabel.textContent = `OPERARIOS ${state.workers} 🧑‍🌾`;
    elements.buyWorkers.setAttribute("aria-label", state.workers >= MAX_WORKERS
      ? `Ya tienes el máximo de ${MAX_WORKERS} operarios`
      : `Contratar un operario por ${euro(nextWorkerPrice())}`);
    document.getElementById("tractor-label").hidden = !state.tractor;
    elements.buyWorkers.disabled = state.workers >= MAX_WORKERS || state.money < nextWorkerPrice();
    elements.buyWorkers.classList.toggle("purchased", state.workers >= MAX_WORKERS);
    elements.buyWorkers.textContent = state.workers >= MAX_WORKERS ? "Máximo" : euro(nextWorkerPrice());
    setUpgradeButton(elements.buyWatering, state.watering, state.money < 150, "150 €", "Instalado");
    setUpgradeButton(elements.buyTractor, state.tractor, state.money < 1000, "1.000 €", "Comprado");
    if (saveErrorMessage) elements.saveStatus.textContent = saveErrorMessage;
  }

  function checkVictory(fromTractor) {
    if (state.victoryShown || (state.money < 1000 && !fromTractor)) return;
    state.victoryShown = true;
    elements.victoryMessage.textContent = fromTractor
      ? "¡El Tractor Dorado ya es tuyo! Ahora tus cosechas valen el doble."
      : "¡Has llegado a 1.000 €! Sigue jugando y compra el Tractor Dorado para duplicar tus ventas.";
    elements.victoryModal.hidden = false;
    saveGame();
    document.getElementById("continue-game").focus();
  }

  function addPlot() {
    if (state.plots.length >= MAX_PLOTS) return;
    const price = nextPlotPrice();
    if (state.money < price) return;
    state.money -= price;
    state.plots.push({ ...spotForIndex(state.plots.length), crop: null });
    updateHud();
    saveGame();
  }

  function updateInteractionUI() {
    nearbyTarget = findNearbyTarget();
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
        description = `Pulsa E para guardar ${state.eggs} ${state.eggs === 1 ? "huevo" : "huevos"} en tu mochila.`;
        action = "Recoger huevos";
        enabled = true;
      } else {
        description = "Tus gallinas están preparando huevos.";
        action = "Esperar";
      }
    } else if (nearbyTarget && nearbyTarget.kind === "cowPen") {
      title = "Establo · Vacas";
      description = state.milk > 0
        ? `Pulsa E para guardar ${state.milk} ${state.milk === 1 ? "litro de leche" : "litros de leche"} en tu mochila.`
        : state.cows > 0 ? "Las vacas están preparando leche." : "Compra una vaca y acércate al establo.";
      action = state.milk > 0 ? "Recoger leche" : "Esperar";
      enabled = state.milk > 0;
    } else if (nearbyTarget && nearbyTarget.kind === "sheepPen") {
      title = "Pradera · Ovejas";
      description = state.wool > 0
        ? `Pulsa E para guardar ${state.wool} ${state.wool === 1 ? "vellón de lana" : "vellones de lana"} en tu mochila.`
        : state.sheep > 0 ? "Las ovejas están produciendo lana." : "Compra una oveja y acércate a la pradera.";
      action = state.wool > 0 ? "Recoger lana" : "Esperar";
      enabled = state.wool > 0;
    } else if (nearbyTarget && BUSINESS_SUPPLIES[nearbyTarget.kind]) {
      const shop = CITY_SHOPS[nearbyTarget.kind];
      const available = BUSINESS_SUPPLIES[nearbyTarget.kind]
        .filter(key => state.inventory[key] > 0)
        .map(key => formatResourceCount(key, state.inventory[key]));
      title = `${shop.name.charAt(0).toUpperCase()}${shop.name.slice(1)} del pueblo`;
      description = available.length
        ? `Entrega ${available.join(", ")}. El obrador los transformará y te pagará ${euro(
          BUSINESS_SUPPLIES[nearbyTarget.kind].reduce(
            (total, key) => total + state.inventory[key] * RESOURCE_VALUES[key],
            0
          ) * 1.25 * (state.tractor ? 2 : 1)
        )}.`
        : `Trae ${BUSINESS_SUPPLIES[nearbyTarget.kind].map(key => RESOURCE_NAMES[key]).join(", ")} para abastecer la tienda.`;
      action = available.length ? "Entregar" : "Tienda";
      enabled = available.length > 0;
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
    const marketDistance = distanceTo(6, -6);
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
    return closest;
  }

  function sellAtMarket(worker) {
    const value = saleValue();
    if (value <= 0) {
      if (!worker) announce("No tienes nada que vender. ¡Recoge una cosecha primero!");
      return false;
    }
    const sold = inventoryCount();
    state.money += value;
    state.inventory = Object.fromEntries(Object.keys(RESOURCE_VALUES).map(key => [key, 0]));
    const buyer = worker ? null : visitors.find(visitor => visitor.phase === "comprando");
    if (buyer) buyer.phase = "saliendo";
    showFloating(`+${euro(value)}`, worker ? elements.inventoryTotal : elements.interactButton);
    announce(worker
      ? `El operario vendió ${sold} ${sold === 1 ? "producto" : "productos"} en el mercado y ganó ${euro(value)}.`
      : `Vendiste ${sold} ${sold === 1 ? "producto" : "productos"}${buyer ? " a un cliente" : ""} y ganaste ${euro(value)}.`);
    updateHud();
    updateInteractionUI();
    saveGame();
    checkVictory(false);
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
        state.inventory[plot.crop.type] += 1;
        plot.crop = null;
        showFloating(`+1 ${crop.icon}`, elements.interactButton);
        announce(`Recogiste ${crop.name.toLowerCase()}. Llévalas al puesto para venderlas.`);
      }
    } else if (target.kind === "coop") {
      if (state.eggs === 0 || state.hens === 0) {
        announce(state.hens === 0 ? "Compra 10 gallinas para tener huevos." : "Aún no hay huevos para recoger.");
        return;
      }
      const collected = state.eggs;
      state.inventory.eggs += collected;
      state.eggs = 0;
      showFloating(`+${collected} 🥚`, elements.interactButton);
      announce(`Guardaste ${collected} ${collected === 1 ? "huevo" : "huevos"}. Llévalos al puesto para venderlos.`);
    } else if (target.kind === "cowPen") {
      if (state.milk === 0) {
        announce(state.cows === 0 ? "Compra una vaca para producir leche." : "Las vacas todavía están preparando leche.");
        return;
      }
      const collected = state.milk;
      state.inventory.leche += collected;
      state.milk = 0;
      showFloating(`+${collected} 🥛`, elements.interactButton);
      announce(`Recogiste ${collected} ${collected === 1 ? "litro de leche" : "litros de leche"}.`);
    } else if (target.kind === "sheepPen") {
      if (state.wool === 0) {
        announce(state.sheep === 0 ? "Compra una oveja para producir lana." : "Las ovejas todavía están preparando lana.");
        return;
      }
      const collected = state.wool;
      state.inventory.lana += collected;
      state.wool = 0;
      showFloating(`+${collected} 🧶`, elements.interactButton);
      announce(`Recogiste ${collected} ${collected === 1 ? "vellón de lana" : "vellones de lana"}.`);
    } else if (BUSINESS_SUPPLIES[target.kind]) {
      deliverToBusiness(target.kind);
      return;
    } else {
      sellAtMarket();
      return;
    }
    updateHud();
    updateInteractionUI();
    saveGame();
    checkVictory(false);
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

  function deliverToBusiness(kind, worker) {
    const business = state.businesses[kind];
    const suppliedItems = BUSINESS_SUPPLIES[kind].filter(key => state.inventory[key] > 0);
    if (!suppliedItems.length) {
      if (!worker) announce("No llevas ingredientes que necesite esta tienda.");
      return false;
    }

    const supplied = suppliedItems.reduce((total, key) => {
      const amount = state.inventory[key];
      business.stock[key] += amount;
      state.inventory[key] = 0;
      return total + amount * RESOURCE_VALUES[key];
    }, 0);
    const payment = Math.floor(supplied * 1.25 * (state.tractor ? 2 : 1));
    state.money += payment;
    showFloating(`+${euro(payment)}`, worker ? elements.inventoryTotal : elements.interactButton);
    announce(worker
      ? `Un operario abasteció ${BUSINESS_ARTICLES[kind].toLowerCase()} ${CITY_SHOPS[kind].name} y ganó ${euro(payment)}.`
      : `${BUSINESS_ARTICLES[kind]} ${CITY_SHOPS[kind].name} recibió los ingredientes y te pagó ${euro(payment)}. ¡Su obrador ya está trabajando!`);
    updateHud();
    updateInteractionUI();
    saveGame();
    checkVictory(false);
    return true;
  }

  function sellCowForMeat() {
    const target = findNearbyTarget();
    if (!target || target.kind !== "restaurant" || state.cows < 1) return;
    state.cows -= 1;
    state.cowTimers.pop();
    const portions = 4;
    state.businesses.restaurant.stock.carne += portions;
    const payment = Math.floor(portions * RESOURCE_VALUES.carne * 1.25 * (state.tractor ? 2 : 1));
    state.money += payment;
    showFloating(`+${euro(payment)}`, elements.sellCowButton);
    announce(`El restaurante recibió ${portions} raciones de carne de una vaca y te pagó ${euro(payment)}.`);
    updateHud();
    updateInteractionUI();
    saveGame();
    checkVictory(false);
  }

  function buyCow() {
    if (state.money < 180) return;
    state.money -= 180;
    state.cows += 1;
    state.cowTimers.push(0);
    updateHud();
    saveGame();
    announce("¡Vaca nueva en el establo! Acércate para recoger su leche.");
  }

  function buySheep() {
    if (state.money < 130) return;
    state.money -= 130;
    state.sheep += 1;
    state.sheepTimers.push(0);
    updateHud();
    saveGame();
    announce("¡Oveja nueva en la pradera! Acércate para recoger su lana.");
  }

  function buyHen() {
    if (state.money < 300) return;
    state.money -= 300;
    state.hens += 10;
    for (let index = 0; index < 10; index += 1) state.henTimers.push(0);
    updateHud();
    saveGame();
    announce("¡Llegaron 10 gallinas nuevas! Ya están en el corral.");
  }

  function buyUpgrade(type, cost) {
    if (state.money < cost || (type !== "workers" && state[type])) return;
    if (type === "workers" && state.workers >= MAX_WORKERS) return;
    state.money -= cost;
    if (type === "workers") {
      state.workers += 1;
      state.workerAgents.push(createWorker(state.workerAgents.length));
    } else {
      state[type] = true;
    }
    if (type === "watering") {
      state.plots.forEach(plot => {
        if (!plot.crop) return;
        const elapsed = Date.now() - plot.crop.plantedAt;
        const remaining = Math.max(0, plot.crop.growMs - elapsed);
        plot.crop.plantedAt = Date.now() - (plot.crop.growMs / 2 - remaining / 2);
        plot.crop.growMs /= 2;
      });
    }
    announce(type === "workers"
      ? `¡Operario contratado! Ya tienes ${state.workers} ${state.workers === 1 ? "operario" : "operarios"} trabajando.`
      : "¡Regador automático instalado! Tus cultivos crecerán el doble de rápido.");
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
    checkVictory(true);
  }

  function initializeWebGL() {
    const context = elements.canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!context) throw new Error("WebGL no está disponible.");
    gl = context;
    const vertexSource = `
      attribute vec3 aPosition;
      attribute vec3 aNormal;
      uniform mat4 uViewProjection;
      uniform mat4 uModel;
      varying vec3 vNormal;
      void main() {
        gl_Position = uViewProjection * uModel * vec4(aPosition, 1.0);
        vNormal = normalize(mat3(uModel) * aNormal);
      }
    `;
    const fragmentSource = `
      precision mediump float;
      uniform vec3 uColor;
      varying vec3 vNormal;
      void main() {
        vec3 lightDirection = normalize(vec3(-0.45, 0.85, 0.5));
        float light = 0.62 + 0.38 * max(dot(normalize(vNormal), lightDirection), 0.0);
        gl_FragColor = vec4(uColor * light, 1.0);
      }
    `;
    const vertexShader = compileShader(gl.VERTEX_SHADER, vertexSource);
    const fragmentShader = compileShader(gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || "No se pudo iniciar el programa gráfico.");
    }
    gl.useProgram(program);
    locations = {
      position: gl.getAttribLocation(program, "aPosition"),
      normal: gl.getAttribLocation(program, "aNormal"),
      viewProjection: gl.getUniformLocation(program, "uViewProjection"),
      model: gl.getUniformLocation(program, "uModel"),
      color: gl.getUniformLocation(program, "uColor")
    };
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(0.66, 0.85, 0.94, 1);
    meshes = {
      box: createBoxMesh(),
      sphere: createSphereMesh(12, 16),
      cone: createConeMesh(6)
    };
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
    return { positionBuffer, normalBuffer, indexBuffer, count: indices.length };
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
        indices.push(first, second, first + 1, second, second + 1, first + 1);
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

  function drawMesh(mesh, x, y, z, sx, sy, sz, color, angle) {
    if (!gl || !mesh) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.positionBuffer);
    gl.enableVertexAttribArray(locations.position);
    gl.vertexAttribPointer(locations.position, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.normalBuffer);
    gl.enableVertexAttribArray(locations.normal);
    gl.vertexAttribPointer(locations.normal, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indexBuffer);
    gl.uniformMatrix4fv(locations.model, false, modelMatrix(x, y, z, sx, sy, sz, angle));
    gl.uniform3fv(locations.color, color);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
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
    drawBox(x, 0.55 * size, z, 0.28 * size, 1.1 * size, 0.28 * size, [0.43, 0.27, 0.14]);
    drawSphere(x, 1.45 * size, z, 1.2 * size, 1.35 * size, 1.2 * size, [0.2, 0.57, 0.24]);
    drawSphere(x - 0.35 * size, 1.28 * size, z + 0.17 * size, 0.72 * size, 0.78 * size, 0.72 * size, [0.31, 0.69, 0.28]);
    drawSphere(x + 0.34 * size, 1.4 * size, z - 0.12 * size, 0.7 * size, 0.76 * size, 0.7 * size, [0.25, 0.62, 0.25]);
  }

  function drawChicken(x, z, scale) {
    const size = scale || 1;
    drawSphere(x, 0.36 * size, z, 0.68 * size, 0.5 * size, 0.55 * size, [0.97, 0.94, 0.83]);
    drawSphere(x + 0.25 * size, 0.64 * size, z - 0.05 * size, 0.35 * size, 0.34 * size, 0.34 * size, [0.98, 0.96, 0.87]);
    drawCone(x + 0.42 * size, 0.61 * size, z - 0.05 * size, 0.2 * size, 0.17 * size, 0.2 * size, [0.95, 0.58, 0.13]);
    drawSphere(x + 0.29 * size, 0.74 * size, z - 0.19 * size, 0.055 * size, 0.055 * size, 0.055 * size, [0.15, 0.13, 0.1]);
  }

  function getAnimalPenLayout(anchor, count) {
    const groups = Math.max(1, Math.ceil(Math.max(1, count) / 3));
    const width = 5 + (groups - 1) * 1.25;
    const left = anchor.growRight ? anchor.x - 2.5 : anchor.x + 2.5 - width;
    const right = left + width;
    return {
      left,
      right,
      width,
      back: anchor.z - 2.1,
      front: anchor.z + 2.1,
      depth: 4.2
    };
  }

  function drawCow(x, z) {
    drawSphere(x, 0.72, z, 1.18, 0.82, 0.82, [0.94, 0.92, 0.84]);
    drawSphere(x - 0.28, 0.78, z + 0.14, 0.42, 0.42, 0.12, [0.25, 0.24, 0.22]);
    drawSphere(x + 0.23, 0.58, z - 0.17, 0.38, 0.32, 0.12, [0.25, 0.24, 0.22]);
    drawSphere(x + 0.55, 1.02, z + 0.12, 0.55, 0.55, 0.52, [0.92, 0.9, 0.82]);
    drawSphere(x + 0.65, 0.83, z + 0.38, 0.42, 0.24, 0.28, [0.86, 0.65, 0.58]);
    drawCone(x + 0.38, 1.35, z - 0.1, 0.18, 0.35, 0.18, [0.91, 0.84, 0.61], 6);
    drawCone(x + 0.73, 1.35, z - 0.1, 0.18, 0.35, 0.18, [0.91, 0.84, 0.61], 6);
    [-0.38, 0.38].forEach(dx => [-0.26, 0.26].forEach(dz => {
      drawBox(x + dx, 0.27, z + dz, 0.16, 0.52, 0.16, [0.45, 0.38, 0.31]);
    }));
    drawSphere(x + 0.61, 1.08, z + 0.37, 0.055, 0.055, 0.055, [0.15, 0.13, 0.1]);
  }

  function drawSheep(x, z) {
    [[0, 0, 0.88], [-0.31, 0.12, 0.62], [0.31, 0.12, 0.62], [0, 0.31, 0.58]]
      .forEach(([dx, dy, size]) => drawSphere(x + dx, 0.67 + dy, z, size, size * 0.9, size, [0.96, 0.94, 0.86]));
    drawSphere(x + 0.48, 0.79, z + 0.07, 0.42, 0.48, 0.4, [0.39, 0.34, 0.31]);
    [-0.28, 0.28].forEach(dx => [-0.23, 0.23].forEach(dz => {
      drawBox(x + dx, 0.25, z + dz, 0.13, 0.46, 0.13, [0.42, 0.37, 0.34]);
    }));
    drawSphere(x + 0.59, 0.83, z + 0.25, 0.05, 0.05, 0.05, [0.1, 0.09, 0.08]);
  }

  function drawAnimalPen(anchor, count, animalType) {
    const layout = getAnimalPenLayout(anchor, count);
    const centerX = (layout.left + layout.right) / 2;
    const fence = [0.73, 0.56, 0.34];
    drawBox(centerX, -0.06, anchor.z, layout.width, 0.08, layout.depth, [0.58, 0.48, 0.3]);
    const gateHalfWidth = 0.75;
    const centerZ = anchor.z;
    [layout.left, layout.right].forEach(sideX => {
      for (let z = layout.back; z <= layout.front + 0.01; z += 0.9) {
        drawBox(sideX, 0.36, z, 0.1, 0.72, 0.1, fence);
      }
      drawBox(sideX, 0.25, centerZ, 0.08, 0.08, layout.depth, fence);
      drawBox(sideX, 0.58, centerZ, 0.08, 0.08, layout.depth, fence);
    });
    for (let x = layout.left; x <= layout.right + 0.01; x += 0.9) {
      drawBox(x, 0.36, layout.back, 0.1, 0.72, 0.1, fence);
      if (x < anchor.x - gateHalfWidth || x > anchor.x + gateHalfWidth) {
        drawBox(x, 0.36, layout.front, 0.1, 0.72, 0.1, fence);
      }
    }
    drawBox(centerX, 0.25, layout.back, layout.width, 0.08, 0.08, fence);
    drawBox(centerX, 0.58, layout.back, layout.width, 0.08, 0.08, fence);
    const leftWidth = anchor.x - gateHalfWidth - layout.left;
    const rightWidth = layout.right - anchor.x - gateHalfWidth;
    [0.25, 0.58].forEach(y => {
      drawBox(layout.left + leftWidth / 2, y, layout.front, leftWidth, 0.08, 0.08, fence);
      drawBox(anchor.x + gateHalfWidth + rightWidth / 2, y, layout.front, rightWidth, 0.08, 0.08, fence);
    });

    if (animalType === "cow") {
      drawBox(anchor.x + 1.55, 0.7, anchor.z - 1.1, 1.6, 1.4, 1.8, [0.68, 0.42, 0.26]);
      drawCone(anchor.x + 1.55, 1.52, anchor.z - 1.1, 1.95, 0.66, 2.2, [0.55, 0.29, 0.2]);
    } else {
      drawBox(anchor.x - 1.15, 0.45, anchor.z - 1.25, 1.4, 0.9, 1.35, [0.75, 0.68, 0.45]);
    }

    const animalCount = animalType === "cow" ? state.cows : state.sheep;
    for (let index = 0; index < animalCount; index += 1) {
      const group = Math.floor(index / 3);
      const column = index % 3;
      const animalX = anchor.x + (anchor.growRight ? group : -group) * 1.25;
      const animalZ = layout.back + 0.65 + column * 1.2;
      if (animalType === "cow") drawCow(animalX, animalZ);
      else drawSheep(animalX, animalZ);
    }
  }

  function drawTownShop(kind) {
    const shop = CITY_SHOPS[kind];
    const palette = {
      bakery: { wall: [0.91, 0.69, 0.43], roof: [0.77, 0.3, 0.22], sign: [0.99, 0.83, 0.43] },
      restaurant: { wall: [0.91, 0.67, 0.42], roof: [0.68, 0.27, 0.19], sign: [0.9, 0.4, 0.27] },
      clothing: { wall: [0.78, 0.66, 0.84], roof: [0.48, 0.32, 0.66], sign: [0.95, 0.75, 0.85] }
    }[kind];
    const x = shop.x;
    const z = shop.z;
    drawBox(x, 0.82, z, 3.8, 1.64, 3.2, palette.wall);
    drawCone(x, 1.92, z, 4.35, 0.8, 3.75, palette.roof);
    drawBox(x - 1.86, 0.66, z, 0.12, 1.25, 0.56, [0.4, 0.24, 0.16]);
    drawBox(x - 1.88, 1.13, z - 0.92, 0.12, 0.82, 0.68, [0.55, 0.79, 0.82]);
    drawBox(x - 1.88, 1.13, z + 0.92, 0.12, 0.82, 0.68, [0.55, 0.79, 0.82]);
    drawBox(x - 1.98, 1.95, z, 0.2, 0.42, 1.65, palette.sign);
    if (kind === "bakery") {
      drawSphere(x - 1.98, 2.02, z, 0.38, 0.22, 0.55, [0.75, 0.43, 0.18]);
    } else if (kind === "restaurant") {
      drawSphere(x - 1.98, 2.02, z - 0.35, 0.22, 0.2, 0.22, [0.88, 0.23, 0.18]);
      drawSphere(x - 1.98, 2.02, z + 0.35, 0.22, 0.2, 0.22, [0.36, 0.68, 0.29]);
    } else {
      drawBox(x - 1.98, 2.02, z, 0.17, 0.3, 0.7, [0.62, 0.4, 0.72]);
    }
  }

  function drawMarket() {
    const x = 6;
    const z = -6;
    drawBox(x, -0.02, z, 2.9, 0.16, 2.2, [0.78, 0.58, 0.32]);
    drawBox(x, 0.7, z, 2.25, 0.22, 1.05, [0.55, 0.32, 0.16]);
    [-1, 1].forEach(dx => [-0.72, 0.72].forEach(dz => {
      drawBox(x + dx, 1.05, z + dz, 0.12, 2.0, 0.12, [0.7, 0.43, 0.2]);
    }));
    drawCone(x, 2.06, z, 3.0, 1.0, 2.6, [0.91, 0.31, 0.29], 4);
    drawBox(x, 0.98, z - 0.82, 0.72, 0.4, 0.42, [0.96, 0.73, 0.2]);
    drawSphere(x - 0.58, 0.93, z - 0.4, 0.36, 0.34, 0.36, CROPS.verduras.color);
    drawSphere(x + 0.53, 0.95, z - 0.4, 0.35, 0.32, 0.35, CROPS.rosas.color);
  }

  function drawCoop() {
    const coop = getCoopLayout();
    const x = coop.x;
    const z = coop.z;
    const fenceColor = [0.76, 0.61, 0.39];
    const centerX = (coop.left + coop.right) / 2;
    drawBox(centerX, -0.07, (coop.back + coop.front) / 2, coop.width, 0.08, coop.depth, [0.7, 0.55, 0.35]);
    drawBox(x, 0.65, z, 3.25, 1.3, 2.7, [0.82, 0.62, 0.35]);
    drawCone(x, 1.63, z, 3.8, 1.05, 3.15, [0.73, 0.3, 0.24], 4);
    drawBox(x, 0.42, z + 1.39, 0.64, 0.84, 0.08, [0.35, 0.22, 0.13]);

    const centerZ = (coop.back + coop.front) / 2;
    [-1, 1].forEach(side => {
      const sideX = side < 0 ? coop.left : coop.right;
      for (let postZ = coop.back; postZ <= coop.front + 0.01; postZ += 0.85) {
        drawBox(sideX, 0.36, postZ, 0.1, 0.72, 0.1, fenceColor);
      }
      drawBox(sideX, 0.25, centerZ, 0.08, 0.08, coop.depth, fenceColor);
      drawBox(sideX, 0.58, centerZ, 0.08, 0.08, coop.depth, fenceColor);
    });
    const gateHalfWidth = 0.8;
    for (let postX = coop.left; postX <= coop.right + 0.01; postX += 0.9) {
      drawBox(postX, 0.36, coop.back, 0.1, 0.72, 0.1, fenceColor);
      if (postX < x - gateHalfWidth || postX > x + gateHalfWidth) {
        drawBox(postX, 0.36, coop.front, 0.1, 0.72, 0.1, fenceColor);
      }
    }
    drawBox(centerX, 0.25, coop.back, coop.width, 0.08, 0.08, fenceColor);
    drawBox(centerX, 0.58, coop.back, coop.width, 0.08, 0.08, fenceColor);
    const leftFenceWidth = x - gateHalfWidth - coop.left;
    const rightFenceWidth = coop.right - x - gateHalfWidth;
    [0.25, 0.58].forEach(railY => {
      drawBox(coop.left + leftFenceWidth / 2, railY, coop.front, leftFenceWidth, 0.08, 0.08, fenceColor);
      drawBox(x + gateHalfWidth + rightFenceWidth / 2, railY, coop.front, rightFenceWidth, 0.08, 0.08, fenceColor);
    });

    for (let index = 0; index < state.hens; index += 1) {
      const group = Math.floor(index / 5);
      const column = index % 5;
      const henX = x - group * 0.9;
      const henZ = coop.back + 0.35 + column * (coop.depth - 0.7) / 4;
      drawChicken(henX, henZ, 0.82);
    }
    if (state.eggs > 0) {
      for (let index = 0; index < Math.min(state.eggs, 8); index += 1) {
        const eggX = x + (index % 4) * 0.33 - 0.5;
        const eggZ = coop.front - 0.3 - Math.floor(index / 4) * 0.28;
        drawSphere(eggX, 0.18, eggZ, 0.2, 0.16, 0.24, [0.99, 0.95, 0.79]);
      }
    }
  }

  function drawPlot(plot, index, now) {
    drawBox(plot.x, -0.02, plot.z, 2.75, 0.2, 2.4, [0.48, 0.32, 0.19]);
    drawBox(plot.x, 0.09, plot.z, 2.55, 0.05, 2.2, [0.58, 0.39, 0.22]);
    const nearby = nearbyTarget && nearbyTarget.kind === "plot" && nearbyTarget.index === index;
    if (nearby) drawBox(plot.x, 0.13, plot.z, 2.35, 0.025, 2.0, [0.75, 0.61, 0.31]);
    if (!plot.crop) {
      const sproutColor = [0.35, 0.67, 0.28];
      const sprouts = [
        [-0.84, -0.52], [-0.28, -0.52], [0.28, -0.52], [0.84, -0.52],
        [-0.84, 0.52], [-0.28, 0.52], [0.28, 0.52], [0.84, 0.52]
      ];
      sprouts.forEach(([dx, dz]) => {
        drawBox(plot.x + dx, 0.3, plot.z + dz, 0.09, 0.36, 0.09, sproutColor);
        drawSphere(plot.x + dx - 0.1, 0.36, plot.z + dz, 0.26, 0.13, 0.17, sproutColor);
        drawSphere(plot.x + dx + 0.1, 0.42, plot.z + dz, 0.24, 0.13, 0.16, [0.43, 0.73, 0.3]);
      });
      drawBox(plot.x + 1.08, 0.48, plot.z - 0.91, 0.08, 0.68, 0.08, [0.57, 0.37, 0.2]);
      drawBox(plot.x + 1.08, 0.8, plot.z - 0.91, 0.52, 0.28, 0.09, [0.96, 0.81, 0.4]);
      return;
    }

    const crop = CROPS[plot.crop.type];
    const progress = Math.min(1, (now - plot.crop.plantedAt) / plot.crop.growMs);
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
        if (plot.crop.type === "rosas") {
          drawSphere(px - 0.1, fruitY + 0.12, pz, 0.16, 0.17, 0.16, [1, 0.42, 0.56]);
        }
      }
    });
  }

  function drawPlayer(now, moving) {
    const x = state.player.x;
    const z = state.player.z;
    const step = moving ? Math.sin(now / 90) * 0.18 : 0;
    drawSphere(x, -0.12, z, 0.9, 0.07, 0.65, [0.25, 0.47, 0.24]);
    drawBox(x - 0.18, 0.22 + Math.max(0, step), z, 0.18, 0.48, 0.2, [0.48, 0.29, 0.18]);
    drawBox(x + 0.18, 0.22 + Math.max(0, -step), z, 0.18, 0.48, 0.2, [0.48, 0.29, 0.18]);
    drawBox(x, 0.86, z, 0.63, 0.88, 0.42, [0.24, 0.57, 0.34]);
    drawBox(x - 0.39, 0.85 + step, z, 0.2, 0.67, 0.23, [0.24, 0.57, 0.34]);
    drawBox(x + 0.39, 0.85 - step, z, 0.2, 0.67, 0.23, [0.24, 0.57, 0.34]);
    drawSphere(x, 1.52, z, 0.53, 0.56, 0.5, [0.94, 0.7, 0.51]);
    drawSphere(x - 0.13, 1.56, z + 0.23, 0.065, 0.07, 0.05, [0.18, 0.16, 0.13]);
    drawSphere(x + 0.13, 1.56, z + 0.23, 0.065, 0.07, 0.05, [0.18, 0.16, 0.13]);
    drawSphere(x, 1.43, z + 0.26, 0.08, 0.07, 0.07, [0.88, 0.48, 0.34]);
    drawBox(x, 1.82, z, 0.76, 0.13, 0.7, [0.93, 0.7, 0.25]);
    drawCone(x, 1.99, z, 0.48, 0.35, 0.46, [0.88, 0.58, 0.19], 8);
  }

  function drawWorker(worker, now) {
    const working = now < worker.workingUntil;
    const step = worker.moving ? Math.sin(now / 95) * 0.15 : 0;
    const torsoY = working ? 0.72 : 0.86;
    const headY = working ? 1.25 : 1.52;
    drawSphere(worker.x, -0.12, worker.z, 0.82, 0.06, 0.62, [0.25, 0.45, 0.24]);
    drawBox(worker.x - 0.16, 0.22 + Math.max(0, step), worker.z, 0.17, 0.45, 0.18, [0.22, 0.31, 0.47]);
    drawBox(worker.x + 0.16, 0.22 + Math.max(0, -step), worker.z, 0.17, 0.45, 0.18, [0.22, 0.31, 0.47]);
    drawBox(worker.x, torsoY, worker.z, 0.58, 0.72, 0.4, [0.28, 0.47, 0.74]);
    drawBox(worker.x - 0.36, torsoY, worker.z, 0.18, 0.53, 0.2, [0.28, 0.47, 0.74]);
    drawBox(worker.x + 0.37, working ? 0.43 : torsoY, worker.z + (working ? 0.2 : 0), 0.18, 0.55, 0.2, [0.28, 0.47, 0.74]);
    drawSphere(worker.x, headY, worker.z, 0.47, 0.48, 0.45, [0.91, 0.66, 0.48]);
    drawBox(worker.x, headY + 0.27, worker.z, 0.62, 0.11, 0.58, [0.32, 0.66, 0.3]);
    drawBox(worker.x, headY + 0.39, worker.z, 0.4, 0.18, 0.38, [0.26, 0.57, 0.26]);
    drawBox(worker.x - 0.38, 0.53, worker.z - 0.24, 0.27, 0.43, 0.3, [0.57, 0.34, 0.17]);
    if (working) {
      drawBox(worker.x + 0.56, 0.34, worker.z + 0.27, 0.06, 0.85, 0.06, [0.55, 0.35, 0.19]);
      drawSphere(worker.x + 0.56, 0.79, worker.z + 0.27, 0.19, 0.16, 0.19, [0.75, 0.55, 0.27]);
    }
  }

  function drawCustomer(visitor, now) {
    const colors = CUSTOMER_COLORS[visitor.appearance];
    const step = visitor.moving ? Math.sin(now / 100 + visitor.appearance) * 0.12 : 0;
    drawSphere(visitor.x, -0.12, visitor.z, 0.72, 0.05, 0.55, [0.28, 0.45, 0.25]);
    drawBox(visitor.x - 0.14, 0.22 + Math.max(0, step), visitor.z, 0.16, 0.45, 0.17, colors.pants);
    drawBox(visitor.x + 0.14, 0.22 + Math.max(0, -step), visitor.z, 0.16, 0.45, 0.17, colors.pants);
    drawBox(visitor.x, 0.88, visitor.z, 0.58, 0.78, 0.39, colors.shirt);
    drawBox(visitor.x - 0.35, 0.82 + step, visitor.z, 0.17, 0.53, 0.18, colors.shirt);
    drawBox(visitor.x + 0.35, 0.82 - step, visitor.z, 0.17, 0.53, 0.18, colors.shirt);
    drawSphere(visitor.x, 1.5, visitor.z, 0.46, 0.48, 0.43, [0.92, 0.68, 0.51]);
    drawSphere(visitor.x, 1.74, visitor.z, 0.48, 0.2, 0.45, visitor.appearance === 1 ? [0.25, 0.22, 0.19] : [0.45, 0.29, 0.18]);
    drawBox(visitor.x + 0.44, 0.62, visitor.z + 0.12, 0.25, 0.32, 0.25, [0.8, 0.56, 0.27]);
    if (visitor.phase === "comprando") {
      drawSphere(visitor.x + 0.45, 0.88, visitor.z + 0.12, 0.12, 0.12, 0.12, [0.97, 0.77, 0.25]);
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
      drawTractorComponent(meshes.sphere, localX, 0.38, localZ, 0.62, 0.65, 0.4, [0.13, 0.15, 0.13], angle);
      drawTractorComponent(meshes.sphere, localX, 0.38, localZ + Math.sign(localZ) * 0.04, 0.25, 0.27, 0.08, [0.72, 0.72, 0.65], angle);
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

  function updateWorker(worker, deltaSeconds) {
    const now = Date.now();
    if (now < worker.workingUntil) {
      worker.moving = false;
      return false;
    }

    const targets = [];
    state.plots.forEach((plot, index) => {
      const point = { x: plot.x + 1.25, z: plot.z + 0.75 };
      if (!plot.crop) {
        if (state.money >= CROPS[selectedSeed].cost) {
          targets.push({ kind: "plant", plot, index, point });
        }
      } else if (now - plot.crop.plantedAt >= plot.crop.growMs) {
        targets.push({ kind: "plot", plot, index, point });
      }
    });
    if (state.eggs > 0) {
      const coop = getCoopLayout();
      const point = { x: coop.right - 0.35, z: coop.front + 0.45 };
      targets.push({ kind: "coop", point });
    }
    if (state.milk > 0) {
      targets.push({ kind: "cowPen", point: { x: COW_PEN.x, z: COW_PEN.z + 2.4 } });
    }
    if (state.wool > 0) {
      targets.push({ kind: "sheepPen", point: { x: SHEEP_PEN.x, z: SHEEP_PEN.z + 2.4 } });
    }
    Object.entries(BUSINESS_SUPPLIES).forEach(([kind, supplies]) => {
      if (!supplies.some(key => state.inventory[key] > 0)) return;
      const shop = CITY_SHOPS[kind];
      targets.push({ kind, point: { x: shop.x - 2.3, z: shop.z } });
    });
    const hasShopSupplies = Object.values(BUSINESS_SUPPLIES).some(supplies =>
      supplies.some(key => state.inventory[key] > 0)
    );
    if (!hasShopSupplies && inventoryCount() > 0) {
      targets.push({ kind: "market", point: { x: 6, z: -6 } });
    }

    let target = targets.reduce((nearest, candidate) => {
      const distance = Math.hypot(worker.x - candidate.point.x, worker.z - candidate.point.z);
      return !nearest || distance < nearest.distance ? { ...candidate, distance } : nearest;
    }, null);
    if (!target) {
      const index = worker.patrolIndex % state.plots.length;
      const plot = state.plots[index];
      target = { kind: "patrol", index, point: { x: plot.x + 1.25, z: plot.z + 0.75 } };
    }

    const angle = moveAgent(worker, target.point, deltaSeconds, 2.35);
    if (worker.moving) worker.angle = angle;
    const distance = Math.hypot(worker.x - target.point.x, worker.z - target.point.z);
    if (distance > 0.65 || now < worker.nextWorkAt) return worker.moving;

    if (target.kind === "plant" && !target.plot.crop) {
      const crop = CROPS[selectedSeed];
      if (state.money < crop.cost) return worker.moving;
      state.money -= crop.cost;
      target.plot.crop = {
        type: selectedSeed,
        plantedAt: now,
        growMs: crop.growMs / (state.watering ? 2 : 1)
      };
      worker.workingUntil = now + 800;
      worker.nextWorkAt = now + 3000;
      worker.patrolIndex = (target.index + 1) % state.plots.length;
      announce(`El operario sembró ${crop.name.toLowerCase()} en una parcela libre.`);
      updateHud();
      saveGame();
      return true;
    }
    if (target.kind === "plot" && target.plot.crop) {
      const crop = CROPS[target.plot.crop.type];
      state.inventory[target.plot.crop.type] += 1;
      target.plot.crop = null;
      worker.workingUntil = now + 800;
      worker.nextWorkAt = now + 3000;
      worker.patrolIndex = (target.index + 1) % state.plots.length;
      showFloating(`+1 ${crop.icon}`, elements.inventoryTotal);
      announce(`El operario recogió ${crop.name.toLowerCase()} y llevó el producto a la granja.`);
      updateHud();
      saveGame();
      return true;
    }
    const resourceTargets = {
      coop: { stock: "eggs", inventory: "eggs", icon: "🥚", name: "huevos" },
      cowPen: { stock: "milk", inventory: "leche", icon: "🥛", name: "leche" },
      sheepPen: { stock: "wool", inventory: "lana", icon: "🧶", name: "lana" }
    };
    const resource = resourceTargets[target.kind];
    if (resource && state[resource.stock] > 0) {
      const collected = state[resource.stock];
      state.inventory[resource.inventory] += collected;
      state[resource.stock] = 0;
      worker.workingUntil = now + 800;
      worker.nextWorkAt = now + 3000;
      showFloating(`+${collected} ${resource.icon}`, elements.inventoryTotal);
      announce(`El operario recogió ${collected} ${resource.name}.`);
      updateHud();
      saveGame();
      return true;
    }
    if (BUSINESS_SUPPLIES[target.kind] && deliverToBusiness(target.kind, worker)) {
      worker.workingUntil = now + 800;
      worker.nextWorkAt = now + 3000;
      worker.patrolIndex = (worker.patrolIndex + 1) % state.plots.length;
      return true;
    }
    if (target.kind === "market" && sellAtMarket(worker)) {
      worker.workingUntil = now + 800;
      worker.nextWorkAt = now + 3000;
      worker.patrolIndex = (worker.patrolIndex + 1) % state.plots.length;
      return true;
    }
    if (target.kind === "patrol" && now >= worker.patrolWaitUntil) {
      worker.patrolIndex = (target.index + 1) % state.plots.length;
      worker.patrolWaitUntil = now + 650;
    }
    return worker.moving;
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
    if (now >= nextTownVisitorAt && townVisitors.length < 4) {
      townVisitors.push(createTownVisitor());
      nextTownVisitorAt = now + 8500 + Math.random() * 6000;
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
    if (now >= nextVisitorAt && visitors.length < 2) {
      visitors.push(createVisitor());
      nextVisitorAt = now + 12000 + Math.random() * 5000;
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
    const target = TRACTOR_ROUTE[vehicle.targetIndex];
    const distance = Math.hypot(target.x - vehicle.x, target.z - vehicle.z);
    if (distance < 0.15) {
      vehicle.targetIndex = (vehicle.targetIndex + 1) % TRACTOR_ROUTE.length;
      return false;
    }
    vehicle.angle = moveAgent(vehicle, target, deltaSeconds, 3.2);
    return true;
  }

  function processBusinesses() {
    const bakery = state.businesses.bakery;
    if (bakery.stock.harina > 0 && bakery.stock.eggs > 0 && bakery.stock.leche > 0) {
      bakery.stock.harina -= 1;
      bakery.stock.eggs -= 1;
      bakery.stock.leche -= 1;
      bakery.products.tartas += 1;
    } else if (bakery.stock.harina > 0 && bakery.stock.leche > 0) {
      bakery.stock.harina -= 1;
      bakery.stock.leche -= 1;
      bakery.products.pan += 1;
    } else if (bakery.stock.cereales > 0) {
      bakery.stock.cereales -= 1;
      bakery.stock.harina += 1;
    }

    const restaurant = state.businesses.restaurant;
    if (
      restaurant.stock.carne > 0 &&
      restaurant.stock.tomates > 0 &&
      restaurant.stock.lechugas > 0 &&
      restaurant.stock.papas > 0 &&
      restaurant.stock.eggs > 0
    ) {
      restaurant.stock.carne -= 1;
      restaurant.stock.tomates -= 1;
      restaurant.stock.lechugas -= 1;
      restaurant.stock.papas -= 1;
      restaurant.stock.eggs -= 1;
      restaurant.products.platos += 1;
    }

    const clothing = state.businesses.clothing;
    if (clothing.stock.lana >= 2) {
      clothing.stock.lana -= 2;
      clothing.products.ropa += 1;
    }
  }

  function sellShopProducts() {
    const bakery = state.businesses.bakery;
    if (bakery.products.tartas > 0) {
      bakery.products.tartas -= 1;
      bakery.sold.tartas += 1;
    } else if (bakery.products.pan > 0) {
      bakery.products.pan -= 1;
      bakery.sold.pan += 1;
    }
    const restaurant = state.businesses.restaurant;
    if (restaurant.products.platos > 0) {
      restaurant.products.platos -= 1;
      restaurant.sold += 1;
    }
    const clothing = state.businesses.clothing;
    if (clothing.products.ropa > 0) {
      clothing.products.ropa -= 1;
      clothing.sold += 1;
    }
  }

  function renderWorld(now, moving) {
    if (!gl || !meshes) return;
    const rect = elements.canvas.getBoundingClientRect();
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(rect.width * pixelRatio));
    const height = Math.max(1, Math.floor(rect.height * pixelRatio));
    if (elements.canvas.width !== width || elements.canvas.height !== height) {
      elements.canvas.width = width;
      elements.canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    const player = state.player;
    const viewProjection = multiplyMatrices(
      perspectiveMatrix(Math.PI / 3.2, width / height, 0.1, 80),
      lookAtMatrix(
        [player.x + 10, 12, player.z + 13],
        [player.x, 0.5, player.z]
      )
    );
    gl.uniformMatrix4fv(locations.viewProjection, false, viewProjection);

    drawBox(6, -0.38, 0, 46, 0.5, 30, [0.39, 0.68, 0.31]);
    drawBox(0, -0.1, -3.8, 15, 0.08, 1.4, [0.79, 0.68, 0.45]);
    drawBox(5.8, -0.08, -5.7, 1.3, 0.08, 5.2, [0.79, 0.68, 0.45]);
    drawBox(-6.4, -0.08, 0.1, 1.2, 0.08, 8.7, [0.79, 0.68, 0.45]);
    drawBox(11, -0.08, -5.7, 12, 0.08, 1.4, [0.79, 0.68, 0.45]);
    drawBox(16.6, -0.08, 0, 1.4, 0.08, 15, [0.79, 0.68, 0.45]);
    drawBox(COW_PEN.x, -0.08, COW_PEN.z + 1.9, 1.05, 0.08, 4.2, [0.79, 0.68, 0.45]);
    drawBox(SHEEP_PEN.x, -0.08, SHEEP_PEN.z + 1.8, 1.05, 0.08, 4.5, [0.79, 0.68, 0.45]);
    [
      [-10, -9, 0.8], [-10, -2, 0.9], [9, 8, 0.85], [9, -1, 0.8],
      [7, 9, 0.75], [-2, -10, 0.8], [11, 9, 0.8], [12, -9, 0.75]
    ].forEach(([x, z, size]) => drawTree(x, z, size));
    drawMarket();
    drawCoop();
    drawAnimalPen(COW_PEN, state.cows, "cow");
    drawAnimalPen(SHEEP_PEN, state.sheep, "sheep");
    Object.keys(CITY_SHOPS).forEach(drawTownShop);
    state.plots.forEach((plot, index) => drawPlot(plot, index, Date.now()));
    visitors.forEach(visitor => drawCustomer(visitor, now));
    townVisitors.forEach(visitor => drawCustomer(visitor, now));
    drawTractor();
    state.workerAgents.forEach(worker => drawWorker(worker, now));
    drawPlayer(now, moving);
  }

  function updateMovement(deltaSeconds) {
    const horizontal = Number(keys.right) - Number(keys.left);
    const vertical = Number(keys.down) - Number(keys.up);
    if (!horizontal && !vertical) return false;
    const length = Math.hypot(horizontal, vertical);
    const speed = 5.2 * deltaSeconds / length;
    state.player.x = Math.max(-11, Math.min(24, state.player.x + horizontal * speed));
    state.player.z = Math.max(-11, Math.min(11, state.player.z + vertical * speed));
    return true;
  }

  function updateGameTimers() {
    const now = Date.now();
    const elapsed = Math.max(0, now - state.lastTick);
    state.lastTick = now;
    let changed = false;

    state.henTimers.forEach((timer, index) => {
      state.henTimers[index] += elapsed;
      const newEggs = Math.floor(state.henTimers[index] / 5000);
      if (newEggs > 0) {
        state.eggs += newEggs;
        state.henTimers[index] %= 5000;
        changed = true;
      }
    });

    state.cowTimers.forEach((timer, index) => {
      state.cowTimers[index] += elapsed;
      const newMilk = Math.floor(state.cowTimers[index] / 8000);
      if (newMilk > 0) {
        state.milk += newMilk;
        state.cowTimers[index] %= 8000;
        changed = true;
      }
    });

    state.sheepTimers.forEach((timer, index) => {
      state.sheepTimers[index] += elapsed;
      const newWool = Math.floor(state.sheepTimers[index] / 10000);
      if (newWool > 0) {
        state.wool += newWool;
        state.sheepTimers[index] %= 10000;
        changed = true;
      }
    });

    state.businessElapsed += elapsed;
    while (state.businessElapsed >= 2500) {
      state.businessElapsed -= 2500;
      state.businessTick += 1;
      processBusinesses();
      if (state.businessTick % 4 === 0) sellShopProducts();
      changed = true;
    }

    if (changed) {
      updateHud();
      saveGame();
    }
  }

  function gameLoop(timestamp) {
    const deltaSeconds = Math.min(0.05, Math.max(0, (timestamp - (gameLoop.lastFrame || timestamp)) / 1000));
    gameLoop.lastFrame = timestamp;
    const moving = updateMovement(deltaSeconds);
    const workerMoving = state.workerAgents.reduce(
      (moving, worker) => updateWorker(worker, deltaSeconds) || moving,
      false
    );
    const tractorMoving = updateTractor(deltaSeconds);
    updateTownVisitors(deltaSeconds);
    updateVisitors(deltaSeconds);
    if (moving || workerMoving || tractorMoving) {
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
  elements.buyWorkers.addEventListener("click", () => buyUpgrade("workers", nextWorkerPrice()));
  elements.buyWatering.addEventListener("click", () => buyUpgrade("watering", 150));
  elements.buyTractor.addEventListener("click", buyTractor);
  Object.entries(elements.seedButtons).forEach(([seed, button]) => {
    button.addEventListener("click", () => selectSeed(seed));
  });
  elements.interactButton.addEventListener("click", interact);
  document.getElementById("continue-game").addEventListener("click", () => {
    elements.victoryModal.hidden = true;
    elements.buyTractor.focus();
  });
  document.getElementById("restart-game").addEventListener("click", () => {
    if (!window.confirm("¿Empezar una partida nueva? Se borrará el progreso guardado.")) return;
    try {
      window.localStorage.removeItem(SAVE_KEY);
      window.location.reload();
    } catch (error) {
      console.error("No se pudo borrar la partida guardada.", error);
      saveErrorMessage = "No se pudo borrar la partida guardada.";
      updateHud();
    }
  });

  function directionForKey(key) {
    if (key === "w" || key === "arrowup") return "up";
    if (key === "s" || key === "arrowdown") return "down";
    if (key === "a" || key === "arrowleft") return "left";
    if (key === "d" || key === "arrowright") return "right";
    return null;
  }

  document.addEventListener("keydown", event => {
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
  window.addEventListener("blur", () => Object.keys(keys).forEach(direction => { keys[direction] = false; }));
  document.querySelectorAll(".move-pad button").forEach(button => {
    const direction = button.dataset.direction;
    button.addEventListener("pointerdown", event => {
      event.preventDefault();
      keys[direction] = true;
      button.setPointerCapture(event.pointerId);
    });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(eventName => {
      button.addEventListener(eventName, () => { keys[direction] = false; });
    });
  });

  loadGame();
  if (!saveErrorMessage) elements.saveStatus.textContent = "Guardado automático activo en este dispositivo.";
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
  if (state.tractor && !state.victoryShown) checkVictory(true);
  else checkVictory(false);
  window.setInterval(saveGame, 1000);
  window.addEventListener("pagehide", saveGame);
  requestAnimationFrame(gameLoop);
})();

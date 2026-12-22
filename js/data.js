(() => {
  const CROPS = {
    verduras:   { name: "Verduras",   icon: "🥕", cost: 5,  growMs: 15000, value: 15, color: [0.98, 0.53, 0.12], category: "food",   unlockLevel: 1 },
    cereales:   { name: "Cereales",   icon: "🌾", cost: 8,  growMs: 20000, value: 20, color: [0.88, 0.68, 0.23], category: "food",   unlockLevel: 1 },
    maiz:       { name: "Maíz",       icon: "🌽", cost: 10, growMs: 30000, value: 25, color: [0.96, 0.76, 0.19], category: "food",   unlockLevel: 2 },
    lechugas:   { name: "Lechugas",   icon: "🥬", cost: 8,  growMs: 25000, value: 22, color: [0.35, 0.68, 0.28], category: "food",   unlockLevel: 2 },
    tomates:    { name: "Tomates",    icon: "🍅", cost: 12, growMs: 40000, value: 30, color: [0.88, 0.22, 0.16], category: "food",   unlockLevel: 3 },
    papas:      { name: "Papas",      icon: "🥔", cost: 10, growMs: 45000, value: 28, color: [0.66, 0.48, 0.27], category: "food",   unlockLevel: 3 },
    algodon:    { name: "Algodón",    icon: "🌱", cost: 16, growMs: 60000, value: 48, color: [0.90, 0.93, 0.86], category: "food",   unlockLevel: 4 },
    rosas:      { name: "Rosas",      icon: "🌹", cost: 15, growMs: 40000, value: 45, color: [0.91, 0.20, 0.36], category: "flower", unlockLevel: 1 },
    margaritas: { name: "Margaritas", icon: "🌼", cost: 10, growMs: 25000, value: 30, color: [0.99, 0.96, 0.82], category: "flower", unlockLevel: 1 },
    claveles:   { name: "Claveles",   icon: "🌺", cost: 12, growMs: 35000, value: 36, color: [0.95, 0.32, 0.55], category: "flower", unlockLevel: 2 },
    tulipanes:  { name: "Tulipanes",  icon: "🌷", cost: 14, growMs: 50000, value: 42, color: [0.97, 0.45, 0.64], category: "flower", unlockLevel: 3 },
    girasoles:  { name: "Girasoles",  icon: "🌻", cost: 16, growMs: 70000, value: 50, color: [0.99, 0.82, 0.14], category: "flower", unlockLevel: 4 },
    amapolas:   { name: "Amapolas",   icon: "🏵️", cost: 13, growMs: 50000, value: 39, color: [0.94, 0.24, 0.18], category: "flower", unlockLevel: 4 },
    lavanda:    { name: "Lavanda",    icon: "🪻", cost: 18, growMs: 80000, value: 58, color: [0.62, 0.42, 0.88], category: "flower", unlockLevel: 5 },
    lirios:     { name: "Lirios",     icon: "🪷", cost: 20, growMs: 90000, value: 65, color: [0.98, 0.72, 0.82], category: "flower", unlockLevel: 5 },
    orquideas:  { name: "Orquídeas",  icon: "🌸", cost: 22, growMs: 100000, value: 72, color: [0.96, 0.52, 0.86], category: "flower", unlockLevel: 6 }
  };

  const ANIMAL_UNLOCK_LEVEL = { hen: 1, sheep: 2, cow: 3 };

  const EXTRA_RESOURCES = {
    eggs:  { value: 20, plural: "huevos",  singular: "huevo",          icon: "🥚" },
    leche: { value: 28, plural: "leche",   singular: "litro de leche", icon: "🥛" },
    lana:  { value: 32, plural: "lana",    singular: "vellón de lana", icon: "🧶" },
    carne: { value: 36, plural: "carne",   singular: "ración de carne", icon: "🥩" }
  };

  const RESOURCE_VALUES = {};
  const RESOURCE_NAMES = {};
  const RESOURCE_SINGULAR = {};
  const RESOURCE_ICONS = {};

  Object.entries(CROPS).forEach(([k, c]) => {
    RESOURCE_VALUES[k] = c.value;
    RESOURCE_NAMES[k] = c.name.toLowerCase();
    RESOURCE_SINGULAR[k] = c.name.toLowerCase().replace(/s$/, "");
    RESOURCE_ICONS[k] = c.icon;
  });
  RESOURCE_SINGULAR.maiz = "maíz";
  RESOURCE_SINGULAR.claveles = "clavel";
  RESOURCE_SINGULAR.tulipanes = "tulipán";
  RESOURCE_SINGULAR.girasoles = "girasol";
  RESOURCE_SINGULAR.lavanda = "lavanda";

  Object.entries(EXTRA_RESOURCES).forEach(([k, r]) => {
    RESOURCE_VALUES[k] = r.value;
    RESOURCE_NAMES[k] = r.plural;
    RESOURCE_SINGULAR[k] = r.singular;
    RESOURCE_ICONS[k] = r.icon;
  });

  const CITY_SHOPS = {
    bakery:     { name: "panadería",      x: 29, z: -8.5, icon: "🥖", productLabel: "horneados" },
    restaurant: { name: "restaurante",    x: 40.5, z: -8.5, icon: "🍲", productLabel: "platos" },
    clothing:   { name: "tienda de ropa", x: 29, z: 8.5, icon: "🧵", productLabel: "prendas" },
    florist:    { name: "floristería",    x: 40.5, z: 8.5, icon: "💐", productLabel: "ramos" }
  };

  const TOWN_BUILDINGS = {
    library: { name: "Biblioteca",     cost: 3000,  x: 52, z: -8.5, icon: "📚", unlockLevel: 2, materials: { bricks: 3, glass: 2, tools: 0 } },
    townhall: { name: "Ayuntamiento",  cost: 6000,  x: 15, z: 24, icon: "🏛️", unlockLevel: 2, materials: { bricks: 4, glass: 2, tools: 2 } },
    school:  { name: "Colegio",        cost: 5000,  x: 29, z: 32, icon: "🏫", unlockLevel: 2, materials: { bricks: 4, glass: 2, tools: 1 } },
    hospital: { name: "Hospital",      cost: 9000,  x: 40.5, z: 32, icon: "🏥", unlockLevel: 3, materials: { bricks: 5, glass: 4, tools: 2 } },
    fire:    { name: "Parque de bomberos", cost: 8000, x: 52, z: 32, icon: "🚒", unlockLevel: 3, materials: { bricks: 5, glass: 2, tools: 3 } },
    cinema:  { name: "Cine",           cost: 12000, x: 15, z: 32, icon: "🎬", unlockLevel: 4, materials: { bricks: 6, glass: 5, tools: 3 } },
    burger:  { name: "Hamburguesería", cost: 4500,  x: 29, z: 23, icon: "🍔", unlockLevel: 3, materials: { bricks: 4, glass: 3, tools: 1 } },
    hotel:   { name: "Hotel Rural",    cost: 7000,  x: 40.5, z: 23, icon: "🏨", unlockLevel: 4, materials: { bricks: 6, glass: 5, tools: 2 } },
    helipad: { name: "Helipuerto",     cost: 10000, x: 52, z: 8.5, icon: "🚁", unlockLevel: 5, materials: { bricks: 8, glass: 6, tools: 4 } }
  };

  const UNLOCK_ZONES = {
    river:    { name: "Ribera del Río",      cost: 2500,  x: -5.9, z: 21.5,  unlockLevel: 2, materials: { bricks: 2, glass: 0, tools: 2 } },
    mountain: { name: "Mirador de Montaña",  cost: 6000,  x: -30, z: -20, unlockLevel: 4, materials: { bricks: 4, glass: 2, tools: 3 } },
    district: { name: "Distrito Urbano Sur", cost: 12000, x: 52, z: 23,  unlockLevel: 5, materials: { bricks: 8, glass: 6, tools: 5 } }
  };

  const SHOP_RECIPES = {
    bakery: [
      { name: "Pan campesino", icon: "🍞",         items: { cereales: 3, eggs: 2 }, unlockLevel: 1 },
      { name: "Tarta de la abuela", icon: "🍰",    items: { cereales: 3, eggs: 3, leche: 2 }, unlockLevel: 2 },
      { name: "Pan de maíz artesanal", icon: "🥖", items: { maiz: 3, cereales: 2, leche: 1 }, unlockLevel: 3 }
    ],
    restaurant: [
      { name: "Tortilla y verduras", icon: "🍳",        items: { verduras: 3, eggs: 3 }, unlockLevel: 1 },
      { name: "Ensalada campera", icon: "🥗",           items: { lechugas: 3, tomates: 2, eggs: 2 }, unlockLevel: 2 },
      { name: "Hamburguesa con papas", icon: "🍔",      items: { cow: 1, papas: 3, tomates: 2 }, unlockLevel: 3 },
      { name: "Estofado de la granja", icon: "🍲",      items: { cow: 1, verduras: 2, papas: 3 }, unlockLevel: 4 }
    ],
    clothing: [
      { name: "Abrigo de lana", icon: "🧥", items: { lana: 3 }, unlockLevel: 1 },
      { name: "Manta de lana", icon: "🧶",  items: { lana: 6 }, unlockLevel: 2 },
      { name: "Bufanda de algodón", icon: "🧣", items: { lana: 3, algodon: 2 }, unlockLevel: 4 }
    ],
    florist: [
      { name: "Ramo Silvestre", icon: "💐",  items: { rosas: 2, margaritas: 3 }, unlockLevel: 1 },
      { name: "Ramo Primaveral", icon: "🌷", items: { rosas: 3, tulipanes: 3, claveles: 2 }, unlockLevel: 3 },
      { name: "Ramo del Sol", icon: "🌻",    items: { girasoles: 3, margaritas: 2, amapolas: 2 }, unlockLevel: 4 },
      { name: "Ramo Real", icon: "🌸",       items: { orquideas: 2, lirios: 2, lavanda: 2 }, unlockLevel: 5 }
    ],
    burger: [
      { name: "Doble Burger con queso", icon: "🍔", items: { cow: 1, papas: 3, tomates: 2, leche: 1 } },
      { name: "Menú Granjero Deluxe", icon: "🍟",   items: { cow: 1, lechugas: 3, eggs: 2, papas: 3 } }
    ],
    hotel: [
      { name: "Desayuno Rural VIP", icon: "🥐",   items: { eggs: 4, leche: 3, cereales: 3 } },
      { name: "Suite Floral de Lujo", icon: "🛏️", items: { rosas: 3, tulipanes: 3, lavanda: 2 } }
    ],
    helipad: [
      { name: "Exportación Floral", icon: "💐",  items: { rosas: 5, margaritas: 5, girasoles: 4 } },
      { name: "Cargamento Agrícola", icon: "📦", items: { tomates: 6, papas: 6, cereales: 6, eggs: 4 } }
    ]
  };

  // Molino: cada tanda da varios sacos y cada saco alimenta a un animal una vez.
  const FEED_RECIPES = [
    { name: "Pienso de gallinas", icon: "🐔", animal: "hen",   items: { cereales: 2, verduras: 1 }, yields: 6, unlockLevel: 1 },
    { name: "Pienso de ovejas",   icon: "🐑", animal: "sheep", items: { cereales: 2, lechugas: 1 }, yields: 6, unlockLevel: 2 },
    { name: "Pienso de vacas",    icon: "🐄", animal: "cow",   items: { maiz: 2, cereales: 1 },     yields: 6, unlockLevel: 3 }
  ];
  const FEED_MILL = { name: "molino de pienso", x: -20, z: 26, icon: "🌾" };

  const MISSION_DEFS = {
    harvest:   { title: "🌾 Cosechador",             desc: "Cosecha cultivos o flores",   coins: 600,  cash: 3, picks: 0 },
    comandas:  { title: "📋 Maestro de Fábricas",    desc: "Elabora encargos en locales", coins: 1200, cash: 4, picks: 0 },
    mine:      { title: "⛏️ Minero Experto",         desc: "Excava rocas en la mina",     coins: 800,  cash: 2, picks: 5 },
    transport: { title: "🚂 Magnate del Transporte", desc: "Envía trenes o aviones",      coins: 1500, cash: 5, picks: 0 }
  };

  const ORDER_CUSTOMERS = ["Doña Clara", "Chef Mateo", "Lucía", "Don Paco", "Florista Ana", "Panadero Luis"];

  window.GranjaData = {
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
  };
})();

# 🌻 La Granjita Feliz

**Un juego 3D de granja y construcción de ciudad que se juega gratis en el navegador, sin instalar nada.**

👉 **[Jugar ahora](https://granja-silk.vercel.app/)** · [Política de privacidad](https://granja-silk.vercel.app/privacidad.html)

![Vista del valle de La Granjita Feliz](assets/portada.jpg)

> 🚧 **Versión beta.** El juego funciona y se puede jugar entero, pero sigue en desarrollo: algunas mecánicas y precios pueden cambiar.

## Índice

1. [De qué trata](#-de-qué-trata)
2. [Tecnologías](#-tecnologías)
3. [Cómo se juega](#-cómo-se-juega)
4. [Niveles y desbloqueos](#-niveles-y-desbloqueos)
5. [Qué hace cada parte del juego](#-qué-hace-cada-parte-del-juego)
6. [Cómo está hecho](#-cómo-está-hecho)
7. [Ejecutar en local](#-ejecutar-en-local)
8. [Configurar Supabase, Vercel y Google](#-configurar-supabase-vercel-y-google)

---

## 🌾 De qué trata

Empiezas con **500 €** y **2 parcelas**. A partir de ahí plantas, cosechas, crías animales, fabricas productos y atiendes a los vecinos hasta convertir una pequeña granja en un pueblo con tiendas, colegio, hospital, bomberos, ayuntamiento, cine, tren y helipuerto. Está inspirado en *Township* y *Farm Valley*.

El ciclo del juego es siempre el mismo, y crece contigo:

```text
Plantar y dar de comer -> Recoger -> Fabricar o vender -> Ganar dinero y XP -> Subir de nivel -> Desbloquear y ampliar
```

- **No hay final:** puedes ampliar la granja mientras quede terreno libre y "renacer" para empezar de nuevo con ventajas permanentes.
- **No hay pagos reales:** los euros y los Billetes son monedas del juego.
- **Tu partida te sigue:** con una cuenta, continúas en otro dispositivo.

| Atardecer | Noche |
|---|---|
| ![El valle al atardecer](assets/valle-atardecer.jpg) | ![El valle de noche](assets/valle-noche.jpg) |

---

## 💻 Tecnologías

El lenguaje principal es **JavaScript**. El juego no usa ningún motor ni framework: el 3D está programado directamente sobre WebGL.

| Tecnología | Para qué se usa |
|---|---|
| **JavaScript** | Toda la lógica: cultivos, animales, economía, misiones, guardado y motor 3D |
| **WebGL y GLSL** | Dibujar el mundo 3D: luz, sombras, agua, césped y montañas |
| **HTML5** | Estructura de la página, paneles y ventanas |
| **CSS3** | Diseño visual y adaptación a móvil |
| **SQL (PostgreSQL)** | Tablas, permisos y automatismos de la base de datos |
| **Supabase** | Cuentas de usuario (correo y Google) y partidas en la nube |
| **Vercel** | Alojamiento, función de configuración y cabeceras de seguridad |
| **Service Worker y manifiesto web** | Instalar el juego como aplicación y conservar una copia de sus archivos |

---

## 🧭 Cómo se juega

### Controles

| Acción | Ordenador | Móvil |
|---|---|---|
| Moverse | `W` `A` `S` `D` o flechas | Joystick en pantalla |
| Plantar, recoger, interactuar | `E` o espacio | Botón de interacción o carteles del mapa |
| Mover la cámara | Arrastrar con el ratón | Arrastrar con el dedo |
| Zoom | Rueda del ratón o ➕ / ➖ | ➕ / ➖ |
| Vista aérea / volver al granjero | 🗺️ / 🎯 | 🗺️ / 🎯 |
| Entrar en una tienda, el molino o un corral | Clic en el edificio | Tocar el edificio |
| Salir de un interior | `Esc` o 🚪 *Salir* | 🚪 *Salir* |
| Mover edificios | 🏗️ y arrastrar | 🏗️ y arrastrar |
| Cambiar día, atardecer o noche | ☀️ | ☀️ |

### Primeros pasos

1. Acércate a una parcela vacía, elige una semilla y espera a que crezca (entre 15 segundos y algo más de minuto y medio).
2. Recoge la cosecha: se guarda en el granero.
3. Decide qué hacer con ella: venderla en el mercado, guardarla para un pedido o fabricar algo con ella.
4. Compra gallinas y dales de comer: empiezas con 6 sacos de pienso. Para hacer más, entra en el molino.
5. Entra en **👤 Perfiles** para guardar la partida en la nube, con Google o con tu correo.

La primera vez aparece un tutorial breve. Puedes repetirlo con **❓ Cómo jugar**, al pie de la página.

**Instalar en el móvil:** en Android, menú ⋮ → *Instalar aplicación*; en iPhone, *Compartir* → *Añadir a pantalla de inicio*.

---

## ⭐ Niveles y desbloqueos

Casi todo lo que haces da **experiencia (XP)**. Cada nivel cuesta más que el anterior: 120 XP para llegar al nivel 2, 280 más para el 3, 520 más para el 4, 840 más para el 5 y 1.240 más para el 6, y así sin límite.

**Cada subida de nivel regala** 5 Billetes, 3 picos y dinero: el nuevo nivel × 250 € (500 € al llegar al nivel 2, 750 € al 3...).

### Qué se desbloquea en cada nivel

| Nivel | Cultivos y flores | Animales | Edificios y zonas | Recetas nuevas |
|:---:|---|---|---|---|
| **1** | Verduras, cereales, rosas, margaritas | Gallinas | — | Pan campesino, Tortilla y verduras, Abrigo de lana, Ramo Silvestre |
| **2** | Maíz, lechugas, claveles | Ovejas | Biblioteca, Colegio, Ayuntamiento, Ribera del Río | Tarta de la abuela, Ensalada campera, Manta de lana |
| **3** | Tomates, papas, tulipanes | Vacas | Hamburguesería, Hospital, Bomberos | Pan de maíz, Hamburguesa con papas, Ramo Primaveral |
| **4** | Algodón, girasoles, amapolas | — | Hotel Rural, Cine, Mirador de Montaña | Estofado, Bufanda de algodón, Ramo del Sol |
| **5** | Lavanda, lirios | — | Helipuerto, Distrito Urbano Sur | Ramo Real |
| **6** | Orquídeas | — | — | — |

Desde el nivel 6 ya está todo disponible. Seguir subiendo da recompensas cada vez mayores.

### Cómo se consigue XP

| Acción | XP |
|---|---:|
| Ganar dinero | 1 por cada 25 € (mínimo 1) |
| Construir una vivienda | 25 |
| Fundir un lingote | 40 |
| Completar una misión | 45 |
| Ampliar el granero | 50 |
| Ganar el minijuego Match-3 | 60 |
| Desbloquear una zona | 75 |
| Construir un edificio | 90 |
| Recoger el tren | 30 a 55 |
| Enviar el avión | 80 a 140 |

---

## 🎮 Qué hace cada parte del juego

### 🥕 Cultivos y flores

Hay **16 cultivos**: 7 de huerto y 9 flores. Los rápidos dan dinero antes, pero llenan el granero; los lentos valen más por cada hueco que ocupan.

| Cultivo | Nivel | Semilla | Crece en | Se vende por |
|---|:---:|---:|---:|---:|
| 🥕 Verduras | 1 | 5 € | 15 s | 15 € |
| 🌾 Cereales | 1 | 8 € | 20 s | 20 € |
| 🌼 Margaritas | 1 | 10 € | 25 s | 30 € |
| 🌹 Rosas | 1 | 15 € | 40 s | 45 € |
| 🥬 Lechugas | 2 | 8 € | 25 s | 22 € |
| 🌽 Maíz | 2 | 10 € | 30 s | 25 € |
| 🌺 Claveles | 2 | 12 € | 35 s | 36 € |
| 🥔 Papas | 3 | 10 € | 45 s | 28 € |
| 🍅 Tomates | 3 | 12 € | 40 s | 30 € |
| 🌷 Tulipanes | 3 | 14 € | 50 s | 42 € |
| 🏵️ Amapolas | 4 | 13 € | 50 s | 39 € |
| 🌱 Algodón | 4 | 16 € | 1 min | 48 € |
| 🌻 Girasoles | 4 | 16 € | 1 min 10 s | 50 € |
| 🪻 Lavanda | 5 | 18 € | 1 min 20 s | 58 € |
| 🪷 Lirios | 5 | 20 € | 1 min 30 s | 65 € |
| 🌸 Orquídeas | 6 | 22 € | 1 min 40 s | 72 € |

La primera parcela que compras cuesta 50 €, y cada una de las siguientes, 50 € más que la anterior. Las 24 primeras rodean la avenida; las demás van al campo del sur y a los huecos libres del valle.

### 🐔 Animales

| Animal | Nivel | Precio | Produce | Cada | Valor | Su pienso (6 sacos) |
|---|:---:|---:|---|---:|---:|---|
| 🐔 Gallina | 1 | 30 € | 1 huevo | 20 s | 20 € | 2 cereales y 1 verdura |
| 🐑 Oveja | 2 | 130 € | 1 vellón de lana | 30 s | 32 € | 2 cereales y 1 lechuga |
| 🐄 Vaca | 3 | 180 € | 1 litro de leche | 40 s | 28 € | 2 maíz y 1 cereal |

Los animales **solo producen si comen**, como en *Township*:

1. Fabrica sacos en el **🌾 molino de pienso** con tus cosechas (15 segundos por tanda).
2. Entra en el corral y da de comer: cada saco alimenta a un animal.
3. Cuando termina de comer, deja su producto. Recógelo y volverá a tener hambre.

En el mapa, 🍽️ indica cuántos tienen hambre. Se pueden comprar de 1 en 1, de 5 en 5, de 10 en 10 o al máximo.

Los animales están vivos: caminan por su corral, se paran a pastar, mueven la cola y las gallinas picotean con sus pollitos. Para que el juego vaya fluido se dibujan como máximo 14 gallinas, 10 vacas y 10 ovejas, aunque todas las que tengas siguen produciendo.

### 🧺 Granero

Guarda todo lo que recoges. Empieza con **150 espacios** y se amplía de 30 en 30 con ladrillos, cristales y herramientas, o de 50 en 50 con dinero: 50.000 € la primera vez, 100.000 € la segunda, 150.000 € la tercera... Si está lleno, no puedes recoger más.

### 💰 Mercado: vender con cabeza

Al tocar el mercado eliges **qué vender y qué guardar**: una unidad, todo lo de un producto, solo lo que te sobra (sin tocar lo que piden los vecinos y el tren) o todo.

**Los precios cambian cada 4 minutos:** unos productos se pagan un **50 % más** (📈) y otros un **30 % menos** (📉). Son dos de cada en cuanto tienes 8 productos disponibles; al principio, uno de cada.

Ahí está la estrategia: el granero es limitado, así que hay que elegir entre vender ya, esperar a un precio mejor, atender un pedido o fabricar. Cada receta indica cuánto ganas, cuánto valdrían sus ingredientes sin fabricar y cuántos huecos libera. Lo fabricado pasa al mostrador y no ocupa granero.

### 🏘️ Tiendas: fabricar y vender

Cada tienda transforma tus productos en artículos que valen más: la mayoría de los encargos pagan **un 80 % más** que sus ingredientes por separado. Las recetas de mayor nivel añaden un 8 % por cada nivel de desbloqueo.

**Al pulsar una tienda entras en ella.** Dentro ves primero lo que puedes fabricar con lo que hay en tu granero y, después, qué ingredientes te faltan para lo demás. Pulsa una receta para prepararla; al terminar aparece en el mostrador, donde puedes venderla o guardarla para un pedido.

**Casillas de producción:** cada tienda y el molino pueden tener 3 productos en cola. Ganas una casilla más por cada 40 habitantes (4 viviendas), hasta un máximo de 8 gratis. Si necesitas más, cada tienda te vende casillas: la primera cuesta 5.000 € y cada una dobla el precio de la anterior.

![El interior de la panadería](assets/interior-panaderia.jpg)

Cada edificio tiene su propia forma y un letrero con su logotipo: una tarta en la panadería, un plato en el restaurante, una camiseta en la tienda de ropa, una flor en la floristería, etc.

| Tienda | Qué fabrica | Tiempo |
|---|---|---:|
| 🥖 Panadería | Pan y tartas con cereales, maíz, huevos y leche | 32 s |
| 🍲 Restaurante | Tortillas, ensaladas, hamburguesas y estofados | 35 s |
| 🧵 Tienda de ropa | Abrigos, mantas y bufandas de lana y algodón | 30 s |
| 💐 Floristería | Ramos que combinan varias flores | 28 s |
| 🍔 Hamburguesería | Menús especiales (hay que construirla) | 34 s |
| 🏨 Hotel Rural | Desayunos y suites florales (hay que construirlo) | 36 s |
| 🚁 Helipuerto | Exportaciones que pagan **2,5 veces** su valor (hay que construirlo) | 38 s |

![Tablón de pedidos y tiendas del pueblo](assets/pedidos-y-tiendas.png)

### 📋 Pedidos de los vecinos

Hay **3 pedidos** a la vez, cada uno con **3 minutos** de límite (**5 minutos** si piden algo fabricado), y pagan **un 50 % más** que la venta directa. Desde el nivel 2 pueden pedir artículos fabricados y, desde el nivel 3, tres productos distintos con un premio extra del 15 %. Solo piden cosas que ya puedes producir en tu nivel.

### 🏗️ Edificios y zonas

| Construcción | Nivel | Precio | Materiales (🧱 / 🪟 / 🛠️) | Ventaja |
|---|:---:|---:|:---:|---|
| 🌉 Ribera del Río | 2 | 2.500 € | 2 / 0 / 2 | +15 % de ingresos |
| 📚 Biblioteca | 2 | 3.000 € | 3 / 2 / 0 | +30 % de ingresos |
| 🏫 Colegio | 2 | 5.000 € | 4 / 2 / 1 | Cursos con mejoras permanentes |
| 🏛️ Ayuntamiento | 2 | 6.000 € | 4 / 2 / 2 | Impuestos y medidas para el pueblo |
| 🚒 Parque de bomberos | 3 | 8.000 € | 5 / 2 / 3 | Emergencias con premio |
| 🏥 Hospital | 3 | 9.000 € | 5 / 4 / 2 | Pacientes que curar |
| 🎬 Cine | 4 | 12.000 € | 6 / 5 / 3 | Taquilla de cada película |
| 🍔 Hamburguesería | 3 | 4.500 € | 4 / 3 / 1 | Nueva tienda |
| 🏔️ Mirador de Montaña | 4 | 6.000 € | 4 / 2 / 3 | +20 % de ingresos |
| 🏨 Hotel Rural | 4 | 7.000 € | 6 / 5 / 2 | Nueva tienda |
| 🚁 Helipuerto | 5 | 10.000 € | 8 / 6 / 4 | Exportaciones ×2,5 |
| 🏙️ Distrito Urbano Sur | 5 | 12.000 € | 8 / 6 / 5 | +25 % de ingresos |

**Tú eliges el sitio.** Al comprar un edificio o una vivienda aparece en el mapa: arrástralo hasta donde quieras y confirma. El recuadro se pone rojo si no cabe, y no se cobra nada hasta colocarlo. Con el botón 🏗️ también puedes mover las tiendas, los corrales, el molino y las casas que ya tienes.

**🏡 Viviendas:** cada una suma 10 habitantes y un 10 % de ingresos. También aumenta la demanda, así que llegan más pedidos grandes. La primera que construyes cuesta 400 €, y el precio sube 400 € con cada una. En el mapa se ven hasta 16.

### 🏫 Edificios públicos

Se entra en ellos tocándolos en el mapa, y en cada uno se hace algo distinto:

| Edificio | Qué se hace dentro |
|---|---|
| 🏫 **Colegio** | Pagas un curso (dinero, verduras y huevos para el comedor) y la mejora es para siempre: cultivos, animales, fabricación o ventas, un **5 %** por nivel y hasta 5 niveles de cada uno. Solo hay un aula, así que hay que elegir. |
| 🏥 **Hospital** | Llegan pacientes a sus **3 camas**. Cada dolencia necesita productos concretos del granero, tarda 30 segundos en curarse y paga un **70 % más** que el mercado, más 60 €. |
| 🚒 **Bomberos** | Cada 3 minutos hay un aviso y tres equipos para elegir. Si aciertas, cobras el premio completo y un material de obra; si no, una cuarta parte. |
| 🏛️ **Ayuntamiento** | Recoges 20 € por vivienda y minuto (se acumulan 30 minutos) y apruebas **una** medida: ventas, cultivos, fabricación o animales, con un 10 % de mejora. |
| 🎬 **Cine** | Alquilas una película de 2, 5 o 10 minutos. La taquilla crece con los habitantes, y las palomitas (con tu maíz) la suben un 50 %. |
| 📚 **Biblioteca** | Una pregunta de cultura general con premio, además de su +30 % de ingresos. |

### 🚂 Tren y ✈️ avión

- **Tren:** pide 2 productos y vuelve en 15 a 22 segundos con ladrillos, cristales, herramientas y picos. Se puede acelerar con 2 Billetes.
- **Avión:** pide 3 productos y paga al instante entre 2,2 y 3 veces su valor, además de Billetes y materiales.

Son la forma barata de conseguir materiales de construcción. Si tienes prisa, puedes comprarlos: 600 € cada ladrillo, 800 € cada cristal y 1.000 € cada herramienta. Al construir, si te falta alguno, el precio ya lo incluye.

### ⛏️ Mina y fundición

Cada pico rompe una roca, que puede esconder cobre, plata, oro, Billetes o monedas. Con **1 de oro**, o con **2 de cobre y 1 de plata**, fundes un **lingote**: cada uno acelera los cultivos un **15 %**. Empiezas con 8 picos, y 5 más cuestan 250 €.

### 💎 Minijuego Match-3

Un tablero de 6×6 en el que se unen iconos iguales. Si llegas a **120 puntos en 12 movimientos**, ganas 1.500 €, 2 ladrillos, 2 cristales, 5 Billetes y 60 XP.

### 🎯 Misiones

| Misión | Primer objetivo | Premio |
|---|---|---|
| 🌾 Cosechador | 10 cosechas | 600 € y 3 Billetes |
| 📋 Maestro de Fábricas | 2 encargos | 1.200 € y 4 Billetes |
| ⛏️ Minero Experto | 10 rocas | 800 €, 2 Billetes y 5 picos |
| 🚂 Magnate del Transporte | 2 envíos | 1.500 € y 5 Billetes |

Al completar una misión aparece otra igual con un objetivo un 80 % mayor.

![Misiones, estación, mina y construcción](assets/misiones-y-township.png)

### 🚜 Mejoras y automatización

- **💧 Regador automático (2.500 €):** los cultivos crecen el doble de rápido.
- **🚜 Tractor Dorado (15.000 €):** cosecha y siembra solo, y duplica lo que pagan las ventas, los encargos y los pedidos.

### ⚡ Eventos y recompensas

- **Hora Dorada:** los ingresos valen el doble durante 45 segundos.
- **Lluvia Fértil:** lo que plantas crece el doble de rápido durante 45 segundos.
- **🎁 Cada 50.000 € ganados:** un premio al azar, como tierra, animales, 5.000 € o cosechas.
- **🌙 Mientras no juegas:** los cultivos siguen creciendo, los animales que estaban comiendo terminan su producto y las tiendas acaban su cola, con un máximo de 8 horas.

### 🌟 Renacimiento

Al ganar 50.000 € puedes reiniciar la granja a cambio de **Semillas Doradas**: una por cada 50.000 € ganados. Cada semilla suma **un 25 % de ingresos para siempre**. Pierdes el dinero, los animales, los edificios y el nivel, pero conservas las semillas.

### 🎵 Música y sonido

Suena una melodía de granja propia, compuesta para el juego y generada por código. Al entrar en una tienda se oye la campanilla, y en un corral, la verja y los animales que viven en él. El botón 🎵 quita solo la música y 🔊 todo el sonido.

### 💾 Cuentas y guardado

- **Sin cuenta:** la partida se guarda en el navegador.
- **Con cuenta de Google o correo:** además se guarda en la nube y se recupera en cualquier dispositivo.
- **Copia de seguridad:** con *Exportar* e *Importar* descargas y recuperas la partida en un archivo.

---

## 🧩 Cómo está hecho

### Estructura del proyecto

| Archivo | Qué contiene |
|---|---|
| [`index.html`](index.html) | La página: paneles, botones y ventanas |
| [`style.css`](style.css) | El diseño visual y la adaptación a móvil |
| [`script.js`](script.js) | La lógica del juego, el motor 3D, el guardado y el inicio de sesión |
| [`js/data.js`](js/data.js) | Los datos del juego: cultivos, recetas, edificios, zonas y misiones |
| [`js/city.js`](js/city.js) | Qué se puede hacer en cada edificio público |
| [`js/models.js`](js/models.js) | Las formas de las montañas y de las personas |
| [`js/sound.js`](js/sound.js) | La música, los efectos y las voces de los animales |
| [`js/math3d.js`](js/math3d.js) | Las matemáticas de la cámara y los objetos 3D |
| [`js/supabase.js`](js/supabase.js) | La conexión con Supabase |
| [`api/config.js`](api/config.js) | Función de Vercel que entrega la configuración pública |
| [`supabase/schema.sql`](supabase/schema.sql) | Las tablas y permisos de la base de datos |
| [`sw.js`](sw.js) y [`manifest.webmanifest`](manifest.webmanifest) | La instalación como aplicación |
| [`vercel.json`](vercel.json) | Las cabeceras de seguridad |
| [`privacidad.html`](privacidad.html) | La política de privacidad |

### El motor 3D

El mundo se construye con piezas sencillas (cajas, esferas, conos y montañas generadas por código) y se dibuja con programas propios en GLSL:

- **Sombras reales** calculadas desde la posición del sol.
- **Césped, tierra y roca** con textura generada por fórmulas, sin imágenes.
- **Agua animada** con reflejos, espuma en las orillas y una cascada.
- **Un valle con vida:** vecinos y perros que pasean por las calles, familias de patos y una barca que recorre el río hasta el mar.
- **Montañas con relieve:** crestas, roca, pradera y nieve donde se posa.
- **Personas modeladas** con cara, peinado, manos y el uniforme de su oficio.
- **Interiores en 3D** de las tiendas, los edificios públicos, el molino y los corrales.
- **Día, atardecer, noche y lluvia**, cada uno con su luz.
- **Ajuste automático:** si el equipo va muy lento, el juego quita las sombras para ganar fluidez.

### Seguridad

- Cada jugador solo puede leer y modificar su propia partida, gracias a las reglas de la base de datos (RLS).
- En el navegador solo se usa la clave pública de Supabase.
- Una política de seguridad de contenido limita qué código y conexiones permite la página.

---

## 🚀 Ejecutar en local

No hace falta instalar dependencias. Desde la carpeta del proyecto:

```bash
python -m http.server 8080
```

Después abre `http://localhost:8080`. Podrás jugar sin cuenta; para usar el inicio de sesión en local, sigue el paso 5 del apartado siguiente.

---

## 🔧 Configurar Supabase, Vercel y Google

Esta parte solo hace falta si quieres publicar tu propia copia del juego.

### 1. Crear la base de datos

1. Crea un proyecto en [Supabase](https://supabase.com/).
2. En **SQL Editor**, ejecuta todo el contenido de [`supabase/schema.sql`](supabase/schema.sql).
3. En **Authentication → Providers**, activa **Email** (y **Google** con tu Client ID y Client Secret de Google Cloud Console si quieres inicio de sesión con Google).
4. En **Authentication → URL Configuration**, añade la URL de tu despliegue (por ejemplo `https://TU-APP.vercel.app`) como **Site URL** y en **Redirect URLs** (necesario para OAuth con Google y confirmación por correo).

El esquema crea:

- `public.profiles`: usuario de Supabase (`id`) y nombre de granjero.
- `public.game_saves`: una fila por usuario con el progreso completo en `save_data` (`jsonb`).
- RLS: cada usuario autenticado solo puede leer y escribir su propio perfil y partida.
- Trigger `handle_new_user`: crea automáticamente el perfil al registrarse.
- Triggers `set_updated_at`: actualiza `updated_at` cuando cambia una fila.

### 2. Conectar Supabase con Vercel

1. En Supabase abre **Project Settings → API**.
2. Copia **Project URL** y la clave pública **Publishable / anon**.
3. En Vercel abre **Settings → Environment Variables**.
4. Crea:

```text
SUPABASE_URL=https://TU-PROYECTO.supabase.co
SUPABASE_ANON_KEY=sb_publishable_...
```

5. Selecciona los entornos **Production**, **Preview** y **Development**.
6. Haz **Redeploy** para que Vercel vuelva a construir el proyecto.

La clave `anon`/`publishable` es segura para usar en el navegador. Nunca uses ni subas la clave `service_role`.

### 3. Configurar inicio de sesión con Google (OAuth)

Para activar el botón **«Continuar con Google»** (sin guardar secretos en el repositorio):

1. **Crear las credenciales en Google Cloud Console**:
   - Entra en [Google Cloud Console](https://console.cloud.google.com/) y crea o selecciona tu proyecto.
   - En el menú lateral abre **APIs y servicios → Pantalla de consentimiento de OAuth** (o *Google Auth Platform*): configura el nombre de la app, tu correo de soporte y el tipo **Externo** (*External*).
   - Abre **APIs y servicios → Credenciales** → **+ Crear credenciales → ID de cliente de OAuth** → tipo **Aplicación web**.
   - En **Orígenes de JavaScript autorizados** añade la URL de tu despliegue (por ejemplo `https://TU-APP.vercel.app`).
   - En **URIs de redireccionamiento autorizados** añade el callback de Supabase:
     ```text
     https://TU-PROYECTO.supabase.co/auth/v1/callback
     ```
   - Pulsa **Crear** y copia el **ID de cliente** (`...apps.googleusercontent.com`) y el **Secreto del cliente** (`GOCSPX-...`).

2. **Activar el proveedor en Supabase**:
   - En tu proyecto de Supabase abre **Authentication → Sign In / Providers → Google**.
   - Activa **Enable Sign in with Google**.
   - Pega el **Client ID** y el **Client Secret** obtenidos en Google Cloud y pulsa **Save**.

3. **Configurar las URLs de redirección en Supabase**:
   - Abre **Authentication → URL Configuration**.
   - En **Site URL** pon `https://TU-APP.vercel.app`.
   - En **Redirect URLs** añade `https://TU-APP.vercel.app/**` y pulsa **Save**.

4. **Publicar la app de Google (para que entre cualquier usuario)**:
   - Mientras la pantalla de consentimiento en Google Cloud esté en modo *Prueba / Testing*, solo podrán entrar los correos añadidos manualmente en *Usuarios de prueba*. Cuando quieras abrirlo a todos los jugadores, pulsa **Publicar aplicación** en Google Cloud.

> Nota de seguridad: el **Client Secret** solo se introduce en el panel de Supabase; nunca se guarda en el código fuente ni en GitHub.

### 4. Cómo funciona la conexión

- `index.html` carga `/api/config.js`.
- [`api/config.js`](api/config.js) lee las variables de Vercel en el servidor.
- El endpoint devuelve `window.SUPABASE_CONFIG` con la URL y la clave pública.
- [`js/supabase.js`](js/supabase.js) crea el cliente Supabase.
- [`script.js`](script.js) inicia sesión (por correo o Google OAuth), carga la partida remota y sincroniza el progreso.
- El guardado local continúa funcionando como respaldo.

El flujo de datos es:

```text
Vercel Environment Variables
  -> /api/config.js
  -> window.SUPABASE_CONFIG
  -> cliente Supabase
  -> Auth (Email / Google) + tablas profiles/game_saves
```

### 5. Ejecutar localmente

Para desarrollo local:

1. Copia [`supabase-config.example.js`](supabase-config.example.js) como `supabase-config.js`.
2. Pega la URL y la clave pública en ese archivo local.
3. En `index.html`, cambia la carga de `/api/config.js` por `supabase-config.js`.

`supabase-config.js` está incluido en `.gitignore`, por lo que no se subirá a GitHub.

### 6. Comprobar que los datos se guardan

1. Abre `https://TU-APP.vercel.app/api/config.js`.
2. Debe devolver JavaScript con `window.SUPABASE_CONFIG`; no debe devolver 404.
3. En la aplicación, inicia sesión con correo/contraseña o con **Continuar con Google**.
4. Espera unos segundos o pulsa **☁️ Guardar nube**.
5. En Supabase abre **Authentication → Users** y confirma que aparece el usuario.
6. Abre **Table Editor → public → game_saves**.
7. Debe aparecer una fila con el `user_id` del usuario y el progreso dentro de `save_data`.

También se puede comprobar desde **SQL Editor**:

```sql
select user_id, updated_at, save_data
from public.game_saves
order by updated_at desc;
```

El progreso completo se guarda como JSON dentro de `save_data`; no se guarda como columnas separadas.

### Seguridad incluida

- RLS impide que un usuario acceda a perfiles o partidas de otro usuario.
- Solo la clave pública `anon` se usa en el navegador; nunca añadas `service_role`.
- Las sesiones se guardan mediante Supabase Auth y el CSP limita qué scripts y conexiones puede cargar el navegador.
- `vercel.json` añade cabeceras anti-clickjacking, HTTPS, MIME sniffing y permisos mínimos.
- La partida sigue teniendo una copia local, pero la copia remota queda protegida por la sesión y RLS.

# 🌻 La Granjita Feliz

> 🚧 **Estado del proyecto:** Este juego se encuentra actualmente **en pruebas (versión beta)** y en desarrollo continuo, por lo que algunas mecánicas, diseños o guardados pueden cambiar en futuras actualizaciones.

Juego 3D de gestión y simulación de granja hecho con **HTML, CSS, JavaScript y WebGL**, inspirado en juegos de granja tipo *Farm Valley* y *farming tycoon*.

👉 **Jugar ahora online:** [https://granja-silk.vercel.app/](https://granja-silk.vercel.app/)

## 📸 Capturas del juego

### Vista general de la granja 3D
![Vista general de La Granjita Feliz](assets/granja-mapa.jpg)

### Registro e inicio de sesión por usuario
<img src="assets/cuenta-granjero.png" alt="Cuenta de granjero - Iniciar sesión y registrarse" width="380">

---

## 🎮 ¿En qué consiste el juego?

Empiezas tu aventura con **500 €** y 2 parcelas iniciales. Tu objetivo es expandir libremente tu granja (sin metas cerradas ni límite de parcelas), cultivar alimentos y flores, criar animales, contratar operarios y abastecer los negocios del pueblo para multiplicar tus ingresos.

El mapa 3D está organizado en **4 zonas claras**:
- **🐔 Oeste — Zona de animales**: Gallinero (huevos), Establo de vacas (leche y carne) y Pradera de ovejas (lana).
- **🥕 Centro-Norte — Huerto de alimentos**: Verduras, cereales, maíz, tomates, lechugas y papas.
- **💐 Centro-Sur — Jardín de flores**: 9 tipos de flores (*rosas, claveles, tulipanes, girasoles, lavanda, margaritas, orquídeas, lirios y amapolas*).
- **🏘️ Este — Avenida de negocios**: **Panadería**, **Restaurante**, **Tienda de ropa** y **Floristería**, además del puesto de venta directa.

---

## 🕹️ Cómo jugar

### 1. Entra y crea tu cuenta (opcional)
- Abre [https://granja-silk.vercel.app/](https://granja-silk.vercel.app/).
- Pulsa **👤 Iniciar sesión** en la barra superior si quieres registrarte con **usuario y contraseña** para guardar tu progreso en tu cuenta en ese ordenador (si juegas sin cuenta, tu partida también se guarda automáticamente en el navegador).

### 2. Controles
- **Moverse**: teclas `W A S D`, flechas del teclado o los botones direccionales en pantalla.
- **Acciones automáticas (estilo Farm Valley)**:
  - Camina cerca de una parcela vacía para **sembrar** la semilla elegida.
  - Pasa por encima de cultivos maduros o corrales para **recoger** automáticamente.
  - Pisa las zonas luminosas frente al puesto de venta o las tiendas para **entregar y cobrar**.
- **Señales interactivas en el mapa**: pincha en cualquier icono sobre las zonas (`🐔`, `🐄`, `🐑`, `🥕`, `💐`, `🥖`, `🍲`, `🧵`, `💰`) para abrir una ventanita con el detalle de lo que hay listo para recoger o la comanda activa del negocio.
- **Tecla `E` / `Espacio`**: interacción manual rápida cuando estás junto a un punto.

### 3. Cultivos, animales y encargos
- **Compra múltiple**: usa el selector **`x1`**, **`x5`**, **`x10`** o **`MAX`** para comprar gallinas (30 € c/u), vacas (180 €) y ovejas (130 €) a tu ritmo.
- **Comandas de negocios (+80% de premio)**: cada tienda tiene encargos con recetas específicas (por ejemplo, ramos combinados en la **Floristería** o *hamburguesa con papas fritas* en el **Restaurante** usando una vaca, papas y tomates).
- **Tablón de pedidos (+50% de premio)**: atiende encargos rápidos de los vecinos desde el panel lateral.

### 4. Automatización y progresión infinita
- **🧑‍🌾 Operarios (hasta 10)**: siembran, cosechan, recogen huevos/leche/lana y abastecen las tiendas automáticamente.
- **💧 Regador automático**: duplica la velocidad de crecimiento de los cultivos.
- **🚜 Tractor Dorado**: ara, siembra y cosecha parcelas automáticamente y **duplica el valor de venta**.
- **➕ Parcelas ilimitadas**: el terreno crece automáticamente conforme compras nuevas parcelas.
- **🎁 Recompensas cada 50.000 € ganados**: recibes premios aleatorios (nuevas parcelas, gallinas, vacas, ovejas, operarios o lotes de cultivos).
- **⚡ Eventos temporales**: *Hora Dorada* (ventas ×2) y *Lluvia Fértil* (crecimiento ×2) durante 45 segundos.
- **🌙 Ganancias offline**: tu granja sigue generando ingresos mientras no estás (hasta 8 horas).
- **🌟 Renacimiento (Prestigio)**: a partir de 50.000 € ganados puedes reiniciar la granja a cambio de **Semillas Doradas** permanentes (**+25%** de ingresos extra cada una).

---

## 💻 Ejecutar en local

No requiere instalación ni dependencias externas:

```bash
# Clona o abre la carpeta del proyecto y lanza un servidor local:
python -m http.server 8080
```

Después abre `http://localhost:8080` en tu navegador (o abre directamente `index.html`).

---

## 📁 Estructura del proyecto

- `index.html`: interfaz principal, paneles de semillas, animales, negocios, pedidos y modal de usuario.
- `style.css`: estilos responsivos, carteles interactivos, ventanitas emergentes y tarjetas.
- `script.js`: motor 3D en WebGL, lógica de cultivos, animales, operarios, tractor, comandas, eventos, prestigio y guardado por usuario.

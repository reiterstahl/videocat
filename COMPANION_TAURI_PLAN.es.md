# Companion más liviano: de Electron a Tauri

> **2026-12-31:** el Companion se rehace entero en Rust, sin Tauri ni Node. Ese plan reemplaza las fases 2 a 5: [COMPANION_RUST_PLAN.es.md](COMPANION_RUST_PLAN.es.md).

Plan para bajar el instalador del Companion de Windows de **194 MB a ~45–50 MB** sin reescribir la lógica que cuida los archivos, y de paso dejar todo el Companion sobre un Node parchado. Medido el 2026-10-18 sobre la 0.2.17 y actualizado el 2026-10-23 con la 0.2.22 y la beta 0.2.23.

## Por qué pesa tanto hoy

| Parte (0.2.22) | En el instalador |
| --- | --- |
| Electron/Chromium: bandeja y ventanas | ~145 MB |
| Agente como ejecutable propio (Node SEA, Node 24.22.1) | ~40 MB |
| Código de VideoCAT, scripts de salud de discos | ~2 MB |
| **Total (`Setup.exe`)** | **194 MB** |

Desde la 0.2.21 el Companion trae **dos runtimes de Node**: el del agente y el de Electron, que solo usan la bandeja y sus ventanas. Hasta la 0.2.23 el de Electron quedó en Node 24.22.0, sin las correcciones de octubre de 2026, y cada release estable necesitó una excepción; desde la 0.2.24 (Electron 43.8.4) los dos están parchados, pero cada parche de seguridad de Node sigue dependiendo de que Electron lo saque.

## La idea

- **Envoltorio Tauri** (Rust), pequeño (~4 MB). Se encarga del ícono de bandeja con su animación y tooltip, del menú, de las ventanas y de las actualizaciones. Las ventanas usan **WebView2**, el motor web que Windows 10/11 ya trae.
- **El agente sigue siendo el mismo código de Node**, ya empaquetado como ejecutable propio desde la 0.2.21. El escaneo, los traslados con SHA-256, los borrados seguros, las descargas, el túnel de reproducción, los buckets S3, la salud de discos y sus tests no se reescriben.
- **El agente pasa a ser quien manda.** Casi todo lo que hoy hace `tray.ts` pasa al agente y se expone por su API local con token (puerto 29429). El envoltorio Tauri queda fino: lo que necesita al sistema operativo (bandeja, ventanas, diálogos, notificaciones, credencial, actualizaciones) y nada más.
- **Las ventanas son las mismas páginas HTML.** Las sirve el agente y el envoltorio las muestra; una capa de compatibilidad reemplaza al `preload` de Electron, así que casi no cambian.
- **Un solo Node.** Al irse Electron, el único Node del Companion es el del agente: un parche de seguridad de Node llega en cuanto sale, sin esperar a que Electron lo incluya.

## Resultado esperado

| | Hoy (Electron 0.2.22) | Con Tauri |
| --- | --- | --- |
| Instalador | 194 MB | ~45–50 MB |
| Instalado | ~460 MB | ~95 MB |
| Memoria en marcha | 238 MB (medido con la 0.2.17) | ~58 MB (medido en la fase 0) |
| Runtimes de Node | 2 (agente y bandeja; la bandeja espera los parches de Electron) | 1 (el del agente) |
| Actualizaciones | Deltas de Velopack | Igual: deltas de Velopack |

## Inventario de la bandeja (0.2.24: `tray.ts` ~1.350 líneas, `tray-pages.ts` con las dos ventanas, 25 funciones expuestas a las ventanas)

| Área | Qué hace hoy | Dónde va |
| --- | --- | --- |
| Bandeja y menú | Ícono animado con el acento y tooltip (líneas `@@videocat-status` del agente), menú dinámico (discos conectados con *Escanear y reparar miniaturas* y *Procesar borrados pendientes*, *Abrir VideoCAT*, *Configuración…*, *Ver actividad…*, *Actualizar discos*, *Buscar actualizaciones*, *Salir*), acción al hacer clic (`TRAY_CLICK_ACTION`), notificaciones, una sola instancia | **Envoltorio** |
| Supervisión del agente | Arranca `videocat-agent.exe`, lo reinicia con espera creciente, el vigía que lo cierra si la bandeja desaparece; tareas a pedido (escaneo, borrados) como procesos aparte | **Envoltorio** (las tareas a pedido pasan a ser llamadas a la API del agente) |
| Configuración | Leer, validar y guardar el `.env`; generar `COMPANION_TOKEN` si falta; copiar el token; elegir carpetas; listar unidades | **Agente** (elegir carpetas y copiar al portapapeles quedan en el envoltorio) |
| Emparejamiento y credencial | Emparejar con un código (llamada al servidor), guardar la credencial con `safeStorage`, estado del emparejamiento | La llamada, **agente**; guardar la credencial con DPAPI, **envoltorio** |
| Discos e identidad | Descubrir marcadores y unidades, rutas manuales, *Convertir…* (escribe el marcador), comprobar la identidad con una muestra del catálogo, *Fijar identidad…*, retirar rutas por letra | **Agente** |
| Salud de discos (SMART) | Estado, activar (ejecuta `smart-setup.ps1` con permiso de administrador: smartctl, la carpeta en Program Files y la tarea programada), desactivar, revisar ahora | **Agente** (la elevación es una llamada a PowerShell, igual que hoy) |
| Actualizaciones | Velopack: buscar, descargar, aplicar al reiniciar, estado | **Envoltorio** (crate de Rust) |
| Registro | Registro en memoria, ventana *Actividad*, limpiar | **Agente** (junta su propio registro con el del envoltorio) |
| Ventanas | *Configuración* (con pestañas) y *Actividad*: desde la 0.2.23 viven en `tray-pages.ts`, sin Electron, y una prueba de navegador las recorre; 25 canales IPC | Páginas servidas por el **agente**; el envoltorio las muestra |
| Idioma | Desde la 0.2.23 todo el Companion está en español o inglés (`COMPANION_LANGUAGE` o el idioma de Windows): `tray-i18n.ts` traduce las ventanas, el menú, los avisos y el tooltip, y el agente sus líneas de log (`agent-language.ts`, idioma que le pasa la bandeja en `VIDEOCAT_LANGUAGE`). Un solo diccionario, `tray-i18n-en.ts`, con claves en español y `{valores}` | El **agente** resuelve el idioma (es parte de la configuración); el menú y el tooltip del envoltorio Rust usan el mismo diccionario, exportado a JSON en el build |

## Fases

### Fase 0 · Prueba de concepto y medición ✅

- Un Tauri mínimo con el ícono en la bandeja y un menú que arranque el agente como Node SEA.
- Medir el tamaño real del instalador, el arranque y la memoria.
- Comprobar que Velopack (crate de Rust) actualiza una instalación de Electron a la nueva, con el mismo `packId` y el mismo nombre de ejecutable, en un canal de prueba.

**Resultado (2026-10-18, runner `windows-2025`, workflow `companion-tauri-poc.yml`): aprobada.**

| | Electron 0.2.17 | Prueba Tauri 0.3.0-poc |
| --- | --- | --- |
| Instalador (`Setup.exe`) | 158 MB | **45,2 MB** |
| Paquete completo de actualización | 150 MB | 38 MB |
| Instalado | 368 MB | 93 MB (bandeja 3,4 MB + agente 89,8 MB) |
| Memoria en marcha (todos sus procesos) | 238 MB (4 procesos) | **58 MB** (bandeja 13 MB + agente 45 MB) |

- Velopack actualizó una instalación de Electron a Tauri con el mismo `packId` (`Update.exe apply`, código 0), cambió el contenido de `current`, mantuvo los accesos directos del escritorio y del menú Inicio, y desinstaló limpio.
- El agente empaquetado como ejecutable único (Node SEA) arranca completo dentro de Tauri: detector de discos, revisiones, latido y API local.
- Si se termina la bandeja a la fuerza, el agente se cierra solo.

**Ya adelantado fuera del plan:** desde la 0.2.21 el Companion real usa el agente como ejecutable propio (`build-agent-sea.mjs`, `check-node-security.mjs`, `verify-package.mjs`). Lo que la fase 4 pensaba armar para el agente ya está en producción.

### Fase 1a · La lógica de la bandeja pasa al agente (todavía en Electron)

- Pasar al agente, con tests de Node para cada parte: configuración (`.env` y token), emparejamiento (la llamada), discos e identidad (descubrir, convertir, comprobar y fijar identidad, retirar rutas por letra), salud de discos (estado, activar con elevación, desactivar, revisar) y registro.
- Exponerlo por la API local con token, junto con las tareas a pedido (escaneo, borrados, actualizar discos).
- La bandeja de Electron deja de hacer todo eso y le pide cada cosa al agente.
- Se publica como un **release normal de Electron** (beta primero): se valida el cambio grande sin cambiar a la vez el envoltorio.

**Detalle (2026-10-29):**

- **Módulos nuevos del agente**, cada uno con sus tests: `config-store` (leer, validar y guardar el `.env`; generar `COMPANION_TOKEN`; el idioma), `pairing` (la llamada al servidor), `drive-identity` (descubrir unidades, convertir, comprobar y fijar identidad, retirar rutas por letra; parte ya vive en `disk-marker.ts`), `disk-health-control` (estado, activar y desactivar con la elevación de `smart-setup.ps1`, revisar ahora) y `activity-log` (registro en memoria con suscripción).
- **API de la bandeja** bajo `/tray/…` en el listener local (127.0.0.1): configuración, emparejamiento, unidades, identidad, salud de discos, registro (con un flujo de eventos para la ventana *Actividad*) y tareas a pedido.
- **Un token propio de la bandeja**, distinto del `COMPANION_TOKEN` del navegador: la bandeja lo genera al arrancar, se lo pasa al agente por el entorno y nunca se guarda en disco. Así una página web con el token del navegador puede abrir o borrar archivos, como hoy, pero no cambiar la configuración, emparejar ni activar la salud de discos.
- **La credencial** sigue guardándose con `safeStorage` en la bandeja hasta la fase 3: el agente hace la llamada de emparejamiento y le devuelve la credencial a la bandeja, que la cifra.
- **Guardar la configuración:** el agente escribe el `.env` y responde; la bandeja lo reinicia, como hoy.
- **Sin cambios visibles:** las mismas ventanas, los mismos textos en los dos idiomas; los 25 canales IPC pasan a ser llamadas a la API del agente. La prueba de navegador de las ventanas y las del agente tienen que seguir en verde.
- **Release:** Companion 0.2.25 como beta; con tu visto bueno en tu PC, estable.

**Hecho (2026-10-29, `504a55c` + `add503f`):** el agente tiene `config-store`, `drive-identity`, `pairing`, `disk-health-control` y `tray-api` (rutas `/tray/…`, token propio de la bandeja, rechazo de pedidos con `Origin`, puerto anunciado con `@@videocat-api`); la bandeja de Electron solo cifra la credencial y le pide todo lo demás. Probado con el agente real (`tray-api-agent.test.ts`) y con la bandeja real de Electron bajo una pantalla virtual (`companion-tray.spec.ts`, en la CI). `tray.ts` pasó de 1.338 a ~940 líneas.

Dos ajustes al detalle, por diseño: **el registro de actividad sigue en la bandeja** (tiene que verse cuando el agente se cae, que es cuando más se lo necesita; pasa al agente en la 1b, con las ventanas) y **las tareas a pedido siguen como procesos aparte** (un escaneo puede durar horas y no debe vivir dentro de una petición HTTP; al pasar al agente van como trabajo en cola con su avance).

### Fase 1b · Las ventanas las sirve el agente (todavía en Electron)

- *Configuración* y *Actividad* se sirven desde el agente (`/ui/…`, abiertas con un enlace de un solo uso para no exponer el token).
- Una capa de compatibilidad reemplaza al `preload`: lo que hoy son los 21 canales IPC pasa a ser la API del agente; lo que necesita al sistema (elegir carpeta, copiar, abrir el navegador, notificaciones) lo resuelve el envoltorio por un puente pequeño, el mismo que usará Tauri.
- Release normal de Electron (beta primero).

**Hecho (2026-12-27, `904e775`; Companion 0.2.31 como beta, beta.2 el mismo día):** el agente sirve las dos ventanas (`ui-server.ts`) y Electron solo las muestra.

- **Entrada:** la bandeja pide un enlace con su token y lo abre; sirve una vez y dura 30 segundos. Se cambia por una cookie que los scripts no pueden leer, firmada con el token de la bandeja: sigue valiendo si el agente se reinicia y muere con la bandeja. Además se revisan `Host`, `Origin` y `Sec-Fetch-Site`, y la página lleva una CSP que solo acepta sus propios scripts.
- **El puente quedó más chico que lo previsto:** las páginas no reciben ninguno. Le piden todo al agente y, cuando hace falta el sistema (elegir carpeta, portapapeles, credencial, actualizaciones, cerrar la ventana), el agente se lo pide a la bandeja: una línea `@@videocat-ask` con un número y el contenido por `/tray/asks/…`, que se entrega una sola vez (`shell-link.ts`). Tauri solo tiene que contestar esos 11 pedidos.
- **La credencial** pasa del servidor al agente y del agente a la bandeja, que la cifra; la página ya no la toca.
- **Actividad:** el registro original sigue en la bandeja, que se lo manda al agente. Con el agente caído, la ventana muestra un aviso con las últimas líneas (`shell-pages.ts`) y vuelve sola a la página. Un reinicio corto no la interrumpe.
- **Configuración** sigue abierta cuando guardar reinicia al agente; solo se redibuja si cambian el idioma o el puerto.
- Las tareas a pedido siguen como procesos aparte.
- Se fue `tray-preload.cts`. Probado con el agente real, con el agente empaquetado (SEA) en Linux y con la bandeja real de Electron: guardar, emparejar sin cifrado disponible, cambio de idioma, cierre, y el agente caído tres veces.

### Medición (2026-12-27)

Al terminar un escaneo con videos nuevos o una tanda de traslados, la actividad dice cuánto tardó cada parte, sin nombres ni rutas, y *Actividad › Copiar tiempos* copia los últimos (`stage-times.ts`, `times.log` en la carpeta de estado). Con esos números de una PC real se decide si alguna parte del agente vale la pena en Rust. Ya se corrigieron dos cosas que aparecieron al medir:

- Un archivo copiado en los últimos 5 minutos costaba 1,5 s de espera, uno por uno. Ahora se compara con lo que se vio al contar los archivos, y casi nunca hay espera.
- Los traslados y las descargas leían de a 64 KB; ahora de a 1 MB.

Se descartó sacar las 15 capturas con un solo FFmpeg: da las mismas huellas, pero tardó un 57 % más.

### Fase 2 · Envoltorio Tauri

- **Bandeja:** ícono con la animación del acento y tooltip (el mismo algoritmo de `tray-animation.ts`, portado a Rust con un test que compara ambos con la misma imagen), menú dinámico con los discos y las acciones, `TRAY_CLICK_ACTION`.
- **Ventanas:** WebView2 que cargan las páginas del agente, y el puente para carpetas, portapapeles, navegador y notificaciones.
- **Agente:** supervisión (reinicio con espera creciente, como hoy) y el vigía que lo cierra si la bandeja desaparece.
- **Sistema:** una sola instancia y notificaciones de Windows.

### Fase 3 · Credenciales y datos

- La credencial del Companion se guarda con **DPAPI** de Windows desde Rust. El agente hace la llamada de emparejamiento y le pasa la credencial al envoltorio por el canal del proceso (nunca en claro a disco); el envoltorio se la entrega al agente al arrancarlo, como hoy.
- **Migración de la credencial actual:** Electron la cifró con su propio formato (OSCrypt, una clave AES guardada con DPAPI en `Local State`). El nuevo envoltorio la lee una vez y la vuelve a guardar en DPAPI. Si no pudiera leerla, el Companion pide reemparejar con un código: no se pierde nada, solo hay que generar uno nuevo en Administración.
- Se mantienen las rutas de siempre: configuración en `.env`, estado de escaneos y lista de archivos en riesgo en `%LOCALAPPDATA%\VideoCAT\agent-state`, carpeta temporal y de descargas, marcadores de los discos. La salud de discos no cambia: smartctl y su tarea viven en `C:\Program Files\VideoCAT SMART` y `C:\ProgramData\VideoCAT\smart`, fuera de la carpeta de la app.

### Fase 4 · Actualizaciones y CI

- **Actualizaciones:** Velopack en Rust con el **mismo `packId`** y el **mismo ejecutable** (`VideoCAT Companion.exe`). Así las instalaciones actuales pasan solas a Tauri, y los accesos directos y el arranque siguen funcionando.
- **Workflow de release:** toolchain de Rust con caché, `cargo build --release`, el agente con `build-agent-sea.mjs` (ya existe), smartctl con `fetch-smartctl.mjs` (ya existe), `vpk pack` y `vpk upload`. `check-node-security` revisa solo el Node del agente, el único que queda.
- **SBOM:** se mantiene y suma las dependencias de Rust.
- **Tests:** los del agente siguen igual; tests en Rust (DPAPI, lector de la credencial vieja, cuadros de la animación); prueba de humo en el runner de Windows como en la fase 0 (instalar, actualizar desde Electron, arrancar, el agente responde `/health`, cerrar, desinstalar).

### Fase 5 · Prueba en tu PC y paso a estable

- Publicar primero como **beta** (prerelease de GitHub), solo para tu PC.
- Lista de comprobación:
  - bandeja: animación, tooltip, menú y clic;
  - *Configuración* y *Actividad*, incluido elegir carpetas y copiar el token;
  - emparejamiento y credencial migrada;
  - discos: convertir uno, fijar identidad de una ruta por letra;
  - salud de discos: activar (aviso de administrador), revisar ahora, desactivar;
  - un escaneo, un archivo en riesgo o con problema de lectura, un traslado completo, descargas con prioridad (también de un bucket S3), detener y reanudar traslados, reproducción remota y un borrado;
  - que el antivirus no desconfíe del ejecutable del agente ni del envoltorio;
  - actualizaciones de Electron a Tauri y de Tauri a Tauri;
  - desinstalar.
- Con todo en verde: release estable y documentación (README, TRAY.md, OPERATIONS, SECURITY y el sitio).

## Cuándo empezar

Después de que la **0.2.23** (salud de discos) pase de beta a estable, para que la fase 1a mueva una función ya probada en tu PC y no un blanco en movimiento. Cumplido: 0.2.23 estable el 2026-10-24 y 0.2.24 (Electron 43.8.4) el 2026-10-28.

## Riesgos y cómo se cubren

| Riesgo | Mitigación |
| --- | --- |
| WebView2 ausente (Windows 10 viejo o recortado) | El instalador de Tauri trae el bootstrapper de WebView2 (~2 MB) y lo instala si falta. |
| Credencial de Electron ilegible | Reemparejar con un código: dos minutos, sin pérdida de datos. |
| El paso Electron → Tauri con Velopack | Probado en la fase 0; se repite en beta antes del release estable. |
| La elevación para la salud de discos | Hoy ya la hace PowerShell (`Start-Process -Verb RunAs`), no Electron: pasa al agente sin cambios y la tarea queda fuera de la carpeta de la app. Se prueba en la fase 5. |
| Mover la lógica de la bandeja rompe algo en Electron | Las fases 1a y 1b salen primero como beta de Electron, cada una por separado. |
| Antivirus que desconfía de un ejecutable nuevo | El agente ya se distribuye así desde la 0.2.21; el envoltorio nuevo se prueba en la fase 5. Firmar el código ayudaría, pero hoy no se firma. |
| No puedo probar Windows de forma interactiva desde aquí | El CI compila y hace la prueba de humo en Windows; la validación visual y de uso real va en la fase 5, en tu PC. |

## Qué no cambia para quien lo usa

Mismo ícono, mismo menú, mismas ventanas, misma configuración, mismos discos, rutas y marcadores, misma salud de discos, mismas prioridades (descargas antes que traslados, detener traslados) y actualizaciones automáticas. Lo que se nota: el instalador pesa un cuarto, la bandeja usa mucha menos memoria y todo el Companion corre sobre un Node parchado.
